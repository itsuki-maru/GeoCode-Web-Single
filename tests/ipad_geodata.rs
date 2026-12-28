//! P0 の架空の小地域。同じ PBF から Windows の事前生成と端末内経路の比較試料を作る。
//! GEOCODE_IPAD_P0_OUTPUT を指定した場合だけ、その下の新規 geodata/ に資料を残す。
#[path = "tilegen_support/mod.rs"]
mod support;

use anyhow::Result;
use geocode_web_single::{
    local_routing::{self, Coord, SearchError, TravelMode},
    local_tiles::{
        LocalTiles, cli,
        config::LocalTileConfig,
        jobs::{ImportRequest, PrecomputeRequest},
        runtime::read_png,
    },
    offline_maps::{MapInfo, MapStore},
    tilegen::{
        style::Style,
        tile::{GeoBbox, TilePlan},
    },
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

const BBOX: [f64; 4] = [139.0, 35.001, 139.006, 35.013];
const GENERATION: &str = "00000000-0000-4000-8000-000000000001";

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

async fn completed(app: &std::sync::Arc<LocalTiles>, job: Value) -> Value {
    let id = job["id"].as_str().unwrap();
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let job = app.get_job_json(id).await.unwrap();
            match job["state"].as_str() {
                Some("queued" | "running" | "cancelling") => {
                    tokio::time::sleep(Duration::from_millis(20)).await
                },
                Some("succeeded") => return job["progress"].clone(),
                _ => panic!("地図の生成に失敗しました。{job}"),
            }
        }
    })
    .await
    .expect("小地域の事前生成が終了しませんでした")
}

async fn precompute(root: &Path, pbf: &Path, output: &Path) -> Result<Value> {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await?;
    let config = LocalTileConfig::defaults(root);
    let app = LocalTiles::new(config.clone(), pool.clone());
    let job = app
        .start_import(ImportRequest {
            name: "P0 架空の小地域".into(),
            input_path: pbf.to_str().unwrap().into(),
            ..Default::default()
        })
        .await
        .unwrap();
    let imported = completed(&app, job).await;
    assert_eq!(imported["report"]["metadata"]["feature_count"], 1);
    let dataset = &imported["dataset"];
    let dataset_id = dataset["id"].as_str().unwrap();
    let render_id = dataset["render_id"].as_str().unwrap();
    let request = PrecomputeRequest {
        dataset_id: dataset_id.into(),
        render_id: Some(render_id.into()),
        bbox: BBOX,
        min_zoom: 15,
        max_zoom: 16,
        max_tiles: Some(11),
        ..Default::default()
    };
    let [west, south, east, north] = BBOX;
    let plan = TilePlan::new(
        GeoBbox::new(west, south, east, north)?,
        request.min_zoom,
        request.max_zoom,
    )?;
    assert_eq!(plan.count(), 11);
    let job = app.start_precompute(request.clone()).await.unwrap();
    let progress = completed(&app, job).await;
    assert_eq!(progress["rendered_tiles"], plan.count());

    // z15 は3枚、z16 は8枚。東側4枚の空白タイルも欠落扱いしない。
    let mut tiles = serde_json::Map::new();
    let mut total_bytes = 0;
    for id in plan.iter() {
        let (png, hit) = app.render(dataset_id, render_id, id, false).await.unwrap();
        assert!(hit, "事前生成した {id} が未保存");
        let file = output.join("xyz").join(format!("{id}.png"));
        fs::create_dir_all(file.parent().unwrap())?;
        fs::write(&file, png.as_slice())?;
        let verified = read_png(&file).unwrap().expect("不正なPNG");
        let pixmap = tiny_skia::Pixmap::decode_png(&verified)?;
        let has_road = pixmap
            .data()
            .chunks_exact(4)
            .any(|pixel| pixel != Style::BACKGROUND);
        if id.x == 58073 {
            assert!(!has_road, "道路のない東側の {id} に描画があります");
        } else if matches!(id.y, 12978 | 25956 | 25957) {
            assert!(has_road, "道路を横切る {id} が空です");
        }
        total_bytes += verified.len();
        tiles.insert(
            id.to_string(),
            json!({"bytes": verified.len(), "sha256": sha256(&verified)}),
        );
    }
    app.shutdown().await;
    let package = std::path::absolute(output.join("region.gcmap"))?;
    let export = |path: &Path, max_zoom: &str| {
        let args = [
            "export",
            "--dataset",
            dataset_id,
            "--render",
            render_id,
            "--bbox",
            "139,35.001,139.006,35.013",
            "--min-zoom",
            "15",
            "--max-zoom",
            max_zoom,
            "--output",
            path.to_str().unwrap(),
            "--json",
        ];
        cli::parse(&args.map(String::from)).unwrap()
    };
    let export_all = export(&package, "16");
    assert!(!export_all.is_writer());
    let report = cli::execute(&export_all, config.clone(), Some(pool.clone())).await?;
    let info: MapInfo = serde_json::from_value(report.value["map"].clone())?;
    assert_eq!(info.png_bytes, total_bytes as u64);
    assert_eq!(info.tile_count, plan.count());
    assert_eq!(info.bbox, BBOX);
    assert!(info.attribution.contains("OpenStreetMap"));
    assert!(
        cli::execute(&export_all, config.clone(), Some(pool.clone()))
            .await
            .is_err()
    );
    // 予定範囲が1枚でも欠けていれば書き出さず、表示時の生成にも頼らない。
    let missing = root.join("missing.gcmap");
    assert!(
        cli::execute(&export(&missing, "17"), config.clone(), Some(pool.clone()))
            .await
            .is_err()
    );
    assert!(!missing.exists());
    let smaller = root.join("zoom15.gcmap");
    cli::execute(&export(&smaller, "15"), config, Some(pool)).await?;
    check_offline_maps(root, output, &package, &smaller, &info, &plan)?;
    Ok(json!({
        "request": request, "tile_count": tiles.len(), "png_bytes": total_bytes,
        "attribution": dataset["info"]["attribution"], "tiles": tiles
    }))
}

fn check_offline_maps(
    root: &Path,
    output: &Path,
    package: &Path,
    smaller: &Path,
    info: &MapInfo,
    plan: &TilePlan,
) -> Result<()> {
    let device = root.join("iPad");
    let store = MapStore::open(&device)?;
    assert!(store.active()?.is_none());
    assert_eq!(store.install(package)?, *info);
    assert_eq!(store.install(package)?, *info);
    assert_eq!(store.list()?, vec![info.clone()]);
    store.select(Some(&info.id))?;
    drop(store);

    let store = MapStore::open(&device)?;
    assert_eq!(store.active()?.as_ref(), Some(info));
    for tile in plan.iter() {
        let png = store.tile(&info.id, tile.z, tile.x, tile.y)?.unwrap();
        assert_eq!(
            png,
            fs::read(output.join("xyz").join(format!("{tile}.png")))?
        );
    }
    assert_eq!(store.tile(&info.id, 16, 0, 0)?, None);
    assert!(store.tile("../region", 16, 0, 0).is_err());
    assert!(store.remove("../region").is_err());
    assert!(store.select(Some(&"f".repeat(64))).is_err());

    // 別形式、未知スキーマ、座標欠落、PNG破損、収録情報の事後変更を個別に検出する。
    let broken = root.join("broken.gcmap");
    for sql in [
        "PRAGMA user_version=99",
        "CREATE VIEW extra AS SELECT * FROM tiles",
        "DELETE FROM tiles WHERE z=16 AND x=58073 AND y=25958",
        "UPDATE tiles SET png=x'0000' WHERE z=15",
        "UPDATE tiles SET png=zeroblob(5*1024*1024) WHERE z=15 AND y=12978",
        "UPDATE metadata SET manifest=json_set(manifest,'$.map.name','changed')",
    ] {
        fs::copy(package, &broken)?;
        rusqlite::Connection::open(&broken)?.execute_batch(sql)?;
        assert!(store.install(&broken).is_err(), "{sql}");
        assert_eq!(store.active()?.as_ref(), Some(info));
        assert_eq!(store.list()?.len(), 1);
    }
    let other = store.install(smaller)?;
    assert_ne!(other.id, info.id);
    assert_eq!(store.active()?.as_ref(), Some(info));
    // 旧版の選択を維持したまま、保存後に壊れた同名ファイルを検出する。
    let saved = device
        .join("offline-maps")
        .join(format!("{}.gcmap", other.id));
    fs::copy(&broken, &saved)?;
    assert!(store.select(Some(&other.id)).is_err());
    assert!(store.install(smaller).is_err());
    assert_eq!(store.active()?.as_ref(), Some(info));
    store.remove(&other.id)?;
    // 完成ファイル公開後、インデックス公開前の強制終了を再現する。
    fs::copy(smaller, &saved)?;
    drop(store);
    let store = MapStore::open(&device)?;
    assert_eq!(store.active()?.as_ref(), Some(info));
    assert_eq!(store.install(smaller)?, other);
    store.select(Some(&other.id))?;
    store.remove(&info.id)?;
    assert_eq!(store.active()?, Some(other.clone()));
    assert_eq!(store.tile(&info.id, 15, 29036, 12978)?, None);
    store.select(None)?;
    assert!(store.active()?.is_none());
    store.select(Some(&other.id))?;
    drop(store);
    fs::copy(&broken, &saved)?;
    let store = MapStore::open(&device)?;
    assert!(store.active()?.is_none());
    assert_eq!(store.list()?, vec![other.clone()]);
    store.remove(&other.id)?;
    assert!(store.active()?.is_none());
    assert!(store.list()?.is_empty());
    Ok(())
}

#[cfg(unix)]
#[test]
fn reject_map_index_and_sidecar_links() -> Result<()> {
    for name in [
        "index.sqlite",
        "index.sqlite-journal",
        "index.sqlite-shm",
        "index.sqlite-wal",
    ] {
        let root = tempfile::tempdir()?;
        let dir = root.path().join("offline-maps");
        if name == "index.sqlite" {
            fs::create_dir(&dir)?;
        } else {
            drop(MapStore::open(root.path())?);
        }
        let unrelated = root.path().join("unrelated");
        fs::write(&unrelated, b"preserved")?;
        std::os::unix::fs::symlink(&unrelated, dir.join(name))?;
        assert!(MapStore::open(root.path()).is_err());
        assert_eq!(fs::read(unrelated)?, b"preserved");
    }
    Ok(())
}

#[test]
fn reject_unmanaged_map_index_entries() -> Result<()> {
    for name in [
        "index.sqlite",
        "index.sqlite-journal",
        "index.sqlite-shm",
        "index.sqlite-wal",
    ] {
        let root = tempfile::tempdir()?;
        let dir = root.path().join("offline-maps");
        fs::create_dir(&dir)?;
        // 通常ファイル以外も、管理DBのない孤立した付随ファイルも、開く前に拒否する。
        if name == "index.sqlite" {
            fs::create_dir(dir.join(name))?;
        } else {
            fs::write(dir.join(name), b"preserved")?;
        }
        assert!(MapStore::open(root.path()).is_err(), "{name}");
        if name != "index.sqlite" {
            assert_eq!(fs::read(dir.join(name))?, b"preserved");
            assert!(!dir.join("index.sqlite").exists());
        }
    }
    Ok(())
}

fn routing(pbf: &Path, output: &Path) -> Result<Value> {
    let dir = output.join("routing").join(GENERATION);
    let graph = dir.join("graph.sqlite");
    let info = local_routing::build(pbf, &graph, || Ok(()), |_, _| {})?;
    let inspected = local_routing::inspect(&graph)?;
    assert_eq!(inspected.source_sha256, sha256(&fs::read(pbf)?));
    assert_eq!((inspected.node_count, inspected.edge_count), (3, 2));
    // tile_manager/routing.rs と同じ世代形式にして P7 の取り込み試験にも使う。
    let generation = json!({
        "id": GENERATION, "name": "P0 架空の小地域", "sequence": 1,
        "created_at": "2026-01-01T00:00:00Z", "info": info
    });
    fs::write(
        dir.join("generation.json"),
        serde_json::to_vec_pretty(&generation)?,
    )?;
    // 北側分岐を挟む2区間の中点同士。住宅道路の車は時速25km、徒歩は4.5km。
    let a = Coord {
        lon: 139.0015,
        lat: 35.0115,
    };
    let b = Coord {
        lon: 139.003,
        lat: 35.007,
    };
    let car = local_routing::search(&graph, TravelMode::Car, a, b)?;
    let foot = local_routing::search(&graph, TravelMode::Foot, b, a)?;
    for (route, seconds) in [(&car, 75.726), (&foot, 420.700)] {
        assert!((route.distance_m - 525.875).abs() < 0.05, "{route:?}");
        assert!((route.duration_s - seconds).abs() < 0.05, "{route:?}");
        assert_eq!(route.geometry.len(), 3);
    }
    assert!(car.geometry.iter().eq(foot.geometry.iter().rev()));
    let reverse = local_routing::search(&graph, TravelMode::Car, b, a).unwrap_err();
    assert!(matches!(reverse.downcast_ref(), Some(SearchError::NoRoute)));
    let outside = Coord {
        lon: 139.003,
        lat: 35.02,
    };
    let absent = local_routing::search(&graph, TravelMode::Foot, outside, a).unwrap_err();
    assert!(matches!(absent.downcast_ref(), Some(SearchError::NoSnap)));
    Ok(json!({
        "generation_id": GENERATION, "nodes": info.node_count, "edges": info.edge_count,
        "graph_bytes": fs::metadata(graph)?.len(), "car": car, "foot": foot,
        "reverse_car": "NoRoute", "outside_foot": "NoSnap"
    }))
}

#[tokio::test]
async fn ipad_p0_small_region() -> Result<()> {
    let scratch = tempfile::tempdir()?;
    let base = std::env::var_os("GEOCODE_IPAD_P0_OUTPUT")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| scratch.path().to_owned());
    fs::create_dir_all(&base)?;
    let output = base.join("geodata");
    fs::create_dir(&output)?;
    let pbf = std::path::absolute(output.join("region.osm.pbf"))?;
    let mut fixture = support::Fixture::sample();
    let field: Value = serde_json::from_str(include_str!("fixtures/ipad/fixture.json"))?;
    let markers = field["markers"].as_array().unwrap();
    assert_eq!(markers.len(), fixture.nodes.len());
    for (node, marker) in fixture.nodes.iter_mut().zip(markers) {
        node.lon = marker["longitude"].as_f64().unwrap();
        node.lat = marker["latitude"].as_f64().unwrap();
    }
    fixture.ways[0].tags.insert("oneway".into(), "yes".into());
    fixture.write(&pbf);
    let map = precompute(scratch.path(), &pbf, &output).await?;
    let baseline: Value = serde_json::from_str(include_str!("fixtures/ipad/baseline.json"))?;
    assert_eq!(
        map["tiles"], baseline["tiles"],
        "P0 のXYZまたはPNGが変化しました"
    );
    let routes = routing(&pbf, &output)?;
    let report = json!({"pbf_sha256": sha256(&fs::read(pbf)?), "map": map, "routing": routes});
    fs::write(
        output.join("report.json"),
        serde_json::to_vec_pretty(&report)?,
    )?;
    println!("{report}");
    Ok(())
}
