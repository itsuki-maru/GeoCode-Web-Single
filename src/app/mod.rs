//! 端末内サーバー。Windows の通常起動・サーバー単体起動には組み込まない。
mod device;
mod recovery;
mod roads;
mod shell;
mod storage;
#[cfg(test)]
mod tests;

#[cfg(target_os = "ios")]
pub use shell::run;
use storage::is_configured;

use crate::{
    config::install_device_config,
    handler::account::refresh_token_handler,
    init::SetupForm,
    middleware::{
        cookie_validator::CookieValidator, extract_cookie_value,
        refresh_cookie_validator::RefreshCookieValidator, security::security_headers_and_origin,
    },
    router::{editor_routes, entry_routes},
};
use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::{Next, from_fn, from_fn_with_state},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use sqlx::SqlitePool;
use std::{io::Cursor, path::PathBuf, sync::Arc};
use tokio::sync::oneshot;
use uuid::Uuid;

const SESSION_COOKIE: &str = "app_session";
const POLICY: &str = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; frame-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'";

struct Endpoint {
    host: String,
    origin: String,
    session: String,
}

// localhost のポート番号だけでは別ブラウザーの要求と区別できない。
// WebView固有のセッションは認証前も必須。利用者のCookieは既存の層で別途確認する。
async fn authorize(
    State(endpoint): State<Arc<Endpoint>>,
    mut request: Request,
    next: Next,
) -> Response {
    let headers = request.headers();
    let same_origin = match headers.get(header::ORIGIN) {
        Some(origin) => origin == endpoint.origin.as_str(),
        None => matches!(*request.method(), Method::GET | Method::HEAD),
    };
    if !same_origin
        || headers
            .get(header::HOST)
            .is_none_or(|host| host != endpoint.host.as_str())
        || extract_cookie_value(headers, SESSION_COOKIE) != Some(endpoint.session.as_str())
    {
        return (
            StatusCode::FORBIDDEN,
            [(header::CACHE_CONTROL, "no-store")],
            "端末内のセッションを確認できません。アプリを終了して開き直してください。",
        )
            .into_response();
    }
    if request.uri().path() == "/app-init" {
        let local_routing = request
            .extensions()
            .get::<device::Files>()
            .and_then(|files| files.roads.as_ref())
            .is_some_and(|roads| roads.active().is_some());
        request.extensions_mut().insert(crate::model::Capabilities {
            offline: true,
            sharing: false,
            public_forms: false,
            live: false,
            external_services: false,
            portable_records: true,
            local_routing,
        });
    }
    let mut response = next.run(request).await;
    let viewer = response
        .extensions()
        .get::<crate::middleware::security::SpzViewerDocument>()
        .is_some()
        || response
            .extensions()
            .get::<crate::middleware::security::GlbViewerDocument>()
            .is_some();
    let headers = response.headers_mut();
    // GLB・SPZでは既存の専用CSPが同一オリジンと必要なWorkerだけを許可する。
    if !viewer {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(POLICY),
        );
    }
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(self), microphone=(), geolocation=(self)"),
    );
    response
}

// 地域パック導入前の投影・操作確認用。実在の地形に見える情報は描かない。
fn grid_png() -> Result<Bytes, String> {
    let mut png = Cursor::new(Vec::new());
    image::RgbImage::from_fn(256, 256, |x, y| {
        image::Rgb(if x == 0 || y == 0 {
            [173, 195, 199]
        } else if x % 32 == 0 || y % 32 == 0 {
            [207, 222, 223]
        } else {
            [235, 243, 242]
        })
    })
    .write_to(&mut png, image::ImageFormat::Png)
    .map_err(|error| error.to_string())?;
    Ok(png.into_inner().into())
}

fn build_router(
    pool: SqlitePool,
    endpoint: Arc<Endpoint>,
    files: device::Files,
    image_limit: usize,
) -> Result<Router, String> {
    let editor = editor_routes()
        .merge(crate::router::upload_routes(image_limit))
        .merge(device::routes())
        .layer(Extension(grid_png()?))
        .route(
            "/ai/capabilities",
            get(async || Json(serde_json::json!({"enabled":false}))),
        )
        .layer(CookieValidator);
    let routes = entry_routes()
        .merge(editor)
        .route(
            "/account/refresh",
            post(refresh_token_handler).layer(RefreshCookieValidator),
        )
        .route(
            "/tile-proxy-revision.js",
            get(async || {
                (
                    [(header::CONTENT_TYPE, "application/javascript")],
                    "window.__GEOCODE_TILE_PROXY_REVISION__ = null;",
                )
            }),
        )
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .layer(Extension(pool))
        .layer(Extension(
            crate::build_tera_extension().map_err(|err| err.to_string())?,
        ))
        .layer(from_fn(security_headers_and_origin))
        .layer(from_fn_with_state(endpoint, authorize))
        .layer(Extension(files));
    Ok(routes)
}

struct OfflineApp {
    endpoint: Arc<Endpoint>,
    // 送信側を破棄すると待受を終了し、処理中のリクエストを待ってからDBを閉じる。
    _shutdown: oneshot::Sender<()>,
}

impl OfflineApp {
    async fn start(root: PathBuf, setup: Option<SetupForm>) -> Result<Self, String> {
        let pool = storage::open(&root, setup).await?;
        let files = device::Files::open(root.clone()).await?;
        let listener = storage::listen(&root).await?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let host = listener
            .local_addr()
            .map_err(|e| e.to_string())?
            .to_string();
        let endpoint = Arc::new(Endpoint {
            origin: format!("http://{host}"),
            host,
            session: Uuid::new_v4().simple().to_string(),
        });
        let config = crate::init::device_config(&root, &endpoint.origin)?;
        let routes = build_router(
            pool.clone(),
            endpoint.clone(),
            files,
            config.upload_limits.request_bytes(),
        )?;
        install_device_config(config)?;
        if storage::remember_port(&root, port).is_err() {
            tracing::warn!("次回の待受ポートを記録できません。");
        }
        if crate::portable_records::recover(&pool).await.is_err() {
            tracing::warn!("中断した記録の回収を取り込み時に再試行します。");
        }
        let (shutdown, stopped) = oneshot::channel();
        tokio::spawn(async move {
            if let Err(error) = axum::serve(listener, routes)
                .with_graceful_shutdown(async move {
                    let _ = stopped.await;
                })
                .await
            {
                tracing::error!(%error, "端末内サーバーが停止しました");
            }
            pool.close().await;
        });
        Ok(Self {
            endpoint,
            _shutdown: shutdown,
        })
    }

    fn origin(&self) -> &str {
        &self.endpoint.origin
    }

    fn session(&self) -> &str {
        &self.endpoint.session
    }
}
