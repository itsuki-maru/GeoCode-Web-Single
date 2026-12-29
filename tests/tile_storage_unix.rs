//! 切替中の DB と別プロセスの利用を、実際の SQLite と一時設定で検証する。
#![cfg(unix)]

#[path = "support/process_output.rs"]
mod process_output;
#[path = "tilegen_support/mod.rs"]
mod tile_fixture;

use geocode_web_single::{
    db::{pool::setup_database_pool_with_settings, usage},
    init::{SetupForm, read_env_json_readonly},
    local_tiles::catalog::{TileCatalog, rebind::storage},
    tile_manager::setup,
};
use process_output::CommandTestExt;
use serde_json::{Value, json};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

async fn fixture(root: &Path) -> (PathBuf, PathBuf) {
    let config = root.join("日本語 空白 %23# 設定").join("設定.json");
    setup::initialize(
        &config,
        SetupForm {
            app_title: "保存先試験".into(),
            admin_username: "storageadmin".into(),
            admin_password: "StorageFixture!40".into(),
            failed_account_lock: "5".into(),
            next_challenge_minutes: "10".into(),
            challenge_limit_time_failed_count: "5".into(),
            access_token_exp_minutes: "30".into(),
            refresh_token_exp_minutes: "1440".into(),
        },
    )
    .await
    .unwrap();
    let settings = read_env_json_readonly(&config).unwrap();
    let other = root.join("別の本体 #100%?.sqlite");
    fs::copy(&settings.sqlite_database_path, &other).unwrap();
    (config, other)
}

fn run(config: &Path, request: Value) -> Result<Value, String> {
    storage::run(config, serde_json::from_value(request).unwrap())
}

fn apply(config: &Path, database: &Path) -> Result<Value, String> {
    let current = run(config, json!({"action":"current"}))?;
    run(
        config,
        json!({"action":"apply", "selection":{"database":database}, "expected":current["expected"]}),
    )
}

#[tokio::test]
async fn storage_switch_respects_open_pools_in_another_process() {
    const CONFIG: &str = "GEOCODE_TEST_STORAGE_CHILD_SETTINGS";
    const OTHER: &str = "GEOCODE_TEST_STORAGE_CHILD_TARGET";
    if let (Some(config), Some(other)) = (std::env::var_os(CONFIG), std::env::var_os(OTHER)) {
        let error = apply(Path::new(&config), Path::new(&other)).unwrap_err();
        assert!(error.contains("使用中"), "{error}");
        println!("storage switch refused");
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let (config, other) = fixture(root.path()).await;
    let settings = read_env_json_readonly(&config).unwrap();
    let original = &settings.sqlite_database_path;
    let before = fs::read(&config).unwrap();
    let verify = || {
        let child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "storage_switch_respects_open_pools_in_another_process",
                "--nocapture",
            ])
            .env(CONFIG, &config)
            .env(OTHER, &other)
            .output_with_timeout(Duration::from_secs(20))
            .unwrap();
        let stdout = String::from_utf8_lossy(&child.stdout);
        assert!(
            child.status.success() && stdout.contains("storage switch refused"),
            "{stdout}\n{}",
            String::from_utf8_lossy(&child.stderr)
        );
        assert_eq!(fs::read(&config).unwrap(), before);
        assert!(!config.with_added_extension("bak").exists());
    };

    // まだロックファイルのない旧 DB に対する CLI 照会も保護し、ファイルを作らない。
    let reader = usage::protect(SqlitePoolOptions::new(), &other)
        .unwrap()
        .connect_with(SqliteConnectOptions::new().filename(&other).read_only(true))
        .await
        .unwrap();
    verify();
    reader.close().await;
    drop(reader);
    assert!(!other.with_added_extension("usage.lock").exists());

    // 本体（通常起動）と、別の本体から同じカタログだけを開いた場合。
    let app = setup_database_pool_with_settings(&settings).await.unwrap();
    verify();
    app.close().await;
    drop(app);
    assert_eq!(
        fs::metadata(original.with_added_extension("usage.lock"))
            .unwrap()
            .permissions()
            .mode()
            & 0o077,
        0
    );
    let memory = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    let catalog = TileCatalog::new(
        settings.tile_catalog_database_path.clone().into(),
        memory.clone(),
    );
    catalog.initialize().await.unwrap();
    verify();
    catalog.close().await;
    drop(catalog);
    memory.close().await;

    assert_eq!(apply(&config, &other).unwrap()["state"], "succeeded");
    let next = read_env_json_readonly(&config).unwrap();
    assert_eq!(next.sqlite_database_path, other);
    let reopened = setup_database_pool_with_settings(&next).await.unwrap();
    reopened.close().await;
    assert_eq!(
        fs::read(config.with_added_extension("bak")).unwrap(),
        before
    );
    for path in [config.clone(), config.with_added_extension("bak")] {
        assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o077, 0);
    }
}

#[tokio::test]
async fn reject_linked_or_replaced_database_after_storage_preview() {
    let root = tempfile::tempdir().unwrap();
    let (config, other) = fixture(root.path()).await;
    let before = fs::read(&config).unwrap();
    let original = fs::read(&other).unwrap();
    let link = root.path().join("link.sqlite");
    symlink(&other, &link).unwrap();
    assert!(apply(&config, &link).is_err());
    fs::remove_file(&link).unwrap();
    fs::hard_link(&other, &link).unwrap();
    assert!(apply(&config, &other).is_err());
    fs::remove_file(&link).unwrap();
    let selection = json!({"database":other});
    let preview = run(&config, json!({"action":"check", "selection":selection})).unwrap();
    assert_eq!(preview["state"], "checked");
    fs::rename(&other, &link).unwrap();
    fs::copy(&link, &other).unwrap();
    let error = run(
        &config,
        json!({"action":"apply", "selection":selection, "expected":preview["expected"]}),
    )
    .unwrap_err();
    assert!(error.contains("変更"), "{error}");
    assert_eq!(fs::read(&config).unwrap(), before);
    assert_eq!(fs::read(&other).unwrap(), original);
    assert_eq!(fs::read(&link).unwrap(), original);
}

#[tokio::test]
async fn resume_storage_journal_before_or_after_catalog_commit() {
    use geocode_web_single::tilegen::{
        dataset::Dataset,
        import::{self, ImportOptions, MissingNodes},
    };
    use rusqlite::Connection;
    use sha2::{Digest, Sha256};
    let root = tempfile::tempdir().unwrap();
    let (config, _) = fixture(root.path()).await;
    let settings = read_env_json_readonly(&config).unwrap();
    let input = root.path().join("test.osm.pbf");
    let store = root.path().join("完成.sqlite");
    tile_fixture::Fixture::sample().write(&input);
    import::run(&ImportOptions {
        input,
        store: store.clone(),
        work_dir: root.path().join("import"),
        missing_nodes: MissingNodes::Error,
    })
    .unwrap();
    let dataset = Dataset::open(&store).unwrap();
    let key = &dataset.info().dataset_id;
    let catalog = &settings.tile_catalog_database_path;
    Connection::open(catalog).unwrap().execute(
        "INSERT INTO local_tile_datasets VALUES ('one', '道路', 'managed', 'old/map.sqlite', ?, '{}', '2026', FALSE)",
        [key],
    ).unwrap();

    // 実際のカタログと完成 DB に対し、JSON の公開前に残る中断記録だけを合成する。
    let pending = config.with_added_extension("relocation-pending.json");
    let before = fs::read(&config).unwrap();
    let mut doc: Value = serde_json::from_slice(&before).unwrap();
    doc.as_object_mut()
        .unwrap()
        .remove("tile_database_replacement");
    let mut next = run(&config, json!({"action":"current"})).unwrap()["current"].clone();
    next["cache"] = json!(root.path().join("新しいキャッシュ"));
    doc["tile_cache_path"] = next["cache"].clone();
    let mut after = serde_json::to_vec_pretty(&doc).unwrap();
    after.push(b'\n');
    let hash = |bytes: &[u8]| format!("{:x}", Sha256::digest(bytes));
    let journal = json!({
        "storage_version": 1, "config_before": hash(&before), "config_after": hash(&after),
        "next": next, "edits": [{"id": "one", "key": key,
            "before": {"kind":"managed","path":"old/map.sqlite"},
            "after": {"kind":"external","path":store}}]
    });
    // 1 回目は COMMIT の直前、2 回目は COMMIT 済みで設定だけ未更新の状態。
    for _ in 0..2 {
        fs::write(&config, &before).unwrap();
        fs::write(&pending, serde_json::to_vec(&journal).unwrap()).unwrap();
        assert!(read_env_json_readonly(&config).is_err());
        assert_eq!(
            run(&config, json!({"action":"recover"})).unwrap()["state"],
            "succeeded"
        );
        assert!(!pending.exists());
        assert_eq!(fs::read(&config).unwrap(), after);
        let path: String = Connection::open(catalog).unwrap().query_row(
            "SELECT database_path FROM local_tile_datasets WHERE id='one' AND storage_kind='external'",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(Path::new(&path), store);
    }
}
