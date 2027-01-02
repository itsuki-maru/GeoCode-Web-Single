//! 同じループバック待受でもデスクトップと -s の認証 Cookie を区別する。
#[allow(dead_code)]
mod common;

use axum::{
    Router,
    body::Body,
    http::{HeaderMap, Request, StatusCode, header},
    response::Response,
};
use geocode_web_single::{
    build_tera_extension,
    config::{CONFIG, runtime},
    db::{create_user_with_master_layer, run_migrations},
    init::read_env_json_readonly,
    passkey, router,
};
use serde_json::json;
use sqlx::sqlite::SqlitePoolOptions;
use std::{env, fs, process::Command};
use tower::ServiceExt;
use uuid::Uuid;

const ADDR: &str = "127.0.0.1:3000";
const ORIGIN: &str = "http://localhost:3000";
const SECRET: &str = "cookie-test-key-only-for-ephemeral-test-databases";
const LOGIN: &str = r#"{"username":"tester","password":"password123"}"#;

#[test]
fn desktop_auth_cookies() {
    // 初期化済みの CONFIG・実効設定・パスキー設定を他のケースと共有しない。
    const MODE: &str = "GEOCODE_TEST_COOKIE_MODE";
    const SETTING: &str = "GEOCODE_TEST_COOKIE_SETTING";
    let Ok(mode) = env::var(MODE) else {
        common::init_test_env();
        for mode in ["server", "router", "desktop"] {
            for secure in [true, false] {
                // 設定 JSON を読むときは、環境変数が逆の値でも影響しない。
                let inherited = if mode == "router" { secure } else { !secure };
                let status = Command::new(env::current_exe().unwrap())
                    .args(["--exact", "desktop_auth_cookies", "--test-threads=1"])
                    .env(MODE, mode)
                    .env(SETTING, secure.to_string())
                    .env("SECURE_COOKIE", inherited.to_string())
                    .env("SECRET_KEY", SECRET)
                    .env("PASSKEY_ENABLED", "true")
                    .env("PASSKEY_RP_ID", "localhost")
                    .env("PASSKEY_ORIGIN", ORIGIN)
                    .env_remove("PASSKEY_TRUSTED_PROXY")
                    .status()
                    .unwrap();
                assert!(status.success(), "{mode}, secure_cookie={secure}");
            }
        }
        return;
    };
    let secure = env::var(SETTING).unwrap();
    let inherited = env::var("SECURE_COOKIE").unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("geocode-web-single.env.json");
    let settings = json!({
        "app_title": "Cookie test", "secret_key": SECRET,
        "admin_username": "admin", "admin_passwotd": "test-password",
        "access_token_exp_minutes": "30", "refresh_token_exp_minutes": "1440",
        "failed_account_lock": "5", "next_challenge_minutes": "5",
        "challenge_limit_time_failed_count": "3", "secure_cookie": secure,
    });
    fs::write(&path, settings.to_string()).unwrap();
    let setup = read_env_json_readonly(&path).unwrap();
    if mode != "router" {
        assert!(passkey::check_config(&setup).unwrap());
        if mode == "desktop" {
            runtime::initialize_desktop(&setup, ADDR, "http://localhost:3000/index").unwrap();
        } else {
            runtime::initialize(&setup, ADDR).unwrap();
        }
    }
    let configured = secure == "true";
    let desktop_exception = mode == "desktop"
        && cfg!(all(
            target_os = "linux",
            target_arch = "x86_64",
            target_env = "gnu"
        ));
    assert_eq!(CONFIG.secure_cookie, configured);
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(check_session(configured && !desktop_exception));
    assert!(fs::read_to_string(path).unwrap() == settings.to_string());
    assert_eq!(env::var("SECURE_COOKIE").unwrap(), inherited);
}

async fn post(app: &Router, path: &str, cookie: &str, body: &str) -> Response {
    let content_type = if path.starts_with("/live/") {
        "application/x-www-form-urlencoded"
    } else {
        "application/json"
    };
    let request = Request::post(path)
        .header(header::ORIGIN, ORIGIN)
        .header(header::HOST, "localhost:3000")
        .header(header::USER_AGENT, "WebKitGTK")
        .header("x-forwarded-for", "127.0.0.1")
        .header("x-forwarded-proto", "http")
        .header(header::COOKIE, cookie)
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body.to_owned()))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(
        response
            .headers()
            .contains_key(header::STRICT_TRANSPORT_SECURITY),
        CONFIG.secure_cookie
    );
    response
}

// 失敗しても Cookie の値をログに残さない。
fn cookie(headers: &HeaderMap, name: &str, secure: bool, attrs: &[&str]) -> String {
    let prefix = format!("{name}=");
    let raw = headers
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|v| v.to_str().unwrap())
        .find(|v| v.starts_with(&prefix))
        .unwrap_or_else(|| panic!("missing {name}"));
    let (pair, rest) = raw.split_once(';').unwrap();
    let attributes = rest.to_ascii_lowercase();
    let actual: Vec<_> = attributes.split(';').map(str::trim).collect();
    assert_eq!(actual.contains(&"secure"), secure, "{name}");
    assert!(actual.contains(&"httponly"));
    for attr in attrs {
        assert!(actual.contains(attr), "{name}: missing {attr}");
    }
    assert!(!actual.iter().any(|attr| attr.starts_with("domain=")));
    assert_eq!(pair == prefix, actual.contains(&"max-age=0"));
    pair.into()
}

fn session(response: &Response, secure: bool, clear: bool) -> (String, String) {
    assert_eq!(response.status(), StatusCode::OK);
    let headers = response.headers();
    assert_eq!(headers.get_all(header::SET_COOKIE).iter().count(), 2);
    let access_age = if clear { "max-age=0" } else { "max-age=1800" };
    let refresh_age = if clear { "max-age=0" } else { "max-age=86400" };
    (
        cookie(
            headers,
            "access_token",
            secure,
            &["samesite=strict", "path=/", access_age],
        ),
        cookie(
            headers,
            "refresh_token",
            secure,
            &["samesite=strict", "path=/account/refresh", refresh_age],
        ),
    )
}

// 実際にビルドした PC・モバイルの認証画面用 CSS を全モードで同じように配信する。
async fn check_auth_css(app: &Router) {
    let assets =
        std::path::Path::new(option_env!("GEOCODE_FRONTEND_DIST").unwrap_or("dist")).join("assets");
    let names: Vec<_> = fs::read_dir(&assets)
        .unwrap()
        .filter_map(|entry| entry.unwrap().file_name().into_string().ok())
        .collect();
    for prefix in [
        "LoginView-",
        "SignupView-",
        "LoginViewMobile-",
        "SignupViewMobile-",
    ] {
        let mut files = names
            .iter()
            .filter(|name| name.starts_with(prefix) && name.ends_with(".css"));
        let name = files
            .next()
            .unwrap_or_else(|| panic!("{prefix}*.css がありません"));
        assert!(files.next().is_none(), "{prefix}*.css が複数あります");

        // 配信時の書き換えで旧資材の外部依存が隠れないよう、入力も検査する。
        let css = fs::read_to_string(assets.join(name)).unwrap();
        assert!(!css.trim().is_empty(), "{name} が空です");
        let normalized = css.to_ascii_lowercase().replace(char::is_whitespace, "");
        let external = normalized
            .split("@import")
            .skip(1)
            .chain(normalized.split("url(").skip(1))
            .any(|value| {
                let url = value.trim_start_matches(['\'', '"']);
                url.starts_with("//") || url.starts_with("http://") || url.starts_with("https://")
            });
        assert!(!external, "{name} に外部参照があります");

        let url = format!("/assets/{name}");
        let response = app
            .clone()
            .oneshot(Request::get(url.as_str()).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{url}");
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "text/css",
            "{url}"
        );
        let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap();
        assert_eq!(bytes.as_ref(), css.as_bytes(), "{url}");
    }
}

async fn check_session(secure: bool) {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    run_migrations(&pool).await.unwrap();
    let hash = bcrypt::hash("password123", 4).unwrap();
    let user = create_user_with_master_layer(&pool, "tester", &hash, false)
        .await
        .unwrap();
    let app = router::build_router(pool.clone(), build_tera_extension().unwrap(), None);
    check_auth_css(&app).await;
    let failed = post(
        &app,
        "/account/token",
        "",
        r#"{"username":"tester","password":"incorrect"}"#,
    )
    .await;
    assert_eq!(failed.status(), StatusCode::UNAUTHORIZED);
    assert!(!failed.headers().contains_key(header::SET_COOKIE));
    let login = post(&app, "/account/token", "", LOGIN).await;
    let (_, refresh) = session(&login, secure, false);
    let renewed = post(&app, "/account/refresh", &refresh, "").await;
    let (access, refresh) = session(&renewed, secure, false);
    let logout = post(&app, "/account/token/disable", &access, "").await;
    session(&logout, secure, true);
    let revoked = post(&app, "/account/refresh", &refresh, "").await;
    assert_eq!(revoked.status(), StatusCode::UNAUTHORIZED);
    assert!(!revoked.headers().contains_key(header::SET_COOKIE));

    sqlx::query("UPDATE user_model SET totp_secret = 'JBSWY3DPEHPK3PXP' WHERE id = $1")
        .bind(&user.id)
        .execute(&pool)
        .await
        .unwrap();
    let pending = post(&app, "/account/token", "", LOGIN).await;
    assert_eq!(pending.status(), StatusCode::OK);
    assert!(!pending.headers().contains_key(header::SET_COOKIE));

    // 一時的なパスキー検証用 Cookie と公開地図の閲覧用 Cookie は設定どおり。
    let start = post(
        &app,
        "/account/passkeys/login/start",
        "",
        r#"{"username":"tester"}"#,
    )
    .await;
    assert_eq!(start.status(), StatusCode::OK);
    cookie(
        start.headers(),
        "passkey_flow",
        CONFIG.secure_cookie,
        &["samesite=strict", "path=/account/passkeys", "max-age=180"],
    );
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO live_map (id, public_id, name, created_by, password_hash, expires_at)
         VALUES ($1, $2, 'test', $3, $4, datetime('now', '+1 hour'))",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(id.to_string())
    .bind(&user.id)
    .bind(hash)
    .execute(&pool)
    .await
    .unwrap();
    let viewer = post(
        &app,
        &format!("/live/{id}/authenticate"),
        "",
        "password=password123",
    )
    .await;
    assert_eq!(viewer.status(), StatusCode::SEE_OTHER);
    cookie(
        viewer.headers(),
        "live_map_access",
        CONFIG.secure_cookie,
        &["samesite=lax", "path=/"],
    );
    pool.close().await;
}
