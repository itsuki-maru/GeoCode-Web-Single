//! 旧版が実際に書いたタイルとカタログを、新版のCLIから再利用できるか確認する。
use super::{Executable, bbox, cache_path, fixture, input_snapshot, write_settings};
use geocode_web_single::{
    db::run_migrations,
    local_tiles::config::LocalTileConfig,
    tilegen::{dataset::Dataset, tile::TileId},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use std::{
    cell::Cell,
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

fn hash(path: &Path) -> String {
    format!("{:x}", Sha256::digest(fs::read(path).unwrap()))
}

fn pixels(path: &Path) -> String {
    let image = image::load_from_memory(&fs::read(path).unwrap())
        .unwrap()
        .to_rgba8();
    assert_eq!(image.dimensions(), (256, 256));
    format!("{:x}", Sha256::digest(image.as_raw()))
}

// 1つの外周だけを持つWGS84の2次元Polygon。座標は試験用PBFを含む。
fn landmask(path: &Path) {
    let (w, s, e, n) = (139.698_f64, 35.698_f64, 139.702_f64, 35.702_f64);
    let mut record = 5_u32.to_le_bytes().to_vec();
    for value in [w, s, e, n] {
        record.extend(value.to_le_bytes());
    }
    for value in [1_u32, 5, 0] {
        record.extend(value.to_le_bytes());
    }
    for (x, y) in [(w, s), (w, n), (e, n), (e, s), (w, s)] {
        record.extend(x.to_le_bytes());
        record.extend(y.to_le_bytes());
    }
    let mut shp = vec![0; 100];
    let words = (record.len() / 2) as u32;
    shp[..4].copy_from_slice(&9994_u32.to_be_bytes());
    shp[24..28].copy_from_slice(&(54 + words).to_be_bytes());
    shp[28..32].copy_from_slice(&1000_u32.to_le_bytes());
    shp[32..68].copy_from_slice(&record[..36]);
    shp.extend(1_u32.to_be_bytes());
    shp.extend(words.to_be_bytes());
    shp.extend(record);
    fs::write(path, shp).unwrap();
    fs::write(path.with_extension("prj"),r#"GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]]"#).unwrap();
}

fn save_share(database: &Path, background: i64, url: &Value) -> String {
    let id = background.to_string();
    let mut tile = url.clone();
    tile.as_object_mut().unwrap().retain(|key, _| {
        matches!(
            key.as_str(),
            "url"
                | "layer_name"
                | "label"
                | "attribution"
                | "kind"
                | "style_url"
                | "min_zoom"
                | "max_zoom"
                | "include_foreign_tiles"
        )
    });
    tile["id"] = json!(background);
    let snapshot = json!({
        "version":2,
        "state":{"view":{"latitude":35.7,"longitude":139.7,"zoom":18},
                 "tileServerId":id,"overlays":{},"markersVisible":true,
                 "shapesVisible":true,"shapeNamesVisible":true,"layerIds":null},
        "tileServers":{(id):tile},"tileOverlays":[]
    })
    .to_string();
    Connection::open(database).unwrap().execute(
        "INSERT INTO temporary_urls(id,user_id,url,expiration,layers,markers,shapes,map_snapshot,create_at)
         VALUES ('fixture','owner','/onetime/fixture','2099-12-31 23:59:59','{}','{}','{}',?,CURRENT_TIMESTAMP)",
        [&snapshot],
    ).unwrap();
    snapshot
}

// 2枚中1枚を公開して停止した直後を再現する。プロセスを実際に強制終了する
// タイミングに依存せず、再開元の要求・世代・範囲は旧版の記録をそのまま使う。
fn interrupt(config: &LocalTileConfig, dataset: &str, render: &str, job: &str, missing: &Path) {
    let path = config
        .cache_path
        .join(dataset)
        .join(render)
        .join("_jobs")
        .join(job)
        .join("manifest.json");
    let mut manifest: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(manifest["total_tiles"], 2);
    manifest["state"] = json!("interrupted");
    manifest["completed_tiles"] = json!(1);
    fs::write(&path, serde_json::to_vec(&manifest).unwrap()).unwrap();
    assert_eq!(
        Connection::open(&config.catalog_database_path)
            .unwrap()
            .execute(
                "UPDATE local_tile_jobs SET state='interrupted',
         progress_json=json_set(progress_json,'$.completed',1,'$.rendered_tiles',1)
         WHERE id=? AND kind='precompute' AND state='succeeded'",
                [job]
            )
            .unwrap(),
        1
    );
    fs::remove_file(missing).unwrap();
}

pub(super) async fn verify() {
    // Windows 旧版で計測した入力 SHA-256、件数、各 ID と、PNG をデコードした
    // RGBA の SHA-256 を両 OS で検証する。PNG 圧縮バイト列は OS 間で比較しない。
    // Ubuntu では両方の環境変数に同じ候補バイナリを指定する。
    let baseline: Value =
        serde_json::from_str(include_str!("../fixtures/ubuntu-tile-upgrade.json")).unwrap();
    let cases = baseline["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 3);
    let exe = |key: &str| {
        PathBuf::from(std::env::var_os(key).expect(key))
            .canonicalize()
            .expect(key)
    };
    let old = exe("GEOCODE_TEST_BASELINE_EXE");
    let new = exe("GEOCODE_TEST_CLI_EXE");
    // 明示した場合だけ、新規ディレクトリに旧版の状態と更新後の結果を両方残す。
    let archive = std::env::var_os("GEOCODE_TEST_BASELINE_DIR").map(|dir| {
        fs::create_dir(&dir).expect("GEOCODE_TEST_BASELINE_DIRには未使用の保存先が必要です");
        std::path::absolute(dir).unwrap()
    });
    for features in ["roads-v1", "standard-v1", "standard-v2"] {
        let temporary = tempfile::tempdir().unwrap();
        let persistent = archive.as_ref().map(|dir| {
            let root = dir.join(features);
            fs::create_dir(&root).unwrap();
            root
        });
        let root = persistent.as_deref().unwrap_or_else(|| temporary.path());
        let database = root.join("app.sqlite");
        let pool = SqlitePoolOptions::new()
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&database)
                    .create_if_missing(true),
            )
            .await
            .unwrap();
        run_migrations(&pool).await.unwrap();
        let config = LocalTileConfig::defaults(root);
        let settings = write_settings(root, &database, &config, &pool).await;
        pool.close().await;
        let mut cli = Executable {
            path: old.clone(),
            root: root.into(),
            settings,
            sequence: Cell::new(0),
            timeout: Duration::from_secs(90),
        };
        let settings_before = hash(&cli.settings);
        let inputs = root.join("入力 資料");
        fs::create_dir(&inputs).unwrap();
        let pbf = inputs.join("旧版.osm.pbf");
        let dem = inputs.join("標高.xml");
        let shp = inputs.join("陸域.shp");
        fixture::write_inputs_with_landmark(&pbf, &dem, Some("試験小学校"));
        landmask(&shp);
        let mut args = vec![
            "import",
            "--input",
            pbf.to_str().unwrap(),
            "--name",
            features,
            "--features",
            features,
        ];
        if features != "roads-v1" {
            args.extend([
                "--elevation-input",
                dem.to_str().unwrap(),
                "--landmask-input",
                shp.to_str().unwrap(),
            ]);
        }
        let imported = cli.run(&args);
        assert_eq!(imported["state"], "succeeded", "{imported}");
        let import_job = ["jobs", "show", "--job", imported["id"].as_str().unwrap()];
        let history = cli.run(&import_job);
        let dataset = imported["progress"]["dataset"]["id"].as_str().unwrap();
        let show = ["datasets", "show", "--dataset", dataset];
        let before = cli.run(&show);
        let completed = config
            .dataset_path
            .join(before["database_path"].as_str().unwrap());
        let completed_before = hash(&completed);
        let url = cli.run(&["url", "--dataset", dataset]);
        let render = url["render_id"].as_str().unwrap();
        let add = ["background", "add", "--dataset", dataset];
        let background = cli.run(&add)["id"].as_i64().unwrap();
        let snapshot = save_share(&database, background, &url);
        let first = TileId::from_lon_lat(17, 139.7, 35.7).unwrap();
        let next = TileId::from_lon_lat(18, 139.7, 35.7).unwrap();
        let png = cache_path(&config, dataset, render, first);
        let missing = cache_path(&config, dataset, render, next);
        let generated = cli.run(&[
            "precompute",
            "run",
            "--dataset",
            dataset,
            "--bbox",
            &bbox(next),
            "--min-zoom",
            "17",
            "--max-zoom",
            "18",
            "--max-tiles",
            "2",
        ]);
        assert_eq!(generated["state"], "succeeded", "{generated}");
        let saved = hash(&png);
        let expected = pixels(&missing);
        let job = generated["id"].as_str().unwrap();
        let profile: Value =
            serde_json::from_str(before["profiles"][0]["info_json"].as_str().unwrap()).unwrap();
        let measured = json!({
            "features": features, "pbf": hash(&pbf), "dem": hash(&dem),
            "shp": hash(&shp), "prj": hash(&shp.with_extension("prj")),
            "dataset_id": dataset, "render_id": render, "feature_count": before["info"]["feature_count"],
            "sdk": profile["sdk_identity"], "z17_rgba": pixels(&png), "z18_rgba": expected,
        });
        println!("{measured}");
        let reference = cases
            .iter()
            .find(|case| case["features"] == features)
            .unwrap();
        assert_eq!(&measured, reference, "{features}: Windows 旧版との差異");
        interrupt(&config, dataset, render, job, &missing);
        fs::rename(&inputs, root.join("参照停止")).unwrap();
        if let Some(dir) = &archive {
            let snapshot = dir.join(format!("{features}-before"));
            fs::create_dir(&snapshot).unwrap();
            for file in input_snapshot(&[root]).keys() {
                let backup = snapshot.join(file.strip_prefix(root).unwrap());
                fs::create_dir_all(backup.parent().unwrap()).unwrap();
                fs::copy(file, backup).unwrap();
            }
        }

        cli.path = new.clone();
        let current = cli.run(&["url", "--dataset", dataset]);
        for field in ["dataset_id", "render_id", "relative_url", "url", "build_id"] {
            assert_eq!(url[field], current[field], "{field}");
        }
        assert_eq!(current["render_compatible"], true);
        let resumed = cli.run(&["precompute", "resume", "--job", job]);
        assert_eq!(resumed["state"], "succeeded", "{resumed}");
        assert_eq!(resumed["progress"]["reused_tiles"], 1);
        assert_eq!(resumed["progress"]["rendered_tiles"], 1);
        assert_eq!(hash(&png), saved);
        assert_eq!(pixels(&missing), expected);
        assert_eq!(
            cli.run(&["jobs", "show", "--job", job])["state"],
            "interrupted"
        );
        assert_eq!(cli.run(&import_job), history);
        assert_eq!(cli.run(&add)["id"], background);
        let after = cli.run(&show);
        assert_eq!(after["current_profile_prepared"], true);
        assert_eq!(after["profiles"], before["profiles"]);
        let (background_url, share): (String, String) = Connection::open(&database)
            .unwrap()
            .query_row(
                "SELECT t.url, u.map_snapshot FROM tileserver_model t, temporary_urls u
             WHERE t.id=? AND u.id='fixture'",
                [background],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(background_url, url["relative_url"].as_str().unwrap());
        assert_eq!(share, snapshot);
        assert_eq!(hash(&cli.settings), settings_before);
        assert_eq!(hash(&completed), completed_before);
        let source = Dataset::open(&completed).unwrap();
        assert_eq!(
            source.cache_key(TileId::new(0, 0, 0).unwrap()).unwrap(),
            profile["sdk_identity"].as_str().unwrap()
        );
    }
}
