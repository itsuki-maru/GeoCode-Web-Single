use bcrypt::{DEFAULT_COST, hash};
use geocode_web_single::db::{create_user_with_master_layer, run_migrations};
use sqlx::{SqlitePool, sqlite::SqlitePoolOptions};
use std::{path::PathBuf, sync::Once};

static TEST_ENV: Once = Once::new();
const TEST_FILES_DIR: &str = "target/handler-tests";
// 従来のリクエスト上限（105 MiB）を超える主ファイルもテストする。
pub const TEST_UPLOAD_MIB: usize = 110;

// フォームのテストで差し替える SQL 識別子は、マーカーと図形の固定接頭辞だけに限定する。
#[allow(dead_code)]
pub fn form_sql(kind: &str, template: &'static str) -> sqlx::AssertSqlSafe<String> {
    assert!(matches!(kind, "marker" | "shape"));
    sqlx::AssertSqlSafe(template.replace("{kind}", kind))
}

pub fn init_test_env() {
    TEST_ENV.call_once(|| unsafe {
        std::env::set_var("APP_TITLE", "GeoCode Test");
        std::env::set_var("CREATEDATABASE_PATH", ":memory:");
        std::env::set_var("DATABASE_URL", "sqlite::memory:");
        std::env::set_var("SECRET_KEY", "test-secret-key-at-least-32-characters");
        std::fs::create_dir_all(TEST_FILES_DIR).expect("test files directory should be created");
        std::env::set_var("IMAGE_FILES_PATH", TEST_FILES_DIR);
        std::env::set_var("UPLOAD_FILE_PATH", TEST_FILES_DIR);
        std::env::set_var("MAX_UPLOAD_FILE_SIZE_MB", TEST_UPLOAD_MIB.to_string());
        std::env::set_var("FAILED_ACCOUNT_LOCK", "5");
        std::env::set_var("NEXT_CHALLENGE_MINUTES", "5");
        std::env::set_var("CHALLENGE_LIMIT_TIME_FAILEDCOUNT", "3");
        std::env::set_var("ADMIN_USERNAME", "admin");
        std::env::set_var("ADMIN_PASSWORD", "password123");
        std::env::set_var("ACCESS_TOKEN_EXP_MINUTUES", "30");
        std::env::set_var("REFRESH_TOKEN_EXP_MINUTUES", "1440");
        std::env::set_var("CACHE_CONTROL", "no-cache");
        std::env::set_var("SECURE_COOKIE", "false");
        std::env::set_var("PASSKEY_ENABLED", "false");
        std::env::set_var("SERVICE_NAME", "GeoCode Test");
        std::env::set_var("RUST_LOG", "off");
        std::env::set_var("ALLOW_USER_CREATE_ACCOUNT", "true");
        std::env::set_var("ALLOW_USER_UPDATE_PASSWORD", "true");
        std::env::set_var("ALLOW_ORIGINS", "http://localhost:3000");
        std::env::set_var(
            "AI_ENCRYPTION_KEY",
            "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
        );
        std::env::set_var("AI_ALLOWED_ORIGINS", "");
    });
}

pub fn test_files_dir() -> PathBuf {
    init_test_env();
    PathBuf::from(TEST_FILES_DIR)
}

pub async fn test_pool() -> SqlitePool {
    init_test_env();

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .expect("test sqlite pool should connect");

    run_migrations(&pool)
        .await
        .expect("pool.rs migrations should run");

    pool
}

pub async fn file_test_pool() -> (SqlitePool, PathBuf) {
    init_test_env();
    let path = PathBuf::from("target").join(format!("answers-{}.sqlite", uuid::Uuid::new_v4()));
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true)
        .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
        .busy_timeout(std::time::Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(options)
        .await
        .unwrap();
    run_migrations(&pool).await.unwrap();
    (pool, path)
}

pub async fn shutdown_file_test_pool(pool: SqlitePool) {
    // SQLx 0.8.6 では終了処理中に返却された接続がプールに残ることがある。
    loop {
        pool.close().await;
        if pool.size() == 0 {
            break;
        }
    }
}

pub async fn close_file_test_pool(pool: SqlitePool, path: PathBuf) {
    shutdown_file_test_pool(pool).await;
    // Windows でファイルが一時的に使用中の場合は削除を再試行する。
    for _ in 0..100 {
        match std::fs::remove_file(&path) {
            Ok(()) => return,
            Err(error)
                if error.kind() == std::io::ErrorKind::PermissionDenied
                    || error.raw_os_error() == Some(32) =>
            {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            },
            Err(error) => panic!(
                "temporary database cleanup failed for {}: {error}",
                path.display()
            ),
        }
    }
    panic!("temporary database remained locked: {}", path.display());
}

pub async fn create_test_user(pool: &SqlitePool, username: &str) -> String {
    init_test_env();
    let hashed_password =
        hash("password123", DEFAULT_COST).expect("test password should hash successfully");

    create_user_with_master_layer(pool, username, &hashed_password, false)
        .await
        .expect("test user should be created")
        .id
}

pub async fn create_test_admin(pool: &SqlitePool, username: &str) -> String {
    let user_id = create_test_user(pool, username).await;
    sqlx::query(
        r#"
        UPDATE user_model
        SET is_superuser = true
        WHERE id = $1
        "#,
    )
    .bind(&user_id)
    .execute(pool)
    .await
    .expect("test admin should be promoted");
    user_id
}

// 各画面でパスキーの利用可否を判定する初期設定を、ルーター経由で確認する。
#[allow(dead_code)]
pub async fn assert_passkey_settings(app: &axum::Router, origin: Option<&str>) {
    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    let response = app
        .clone()
        .oneshot(Request::get("/app-init").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let init: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(init["passkey_enabled"], origin.is_some());
    assert_eq!(init.get("passkey_origin"), Some(&serde_json::json!(origin)));
}

// 一括失効で送る版はDBの内部値を合成せず、管理画面と同じ一覧から取得する。
#[allow(dead_code)]
pub async fn passkey_revision(
    app: &axum::Router,
    cookie: &str,
    target: &str,
    count: usize,
) -> String {
    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode, header},
    };
    use tower::ServiceExt;
    let response = app
        .clone()
        .oneshot(
            Request::get("/admin/users")
                .header(header::COOKIE, cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let users: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 131072).await.unwrap()).unwrap();
    let user = &users[target];
    assert_eq!(user["passkey_count"], count);
    let revision = user["passkey_revision"].as_str().unwrap();
    assert!(!revision.is_empty());
    revision.to_owned()
}

// 別の操作が新しい時間帯に行われた状態を、実時間の待機なしで作る。
// 前回のステップが実際に記録されていることも検証する。
#[allow(dead_code)]
pub async fn age_totp_step(pool: &SqlitePool, user: &str) {
    let result = sqlx::query(
        "UPDATE user_model SET totp_last_used_step = totp_last_used_step - 2
         WHERE id = $1 AND totp_last_used_step IS NOT NULL",
    )
    .bind(user)
    .execute(pool)
    .await
    .unwrap();
    assert_eq!(result.rows_affected(), 1);
}

pub async fn master_layer_id(pool: &SqlitePool, user_id: &str) -> String {
    sqlx::query_scalar::<_, String>(
        r#"
        SELECT id
        FROM layer_model
        WHERE user_id = $1 AND is_master = true
        "#,
    )
    .bind(user_id)
    .fetch_one(pool)
    .await
    .expect("master layer should exist")
}
