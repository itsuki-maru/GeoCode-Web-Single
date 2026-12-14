#[allow(dead_code)]
mod common;
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use geocode_web_single::auth::create_token;
use ring::{
    digest::{SHA256, digest},
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair, KeyPair},
};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use tower::ServiceExt;
use uuid::Uuid;

const ORIGIN: &str = "http://localhost:3000";
const LOGIN: &str = "/account/passkeys/login/start";
const FINISH: &str = "/account/passkeys/login/finish";
const REAUTH: &str = "/account/passkeys/reauth/start";
const POLICY: &str = "/account/password-login";
const PASSWORD_UPDATE: &str = "/account/passkeys/password-update";

// このテスト内でのみ使う ES256 認証器。鍵生成・署名は本物で、サーバーの検証は差し替えない。
struct Device {
    key: EcdsaKeyPair,
    id: [u8; 32],
    user: Uuid,
}
impl Device {
    fn new(user: &str) -> Self {
        Self::for_handle(Uuid::parse_str(user).unwrap())
    }
    fn for_handle(user: Uuid) -> Self {
        let rng = SystemRandom::new();
        let algorithm = &ECDSA_P256_SHA256_ASN1_SIGNING;
        let doc = EcdsaKeyPair::generate_pkcs8(algorithm, &rng).unwrap();
        Self {
            key: EcdsaKeyPair::from_pkcs8(algorithm, doc.as_ref(), &rng).unwrap(),
            id: rand::random(),
            user,
        }
    }
    fn reply(&self, start: &Value, registering: bool, verified: bool) -> Value {
        let client = json!({
            "type": if registering { "webauthn.create" } else { "webauthn.get" },
            "challenge": start["options"]["challenge"],
            "origin": ORIGIN,
            "crossOrigin": false,
        })
        .to_string();
        let mut auth = digest(&SHA256, b"localhost").as_ref().to_vec();
        auth.push(0x01 | if verified { 4 } else { 0 } | if registering { 0x40 } else { 0 });
        auth.extend([0; 4]);
        let response = if registering {
            auth.extend([0; 16]);
            auth.extend((self.id.len() as u16).to_be_bytes());
            auth.extend(self.id);
            // COSE EC2 (P-256, ES256) と none 形式の attestationObject。
            let point = self.key.public_key().as_ref();
            auth.extend([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32]);
            auth.extend(&point[1..33]);
            auth.extend([0x22, 0x58, 32]);
            auth.extend(&point[33..]);
            let mut cbor = b"\xa3\x63fmtdnone\x67attStmt\xa0\x68authData\x58".to_vec();
            cbor.push(auth.len().try_into().unwrap());
            cbor.extend(auth);
            json!({"attestationObject":B64.encode(cbor),"clientDataJSON":B64.encode(client)})
        } else {
            let mut signed = auth.clone();
            signed.extend(digest(&SHA256, client.as_bytes()).as_ref());
            let sig = self.key.sign(&SystemRandom::new(), &signed).unwrap();
            json!({
                "authenticatorData": B64.encode(auth), "clientDataJSON": B64.encode(client),
                "signature": B64.encode(sig.as_ref()), "userHandle": B64.encode(self.user.as_bytes())
            })
        };
        let id = B64.encode(self.id);
        json!({
            "flow_id":start["flow_id"],
            "credential":{
                "id":id, "rawId":id, "type":"public-key",
                "response":response, "clientExtensionResults":{}
            }
        })
    }
}

fn token(user: &String, version: i64) -> String {
    let jwt = create_token(user, 30, "access_token", version).unwrap();
    format!("access_token={jwt}")
}

fn request(path: &str, cookies: &str, input: &Value) -> Request<Body> {
    let req = if path.ends_with("/password-login") {
        Request::put(path)
    } else {
        Request::post(path)
    };
    req.header(header::ORIGIN, ORIGIN)
        .header(header::COOKIE, cookies)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(input.to_string()))
        .unwrap()
}

async fn send(
    app: &Router,
    path: &str,
    cookies: &str,
    input: &Value,
    status: StatusCode,
) -> (Value, String) {
    let res = app
        .clone()
        .oneshot(request(path, cookies, input))
        .await
        .unwrap();
    assert_eq!(res.status(), status, "{path}");
    assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
    let cookies = res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|v| {
            let cookie = v.to_str().unwrap();
            if cookie.starts_with("passkey_") {
                assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"));
            }
            cookie.split(';').next().unwrap()
        })
        .collect::<Vec<_>>()
        .join("; ");
    if !status.is_success() {
        assert!(!cookies.contains("access_token="));
    }
    let body = to_bytes(res.into_body(), 131072).await.unwrap();
    (serde_json::from_slice(&body).unwrap_or_default(), cookies)
}

fn passkey_router(pool: &SqlitePool) -> Router {
    common::init_test_env();
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| unsafe {
        std::env::set_var("PASSKEY_ENABLED", "true");
        std::env::set_var("PASSKEY_RP_ID", "localhost");
        std::env::set_var("PASSKEY_ORIGIN", ORIGIN);
        std::env::set_var("PASSKEY_TRUSTED_PROXY", "");
    });
    geocode_web_single::router::build_router(
        pool.clone(),
        geocode_web_single::build_tera_extension().unwrap(),
        None,
    )
}

async fn register_device(app: &Router, device: &Device, session: &str) -> String {
    let (start, binding) = send(
        app,
        "/account/passkeys/register/start",
        session,
        &json!({"label":"device","reauth":{"current_password":"password123"}}),
        StatusCode::OK,
    )
    .await;
    let (_, session) = send(
        app,
        "/account/passkeys/register/finish",
        &format!("{session}; {binding}"),
        &device.reply(&start, true, true),
        StatusCode::CREATED,
    )
    .await;
    session
}

// 旧版の文字列IDを維持したまま、登録後にDBを開き直しても同じ鍵でログインできる。
#[tokio::test]
async fn legacy_text_user_can_sign_in_after_reopening_database() {
    let (pool, db_path) = common::file_test_pool().await;
    let app = passkey_router(&pool);
    let user = "旧利用者-001".to_owned();
    sqlx::query(
        "INSERT INTO user_model (id,username,password,create_at,is_superuser,failed_count,
            next_challenge_time,is_locked,is_private,is_basic_authed_at,totp_secret,totp_temp_secret)
         VALUES ($1,'legacy-user',$2,CURRENT_TIMESTAMP,false,0,datetime('now','-1 day'),
            false,true,CURRENT_TIMESTAMP,'','')",
    )
    .bind(&user)
    .bind(bcrypt::hash("password123", 4).unwrap())
    .execute(&pool)
    .await
    .unwrap();
    let session = token(&user, 0);
    let (start, binding) = send(
        &app,
        "/account/passkeys/register/start",
        &session,
        &json!({"label":"登録用端末","reauth":{"current_password":"password123"}}),
        StatusCode::OK,
    )
    .await;
    let handle = B64
        .decode(start["options"]["user"]["id"].as_str().unwrap())
        .unwrap();
    let device = Device::for_handle(Uuid::from_slice(&handle).unwrap());
    send(
        &app,
        "/account/passkeys/register/finish",
        &format!("{session}; {binding}"),
        &device.reply(&start, true, true),
        StatusCode::CREATED,
    )
    .await;
    drop(app);
    let options = pool
        .connect_options()
        .as_ref()
        .clone()
        .create_if_missing(false);
    common::shutdown_file_test_pool(pool).await;
    let pool = SqlitePool::connect_with(options).await.unwrap();
    let app = passkey_router(&pool);
    let (start, binding) = send(
        &app,
        LOGIN,
        "",
        &json!({"username":"legacy-user"}),
        StatusCode::OK,
    )
    .await;
    let (result, _) = send(
        &app,
        FINISH,
        &binding,
        &device.reply(&start, false, true),
        StatusCode::OK,
    )
    .await;
    assert_eq!(result["id"], user);
    common::close_file_test_pool(pool, db_path).await;
}

// 管理者の再認証を対象と版に結び付け、対象利用者のセッションとチャレンジだけを失効させる。
#[tokio::test]
async fn revoke_all_binds_admin_proof_and_cancels_only_target_sessions_and_challenges() {
    let pool = common::test_pool().await;
    use StatusCode as S;
    let app = passkey_router(&pool);
    let second = passkey_router(&pool);
    let admin = common::create_test_admin(&pool, "pk-revoke-admin").await;
    let target = common::create_test_user(&pool, "pk-revoke-target").await;
    let operator = Device::new(&admin);
    let device = Device::new(&target);
    let cookie = register_device(&app, &operator, &token(&admin, 0)).await;
    let target_cookie = register_device(&app, &device, &token(&target, 0)).await;
    let path = format!("/admin/users/{target}/passkeys/revoke-all");
    let revision = common::passkey_revision(&app, &cookie, &target, 1).await;
    let action = |user: &str, rev: &str| {
        json!({"action":"revoke_all_passkeys",
        "target_user_id":user, "expected_revision":rev})
    };
    let revoke = |start: &Value, rev: &str| {
        json!({"expected_revision":rev,
        "reauth":operator.reply(start, false, true)})
    };
    let initial = action(&target, &revision);
    send(
        &app,
        REAUTH,
        &target_cookie,
        &action(&admin, &revision),
        S::FORBIDDEN,
    )
    .await;
    send(
        &app,
        REAUTH,
        &cookie,
        &action(&admin, &revision),
        S::FORBIDDEN,
    )
    .await;

    // 別用途の署名、別対象用の署名、確認した版の変更を受け付けない。
    let unrelated = Uuid::new_v4().to_string();
    for (request, expected) in [
        (
            json!({"action":"register","label":"unrelated"}),
            revision.as_str(),
        ),
        (action(&unrelated, &revision), revision.as_str()),
        (initial.clone(), "different"),
    ] {
        let (start, binding) = send(&app, REAUTH, &cookie, &request, S::OK).await;
        send(
            &app,
            &path,
            &format!("{cookie}; {binding}"),
            &revoke(&start, expected),
            S::UNAUTHORIZED,
        )
        .await;
    }

    // 管理者の確認中に本人の追加登録が先に完了すれば、古い版では失効できない。
    let (stale, binding) = send(&app, REAUTH, &cookie, &initial, S::OK).await;
    let target_cookie = register_device(&second, &Device::new(&target), &target_cookie).await;
    send(
        &app,
        &path,
        &format!("{cookie}; {binding}"),
        &revoke(&stale, &revision),
        S::CONFLICT,
    )
    .await;
    let revision = common::passkey_revision(&app, &cookie, &target, 2).await;

    // 逆順なら、失効より前に開始したログイン、再認証と登録を完了できない。
    let (login, login_binding) = send(
        &app,
        LOGIN,
        "",
        &json!({"username":"pk-revoke-target"}),
        S::OK,
    )
    .await;
    let registration = json!({"label":"pending","reauth":{"current_password":"password123"}});
    let (pending, pending_binding) = send(
        &app,
        "/account/passkeys/register/start",
        &target_cookie,
        &registration,
        S::OK,
    )
    .await;
    let password_update = json!({"action":"password_update"});
    send(&app, REAUTH, &target_cookie, &password_update, S::OK).await;
    send(&app, REAUTH, &cookie, &password_update, S::OK).await;
    sqlx::query("UPDATE user_model SET totp_temp_secret='pending', totp_challenge_id=$2,
         totp_challenge_attempts=1, totp_challenge_expires_at=datetime('now','+3 minutes') WHERE id=$1")
        .bind(&target).bind(Uuid::new_v4().to_string()).execute(&pool).await.unwrap();
    let (start, binding) = send(&app, REAUTH, &cookie, &action(&target, &revision), S::OK).await;
    let proof = revoke(&start, &revision);
    let auth = format!("{cookie}; {binding}");
    let (result, cookies) = send(&second, &path, &auth, &proof, S::OK).await;
    assert_eq!(result["revoked_count"], 2);
    assert!(cookies.is_empty());
    send(&app, &path, &auth, &proof, S::UNAUTHORIZED).await;
    send(
        &app,
        FINISH,
        &login_binding,
        &device.reply(&login, false, true),
        S::UNAUTHORIZED,
    )
    .await;
    let new_device = Device::new(&target);
    send(
        &app,
        "/account/passkeys/register/finish",
        &format!("{target_cookie}; {pending_binding}"),
        &new_device.reply(&pending, true, true),
        S::UNAUTHORIZED,
    )
    .await;
    let refresh = app
        .clone()
        .oneshot(request("/account/refresh", &target_cookie, &json!({})))
        .await
        .unwrap();
    assert_eq!(refresh.status(), S::UNAUTHORIZED);
    assert!(!refresh.headers().contains_key(header::SET_COOKIE));
    let remaining: (i64, bool, i64, i64) = sqlx::query_as(
        "SELECT auth_version, totp_temp_secret='' AND totp_challenge_id IS NULL
                  AND totp_challenge_attempts=0 AND totp_challenge_expires_at IS NULL,
                (SELECT count(*) FROM passkey_challenge WHERE user_id=$1),
                (SELECT count(*) FROM passkey_challenge WHERE user_id=$2)
         FROM user_model WHERE id=$1",
    )
    .bind(&target)
    .bind(&admin)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(remaining, (3, true, 0, 1));
    common::passkey_revision(&app, &cookie, &target, 0).await;
    common::passkey_revision(&app, &cookie, &admin, 1).await;
}

// 実際の署名付き認証を使い、同一DBを共有する2つのルーターで設定変更と並行操作を確認する。
#[tokio::test]
async fn passkey_roundtrip_and_account_policy() {
    let (pool, db_path) = common::file_test_pool().await;
    use StatusCode as S;
    let app = passkey_router(&pool);
    common::assert_passkey_settings(&app, Some(ORIGIN)).await;
    let second = passkey_router(&pool);
    let user = common::create_test_user(&pool, "pk-user").await;
    let admin = common::create_test_admin(&pool, "pk-admin").await;
    let device = Device::new(&user);
    let session = token(&user, 0);
    let admin_session = token(&admin, 0);
    let admin_path = format!("/admin/users/{user}/password-login");
    let password = json!({"current_password":"password123"});
    let forbid = json!({"allowed":false,"expected_revision":0,"reauth":password});
    let username = json!({"username":"pk-user"});
    let register = json!({"label":"my device","reauth":password});
    for origin in [
        None,
        Some("http://localhost:5173"),
        Some("https://other.example"),
    ] {
        let mut req = request(LOGIN, "", &username);
        req.headers_mut().remove(header::ORIGIN);
        if let Some(value) = origin {
            req.headers_mut()
                .insert(header::ORIGIN, value.parse().unwrap());
        }
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            S::FORBIDDEN
        );
    }
    for label in ["  ".to_owned(), "x".repeat(65), "a\nb".to_owned()] {
        let input = json!({"label":label, "reauth":password});
        send(
            &app,
            "/account/passkeys/register/start",
            &session,
            &input,
            S::BAD_REQUEST,
        )
        .await;
    }
    let (start, binding) = send(
        &app,
        "/account/passkeys/register/start",
        &session,
        &register,
        S::OK,
    )
    .await;
    assert_eq!(
        start["options"]["user"]["id"],
        B64.encode(device.user.as_bytes())
    );
    let registration = device.reply(&start, true, true);
    let (item, new_session) = send(
        &second,
        "/account/passkeys/register/finish",
        &format!("{session}; {binding}"),
        &registration,
        S::CREATED,
    )
    .await;
    assert!(new_session.contains("access_token="));
    assert!(item.get("credential_id").is_none());
    // SQLite は UUID を TEXT、鍵識別子を BLOB、WebAuthn の状態を JSON テキストとして保持する。
    let stored: (String, String, String, bool) = sqlx::query_as(
        "SELECT typeof(id), typeof(user_id), typeof(credential_id),
                typeof(passkey)='text' AND json_type(passkey)='object'
         FROM account_passkey WHERE id=$1 AND user_id=$2 AND credential_id=$3",
    )
    .bind(item["id"].as_str().unwrap())
    .bind(&user)
    .bind(device.id.as_slice())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, ("text".into(), "text".into(), "blob".into(), true));
    // 登録直後で一度も認証できていない鍵には切り替えられない。
    send(&app, &admin_path, &admin_session, &forbid, S::CONFLICT).await;
    send(&app, POLICY, &new_session, &forbid, S::FORBIDDEN).await;
    sqlx::query("UPDATE user_model SET totp_secret='totp-test-only-123456789' WHERE id=$1")
        .bind(&user)
        .execute(&pool)
        .await
        .unwrap();
    let (fake, _) = send(&app, LOGIN, "", &json!({"username":"pk-unknown"}), S::OK).await;
    assert_eq!(
        fake["options"]["allowCredentials"]
            .as_array()
            .unwrap()
            .len(),
        5
    );
    let (start, binding) = send(&app, LOGIN, "", &username, S::OK).await;
    assert_eq!(start["options"]["userVerification"], "required");
    assert_eq!(
        start["options"]["allowCredentials"]
            .as_array()
            .unwrap()
            .len(),
        5
    );
    send(
        &app,
        FINISH,
        &binding,
        &device.reply(&start, false, false),
        S::UNAUTHORIZED,
    )
    .await;
    send(
        &app,
        FINISH,
        &binding,
        &device.reply(&start, false, true),
        S::UNAUTHORIZED,
    )
    .await;
    let (start, binding) = send(&app, LOGIN, "", &username, S::OK).await;
    let mut bad = device.reply(&start, false, true);
    bad["credential"]["response"]["signature"] = json!("AA");
    send(&app, FINISH, &binding, &bad, S::UNAUTHORIZED).await;
    let (mut other_challenge, binding) = send(&app, LOGIN, "", &username, S::OK).await;
    other_challenge["options"]["challenge"] = start["options"]["challenge"].clone();
    send(
        &app,
        FINISH,
        &binding,
        &device.reply(&other_challenge, false, true),
        S::UNAUTHORIZED,
    )
    .await;
    let (start, binding) = send(&app, LOGIN, "", &username, S::OK).await;
    let mut other_user = device.reply(&start, false, true);
    other_user["credential"]["response"]["userHandle"] =
        json!(B64.encode(Uuid::parse_str(&admin).unwrap().as_bytes()));
    send(&app, FINISH, &binding, &other_user, S::UNAUTHORIZED).await;
    let (start, binding) = send(&app, LOGIN, "", &username, S::OK).await;
    let valid = device.reply(&start, false, true);
    send(&app, FINISH, "passkey_flow=other", &valid, S::UNAUTHORIZED).await;
    let (ok, cookies) = send(&second, FINISH, &binding, &valid, S::OK).await;
    assert_eq!(ok["totp_required"], false);
    assert_eq!(ok["id"], user);
    assert!(cookies.contains("access_token=") && cookies.contains("refresh_token="));
    send(&app, FINISH, &binding, &valid, S::UNAUTHORIZED).await;
    // 2つのワーカーが同じ鍵の同じ版に対して同時に検証しても更新は1回だけ。
    let (a, cookie_a) = send(&app, LOGIN, "", &username, S::OK).await;
    let (b, cookie_b) = send(&second, LOGIN, "", &username, S::OK).await;
    let (a, b) = tokio::join!(
        app.clone()
            .oneshot(request(FINISH, &cookie_a, &device.reply(&a, false, true))),
        second
            .clone()
            .oneshot(request(FINISH, &cookie_b, &device.reply(&b, false, true))),
    );
    let mut statuses = [a.unwrap().status(), b.unwrap().status()];
    statuses.sort();
    assert_eq!(statuses, [S::OK, S::UNAUTHORIZED]);

    // 管理者の禁止により、進行中のログイン・古いセッションは無効になる。
    let (pending, binding) = send(&app, LOGIN, "", &username, S::OK).await;
    send(&app, &admin_path, &admin_session, &forbid, S::OK).await;
    send(
        &app,
        FINISH,
        &binding,
        &device.reply(&pending, false, true),
        S::UNAUTHORIZED,
    )
    .await;
    let action = json!({"action":"password_login","allowed":true,"expected_revision":1});
    send(&app, REAUTH, &cookies, &action, S::UNAUTHORIZED).await;
    let (start, binding) = send(&app, LOGIN, "", &username, S::OK).await;
    let (_, session) = send(
        &second,
        FINISH,
        &binding,
        &device.reply(&start, false, true),
        S::OK,
    )
    .await;
    send(
        &app,
        REAUTH,
        &session,
        &json!({"action":"remove","id":item["id"]}),
        S::CONFLICT,
    )
    .await;
    let (start, binding) = send(&app, REAUTH, &session, &action, S::OK).await;
    let proof = device.reply(&start, false, true);
    let auth = format!("{session}; {binding}");
    let enable = json!({"allowed":true,"expected_revision":1,"reauth":proof});
    let mut changed = enable.clone();
    changed["allowed"] = json!(false);
    send(&app, POLICY, &auth, &changed, S::UNAUTHORIZED).await;
    send(&app, POLICY, &auth, &enable, S::UNAUTHORIZED).await;
    let (start, binding) = send(&app, REAUTH, &session, &action, S::OK).await;
    let enable =
        json!({"allowed":true,"expected_revision":1,"reauth":device.reply(&start,false,true)});
    let (policy, updated) = send(
        &second,
        POLICY,
        &format!("{session}; {binding}"),
        &enable,
        S::OK,
    )
    .await;
    assert_eq!(
        policy,
        json!({"password_login_allowed":true,"password_login_revision":2})
    );
    send(&app, &admin_path, &admin_session, &forbid, S::CONFLICT).await;
    let (start, binding) = send(&app, LOGIN, "", &username, S::OK).await;
    sqlx::query("UPDATE passkey_challenge SET expires_at=unixepoch()")
        .execute(&pool)
        .await
        .unwrap();
    send(
        &app,
        FINISH,
        &binding,
        &device.reply(&start, false, true),
        S::UNAUTHORIZED,
    )
    .await;
    let remove = json!({"id":item["id"],"reauth":password});
    // パスワード再認証に戻っても、TOTPが有効ならコードが必要。
    send(
        &app,
        "/account/passkeys/remove",
        &updated,
        &remove,
        S::UNAUTHORIZED,
    )
    .await;
    let (start, binding) = send(&app, LOGIN, "", &username, S::OK).await;
    let code = totp_rs::TOTP::new(
        totp_rs::Algorithm::SHA1,
        6,
        1,
        30,
        b"totp-test-only-123456789".to_vec(),
        None,
        String::new(),
    )
    .unwrap()
    .generate_current()
    .unwrap();
    let remove =
        json!({"id":item["id"],"reauth":{"current_password":"password123","totp_token":code}});
    send(&app, "/account/passkeys/remove", &updated, &remove, S::OK).await;
    send(
        &second,
        FINISH,
        &binding,
        &device.reply(&start, false, true),
        S::UNAUTHORIZED,
    )
    .await;
    // 試行枠はワーカー間で共有し、期限が過ぎると新しい枠を使用できる。
    sqlx::query("UPDATE passkey_rate_limit SET attempt_count=29 WHERE scope='login-start'")
        .execute(&pool)
        .await
        .unwrap();
    send(&app, LOGIN, "", &username, S::OK).await;
    send(&second, LOGIN, "", &username, S::TOO_MANY_REQUESTS).await;
    sqlx::query("UPDATE passkey_rate_limit SET window_started_at=unixepoch()-60")
        .execute(&pool)
        .await
        .unwrap();
    send(&second, LOGIN, "", &username, S::OK).await;
    common::close_file_test_pool(pool, db_path).await;
}

// 同じコードで同時に登録を開始しても、受理されるのは1回だけ。
#[tokio::test]
async fn concurrent_registration_starts_consume_one_totp_step_once() {
    let (pool, db_path) = common::file_test_pool().await;
    let app = passkey_router(&pool);
    let second = passkey_router(&pool);
    let user = common::create_test_user(&pool, "pk-totp").await;
    let secret = "TEST-ONLY-REGISTRATION-TOTP";
    sqlx::query("UPDATE user_model SET totp_secret=$1, password=$2 WHERE id=$3")
        .bind(secret)
        .bind(bcrypt::hash("password123", 4).unwrap())
        .bind(&user)
        .execute(&pool)
        .await
        .unwrap();
    let otp = totp_rs::TOTP::new(
        totp_rs::Algorithm::SHA1,
        6,
        1,
        30,
        secret.as_bytes().to_vec(),
        None,
        String::new(),
    )
    .unwrap();
    let now = chrono::Utc::now().timestamp();
    let payload = json!({
        "label": "device",
        "reauth": { "current_password": "password123", "totp_token": otp.generate(now as u64) }
    });
    let path = "/account/passkeys/register/start";
    let session = token(&user, 0);
    // 登録開始だけでは認証世代もチャレンジも共有しない。TOTPの消費だけで重複を防ぐ。
    let (a, b) = tokio::join!(
        app.clone().oneshot(request(path, &session, &payload)),
        second.oneshot(request(path, &session, &payload)),
    );
    let mut statuses = [a.unwrap().status(), b.unwrap().status()];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::UNAUTHORIZED]);
    send(&app, path, &session, &payload, StatusCode::UNAUTHORIZED).await;
    let (step, pending): (i64, i64) = sqlx::query_as(
        "SELECT totp_last_used_step,
                (SELECT count(*) FROM passkey_challenge WHERE user_id=$1 AND purpose='register')
           FROM user_model WHERE id=$1",
    )
    .bind(&user)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((step, pending), (now / 30, 1));
    common::close_file_test_pool(pool, db_path).await;
}

// パスキーでのパスワード変更を、署名・権限・認証世代の再確認を含めて検証する。
#[tokio::test]
async fn change_password_with_registered_passkey() {
    let pool = common::test_pool().await;
    use StatusCode as S;
    let app = passkey_router(&pool);
    let user = common::create_test_user(&pool, "pk-password").await;
    let device = Device::new(&user);
    let session = token(&user, 0);
    let action = json!({"action":"password_update"});
    send(&app, REAUTH, &session, &action, S::CONFLICT).await;
    let session = register_device(&app, &device, &session).await;
    sqlx::query("UPDATE user_model SET totp_secret='totp-test-only-123456789' WHERE id=$1")
        .bind(&user)
        .execute(&pool)
        .await
        .unwrap();
    let update = |start: &Value, uv: bool| json!({"new_password":"new-password123","reauth":device.reply(start, false, uv)});
    // 他の操作用の署名、本人確認なしの署名、一度消費したチャレンジを拒否する。
    let register = json!({"action":"register","label":"other"});
    let (start, binding) = send(&app, REAUTH, &session, &register, S::OK).await;
    send(
        &app,
        PASSWORD_UPDATE,
        &format!("{session}; {binding}"),
        &update(&start, true),
        S::UNAUTHORIZED,
    )
    .await;
    let (start, binding) = send(&app, REAUTH, &session, &action, S::OK).await;
    assert_eq!(start["options"]["userVerification"], "required");
    let auth = format!("{session}; {binding}");
    send(
        &app,
        PASSWORD_UPDATE,
        &auth,
        &update(&start, false),
        S::UNAUTHORIZED,
    )
    .await;
    send(
        &app,
        PASSWORD_UPDATE,
        &auth,
        &update(&start, true),
        S::UNAUTHORIZED,
    )
    .await;
    let (start, binding) = send(&app, REAUTH, &session, &action, S::OK).await;
    let auth = format!("{session}; {binding}");
    let payload = update(&start, true);
    let mut short = payload.clone();
    short["new_password"] = json!("short");
    send(&app, PASSWORD_UPDATE, &auth, &short, S::BAD_REQUEST).await;
    let mut without_origin = request(PASSWORD_UPDATE, &auth, &payload);
    without_origin.headers_mut().remove(header::ORIGIN);
    assert_eq!(
        app.clone().oneshot(without_origin).await.unwrap().status(),
        S::FORBIDDEN
    );

    // 既存の認証世代でも、禁止中は開始・確定ともに不可。
    sqlx::query("UPDATE user_model SET password_login_allowed=false WHERE id=$1")
        .bind(&user)
        .execute(&pool)
        .await
        .unwrap();
    send(&app, REAUTH, &session, &action, S::UNAUTHORIZED).await;
    send(&app, PASSWORD_UPDATE, &auth, &payload, S::UNAUTHORIZED).await;
    let old_hash: String = sqlx::query_scalar(
        "UPDATE user_model SET password_login_allowed=true WHERE id=$1 RETURNING password",
    )
    .bind(&user)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(bcrypt::verify("password123", &old_hash).unwrap());

    // 再認証中に同じ鍵が使われたら、パスワードと認証世代の更新もロールバックする。
    let (start, binding) = send(&app, REAUTH, &session, &action, S::OK).await;
    sqlx::query("UPDATE account_passkey SET revision=revision+1 WHERE user_id=$1")
        .bind(&user)
        .execute(&pool)
        .await
        .unwrap();
    send(
        &app,
        PASSWORD_UPDATE,
        &format!("{session}; {binding}"),
        &update(&start, true),
        S::UNAUTHORIZED,
    )
    .await;
    let unchanged: (String, i64) =
        sqlx::query_as("SELECT password, auth_version FROM user_model WHERE id=$1")
            .bind(&user)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(unchanged, (old_hash, 1));

    let (start, binding) = send(&app, REAUTH, &session, &action, S::OK).await;
    let (_, cookies) = send(
        &app,
        PASSWORD_UPDATE,
        &format!("{session}; {binding}"),
        &update(&start, true),
        S::OK,
    )
    .await;
    assert_eq!(cookies, "access_token=; refresh_token=");
    send(&app, REAUTH, &session, &action, S::UNAUTHORIZED).await;
    let (hash, version, secret, allowed, used) = sqlx::query_as::<_, (String, i64, String, bool, bool)>(
        "SELECT password, auth_version, totp_secret, password_login_allowed, last_used_at IS NOT NULL
         FROM user_model u JOIN account_passkey k ON k.user_id=u.id WHERE u.id=$1",
    ).bind(&user).fetch_one(&pool).await.unwrap();
    assert!(bcrypt::verify("new-password123", &hash).unwrap());
    assert_eq!(version, 2);
    assert_eq!(secret, "totp-test-only-123456789");
    assert!(allowed && used);
}
