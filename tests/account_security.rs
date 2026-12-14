#[allow(dead_code)]
#[path = "support/uuid_fixtures.rs"]
mod common;

use axum::{
    Extension, Json,
    body::{Body, to_bytes},
    http::{
        Request, StatusCode,
        header::{self, SET_COOKIE},
    },
    response::{IntoResponse, Response},
};
use chrono::{NaiveDateTime, Utc};
use geocode_web_single::{
    auth::{create_token, verify_access_token, verify_refresh_token},
    handler::account::*,
    handler::totp::{token_totp_handler, totp_disable_handler, totp_setup_handler},
    model::{
        LoginPayload, SignupPayload, Token, TotpLoginPayload, TotpVerifyRequest,
        UpdateAccountPasswordPayload, UpdateAccountPrivacyPayload,
    },
};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use tower::ServiceExt;
use uuid::Uuid;

fn access_claims(id: Uuid, version: i64) -> Extension<Token> {
    let token = create_token(&id.to_string(), 30, "access_token", version).unwrap();
    Extension(verify_access_token(&token).unwrap())
}

fn refresh_claims(id: Uuid, version: i64) -> Extension<Token> {
    let token = create_token(&id.to_string(), 30, "refresh_token", version).unwrap();
    Extension(verify_refresh_token(&token).unwrap())
}

fn past() -> NaiveDateTime {
    chrono::DateTime::parse_from_rfc3339("2020-01-01T00:00:00Z")
        .unwrap()
        .naive_utc()
}
async fn login(pool: &SqlitePool, username: &str, password: &str) -> Response {
    match token_handler(
        Extension(pool.clone()),
        Json(LoginPayload {
            username: username.into(),
            password: password.into(),
        }),
    )
    .await
    {
        Ok(response) => response.into_response(),
        Err(error) => error.into_response(),
    }
}
async fn error(response: Response, status: StatusCode, message: &str) {
    assert_eq!(response.status(), status);
    assert!(
        response.headers().get(SET_COOKIE).is_none(),
        "a rejected request must not issue auth cookies"
    );
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(body["error"], message);
}
async fn state(pool: &SqlitePool, id: Uuid) -> (i64, bool, i64, NaiveDateTime) {
    sqlx::query_as(
        r#"
        SELECT
            failed_count,
            is_locked,
            auth_version,
            next_challenge_time
        FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(id.to_string())
    .fetch_one(pool)
    .await
    .unwrap()
}
async fn settings(pool: &SqlitePool, values: &[(&str, &str)]) {
    for (key, value) in values {
        sqlx::query(
            r#"
            INSERT INTO application_settings (
                id,
                setting_key,
                setting_value,
                create_at,
                updated_at
            ) VALUES ($3, $1, $2, $4, $4)
            ON CONFLICT (setting_key) DO UPDATE SET
                setting_value = EXCLUDED.setting_value
            "#,
        )
        .bind(key)
        .bind(value)
        .bind(Uuid::new_v4().to_string())
        .bind(past())
        .execute(pool)
        .await
        .unwrap();
    }
}
fn cookie(response: &Response, name: &str) -> String {
    response
        .headers()
        .get_all(SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find_map(|value| {
            value
                .strip_prefix(&format!("{name}="))
                .and_then(|rest| rest.split(';').next())
                .map(str::to_owned)
        })
        .unwrap()
}
async fn authenticated_status(pool: &SqlitePool, token: &str) -> StatusCode {
    let app = geocode_web_single::router::build_router(
        pool.clone(),
        geocode_web_single::build_tera_extension().unwrap(),
        None,
    );
    app.oneshot(
        Request::builder()
            .uri("/account/auth")
            .header("cookie", format!("access_token={token}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await
    .unwrap()
    .status()
}

async fn assert_limited(response: Response) {
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(!response.headers().contains_key(SET_COOKIE));
    let seconds: u32 = response.headers()[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=600).contains(&seconds));
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(body["code"], "auth_rate_limited");
}

async fn challenge(pool: &SqlitePool, name: &str) -> Uuid {
    let response = login(pool, name, "password123").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert!(!response.headers().contains_key(SET_COOKIE));
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    Uuid::parse_str(body["challenge_id"].as_str().unwrap()).unwrap()
}

async fn submit_totp(pool: &SqlitePool, id: Uuid, code: &str) -> Response {
    token_totp_handler(
        Extension(pool.clone()),
        Json(TotpLoginPayload {
            challenge_id: id.to_string(),
            totp_token: code.into(),
        }),
    )
    .await
    .into_response()
}

fn totp_code(secret: &str) -> String {
    totp_rs::TOTP::new(
        totp_rs::Algorithm::SHA1,
        6,
        1,
        30,
        secret.as_bytes().to_vec(),
        None,
        String::new(),
    )
    .unwrap()
    .generate_current()
    .unwrap()
}

async fn disable_totp(pool: &SqlitePool, user: Uuid, version: i64, token: &str) -> Response {
    totp_disable_handler(
        access_claims(user, version),
        Extension(pool.clone()),
        Json(TotpVerifyRequest {
            token: token.into(),
        }),
    )
    .await
    .into_response()
}

// 試行結果の記録に失敗した場合はTOTP無効化と認証世代更新も取り消す。
#[tokio::test]
async fn disable_rolls_back_when_recording_the_result_fails() {
    let pool = common::test_pool().await;
    let id = common::create_test_user(&pool, "rollback-totp").await;
    let secret = "TEST-ONLY-ROLLBACK-TOTP";
    sqlx::query("UPDATE user_model SET totp_secret=$1, totp_last_used_step=42 WHERE id=$2")
        .bind(secret)
        .bind(id.to_string())
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        disable_totp(&pool, id, 0, "invalid").await.status(),
        StatusCode::UNAUTHORIZED
    );
    sqlx::query(
        "CREATE TRIGGER fail_result BEFORE UPDATE OF pending_count ON passkey_rate_limit
         WHEN NEW.pending_count < OLD.pending_count
         BEGIN SELECT RAISE(ABORT, '試行結果の記録を拒否'); END",
    )
    .execute(&pool)
    .await
    .unwrap();
    let failed = disable_totp(&pool, id, 0, &totp_code(secret)).await;
    assert_eq!(failed.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert!(!failed.headers().contains_key(SET_COOKIE));
    let actual: (String, Option<i64>, i64, i64, i64) = sqlx::query_as(
        "SELECT totp_secret, totp_last_used_step, auth_version, attempt_count, pending_count
         FROM user_model CROSS JOIN passkey_rate_limit WHERE id=$1 AND scope='reauth'",
    )
    .bind(id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(actual, (secret.to_owned(), Some(42), 0, 1, 0));
}

// 確認待ちの間に認証世代が進んだ場合、古いセッションの要求を5回目の失敗に含めない。
#[tokio::test]
async fn disable_does_not_charge_an_auth_version_race_as_a_fifth_failure() {
    let (pool, db_path) = common::sqlite::file_test_pool().await;
    let id = common::create_test_user(&pool, "race-totp").await;
    let secret = "TEST-ONLY-CONCURRENT-TOTP";
    sqlx::query("UPDATE user_model SET totp_secret=$1 WHERE id=$2")
        .bind(secret)
        .bind(id.to_string())
        .execute(&pool)
        .await
        .unwrap();
    for _ in 0..4 {
        assert_eq!(
            disable_totp(&pool, id, 0, "invalid").await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let mut other = pool.begin().await.unwrap();
    sqlx::query("UPDATE user_model SET auth_version=1 WHERE id=$1")
        .bind(id.to_string())
        .execute(&mut *other)
        .await
        .unwrap();
    let db = pool.clone();
    let stale = tokio::spawn(async move { disable_totp(&db, id, 0, &totp_code(secret)).await });
    // 書き込み中の接続と、確認を開始した別接続が同時に存在するまで待つ。
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        while pool.size() as usize <= 1 + pool.num_idle() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(!stale.is_finished());
    other.commit().await.unwrap();
    let rejected = stale.await.unwrap();
    assert_eq!(rejected.status(), StatusCode::UNAUTHORIZED);
    assert!(!rejected.headers().contains_key(SET_COOKIE));
    let counts: (i64, i64) = sqlx::query_as(
        "SELECT attempt_count,pending_count FROM passkey_rate_limit WHERE scope='reauth'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(counts, (4, 0));
    let code = totp_code(secret);
    let (a, b) = tokio::join!(
        disable_totp(&pool, id, 1, &code),
        disable_totp(&pool, id, 1, &code)
    );
    assert_eq!([a, b].iter().filter(|r| r.status().is_success()).count(), 1);
    assert_eq!(state(&pool, id).await.2, 2);
    common::sqlite::close_file_test_pool(pool, db_path).await;
}

// TOTPログインの試行上限は再発行後にも引き継ぎ、時間経過で解除する。
#[tokio::test]
async fn totp_login_limit_survives_reissue_and_expires_without_locking_accounts() {
    let pool = common::test_pool().await;
    let first = common::create_test_user(&pool, "totp-first").await;
    let other = common::create_test_user(&pool, "totp-other").await;
    let secret = "TEST-ONLY-LOGIN-TOTP-SECRET";
    sqlx::query("UPDATE user_model SET totp_secret=$1, password=$2 WHERE id IN ($3,$4)")
        .bind(secret)
        .bind(bcrypt::hash("password123", 4).unwrap())
        .bind(first.to_string())
        .bind(other.to_string())
        .execute(&pool)
        .await
        .unwrap();
    let before = state(&pool, first).await;
    let a = challenge(&pool, "totp-first").await;
    for _ in 0..3 {
        assert_eq!(
            submit_totp(&pool, a, "invalid").await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let b = challenge(&pool, "totp-first").await;
    assert_ne!(a, b);
    // 無効な古いチャレンジは試行に含めない。新しいチャレンジには残り2回を引き継ぐ。
    for id in [a, b] {
        assert_eq!(
            submit_totp(&pool, id, "invalid").await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
    assert_limited(submit_totp(&pool, b, "invalid").await).await;
    assert_limited(submit_totp(&pool, b, &totp_code(secret)).await).await;
    assert_limited(login(&pool, "totp-first", "password123").await).await;
    assert_eq!(state(&pool, first).await, before);
    // 別アカウントのログイン、同じ利用者のログイン後の本人確認には影響しない。
    let c = challenge(&pool, "totp-other").await;
    assert_eq!(
        submit_totp(&pool, c, &totp_code(secret)).await.status(),
        StatusCode::OK
    );
    let reauth = account_password_update_handler(
        access_claims(first, 0),
        Extension(pool.clone()),
        Json(UpdateAccountPasswordPayload {
            current_password: "wrong".into(),
            new_password: "new-password123".into(),
        }),
    )
    .await
    .into_response();
    assert_eq!(reauth.status(), StatusCode::UNAUTHORIZED);
    // 正しいパスワードを確認するまでは制限状態を公開しない。
    assert_eq!(
        login(&pool, "totp-first", "wrong").await.status(),
        StatusCode::UNAUTHORIZED
    );
    sqlx::query(
        "UPDATE passkey_rate_limit SET window_started_at=unixepoch()-600
         WHERE scope='totp-login'",
    )
    .execute(&pool)
    .await
    .unwrap();
    let fresh = challenge(&pool, "totp-first").await;
    assert_eq!(
        submit_totp(&pool, fresh, &totp_code(secret)).await.status(),
        StatusCode::OK
    );
}

// 複数の本人確認方法で試行枠を共有し、成功分だけ枠を戻す。
#[tokio::test]
async fn authenticated_changes_share_failures_and_release_successful_attempts() {
    let pool = common::test_pool().await;
    let id = common::create_test_user(&pool, "reauth-limit").await;
    let app = geocode_web_single::router::build_router(
        pool.clone(),
        geocode_web_single::build_tera_extension().unwrap(),
        None,
    );
    let post = |version: i64, url: &str, body: Value| {
        let jwt = create_token(&id.to_string(), 30, "access_token", version).unwrap();
        app.clone().oneshot(
            Request::post(url)
                .header(header::COOKIE, format!("access_token={jwt}"))
                .header(header::ORIGIN, "http://localhost:3000")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
    };
    let update =
        |current: &str| json!({"current_password":current, "new_password":"new-password123"});
    let invalid = json!({"token":"invalid"});
    for _ in 0..2 {
        // QRコード再発行、別の本人確認操作のいずれでも失敗回数はリセットしない。
        assert_eq!(
            post(0, "/account/totp/setup", json!({}))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            post(0, "/account/totp/verify", invalid.clone())
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            post(0, "/account/password-update", update("wrong"))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let secret: String = sqlx::query_scalar("SELECT totp_temp_secret FROM user_model WHERE id=$1")
        .bind(id.to_string())
        .fetch_one(&pool)
        .await
        .unwrap();
    // 5回目の正しい確認は成功する。過去4回の失敗は残る。
    let enable = post(
        0,
        "/account/totp/verify",
        json!({"token":totp_code(&secret)}),
    )
    .await
    .unwrap();
    assert_eq!(enable.status(), StatusCode::OK);
    let failure = post(1, "/account/totp/disable", invalid).await.unwrap();
    assert!(
        failure.headers()[header::ACCESS_CONTROL_EXPOSE_HEADERS]
            .to_str()
            .unwrap()
            .contains("retry-after")
    );
    assert_limited(failure).await;
    assert_limited(
        post(1, "/account/password-update", update("password123"))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(state(&pool, id).await.2, 1);
    let code = totp_code(&secret);
    common::sqlite::age_totp_step(&pool, &id.to_string()).await;
    let login_step = challenge(&pool, "reauth-limit").await;
    assert_eq!(
        submit_totp(&pool, login_step, &code).await.status(),
        StatusCode::OK
    );
    sqlx::query(
        "UPDATE passkey_rate_limit SET window_started_at=unixepoch()-600 WHERE scope='reauth'",
    )
    .execute(&pool)
    .await
    .unwrap();
    let change = post(1, "/account/password-update", update("password123"))
        .await
        .unwrap();
    assert_eq!(change.status(), StatusCode::OK);
    // パスワード変更でもログインに使ったコードを再利用できない。
    let replay = post(2, "/account/totp/disable", json!({"token":code}))
        .await
        .unwrap();
    assert_eq!(replay.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn lockout_and_retry_windows_preserve_state_and_revoke_old_sessions() {
    let pool = common::test_pool().await;
    {
        let name = "lockout-user";
        settings(
            &pool,
            &[
                ("login_attempts_limit", "4"),
                ("challenge_limit_start", "2"),
                ("next_challenge_minutes", "30"),
            ],
        )
        .await;
        let id = common::create_test_user(&pool, name).await;
        sqlx::query(
            r#"
            UPDATE user_model
            SET
                next_challenge_time = $1
            WHERE id = $2
            "#,
        )
        .bind(past())
        .bind(id.to_string())
        .execute(&pool)
        .await
        .unwrap();
        let token = create_token(&id.to_string(), 30, "access_token", 0).unwrap();
        error(
            login(&pool, name, "wrong").await,
            StatusCode::UNAUTHORIZED,
            "unauthorized error: Unauthorized",
        )
        .await;
        assert_eq!(state(&pool, id).await, (1, false, 0, past()));
        let reference = Utc::now().naive_utc();
        error(
            login(&pool, name, "wrong").await,
            StatusCode::UNAUTHORIZED,
            "unauthorized error: UnauthorizedPleaseWait",
        )
        .await;
        let after = state(&pool, id).await;
        assert_eq!((after.0, after.1, after.2), (2, false, 0));
        // 本番は実際の時計を使うため、時刻の完全一致や秒の境界ではなく、広い許容範囲で確認する。
        assert!(after.3 > reference + chrono::Duration::minutes(20));
        assert!(after.3 < reference + chrono::Duration::minutes(40));
        error(
            login(&pool, name, "password123").await,
            StatusCode::UNAUTHORIZED,
            "unauthorized error: PleaseWait",
        )
        .await;
        assert_eq!(
            state(&pool, id).await,
            after,
            "waiting must not change the lockout state"
        );
        sqlx::query(
            r#"
            UPDATE user_model
            SET
                failed_count = 3,
                next_challenge_time = $1
            WHERE id = $2
            "#,
        )
        .bind(past())
        .bind(id.to_string())
        .execute(&pool)
        .await
        .unwrap();
        error(
            login(&pool, name, "password123").await,
            StatusCode::UNAUTHORIZED,
            "unauthorized error: Locked",
        )
        .await;
        assert_eq!(state(&pool, id).await, (0, true, 1, past()));
        assert_eq!(
            authenticated_status(&pool, &token).await,
            StatusCode::UNAUTHORIZED
        );
        error(
            login(&pool, name, "password123").await,
            StatusCode::UNAUTHORIZED,
            "unauthorized error: LockedAccount",
        )
        .await;
        assert_eq!(state(&pool, id).await, (0, true, 1, past()));
        pool.close().await;
    }
}

#[tokio::test]
async fn successful_login_resets_failures_and_issues_versioned_cookie_pairs() {
    let pool = common::test_pool().await;
    let id = common::create_test_user(&pool, "login-success").await;
    sqlx::query(
        r#"
        UPDATE user_model
        SET
            failed_count = 2,
            auth_version = 7,
            next_challenge_time = $1
        WHERE id = $2
        "#,
    )
    .bind(past())
    .bind(id.to_string())
    .execute(&pool)
    .await
    .unwrap();
    let response = login(&pool, "login-success", "password123").await;
    assert_eq!(response.status(), StatusCode::OK);
    let access = verify_access_token(&cookie(&response, "access_token")).unwrap();
    let refresh = verify_refresh_token(&cookie(&response, "refresh_token")).unwrap();
    assert_eq!((access.sub, access.auth_version), (id.to_string(), 7));
    assert_eq!((refresh.sub, refresh.auth_version), (id.to_string(), 7));
    assert_eq!(state(&pool, id).await, (0, false, 7, past()));
    for value in response.headers().get_all(SET_COOKIE) {
        let value = value.to_str().unwrap();
        assert!(value.contains("HttpOnly") && value.contains("SameSite=Strict"));
    }
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(body["success"], true);
    assert_eq!(body["totp_required"], false);
    assert_eq!(body["id"], id.to_string());
    error(
        login(&pool, "missing-user", "password123").await,
        StatusCode::UNAUTHORIZED,
        "unauthorized error: Unauthorized",
    )
    .await;
}

// パスワード禁止中はロック判定前に拒否し、発行済みのTOTPチャレンジも認めない。
#[tokio::test]
async fn password_ban_applies_before_lockout_and_before_totp_completion() {
    let pool = common::test_pool().await;
    let id = common::create_test_user(&pool, "passkeys-only").await;
    let secret = "TEST-ONLY-TOTP-SECRET-123";
    let challenge = Uuid::new_v4();
    sqlx::query(
        r#"
        UPDATE user_model
        SET password_login_allowed = false, auth_version = 1,
            failed_count = 14, next_challenge_time = $2, totp_secret = $3,
            totp_challenge_id = $4, totp_challenge_expires_at = $5
        WHERE id = $1
        "#,
    )
    .bind(id.to_string())
    .bind(past())
    .bind(secret)
    .bind(challenge.to_string())
    .bind(Utc::now().naive_utc() + chrono::Duration::minutes(3))
    .execute(&pool)
    .await
    .unwrap();
    for password in ["password123", "incorrect"] {
        error(
            login(&pool, "passkeys-only", password).await,
            StatusCode::UNAUTHORIZED,
            "unauthorized error: Unauthorized",
        )
        .await;
    }
    assert_eq!(state(&pool, id).await, (14, false, 1, past()));
    let result = token_totp_handler(
        Extension(pool.clone()),
        Json(TotpLoginPayload {
            challenge_id: challenge.to_string(),
            totp_token: totp_code(secret),
        }),
    )
    .await
    .err()
    .unwrap()
    .into_response();
    assert_eq!(result.status(), StatusCode::UNAUTHORIZED);
    assert!(result.headers().get(SET_COOKIE).is_none());
    assert_eq!(
        account_password_update_handler(
            access_claims(id, 1),
            Extension(pool.clone()),
            Json(UpdateAccountPasswordPayload {
                current_password: "password123".into(),
                new_password: "another-password".into(),
            }),
        )
        .await
        .err()
        .unwrap()
        .into_response()
        .status(),
        StatusCode::UNAUTHORIZED,
    );
    // パスキー経由で取得した現世代のセッションは引き続き更新できる。
    assert!(
        refresh_token_handler(refresh_claims(id, 1), Extension(pool.clone()))
            .await
            .is_ok()
    );
    assert!(
        refresh_token_handler(refresh_claims(id, 0), Extension(pool.clone()))
            .await
            .is_err()
    );
    assert_eq!(state(&pool, id).await, (14, false, 1, past()));
}

// 失効したセッションではTOTPの設定開始もパスワード変更もできない。
#[tokio::test]
async fn expired_session_cannot_start_totp_setup_or_change_password() {
    let pool = common::test_pool().await;
    let id = common::create_test_user(&pool, "expired-session").await;
    let stale = access_claims(id, 0);
    let _ = disable_token(Extension(id.to_string()), Extension(pool.clone()))
        .await
        .unwrap()
        .into_response();
    assert!(
        totp_setup_handler(stale.clone(), Extension(pool.clone()))
            .await
            .is_err()
    );
    assert!(
        account_password_update_handler(
            stale,
            Extension(pool.clone()),
            Json(UpdateAccountPasswordPayload {
                current_password: "password123".into(),
                new_password: "another-password".into(),
            }),
        )
        .await
        .is_err()
    );
    let login = login(&pool, "expired-session", "password123").await;
    assert_eq!(login.status(), StatusCode::OK);
    assert_eq!(
        verify_access_token(&cookie(&login, "access_token"))
            .unwrap()
            .auth_version,
        1
    );
}

#[tokio::test]
async fn invalid_or_unavailable_login_settings_use_defaults() {
    let pool = common::test_pool().await;
    let id = common::create_test_user(&pool, "default-settings").await;
    settings(
        &pool,
        &[
            ("login_attempts_limit", "invalid"),
            ("challenge_limit_start", "invalid"),
            ("next_challenge_minutes", "invalid"),
            ("unrelated", "ignored"),
        ],
    )
    .await;
    sqlx::query(
        r#"
        UPDATE user_model
        SET
            failed_count = 4,
            next_challenge_time = $1
        WHERE id = $2
        "#,
    )
    .bind(past())
    .bind(id.to_string())
    .execute(&pool)
    .await
    .unwrap();
    let reference = Utc::now().naive_utc();
    error(
        login(&pool, "default-settings", "wrong").await,
        StatusCode::UNAUTHORIZED,
        "unauthorized error: UnauthorizedPleaseWait",
    )
    .await;
    let after = state(&pool, id).await;
    assert_eq!((after.0, after.1, after.2), (5, false, 0));
    assert!(after.3 > reference + chrono::Duration::minutes(2));
    assert!(after.3 < reference + chrono::Duration::minutes(8));
    sqlx::query(
        r#"
        DROP TABLE application_settings
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        r#"
        UPDATE user_model
        SET
            failed_count = 0,
            next_challenge_time = $1
        WHERE id = $2
        "#,
    )
    .bind(past())
    .bind(id.to_string())
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        login(&pool, "default-settings", "password123")
            .await
            .status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn malformed_password_hash_does_not_modify_credentials_or_issue_cookies() {
    let pool = common::test_pool().await;
    let id = common::create_test_user(&pool, "broken-hash").await;
    sqlx::query(
        r#"
        UPDATE user_model
        SET
            password = 'invalid-hash'
        WHERE id = $1
        "#,
    )
    .bind(id.to_string())
    .execute(&pool)
    .await
    .unwrap();
    let before = state(&pool, id).await;
    error(
        login(&pool, "broken-hash", "password123").await,
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal server error",
    )
    .await;
    let response = account_password_update_handler(
        access_claims(id, 0),
        Extension(pool.clone()),
        Json(UpdateAccountPasswordPayload {
            current_password: "password123".into(),
            new_password: "new-password123".into(),
        }),
    )
    .await
    .err()
    .unwrap()
    .into_response();
    error(
        response,
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal server error",
    )
    .await;
    assert_eq!(state(&pool, id).await, before);
    let charged: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM passkey_rate_limit WHERE scope='reauth'
          AND (attempt_count <> 0 OR pending_count <> 0))",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!charged, "内部エラーで試行回数を消費しない");
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            r#"
            SELECT
                password
            FROM user_model
            WHERE id = $1
            "#,
        )
        .bind(id.to_string())
        .fetch_one(&pool)
        .await
        .unwrap(),
        "invalid-hash"
    );
}

#[tokio::test]
async fn password_change_rejects_invalid_requests_and_revokes_previous_sessions() {
    let pool = common::test_pool().await;
    let id = common::create_test_user(&pool, "change-password").await;
    let old_token = create_token(&id.to_string(), 30, "access_token", 0).unwrap();
    let original = sqlx::query_scalar::<_, String>(
        r#"
        SELECT
            password
        FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    for (user, current, new, status) in [
        (id, "password123", "short", StatusCode::BAD_REQUEST),
        (id, "wrong", "new-password123", StatusCode::UNAUTHORIZED),
        (
            Uuid::nil(),
            "password123",
            "new-password123",
            StatusCode::UNAUTHORIZED,
        ),
    ] {
        let response = account_password_update_handler(
            access_claims(user, 0),
            Extension(pool.clone()),
            Json(UpdateAccountPasswordPayload {
                current_password: current.into(),
                new_password: new.into(),
            }),
        )
        .await
        .err()
        .unwrap()
        .into_response();
        assert_eq!(response.status(), status);
        assert!(response.headers().get(SET_COOKIE).is_none());
        assert_eq!(
            sqlx::query_scalar::<_, String>(
                r#"
                SELECT
                    password
                FROM user_model
                WHERE id = $1
                "#,
            )
            .bind(id.to_string())
            .fetch_one(&pool)
            .await
            .unwrap(),
            original
        );
        assert_eq!(state(&pool, id).await.2, 0);
    }
    let response = account_password_update_handler(
        access_claims(id, 0),
        Extension(pool.clone()),
        Json(UpdateAccountPasswordPayload {
            current_password: "password123".into(),
            new_password: "new-password123".into(),
        }),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let cookies: Vec<_> = response
        .headers()
        .get_all(SET_COOKIE)
        .iter()
        .map(|v| v.to_str().unwrap())
        .collect();
    assert_eq!(cookies.len(), 2);
    assert!(cookies.iter().all(|v| v.contains("Max-Age=0")));
    let new_hash = sqlx::query_scalar::<_, String>(
        r#"
        SELECT
            password
        FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_ne!(new_hash, original);
    assert!(bcrypt::verify("new-password123", &new_hash).unwrap());
    assert!(!bcrypt::verify("password123", &new_hash).unwrap());
    assert_eq!(state(&pool, id).await.2, 1);
    assert_eq!(
        authenticated_status(&pool, &old_token).await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        authenticated_status(
            &pool,
            &create_token(&id.to_string(), 30, "access_token", 1).unwrap()
        )
        .await,
        StatusCode::OK
    );
    sqlx::query(
        r#"
        UPDATE user_model
        SET
            is_locked = true
        WHERE id = $1
        "#,
    )
    .bind(id.to_string())
    .execute(&pool)
    .await
    .unwrap();
    error(
        account_password_update_handler(
            access_claims(id, 1),
            Extension(pool.clone()),
            Json(UpdateAccountPasswordPayload {
                current_password: "new-password123".into(),
                new_password: "another-password123".into(),
            }),
        )
        .await
        .err()
        .unwrap()
        .into_response(),
        StatusCode::UNAUTHORIZED,
        "unauthorized error: Invalid credentials",
    )
    .await;
}

#[tokio::test]
async fn missing_accounts_and_closed_database_return_errors_without_credentials() {
    let pool = common::test_pool().await;
    common::init_test_env();
    let id = Uuid::nil();
    error(
        refresh_token_handler(refresh_claims(id, 0), Extension(pool.clone()))
            .await
            .err()
            .unwrap()
            .into_response(),
        StatusCode::UNAUTHORIZED,
        "unauthorized error: Unauthorized",
    )
    .await;
    error(
        disable_token(Extension(id.to_string()), Extension(pool.clone()))
            .await
            .err()
            .unwrap()
            .into_response(),
        StatusCode::UNAUTHORIZED,
        "unauthorized error: Unauthorized",
    )
    .await;
    error(
        account_privacy_update_handler(
            Extension(id.to_string()),
            Extension(pool.clone()),
            Json(UpdateAccountPrivacyPayload { is_private: false }),
        )
        .await
        .err()
        .unwrap()
        .into_response(),
        StatusCode::BAD_REQUEST,
        "bad request",
    )
    .await;
    pool.close().await;
    let responses = vec![
        signup_handler(
            Extension(pool.clone()),
            Json(SignupPayload {
                username: "closed-db".into(),
                password: "password123".into(),
            }),
        )
        .await
        .err()
        .unwrap()
        .into_response(),
        login(&pool, "closed-db", "password123").await,
        auth_check_handler(Extension(id.to_string()), Extension(pool.clone()))
            .await
            .err()
            .unwrap()
            .into_response(),
        get_account_info_handler(Extension(id.to_string()), Extension(pool.clone()))
            .await
            .err()
            .unwrap()
            .into_response(),
        refresh_token_handler(refresh_claims(id, 0), Extension(pool.clone()))
            .await
            .err()
            .unwrap()
            .into_response(),
        disable_token(Extension(id.to_string()), Extension(pool.clone()))
            .await
            .err()
            .unwrap()
            .into_response(),
        account_password_update_handler(
            access_claims(id, 0),
            Extension(pool.clone()),
            Json(UpdateAccountPasswordPayload {
                current_password: "password123".into(),
                new_password: "new-password123".into(),
            }),
        )
        .await
        .err()
        .unwrap()
        .into_response(),
        account_privacy_update_handler(
            Extension(id.to_string()),
            Extension(pool.clone()),
            Json(UpdateAccountPrivacyPayload { is_private: false }),
        )
        .await
        .err()
        .unwrap()
        .into_response(),
    ];
    for response in responses {
        error(
            response,
            StatusCode::INTERNAL_SERVER_ERROR,
            "database error",
        )
        .await;
    }
}
