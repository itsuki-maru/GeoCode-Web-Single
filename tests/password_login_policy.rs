#[allow(dead_code)]
mod common;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
    response::Response,
};
use geocode_web_single::auth::create_token;
use serde_json::{Value, json};
use sqlx::SqlitePool;
use totp_rs::{Algorithm, TOTP};
use tower::ServiceExt;
use uuid::Uuid;

const ADMIN_SECRET: &str = "TEST-ONLY-ADMIN-TOTP-SECRET";
const ORIGIN: &str = "http://localhost:3000";

fn disabled_router(pool: &SqlitePool) -> Router {
    // テスト共通設定ではパスキーを無効にしている。
    common::init_test_env();
    geocode_web_single::router::build_router(
        pool.clone(),
        geocode_web_single::build_tera_extension().unwrap(),
        None,
    )
}

async fn configure_admin_totp(pool: &SqlitePool, admin: &str) -> TOTP {
    sqlx::query("UPDATE user_model SET totp_secret = $2, password = $3 WHERE id = $1")
        .bind(admin)
        .bind(ADMIN_SECRET)
        .bind(bcrypt::hash("admin-password", 4).unwrap())
        .execute(pool)
        .await
        .unwrap();
    TOTP::new(
        Algorithm::SHA1,
        6,
        1,
        30,
        ADMIN_SECRET.as_bytes().to_vec(),
        None,
        String::new(),
    )
    .unwrap()
}

fn session(user: &String) -> String {
    let token = create_token(user, 30, "access_token", 0).unwrap();
    format!("access_token={token}")
}

async fn get_status(app: &Router, cookie: &str, path: &str) -> StatusCode {
    app.clone()
        .oneshot(
            Request::builder()
                .uri(path)
                .header(header::COOKIE, cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap()
        .status()
}

async fn change_policy(
    app: &Router,
    cookie: &str,
    target: &str,
    allowed: bool,
    expected_revision: i64,
    reauth: Value,
) -> Response {
    app.clone()
        .oneshot(
            Request::put(format!("/admin/users/{target}/password-login"))
                .header(header::COOKIE, cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "allowed": allowed, "expected_revision": expected_revision, "reauth": reauth })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn policy(pool: &SqlitePool, user: &str) -> (bool, i64, i64, Option<String>) {
    sqlx::query_as(
        "SELECT password_login_allowed, password_login_revision, auth_version, totp_challenge_id
         FROM user_model WHERE id = $1",
    )
    .bind(user)
    .fetch_one(pool)
    .await
    .unwrap()
}

// パスキー停止時にも管理者の本人確認後に限り、対象のパスワードログインを再許可できる。
#[tokio::test]
async fn disabled_passkeys_allow_only_individual_admin_recovery_after_reauth() {
    let pool = common::test_pool().await;
    let app = disabled_router(&pool);
    common::assert_passkey_settings(&app, None).await;
    let admin = common::create_test_admin(&pool, "policy-admin").await;
    let member = common::create_test_user(&pool, "policy-member").await;
    let target = common::create_test_user(&pool, "policy-target").await;
    let challenge = Uuid::new_v4().to_string();
    let otp = configure_admin_totp(&pool, &admin).await;
    sqlx::query(
        "UPDATE user_model SET password_login_allowed = false,
             totp_challenge_id = $2, totp_challenge_expires_at = datetime('now','+3 minutes')
         WHERE id = $1",
    )
    .bind(&target)
    .bind(&challenge)
    .execute(&pool)
    .await
    .unwrap();
    // 停止前の利用実績が残っていても、停止中は新たな禁止を許さない。
    sqlx::query(
        "INSERT INTO account_passkey (id, user_id, rp_id, credential_id, passkey, label, last_used_at)
         VALUES ($1, $2, 'localhost', $3, '{}', 'test-device', CURRENT_TIMESTAMP)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&target)
    .bind(vec![1_u8, 2, 3])
    .execute(&pool)
    .await
    .unwrap();

    let admin_cookie = session(&admin);
    let target_cookie = session(&target);
    let reauth = || json!({"current_password": "admin-password", "totp_token": otp.generate_current().unwrap()});
    assert_eq!(
        get_status(&app, &admin_cookie, "/account/passkeys").await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get_status(&app, &target_cookie, "/account/auth").await,
        StatusCode::OK
    );

    // 他人の復旧は管理者のみ。管理者自身は本人向けのパスキー確認を迂回できない。
    let member_password = json!({"current_password": "password123"});
    assert_eq!(
        change_policy(&app, &session(&member), &target, true, 0, member_password)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        change_policy(&app, &admin_cookie, &admin, true, 0, reauth())
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    // 対象者のパスワードを使った場合や管理者の TOTP が欠ける場合は拒否する。
    for invalid in [
        json!({"current_password": "password123", "totp_token": otp.generate_current().unwrap()}),
        json!({"current_password": "admin-password"}),
        json!({"current_password": "admin-password", "totp_token": "invalid"}),
    ] {
        assert_eq!(
            change_policy(&app, &admin_cookie, &target, true, 0, invalid)
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    // 管理者自身がパスワード禁止なら、有効なパスワードと TOTP も使えない。
    sqlx::query("UPDATE user_model SET password_login_allowed = false WHERE id = $1")
        .bind(&admin)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        change_policy(&app, &admin_cookie, &target, true, 0, reauth())
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    sqlx::query("UPDATE user_model SET password_login_allowed = true WHERE id = $1")
        .bind(&admin)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(policy(&pool, &target).await, (false, 0, 0, Some(challenge)));

    // 復旧は対象者の古いセッション・確認コードだけを失効させる。
    let response = change_policy(&app, &admin_cookie, &target, true, 0, reauth()).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert!(!response.headers().contains_key(header::SET_COOKIE));
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    let result = serde_json::from_slice::<Value>(&body).unwrap();
    assert_eq!(result["password_login_allowed"], true);
    assert_eq!(result["password_login_revision"], 1);
    assert_eq!(policy(&pool, &target).await, (true, 1, 1, None));
    assert_eq!(
        get_status(&app, &target_cookie, "/account/auth").await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        get_status(&app, &admin_cookie, "/account/auth").await,
        StatusCode::OK
    );
    // 使用履歴は操作者にだけ記録する。以降は次の試行時間枠として検証する。
    let target_step: Option<i64> =
        sqlx::query_scalar("SELECT totp_last_used_step FROM user_model WHERE id=$1")
            .bind(&target)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(target_step, None);
    common::age_totp_step(&pool, &admin).await;
    sqlx::query(
        "UPDATE passkey_rate_limit SET window_started_at=unixepoch()-600
         WHERE scope='reauth'",
    )
    .execute(&pool)
    .await
    .unwrap();

    // 同じ要求でも更新前の版なら競合とし、最新の版なら世代を増やさない。
    let used = reauth();
    assert_eq!(
        change_policy(&app, &admin_cookie, &target, true, 0, used.clone())
            .await
            .status(),
        StatusCode::CONFLICT
    );
    // 設定変更が競合しても、成功した本人確認は巻き戻さない。
    assert_eq!(
        change_policy(&app, &admin_cookie, &target, true, 1, used)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    common::age_totp_step(&pool, &admin).await;
    assert_eq!(
        change_policy(&app, &admin_cookie, &target, true, 1, reauth())
            .await
            .status(),
        StatusCode::OK
    );

    // 機能停止中は正しい管理者の認証情報があっても新しく禁止できない。
    common::age_totp_step(&pool, &admin).await;
    let disable = change_policy(&app, &admin_cookie, &target, false, 1, reauth()).await;
    assert_eq!(disable.status(), StatusCode::CONFLICT);
    assert_eq!(policy(&pool, &target).await, (true, 1, 1, None));
    assert_eq!(policy(&pool, &admin).await, (true, 0, 0, None));
}

fn revoke_request(cookie: &str, target: &str, revision: &str, reauth: Value) -> Request<Body> {
    Request::post(format!("/admin/users/{target}/passkeys/revoke-all"))
        .header(header::COOKIE, cookie)
        .header(header::ORIGIN, ORIGIN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"expected_revision":revision,"reauth":reauth}).to_string(),
        ))
        .unwrap()
}

async fn insert_key(pool: &SqlitePool, user: &str, rp: &str) {
    sqlx::query(
        "INSERT INTO account_passkey(id,user_id,rp_id,credential_id,passkey,label)
         VALUES ($1,$2,$3,$4,'{}','unused device')",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(user)
    .bind(rp)
    .bind(Uuid::new_v4().as_bytes().to_vec())
    .execute(pool)
    .await
    .unwrap();
}

// パスワード再許可と全鍵失効は別の本人確認を必要とし、対象のパスワードやTOTP履歴を維持する。
#[tokio::test]
async fn disabled_passkeys_require_explicit_recovery_then_fresh_admin_reauth() {
    let pool = common::test_pool().await;
    use StatusCode as S;
    let app = disabled_router(&pool);
    let admin = common::create_test_admin(&pool, "recovery-admin").await;
    let target = common::create_test_user(&pool, "recovery-target").await;
    let otp = configure_admin_totp(&pool, &admin).await;
    let reauth = || json!({"current_password":"admin-password", "totp_token":otp.generate_current().unwrap()});
    let cookie = session(&admin);
    insert_key(&pool, &target, "localhost").await;
    insert_key(&pool, &target, "old.example.org").await;
    insert_key(&pool, &admin, "localhost").await;
    let hash: String = sqlx::query_scalar(
        "UPDATE user_model SET password_login_allowed=false, is_locked=true, failed_count=2,
           totp_secret='TEST-ONLY-RECOVERY-SECRET', totp_last_used_step=100
         WHERE id=$1 RETURNING password",
    )
    .bind(&target)
    .fetch_one(&pool)
    .await
    .unwrap();
    let before = common::passkey_revision(&app, &cookie, &target, 2).await;
    let revoke = |revision: &str, proof: Value| revoke_request(&cookie, &target, revision, proof);

    // 許可リストにないOriginとOrigin欠落を拒否する。権限と再認証も必須。
    for origin in [None, Some("https://other.example")] {
        let mut req = revoke(&before, reauth());
        req.headers_mut().remove(header::ORIGIN);
        if let Some(origin) = origin {
            req.headers_mut()
                .insert(header::ORIGIN, origin.parse().unwrap());
        }
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            S::FORBIDDEN
        );
    }
    let send = |req| app.clone().oneshot(req);
    let self_revoke = revoke_request(&cookie, &admin, &before, reauth());
    assert_eq!(send(self_revoke).await.unwrap().status(), S::FORBIDDEN);
    let no_otp = json!({"current_password":"admin-password"});
    assert_eq!(
        send(revoke(&before, no_otp)).await.unwrap().status(),
        S::UNAUTHORIZED
    );
    assert_eq!(
        send(revoke(&before, reauth())).await.unwrap().status(),
        S::CONFLICT
    );
    assert_eq!(policy(&pool, &target).await, (false, 0, 0, None));
    assert_eq!(
        common::passkey_revision(&app, &cookie, &target, 2).await,
        before
    );

    // 再許可後にも同じ管理者コードを使わず、新しい確認を行う。
    common::age_totp_step(&pool, &admin).await;
    let used = reauth();
    let allowed = change_policy(&app, &cookie, &target, true, 0, used.clone()).await;
    assert_eq!(allowed.status(), S::OK);
    let revision = common::passkey_revision(&app, &cookie, &target, 2).await;
    assert_ne!(revision, before);
    assert_eq!(
        send(revoke(&revision, used)).await.unwrap().status(),
        S::UNAUTHORIZED
    );
    common::age_totp_step(&pool, &admin).await;
    let response = send(revoke(&revision, reauth())).await.unwrap();
    assert_eq!(response.status(), S::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert!(!response.headers().contains_key(header::SET_COOKIE));
    let result: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(result["revoked_count"], 2);
    assert_eq!(policy(&pool, &target).await, (true, 1, 2, None));
    let kept: bool = sqlx::query_scalar(
        "SELECT password=$2 AND is_locked AND failed_count=2 AND
                totp_secret='TEST-ONLY-RECOVERY-SECRET' AND totp_last_used_step=100
         FROM user_model WHERE id=$1",
    )
    .bind(&target)
    .bind(hash)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(kept);
    let empty = common::passkey_revision(&app, &cookie, &target, 0).await;
    common::passkey_revision(&app, &cookie, &admin, 1).await;
    common::age_totp_step(&pool, &admin).await;
    assert_eq!(
        send(revoke(&empty, reauth())).await.unwrap().status(),
        S::CONFLICT
    );
    assert_eq!(policy(&pool, &target).await, (true, 1, 2, None));
}

// 全鍵失効は全件成功か全件失敗とし、複数接続で同時に操作しても監査記録は1件とする。
#[tokio::test]
async fn revocation_is_atomic_and_audits_only_the_single_committed_change() {
    let (pool, db_path) = common::file_test_pool().await;
    use StatusCode as S;
    use std::sync::{Arc, Mutex};
    use tracing::instrument::WithSubscriber;

    #[derive(Clone, Default)]
    struct Log(Arc<Mutex<Vec<u8>>>);
    impl std::io::Write for Log {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(data);
            Ok(data.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let log = Log::default();
    let writer = log.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();
    let app = disabled_router(&pool);
    let admin = common::create_test_admin(&pool, "atomic-admin").await;
    let user = common::create_test_user(&pool, "atomic-member").await;
    let target = common::create_test_user(&pool, "atomic-target").await;
    let cookie = session(&admin);
    insert_key(&pool, &target, "localhost").await;
    // 同数の入れ替えは件数・認証世代が一致していても検出する。
    let old_revision = common::passkey_revision(&app, &cookie, &target, 1).await;
    sqlx::query("UPDATE account_passkey SET id=$1 WHERE user_id=$2")
        .bind(Uuid::new_v4().to_string())
        .bind(&target)
        .execute(&pool)
        .await
        .unwrap();
    let revision = common::passkey_revision(&app, &cookie, &target, 1).await;
    assert_ne!(old_revision, revision);
    let password = json!({"current_password":"password123"});
    let req = || revoke_request(&cookie, &target, &revision, password.clone());
    let send = |req| app.clone().oneshot(req);
    let unauthorized = revoke_request(&session(&user), &target, &revision, password.clone());
    assert_eq!(send(unauthorized).await.unwrap().status(), S::FORBIDDEN);
    let missing = revoke_request(
        &cookie,
        &Uuid::new_v4().to_string(),
        &revision,
        password.clone(),
    );
    assert_eq!(send(missing).await.unwrap().status(), S::NOT_FOUND);
    let stale = revoke_request(&cookie, &target, &old_revision, password.clone());
    assert_eq!(send(stale).await.unwrap().status(), S::CONFLICT);

    async {
        // 鍵の削除と同じトランザクションの認証世代更新をDBで失敗させる。
        sqlx::query(
            "CREATE TRIGGER test_version BEFORE UPDATE OF auth_version ON user_model
             WHEN NEW.auth_version <> 0 BEGIN SELECT RAISE(ABORT, '認証世代の更新を拒否'); END",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(
            send(req()).await.unwrap().status(),
            S::INTERNAL_SERVER_ERROR
        );
        assert_eq!(
            common::passkey_revision(&app, &cookie, &target, 1).await,
            revision
        );
        assert_eq!(policy(&pool, &target).await, (true, 0, 0, None));
        sqlx::query("DROP TRIGGER test_version")
            .execute(&pool)
            .await
            .unwrap();

        // 同じ一覧を見た二重操作でも成功は1件のみ。
        let (a, b) = tokio::join!(send(req()), send(req()));
        let mut statuses = [a.unwrap().status(), b.unwrap().status()];
        statuses.sort();
        assert_eq!(statuses, [S::OK, S::CONFLICT]);
    }
    .with_subscriber(subscriber)
    .await;
    assert_eq!(policy(&pool, &target).await, (true, 0, 1, None));
    assert_eq!(
        get_status(&app, &session(&user), "/account/auth").await,
        S::OK
    );
    assert_eq!(
        get_status(&app, &session(&target), "/account/auth").await,
        S::UNAUTHORIZED
    );
    let text = String::from_utf8(log.0.lock().unwrap().clone()).unwrap();
    let mut events = text
        .lines()
        .filter(|l| l.contains("All passkeys revoked by administrator"));
    let event = events.next().expect("全鍵失効の監査記録がありません");
    assert!(events.next().is_none());
    assert!(event.contains(&format!("actor={admin}")));
    assert!(event.contains(&format!("target={target}")));
    assert!(event.contains("revoked_count=1") && event.contains("occurred_at="));
    assert!(!text.contains("password123") && !text.contains(&cookie));
    common::close_file_test_pool(pool, db_path).await;
}
