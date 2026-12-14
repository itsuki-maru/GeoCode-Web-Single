//! 設定JSONを利用する通常起動と管理CLIで同じRP・Originの検査を行う。
use super::Site;
use crate::model::ApplicationInitSetup;
use once_cell::sync::OnceCell;
use sqlx::SqlitePool;
use std::{env, time::Duration};
use webauthn_rs::prelude::{Url, WebauthnBuilder};

static SITE: OnceCell<Option<Site>> = OnceCell::new();

// 配布版は .env を読み込まない。起動プロセスで明示された値をJSONより優先する。
fn load(
    settings: Option<&ApplicationInitSetup>,
    read: impl Fn(&str) -> Result<String, env::VarError>,
) -> Result<Option<Site>, &'static str> {
    let setting = |key: &str, fallback: Option<&String>| match read(key) {
        Ok(value) => Ok(Some(value)),
        Err(env::VarError::NotPresent) => Ok(fallback.cloned()),
        Err(_) => Err("パスキーの環境変数に不正な文字が含まれています"),
    };
    let enabled = setting(
        "PASSKEY_ENABLED",
        settings.and_then(|s| s.passkey_enabled.as_ref()),
    )?;
    match enabled.as_deref() {
        None | Some("false") => return Ok(None),
        Some("true") => {},
        _ => return Err("PASSKEY_ENABLED には true または false を指定してください"),
    }
    let rp = setting(
        "PASSKEY_RP_ID",
        settings.and_then(|s| s.passkey_rp_id.as_ref()),
    )?
    .ok_or("PASSKEY_RP_ID が必要です")?;
    let origin = setting(
        "PASSKEY_ORIGIN",
        settings.and_then(|s| s.passkey_origin.as_ref()),
    )?
    .ok_or("PASSKEY_ORIGIN が必要です")?;
    let proxy = setting(
        "PASSKEY_TRUSTED_PROXY",
        settings.and_then(|s| s.passkey_trusted_proxy.as_ref()),
    )?;
    let (name, secure) = match settings {
        Some(s) => (s.service_name.clone(), s.secure_cookie.clone()),
        None => (
            read("SERVICE_NAME").map_err(|_| "SERVICE_NAME が必要です")?,
            read("SECURE_COOKIE").map_err(|_| "SECURE_COOKIE が必要です")?,
        ),
    };
    let mut site = configure(
        &rp,
        &origin,
        &name,
        secure
            .parse()
            .map_err(|_| "SECURE_COOKIE には true または false を指定してください")?,
    )?;
    // X-Real-IP は指定した接続元が上書きする場合だけ利用する。
    if let Some(value) = proxy.filter(|s| !s.is_empty()) {
        site.proxy = Some(
            value
                .parse()
                .map_err(|_| "PASSKEY_TRUSTED_PROXY にはIPアドレスを指定してください")?,
        );
    }
    Ok(Some(site))
}

/// 初回セットアップでは設定とDBを保存する前に検証し、プロセスの起動設定は確定しない。
pub(crate) fn validate_setup(settings: &ApplicationInitSetup) -> Result<(), &'static str> {
    load(Some(settings), |key| env::var(key)).map(|_| ())
}

pub fn check_config(settings: &ApplicationInitSetup) -> Result<bool, &'static str> {
    SITE.get_or_try_init(|| load(Some(settings), |key| env::var(key)))
        .map(Option::is_some)
}

pub(super) fn configured_site() -> Option<&'static Site> {
    // ルーターだけを利用する場合も、不正な設定を無効扱いにしない。
    SITE.get_or_init(|| load(None, |key| env::var(key)).expect("パスキー設定が不正です"))
        .as_ref()
}

fn parse_origin(origin: &str) -> Option<Url> {
    let url = Url::parse(origin).ok()?;
    let host = url.domain()?;
    if host.is_empty()
        || host.contains('*')
        || host.ends_with('.')
        || url.origin().ascii_serialization() != origin
        || !(url.scheme() == "https" || host == "localhost" && url.scheme() == "http")
    {
        return None;
    }
    Some(url)
}

fn configure(rp: &str, origin: &str, name: &str, secure: bool) -> Result<Site, &'static str> {
    let url = parse_origin(origin).ok_or(
        "PASSKEY_ORIGIN には正規のHTTPSオリジンを指定してください（localhostのみHTTPも可）",
    )?;
    if url.domain() != Some(rp) {
        return Err("PASSKEY_RP_ID と PASSKEY_ORIGIN のホストが一致しません");
    }
    if url.scheme() == "https" && !secure {
        return Err("HTTPSでパスキーを使う場合は SECURE_COOKIE を true にしてください");
    }
    if name.trim().is_empty() {
        return Err("SERVICE_NAME が空です");
    }
    let webauthn = WebauthnBuilder::new(rp, &url)
        .map_err(|_| "WebAuthn が PASSKEY_RP_ID または PASSKEY_ORIGIN を受け付けませんでした")?
        .rp_name(name)
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| "WebAuthn を初期化できませんでした")?;
    Ok(Site {
        rp: rp.into(),
        origin: origin.into(),
        webauthn,
        proxy: None,
    })
}

pub(crate) fn validate_maintenance_origin(origin: &str) -> Result<(), &'static str> {
    parse_origin(origin)
        .map(|_| ())
        .ok_or("--expire-passkey-challenges には正規のOriginが必要です")
}

/// 受付を停止後、明示したOriginの有効なチャレンジだけを破棄する。
pub async fn expire_challenges(pool: &SqlitePool, origin: &str) -> Result<u64, &'static str> {
    validate_maintenance_origin(origin)?;
    let result =
        sqlx::query("DELETE FROM passkey_challenge WHERE origin=$1 AND expires_at>unixepoch()")
            .bind(origin)
            .execute(pool)
            .await
            .map_err(|_| "パスキーのチャレンジを失効できませんでした")?;
    Ok(result.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;

    // 既存の設定は無効のまま。指定時は環境変数、JSONの順で解決し、設定値をエラーに含めない。
    #[test]
    fn preflight_uses_json_and_explicit_overrides_without_opening_the_db() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("geocode-web-single.env.json");
        let mut json = serde_json::json!({
            "app_title":"試験", "access_token_exp_minutes":"30","refresh_token_exp_minutes":"1440",
            "secret_key":"test-secret","admin_username":"admin","admin_passwotd":"password",
            "failed_account_lock":"5","next_challenge_minutes":"10","challenge_limit_time_failed_count":"3"
        });
        let read_json = |value: &serde_json::Value| {
            std::fs::write(&path, value.to_string()).unwrap();
            crate::init::read_env_json_readonly(&path).unwrap()
        };
        let absent = |_: &str| Err(env::VarError::NotPresent);
        assert!(load(Some(&read_json(&json)), absent).unwrap().is_none());
        json["passkey_enabled"] = "true".into();
        assert!(load(Some(&read_json(&json)), absent).is_err());
        json["passkey_rp_id"] = "localhost".into();
        json["passkey_origin"] = "http://localhost:3000".into();
        json["passkey_trusted_proxy"] = "127.0.0.1".into();
        let settings = read_json(&json);
        let site = load(Some(&settings), absent).unwrap().unwrap();
        assert_eq!(site.origin, "http://localhost:3000");
        assert_eq!(site.proxy, Some("127.0.0.1".parse().unwrap()));
        let disabled = load(Some(&settings), |key| match key {
            "PASSKEY_ENABLED" => Ok("false".into()),
            _ => absent(key),
        })
        .unwrap();
        assert!(disabled.is_none());
        for name in [
            "PASSKEY_ENABLED",
            "PASSKEY_RP_ID",
            "PASSKEY_ORIGIN",
            "PASSKEY_TRUSTED_PROXY",
        ] {
            let err = load(Some(&settings), |key| {
                if key == name {
                    Ok("private-input".into())
                } else {
                    absent(key)
                }
            })
            .err()
            .unwrap();
            assert!(!err.contains("private-input"));
        }
        assert!(!settings.sqlite_database_path.exists());
        assert_eq!(std::fs::read_to_string(path).unwrap(), json.to_string());
    }

    // 無効化・再起動時に一括削除せず、明示されたOriginで未完了の有効な要求だけを消す。
    #[tokio::test]
    async fn maintenance_only_expires_the_specified_origin() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::db::run_migrations(&pool).await.unwrap();
        for (id, origin, seconds) in [
            ("live", "http://localhost:3000", 180),
            ("expired", "http://localhost:3000", -1),
            ("other", "http://localhost:3001", 180),
        ] {
            sqlx::query("INSERT INTO passkey_challenge(id,purpose,origin,binding_hash,action_data,expires_at)
                VALUES (?,'login',?,zeroblob(32),'{}',unixepoch()+?)")
                .bind(id).bind(origin).bind(seconds).execute(&pool).await.unwrap();
        }
        assert!(
            expire_challenges(&pool, "http://localhost:3000/")
                .await
                .is_err()
        );
        assert_eq!(
            expire_challenges(&pool, "http://localhost:3000")
                .await
                .unwrap(),
            1
        );
        let keep: Vec<String> = sqlx::query_scalar("SELECT id FROM passkey_challenge ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(keep, ["expired", "other"]);
    }

    #[test]
    fn explicit_origin_only() {
        assert!(configure("localhost", "http://localhost:5173", "test", false).is_ok());
        assert!(configure("maps.example.org", "https://maps.example.org", "test", true).is_ok());
        assert!(
            configure(
                "maps.example.org",
                "https://maps.example.org",
                "test",
                false
            )
            .is_err()
        );
        assert!(
            configure(
                "maps.example.org",
                "https://other.example.org",
                "test",
                true
            )
            .is_err()
        );
        for value in [
            "http://maps.example.org",
            "https://maps.example.org/a",
            "https://*.example.org",
            "https://maps.example.org/",
            "https://maps.example.org?x",
            "https://maps.example.org#fragment",
            "https://user@maps.example.org",
            "https://127.0.0.1",
            "https://[::1]",
            "https://maps.example.org.",
        ] {
            assert!(parse_origin(value).is_none());
        }
    }
}
