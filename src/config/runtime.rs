//! デスクトップと -s の実効設定。プロセスの環境変数は変更しない。
//! ルーター単体の利用や従来のテストでは、従来どおり環境変数から読み込む。
use crate::{local_tiles::config::LocalTileConfig, model::ApplicationInitSetup};
use std::{
    env::{self, VarError},
    sync::OnceLock,
};

struct RuntimeSettings {
    setup: ApplicationInitSetup,
    webkitgtk_desktop: bool,
    google: Result<String, VarError>,
    ai: Result<String, VarError>,
    osrm: Result<String, VarError>,
}

static SETTINGS: OnceLock<RuntimeSettings> = OnceLock::new();

/// 配備鍵だけは、起動元に明示された値を優先する。非 Unicode 値は未指定と区別する。
fn deployment_key(name: &str, fallback: Option<&str>) -> Result<String, VarError> {
    match env::var(name) {
        Err(VarError::NotPresent) => fallback.map(str::to_owned).ok_or(VarError::NotPresent),
        other => other,
    }
}

/// サーバー単体では、待受がデスクトップと同じでも保存設定に従う。
pub fn initialize(source: &ApplicationInitSetup, server_addr: &str) -> Result<(), &'static str> {
    initialize_runtime(source, server_addr, None)
}

/// 初回設定直後・通常起動とも、本体が使用する固定の待受と画面 URL を渡す。
pub fn initialize_desktop(
    source: &ApplicationInitSetup,
    server_addr: &str,
    window_url: &str,
) -> Result<(), &'static str> {
    initialize_runtime(source, server_addr, Some(window_url))
}

// WebKitGTK は HTTP の localhost に Secure Cookie を再送しない。
// 起動条件が変われば例外を適用しない。リクエストヘッダーでは判定しない。
fn matches_webkitgtk_desktop(server_addr: &str, window_url: Option<&str>) -> bool {
    cfg!(all(
        target_os = "linux",
        target_arch = "x86_64",
        target_env = "gnu"
    )) && server_addr == "127.0.0.1:3000"
        && window_url == Some("http://localhost:3000/index")
}

pub(crate) fn is_webkitgtk_desktop() -> bool {
    SETTINGS
        .get()
        .is_some_and(|settings| settings.webkitgtk_desktop)
}

/// CSP・CONFIG・ルーターの初期化前に1回だけ呼ぶ。
fn initialize_runtime(
    source: &ApplicationInitSetup,
    server_addr: &str,
    window_url: Option<&str>,
) -> Result<(), &'static str> {
    let mut setup = source.clone();
    setup.allow_origins = format!("{},http://{}", source.allow_origins, server_addr);
    SETTINGS
        .set(RuntimeSettings {
            webkitgtk_desktop: matches_webkitgtk_desktop(server_addr, window_url),
            google: deployment_key(
                "GOOGLE_MAPS_ENCRYPTION_KEY",
                source
                    .google_maps_encryption_key
                    .as_ref()
                    .map(|k| k.as_str()),
            ),
            ai: deployment_key(
                "AI_ENCRYPTION_KEY",
                source.ai_encryption_key.as_ref().map(|k| k.as_str()),
            ),
            osrm: deployment_key(
                "OSRM_ENCRYPTION_KEY",
                source.osrm_encryption_key.as_ref().map(|k| k.as_str()),
            ),
            setup,
        })
        .map_err(|_| "起動設定は既に初期化されています。")
}

pub(super) fn local_tiles() -> Result<LocalTileConfig, String> {
    match SETTINGS.get() {
        Some(settings) => LocalTileConfig::from_setup(&settings.setup),
        None => LocalTileConfig::from_env(),
    }
}

/// JSON で未指定の任意項目は未設定のまま扱い、外部設定を混入させない。
pub fn value(name: &str) -> Result<String, VarError> {
    let Some(settings) = SETTINGS.get() else {
        return env::var(name);
    };
    let s = &settings.setup;
    let value = match name {
        "GOOGLE_MAPS_ENCRYPTION_KEY" => return settings.google.clone(),
        "AI_ENCRYPTION_KEY" => return settings.ai.clone(),
        "OSRM_ENCRYPTION_KEY" => return settings.osrm.clone(),
        "CREATEDATABASE_PATH" => return Ok(s.sqlite_database_path.to_string_lossy().into_owned()),
        "MAX_UPLOAD_FILE_SIZE_MB" => return Ok(String::from(s.upload_limits)),
        "ALLOW_ORIGINS" => &s.allow_origins,
        "HTTP_IMAGE_ALLOWED_ORIGINS" => &s.http_image_allowed_origins,
        "APP_TITLE" => &s.app_title,
        "DATABASE_URL" => &s.database_url,
        "SECRET_KEY" => &s.secret_key,
        "IMAGE_FILES_PATH" => &s.image_file_path,
        "UPLOAD_FILE_PATH" => &s.upload_file_path,
        "FAILED_ACCOUNT_LOCK" => &s.failed_account_lock,
        "NEXT_CHALLENGE_MINUTES" => &s.next_challenge_minutes,
        "CHALLENGE_LIMIT_TIME_FAILEDCOUNT" => &s.challenge_limit_time_failed_count,
        "ADMIN_USERNAME" => &s.admin_username,
        "ADMIN_PASSWORD" => &s.admin_passwotd,
        "ACCESS_TOKEN_EXP_MINUTUES" => &s.access_token_exp_minutes,
        "REFRESH_TOKEN_EXP_MINUTUES" => &s.refresh_token_exp_minutes,
        "CACHE_CONTROL" => &s.cache_control,
        "SECURE_COOKIE" => &s.secure_cookie,
        "SERVICE_NAME" => &s.service_name,
        "ALLOW_USER_CREATE_ACCOUNT" => &s.allow_user_create_account,
        "ALLOW_USER_UPDATE_PASSWORD" => &s.allow_user_update_password,
        "VECTOR_TILE_ALLOWED_ORIGINS" => &s.vector_tile_allowed_origins,
        "TILE_PROXY_ALLOWED_ORIGINS" => &s.tile_proxy_allowed_origins,
        "OSRM_ALLOWED_ORIGINS" => &s.osrm_allowed_origins,
        "TILE_SETTINGS_ENCRYPTION_KEY" => &s.tile_settings_encryption_key,
        "REDIS_CONNECT_TIMEOUT_SECONDS" => &s.redis_connect_timeout_seconds,
        "TILE_CACHE_TTL_SECONDS" => &s.tile_cache_ttl_seconds,
        "TILE_CACHE_NAMESPACE" => &s.tile_cache_namespace,
        "MARKER_FORM_STORAGE_QUOTA_BYTES" => &s.marker_form_storage_quota_bytes,
        "LIVE_LOCATION_HISTORY_ENABLED" => &s.live_location_history_enabled,
        "LIVE_LOCATION_UPLOAD_INTERVAL_SECONDS" => &s.live_location_upload_interval_seconds,
        "LIVE_LOCATION_STALE_SECONDS" => &s.live_location_stale_seconds,
        "LIVE_LOCATION_OFFLINE_SECONDS" => &s.live_location_offline_seconds,
        "LIVE_MAP_SNAPSHOT_CACHE_SECONDS" => &s.live_map_snapshot_cache_seconds,
        "LIVE_MAP_VIEWER_SESSION_MINUTES" => &s.live_map_viewer_session_minutes,
        "LIVE_MAP_PASSWORD_ATTEMPT_LIMIT" => &s.live_map_password_attempt_limit,
        "LIVE_MAP_PASSWORD_WINDOW_MINUTES" => &s.live_map_password_window_minutes,
        "CAMERA_SHARING_ENABLED" => s
            .camera_sharing_enabled
            .as_ref()
            .ok_or(VarError::NotPresent)?,
        "CAMERA_TURN_PROVIDER" => s
            .camera_turn_provider
            .as_ref()
            .ok_or(VarError::NotPresent)?,
        "CAMERA_STUN_URLS" => s.camera_stun_urls.as_ref().ok_or(VarError::NotPresent)?,
        "CAMERA_TURN_URLS" => s.camera_turn_urls.as_ref().ok_or(VarError::NotPresent)?,
        "CAMERA_TURN_SECRET" => s.camera_turn_secret.as_ref().ok_or(VarError::NotPresent)?,
        "CAMERA_RELAY_ONLY" => s.camera_relay_only.as_ref().ok_or(VarError::NotPresent)?,
        "CAMERA_CLOUDFLARE_TURN_KEY_ID" => s
            .camera_cloudflare_turn_key_id
            .as_ref()
            .ok_or(VarError::NotPresent)?,
        "CAMERA_CLOUDFLARE_TURN_API_TOKEN" => s
            .camera_cloudflare_turn_api_token
            .as_ref()
            .ok_or(VarError::NotPresent)?,
        "GEOCODER_PROVIDER" => s.geocoder_provider.as_ref().ok_or(VarError::NotPresent)?,
        "GEOCODER_URL" => s.geocoder_url.as_ref().ok_or(VarError::NotPresent)?,
        "GEOCODER_API_KEY" => s.geocoder_api_key.as_ref().ok_or(VarError::NotPresent)?,
        "REDIS_URL" => s.redis_url.as_ref().ok_or(VarError::NotPresent)?,
        _ => return Err(VarError::NotPresent),
    };
    Ok(value.clone())
}

#[cfg(test)]
mod tests {
    use super::matches_webkitgtk_desktop;

    #[test]
    fn http_auth_requires_the_packaged_linux_desktop_endpoints() {
        let addr = "127.0.0.1:3000";
        let window = Some("http://localhost:3000/index");
        assert_eq!(
            matches_webkitgtk_desktop(addr, window),
            cfg!(all(
                target_os = "linux",
                target_arch = "x86_64",
                target_env = "gnu"
            ))
        );
        for (bind, url) in [
            (addr, None),
            ("0.0.0.0:3000", window),
            ("192.0.2.1:3000", window),
            ("127.0.0.1:3001", window),
            (addr, Some("https://localhost:3000/index")),
            (addr, Some("http://localhost:3001/index")),
            (addr, Some("http://localhost.example.org:3000/index")),
            (addr, Some("http://localhost:3000/other")),
        ] {
            assert!(!matches_webkitgtk_desktop(bind, url), "{bind} {url:?}");
        }
    }
}
