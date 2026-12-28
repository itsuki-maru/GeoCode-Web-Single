//! iPad 試作版。初回設定と端末内 HTTP の画面を、同じ WebView で順に開く。
use super::{OfflineApp, SESSION_COOKIE, is_configured, recovery, storage};
use crate::init::{SetupForm, validate_setup_form};
use std::sync::{Arc, OnceLock};
use tauri::{
    Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    http::{Method, Request, Response},
    webview::cookie::{Cookie, SameSite},
};

const LABEL: &str = "ipad";
const SETUP_URL: &str = "ipad-setup://localhost/index.html";
const SETUP_HTML: &str = include_str!("../../setup/ipad.html");
const HOST: &str = "127.0.0.1";

#[derive(Default)]
struct Shell {
    // アプリの寿命まで待受を保持する。Cookie 設定の再試行でも二重に起動しない。
    server: tokio::sync::Mutex<Option<OfflineApp>>,
    origin: Arc<OnceLock<String>>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Credentials {
    username: String,
    password: String,
}

impl Credentials {
    fn into_setup(self) -> Result<SetupForm, String> {
        if self.password.len() > 72 {
            return Err("パスワードは72バイト以内で入力してください。".into());
        }
        // 試作版のログイン制限・有効期間は Windows の初期設定と合わせる。
        let form = SetupForm {
            app_title: "GeoCode-Web".into(),
            admin_username: self.username,
            admin_password: self.password,
            failed_account_lock: "15".into(),
            challenge_limit_time_failed_count: "5".into(),
            next_challenge_minutes: "5".into(),
            access_token_exp_minutes: "60".into(),
            refresh_token_exp_minutes: "1440".into(),
        };
        validate_setup_form(&form)?;
        Ok(form)
    }
}

fn setup_page(label: &str, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    if label != LABEL || request.method() != Method::GET || request.uri() != SETUP_URL {
        return Response::builder().status(404).body(Vec::new()).unwrap();
    }
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let policy = format!(
        "default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; \
         connect-src ipc:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    );
    Response::builder()
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Cache-Control", "no-store")
        .header("Content-Security-Policy", policy)
        .header("X-Content-Type-Options", "nosniff")
        .body(SETUP_HTML.replace("{{nonce}}", &nonce).into_bytes())
        .unwrap()
}

fn can_navigate(url: &Url, origin: Option<&str>) -> bool {
    match origin {
        None => url.as_str() == SETUP_URL,
        Some(origin) => {
            url.scheme() == "http"
                && url.host_str() == Some(HOST)
                && url.username().is_empty()
                && url.password().is_none()
                && url.origin().ascii_serialization() == origin
        },
    }
}

fn session_cookie(secret: String) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE, secret))
        .domain(HOST)
        .path("/")
        .http_only(true)
        .same_site(SameSite::Strict)
        .build()
}

fn install_session(window: &WebviewWindow, secret: String) -> Result<(), String> {
    let cookie = session_cookie(secret);
    window
        .set_cookie(cookie.clone())
        .map_err(|_| "端末内のセッションを設定できません。")?;
    // set_cookie の成功は要求の受付のみ。Wry 0.53 の cookies_for_url は
    // URL の domain() で照合するため、IP アドレスの場合は全件から確認する。
    let installed = window
        .cookies()
        .map_err(|_| "端末内のセッションを読み取れません。")?
        .iter()
        .any(|item| {
            item.name() == cookie.name()
                && item.value() == cookie.value()
                && item.domain() == cookie.domain()
                && item.path() == cookie.path()
                && item.http_only() == Some(true)
        });
    if !installed {
        return Err("端末内のセッションを確認できません。もう一度お試しください。".into());
    }
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum Launch {
    NeedsSetup,
    Configured,
    RecoveryCode(String),
    Opening,
}

#[tauri::command]
async fn ipad_start(
    window: WebviewWindow,
    state: tauri::State<'_, Shell>,
    credentials: Option<Credentials>,
    recovery: Option<recovery::Reset>,
    open: Option<bool>,
) -> Result<Launch, String> {
    let mut server = state.server.try_lock().map_err(|_| "起動処理中です。")?;
    if window.label() != LABEL || !window.url().is_ok_and(|url| url.as_str() == SETUP_URL) {
        return Err("初回設定画面からのみ起動できます。".into());
    }
    if server.is_none() {
        let root = window
            .path()
            .app_data_dir()
            .map_err(|_| "このiPadの保存先を取得できません。")?
            .join("ipad-prototype");
        match (
            is_configured(&root)?,
            credentials,
            recovery,
            open.unwrap_or(false),
        ) {
            (false, None, None, false) => return Ok(Launch::NeedsSetup),
            (false, Some(input), None, false) => {
                return storage::initialize(&root, input.into_setup()?)
                    .await
                    .map(Launch::RecoveryCode);
            },
            (true, None, None, false) => return Ok(Launch::Configured),
            (true, None, Some(input), false) => {
                let pool = storage::open(&root, None).await?;
                let result = recovery::reset(&pool, input).await;
                crate::db::pool::close_pool(&pool).await;
                return result.map(Launch::RecoveryCode);
            },
            (true, None, None, true) => {},
            _ => return Err("端末の設定を確認し、もう一度お試しください。".into()),
        }
        *server = Some(OfflineApp::start(root, None).await?);
    } else if credentials.is_some() || recovery.is_some() {
        return Err("設定を変更するにはアプリを終了して開き直してください。".into());
    }
    let app = server.as_ref().ok_or("端末内の起動に失敗しました。")?;
    let index =
        Url::parse(&format!("{}/index", app.origin())).map_err(|_| "端末内の起動先が不正です。")?;
    if !can_navigate(&index, Some(app.origin())) {
        return Err("端末内の起動先を確認できません。".into());
    }
    let secret = app.session().to_owned();
    let webview = window.clone();
    tauri::async_runtime::spawn_blocking(move || install_session(&webview, secret))
        .await
        .map_err(|_| "端末内のセッション設定が中断されました。")??;
    state.origin.get_or_init(|| app.origin().to_owned());
    window
        .navigate(index)
        .map_err(|_| "ログイン画面を開けません。")?;
    Ok(Launch::Opening)
}

#[cfg_attr(target_os = "ios", tauri::mobile_entry_point)]
#[cfg_attr(test, allow(dead_code))]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(Shell::default())
        .register_uri_scheme_protocol("ipad-setup", |ctx, request| {
            setup_page(ctx.webview_label(), &request)
        })
        .invoke_handler(tauri::generate_handler![ipad_start])
        .setup(|app| {
            let origin = app.state::<Shell>().origin.clone();
            WebviewWindowBuilder::new(app, LABEL, WebviewUrl::CustomProtocol(SETUP_URL.parse()?))
                .on_navigation(move |url| can_navigate(url, origin.get().map(String::as_str)))
                .build()?;
            Ok(())
        });

    #[cfg(target_os = "ios")]
    builder
        .run(tauri::generate_context!())
        .expect("GeoCode-Webを起動できません。");
    // Windows の単体試験ではシェルの型検査のみ行い、デスクトップ用の資材を二重に埋め込まない。
    #[cfg(not(target_os = "ios"))]
    drop(builder);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn one_time_owner_recovery_unlocks_only_the_existing_admin_and_revokes_sessions() {
        use crate::middleware::token_is_active;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let form = Credentials {
            username: "owner".into(),
            password: "Initial-Trial-927".into(),
        }
        .into_setup()
        .unwrap();
        let issued = storage::initialize(root, form).await.unwrap();
        let attachment = root.join("images/note.txt");
        std::fs::write(&attachment, b"saved").unwrap();
        let pool = storage::open(root, None).await.unwrap();
        let (owner, version): (String, i64) =
            sqlx::query_as("SELECT id, auth_version FROM user_model WHERE is_superuser")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(token_is_active(&pool, &owner, version).await);
        sqlx::query(
            "UPDATE user_model SET is_locked=TRUE, failed_count=14,
            next_challenge_time='2099-01-01 00:00:00', totp_challenge_id='obsolete'",
        )
        .execute(&pool)
        .await
        .unwrap();
        let input = |code: &str, password: &str| -> recovery::Reset {
            serde_json::from_value(serde_json::json!({ "code": code, "password": password }))
                .unwrap()
        };
        let password = "Changed-Trial-573";
        assert!(
            recovery::reset(&pool, input(&issued, "short"))
                .await
                .is_err()
        );
        assert!(
            recovery::reset(&pool, input(&uuid::Uuid::new_v4().to_string(), password))
                .await
                .is_err()
        );
        assert!(!token_is_active(&pool, &owner, version).await);
        let next = recovery::reset(&pool, input(&issued, password))
            .await
            .unwrap();
        assert!(next != issued);
        assert!(
            serde_json::to_value(Launch::RecoveryCode(next.clone())).unwrap()["recoveryCode"]
                == next
        );
        crate::db::pool::close_pool(&pool).await;

        let pool = storage::open(root, None).await.unwrap();
        assert!(
            recovery::reset(&pool, input(&issued, "Reused-Trial-413"))
                .await
                .is_err()
        );
        assert!(!token_is_active(&pool, &owner, version).await);
        assert!(token_is_active(&pool, &owner, version + 1).await);
        let (hash, ready): (String, bool) = sqlx::query_as(
            "SELECT password, failed_count = 0 AND next_challenge_time <= CURRENT_TIMESTAMP
                 AND totp_challenge_id IS NULL FROM user_model WHERE id = ?",
        )
        .bind(&owner)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(ready && bcrypt::verify(password, &hash).unwrap());
        let stored: Vec<u8> = sqlx::query_scalar("SELECT code_hash FROM device_recovery")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(stored.len(), 32);
        assert!(stored != next.as_bytes());
        assert_eq!(std::fs::read(attachment).unwrap(), b"saved");
        // 未登録の旧試作DBは初期化も再発行もしない。
        sqlx::query("DROP TABLE device_recovery")
            .execute(&pool)
            .await
            .unwrap();
        assert!(
            recovery::reset(&pool, input(&next, password))
                .await
                .is_err()
        );
        assert!(token_is_active(&pool, &owner, version + 1).await);
        crate::db::pool::close_pool(&pool).await;
    }

    #[test]
    fn only_setup_until_the_bound_origin_replaces_it() {
        let origin = "http://127.0.0.1:43102";
        let setup = Url::parse(SETUP_URL).unwrap();
        let index = Url::parse(&format!("{origin}/index")).unwrap();
        assert!(can_navigate(&setup, None));
        assert!(!can_navigate(&index, None));
        assert!(can_navigate(&index, Some(origin)));
        assert!(!can_navigate(&setup, Some(origin)));
        for url in [
            "ipad-setup://localhost/index.html?other",
            "http://localhost:43102/",
            "http://127.0.0.1:43103/",
            "http://other@127.0.0.1:43102/",
            "http://127.0.0.1:43102@example.com/",
            "blob:http://127.0.0.1:43102/id",
        ] {
            let url = Url::parse(url).unwrap();
            assert!(!can_navigate(&url, None));
            assert!(!can_navigate(&url, Some(origin)));
        }
    }

    #[test]
    fn restrict_setup_page_and_never_serve_it_as_an_asset_directory() {
        let request = Request::get(SETUP_URL).body(Vec::new()).unwrap();
        let page = setup_page(LABEL, &request);
        assert_eq!(page.status(), 200);
        let html = std::str::from_utf8(page.body()).unwrap();
        assert!(!html.contains("{{nonce}}"));
        let policy = page.headers()["content-security-policy"].to_str().unwrap();
        let nonce = policy
            .split("script-src 'nonce-")
            .nth(1)
            .unwrap()
            .split('\'')
            .next()
            .unwrap();
        assert_eq!(html.matches(&format!("nonce=\"{nonce}\"")).count(), 2);
        assert_eq!(setup_page("another", &request).status(), 404);
        for request in [
            Request::get("ipad-setup://localhost/private"),
            Request::get("ipad-setup://elsewhere/index.html"),
            Request::post(SETUP_URL),
        ] {
            assert_eq!(
                setup_page(LABEL, &request.body(Vec::new()).unwrap()).status(),
                404
            );
        }
    }

    #[test]
    fn app_cookie_is_http_only_and_lasts_for_one_session() {
        let cookie = session_cookie("demo".into());
        assert_eq!(cookie.domain(), Some(HOST));
        assert_eq!(cookie.path(), Some("/"));
        assert_eq!(cookie.http_only(), Some(true));
        assert_eq!(cookie.same_site(), Some(SameSite::Strict));
        assert!(cookie.expires().is_none() && cookie.max_age().is_none());
    }
}
