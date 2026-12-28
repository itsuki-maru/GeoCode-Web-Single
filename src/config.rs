use once_cell::sync::Lazy;
use std::env;
use std::str::FromStr;

const MIB: usize = 1024 * 1024;
const MIN_UPLOAD_MIB: usize = 100;
const POSTER_MIB: usize = 5;
// 動画ポスターと multipart の境界・ヘッダーに使う容量は主ファイルと別枠にする。
const UPLOAD_OVERHEAD_MIB: usize = POSTER_MIB + 1;
pub(crate) const MAX_POSTER_FILE_SIZE_BYTES: usize = POSTER_MIB * MIB;

#[derive(Debug, Clone, Copy, serde::Serialize, serde::Deserialize)]
#[serde(from = "serde_json::Value", into = "String")]
pub struct UploadLimits {
    file_mib: usize,
}

impl Default for UploadLimits {
    fn default() -> Self {
        Self {
            file_mib: MIN_UPLOAD_MIB,
        }
    }
}

// 設定 JSON は他の容量設定と同じ文字列で保存し、手入力の整数も受け付ける。
impl From<serde_json::Value> for UploadLimits {
    fn from(value: serde_json::Value) -> Self {
        match value {
            serde_json::Value::String(raw) => Self::parse(&raw),
            serde_json::Value::Number(number) => Self::parse(&number.to_string()),
            _ => Self::invalid(),
        }
    }
}

impl From<UploadLimits> for String {
    fn from(limits: UploadLimits) -> Self {
        limits.file_mib.to_string()
    }
}

impl UploadLimits {
    fn invalid() -> Self {
        // 設定 JSON はログ初期化より前に読み込まれる。
        eprintln!("警告: max_upload_file_size_mb が不正なため {MIN_UPLOAD_MIB} MiB を使用します。");
        Self::default()
    }

    fn parse(raw: &str) -> Self {
        // ブラウザーの安全な整数とサーバーの usize の両方で要求全体をバイト表現できること。
        let max_bytes = usize::try_from((1u64 << 53) - 1).unwrap_or(usize::MAX);
        let allowed = MIN_UPLOAD_MIB..=max_bytes / MIB - UPLOAD_OVERHEAD_MIB;
        let raw = raw.trim_ascii();
        match raw.parse::<usize>() {
            Ok(file_mib) if !raw.starts_with('+') && allowed.contains(&file_mib) => {
                Self { file_mib }
            },
            _ => Self::invalid(),
        }
    }

    pub fn file_mib(self) -> usize {
        self.file_mib
    }

    pub fn file_bytes(self) -> usize {
        self.file_mib * MIB
    }

    pub fn request_mib(self) -> usize {
        self.file_mib + UPLOAD_OVERHEAD_MIB
    }

    pub fn request_bytes(self) -> usize {
        self.request_mib() * MIB
    }
}

pub struct Config {
    pub local_tiles: crate::local_tiles::config::LocalTileConfig,
    pub geocoder: crate::geocoding::GeocoderConfig,
    pub app_title: String,
    pub database_path: String,
    pub database_url: String,
    pub access_token_exp_minutes: i64,
    pub refresh_token_exp_minutes: i64,
    pub secret_key: String,
    pub admin_user_name: String,
    pub admin_user_password: String,
    pub failed_count: String,
    pub next_challenge_minutes: String,
    pub challenge_limit_start: String,
    pub images_path: String,
    pub upload_file_path: String,
    pub upload_limits: UploadLimits,
    pub cache_control: String,
    pub secure_cookie: bool,
    pub service_name: String,
    pub allow_user_create_account: bool,
    pub allow_user_update_password: bool,
    pub allow_origins: String,
    pub http_image_allowed_origins: Vec<String>,
    pub vector_tile_allowed_origins: Vec<String>,
    pub redis_url: Option<String>,
    pub redis_connect_timeout_seconds: u64,
    pub tile_cache_ttl_seconds: u64,
    pub tile_cache_namespace: String,
    pub marker_form_storage_quota_bytes: i64,
    pub live_location_history_enabled: bool,
    pub live_location_upload_interval_seconds: u64,
    pub live_location_stale_seconds: i64,
    pub live_location_offline_seconds: i64,
    pub live_map_snapshot_cache_seconds: u64,
    pub live_map_viewer_session_minutes: i64,
    pub live_map_password_attempt_limit: i32,
    pub live_map_password_window_minutes: i64,
}

// iPad はプロセス環境を変更せず、待受ポートが確定してから一度だけ設定を渡す。
// Windows の起動・既存テストは従来どおり初回参照時に環境変数を読み取る。
pub struct RuntimeConfig(std::sync::OnceLock<Config>);
pub static CONFIG: RuntimeConfig = RuntimeConfig(std::sync::OnceLock::new());

impl std::ops::Deref for RuntimeConfig {
    type Target = Config;

    fn deref(&self) -> &Config {
        #[cfg(target_os = "ios")]
        return self.0.get().expect("端末内設定が未初期化です");
        #[cfg(not(target_os = "ios"))]
        self.0.get().unwrap_or_else(|| &ENV_CONFIG)
    }
}

#[cfg(any(target_os = "ios", test))]
pub(crate) fn install_device_config(config: Config) -> Result<(), String> {
    CONFIG
        .0
        .set(config)
        .map_err(|_| "端末内設定は初期化済みです。".into())
}

pub(crate) fn on_device() -> bool {
    CONFIG.0.get().is_some()
}

static ENV_CONFIG: Lazy<Config> = Lazy::new(|| Config {
    local_tiles: crate::local_tiles::config::LocalTileConfig::from_env()
        .unwrap_or_else(|message| panic!("Invalid local tile configuration: {message}")),
    geocoder: crate::geocoding::GeocoderConfig::from_values(
        env::var("GEOCODER_PROVIDER").ok().as_deref(),
        env::var("GEOCODER_URL").ok().as_deref(),
        env::var("GEOCODER_API_KEY").ok().as_deref(),
    )
    .unwrap_or_else(|message| panic!("Invalid geocoder configuration: {message}")),
    app_title: env::var("APP_TITLE").expect("APP_TITLE must be set"),
    database_path: env::var("CREATEDATABASE_PATH").expect("CREATEDATABASE_PATH must be set."),
    database_url: env::var("DATABASE_URL").expect("DATABASE_URL must be set."),
    access_token_exp_minutes: env::var("ACCESS_TOKEN_EXP_MINUTUES")
        .expect("ACCESS_TOKEN_EXP_HOURS must be set.")
        .parse::<i64>()
        .expect("Failed Count Parse Error."),
    refresh_token_exp_minutes: env::var("REFRESH_TOKEN_EXP_MINUTUES")
        .expect("REFRESH_TOKEN_EXP_MINUTUES must be set.")
        .parse::<i64>()
        .expect("Failed Count Parse Error."),
    secret_key: get_required_secret("SECRET_KEY", 32),
    admin_user_name: env::var("ADMIN_USERNAME").expect("ADMIN_USERNAME must be set."),
    // デスクトップ版は導入容易性を優先し、初期値 `geocodeweb`（10文字）を許可する。
    admin_user_password: get_required_secret("ADMIN_PASSWORD", 8),
    failed_count: env::var("FAILED_ACCOUNT_LOCK").expect("FAILED_ACCOUNT_LOCK must be set."),
    next_challenge_minutes: env::var("NEXT_CHALLENGE_MINUTES")
        .expect("NEXT_CHALLENGE_MINUTES must be set."),
    challenge_limit_start: env::var("CHALLENGE_LIMIT_TIME_FAILEDCOUNT")
        .expect("CHALLENGE_LIMIT_TIME_FAILEDCOUNT must be set."),
    images_path: env::var("IMAGE_FILES_PATH").expect("IMAGE_FILES_PATH must be set"),
    upload_file_path: env::var("UPLOAD_FILE_PATH").expect("UPLOAD_FILE_PATH must be set"),
    upload_limits: env::var("MAX_UPLOAD_FILE_SIZE_MB")
        .map(|raw| UploadLimits::parse(&raw))
        .unwrap_or_default(),
    cache_control: get_cache_control_from_env().to_header_value(),
    secure_cookie: env::var("SECURE_COOKIE")
        .expect("SECURE_COOKIE must be set")
        .parse::<bool>()
        .expect("SECURE_COOKIE Parse Error."),
    service_name: env::var("SERVICE_NAME").expect("SERVICE_NAME must be set"),
    allow_user_create_account: env::var("ALLOW_USER_CREATE_ACCOUNT")
        .expect("ALLOW_USER_CREATE_ACCOUNT must be set")
        .parse::<bool>()
        .expect("ALLOW_USER_CREATE_ACCOUNT Parse Error."),
    allow_user_update_password: env::var("ALLOW_USER_UPDATE_PASSWORD")
        .expect("ALLOW_USER_UPDATE_PASSWORD must be set")
        .parse::<bool>()
        .expect("Failed Parse Error."),
    allow_origins: env::var("ALLOW_ORIGINS").expect("ALLOW_ORIGINS must be set"),
    http_image_allowed_origins: parse_http_image_allowed_origins(
        env::var("HTTP_IMAGE_ALLOWED_ORIGINS").ok().as_deref(),
    )
    .unwrap_or_else(|message| panic!("Invalid HTTP_IMAGE_ALLOWED_ORIGINS: {message}")),
    vector_tile_allowed_origins: parse_vector_tile_allowed_origins(
        env::var("VECTOR_TILE_ALLOWED_ORIGINS").ok().as_deref(),
    )
    .unwrap_or_else(|message| panic!("Invalid VECTOR_TILE_ALLOWED_ORIGINS: {message}")),
    redis_url: env::var("REDIS_URL").ok(),
    redis_connect_timeout_seconds: env::var("REDIS_CONNECT_TIMEOUT_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(3),
    tile_cache_ttl_seconds: env::var("TILE_CACHE_TTL_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(604800),
    tile_cache_namespace: env::var("TILE_CACHE_NAMESPACE")
        .unwrap_or_else(|_| "default".to_string()),
    marker_form_storage_quota_bytes: env::var("MARKER_FORM_STORAGE_QUOTA_BYTES")
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(1024 * 1024 * 1024),
    live_location_history_enabled: parse_history_enabled(
        env::var("LIVE_LOCATION_HISTORY_ENABLED").ok().as_deref(),
    )
    .expect("LIVE_LOCATION_HISTORY_ENABLED must be true or false"),
    live_location_upload_interval_seconds: env::var("LIVE_LOCATION_UPLOAD_INTERVAL_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(5),
    live_location_stale_seconds: env::var("LIVE_LOCATION_STALE_SECONDS")
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(20),
    live_location_offline_seconds: env::var("LIVE_LOCATION_OFFLINE_SECONDS")
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(120),
    live_map_snapshot_cache_seconds: env::var("LIVE_MAP_SNAPSHOT_CACHE_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(2),
    live_map_viewer_session_minutes: env::var("LIVE_MAP_VIEWER_SESSION_MINUTES")
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(720),
    live_map_password_attempt_limit: env::var("LIVE_MAP_PASSWORD_ATTEMPT_LIMIT")
        .ok()
        .and_then(|value| value.parse::<i32>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(5),
    live_map_password_window_minutes: env::var("LIVE_MAP_PASSWORD_WINDOW_MINUTES")
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(10),
});

fn get_required_secret(name: &str, minimum_length: usize) -> String {
    let value = env::var(name).unwrap_or_else(|_| panic!("{name} must be set."));
    if !cfg!(debug_assertions)
        && (value.chars().count() < minimum_length
            || value.starts_with("CHANGE_ME_")
            || matches!(value.as_str(), "TESTPASS" | "SEACRET-KEY" | "P@ssw0rd"))
    {
        panic!("{name} must be a non-default secret with at least {minimum_length} characters.");
    }
    value
}
#[derive(Debug)]
pub enum CacheControl {
    Public,
    Private(Option<u64>), // max-age（秒）を指定可能
    NoStore,
    NoCache,
}

impl FromStr for CacheControl {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let lower = s.trim().to_lowercase();
        if lower == "public" {
            Ok(CacheControl::Public)
        } else if lower.starts_with("private") {
            // 設定例: private、private=max-age=3600
            if let Some(pos) = lower.find("max-age=") {
                let value = &lower[pos + 8..];
                let secs = value
                    .parse::<u64>()
                    .map_err(|e| format!("Invalid max-age value: {}", e))?;
                Ok(CacheControl::Private(Some(secs)))
            } else {
                Ok(CacheControl::Private(None))
            }
        } else if lower == "no-store" {
            Ok(CacheControl::NoStore)
        } else if lower == "no-cache" {
            Ok(CacheControl::NoCache)
        } else {
            Err(format!("Unknown cache control: {}", s))
        }
    }
}

impl CacheControl {
    pub fn to_header_value(&self) -> String {
        match self {
            CacheControl::Public => "public".to_string(),
            CacheControl::Private(Some(age)) => format!("private, max-age={}", age),
            CacheControl::Private(None) => "private".to_string(),
            CacheControl::NoStore => "no-store".to_string(),
            CacheControl::NoCache => "no-cache".to_string(),
        }
    }
}

fn get_cache_control_from_env() -> CacheControl {
    let default = "no-store".to_string();
    let value = env::var("CACHE_CONTROL").unwrap_or(default);
    CacheControl::from_str(&value).unwrap_or(CacheControl::NoStore)
}

fn parse_history_enabled(value: Option<&str>) -> Result<bool, std::str::ParseBoolError> {
    value.unwrap_or("false").parse()
}

#[cfg(test)]
mod history_config_tests {
    use super::parse_history_enabled;

    #[test]
    fn history_requires_explicit_true() {
        assert_eq!(parse_history_enabled(None), Ok(false));
        assert_eq!(parse_history_enabled(Some("false")), Ok(false));
        assert_eq!(parse_history_enabled(Some("true")), Ok(true));
        assert!(parse_history_enabled(Some("yes")).is_err());
        assert!(parse_history_enabled(Some("")).is_err());
    }
}

// URLパーサーによるパス・制御文字・非標準のIP表記の暗黙的な正規化を避けるため、
// ホストとポートの部分を直接解析する。
pub(crate) fn parse_http_image_allowed_origins(value: Option<&str>) -> Result<Vec<String>, String> {
    let value = value.unwrap_or("").trim();
    if value.is_empty() {
        return Ok(Vec::new());
    }
    let mut origins = Vec::new();
    for (index, entry) in value.split(',').enumerate() {
        let invalid = || {
            format!(
                "entry {} must be http://IPv4[:port] (port 1-65535)",
                index + 1
            )
        };
        let authority = entry.trim().strip_prefix("http://").ok_or_else(invalid)?;
        let (host, port) = match authority.split_once(':') {
            Some((host, port)) => {
                if port.is_empty() || !port.bytes().all(|c| c.is_ascii_digit()) {
                    return Err(invalid());
                }
                let port = port.parse::<u16>().map_err(|_| invalid())?;
                if port == 0 {
                    return Err(invalid());
                }
                (host, port)
            },
            None => (authority, 80),
        };
        let ip = host.parse::<std::net::Ipv4Addr>().map_err(|_| invalid())?;
        let origin = if port == 80 {
            format!("http://{ip}")
        } else {
            format!("http://{ip}:{port}")
        };
        if !origins.contains(&origin) {
            origins.push(origin);
        }
    }
    Ok(origins)
}

#[cfg(test)]
mod http_image_config_tests {
    use super::parse_http_image_allowed_origins as parse;

    #[test]
    fn optional_origins_are_normalized_and_deduplicated() {
        assert!(parse(None).unwrap().is_empty());
        assert!(parse(Some("  ")).unwrap().is_empty());
        assert_eq!(
            parse(Some(
                " http://192.168.1.20, http://192.168.1.20:80,http://192.168.1.21:8080 "
            ))
            .unwrap(),
            vec!["http://192.168.1.20", "http://192.168.1.21:8080"]
        );
    }

    #[test]
    fn invalid_origins_cannot_widen_the_policy() {
        for value in [
            "http:",
            "https://192.168.1.20",
            "http://camera.local",
            "http://*",
            "http://192.168.1.20/",
            "http://192.168.1.20/stream",
            "http://user@192.168.1.20",
            "http://192.168.1.20?x=1",
            "http://192.168.1.20#x",
            "http://192.168.1.20; script-src *",
            "http://192.168.1.20\r\nX-Test: yes",
            "http://192.168.1.20\\x",
            "http://192.168.1.20:",
            "http://192.168.1.20:0",
            "http://192.168.1.20:65536",
            "http://192.168.1.20:*",
            "http://192.168.1.20,,http://192.168.1.21",
            "http://127.1",
            "http://[::1]",
        ] {
            assert!(parse(Some(value)).is_err(), "accepted {value:?}");
        }
    }
}

pub(crate) fn parse_vector_tile_allowed_origins(
    value: Option<&str>,
) -> Result<Vec<String>, String> {
    let mut origins = Vec::new();
    let value = value.unwrap_or("").trim();
    if value.is_empty() {
        return Ok(origins);
    }
    for (index, entry) in value.split(',').enumerate() {
        let entry = entry.trim();
        let invalid = || {
            format!(
                "entry {} must be an HTTPS origin without credentials, path, query or fragment",
                index + 1
            )
        };
        if entry.is_empty()
            || entry.contains(['*', '\'', '"', '\\'])
            || entry.chars().any(char::is_whitespace)
        {
            return Err(invalid());
        }
        let url = reqwest::Url::parse(entry).map_err(|_| invalid())?;
        if url.scheme() != "https"
            || !url.host_str().is_some_and(|host| {
                host.bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b".-_:[]".contains(&byte))
            })
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
        {
            return Err(invalid());
        }
        let origin = url.origin().ascii_serialization();
        if !origins.contains(&origin) {
            origins.push(origin);
        }
    }
    Ok(origins)
}

#[cfg(test)]
mod vector_tile_config_tests {
    use super::parse_vector_tile_allowed_origins as parse;
    /// 許可一覧の省略・既定ポート・重複を正規化する。
    #[test]
    fn origins_are_optional_normalized_and_deduplicated() {
        assert!(parse(None).unwrap().is_empty());
        assert_eq!(
            parse(Some(
                " https://tiles.example:443/,https://tiles.example,https://fonts.example:8443 "
            ))
            .unwrap(),
            vec!["https://tiles.example", "https://fonts.example:8443"]
        );
    }
    /// ワイルドカードや不正URLによる接続許可の拡張を拒否する。
    #[test]
    fn origins_cannot_inject_directives_or_allow_unrestricted_connections() {
        for input in [
            "*",
            "https:",
            "http://tiles.example",
            "https://*.example",
            "https://user@tiles.example",
            "https://tiles.example/a",
            "https://tiles.example?q=1",
            "https://tiles.example#x",
            "https://tiles.example;worker-src",
            "https://tiles.example%3bworker-src",
            "https://tiles.example; connect-src *",
            "https://tiles.exa\nmple",
            "https://tiles.example,,https://fonts.example",
        ] {
            assert!(parse(Some(input)).is_err(), "{input:?}");
        }
    }
}
