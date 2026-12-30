use crate::{config::CONFIG, tile_settings::TileSettings};
use axum::{
    body::Body,
    extract::Request,
    http::{HeaderValue, Method, Response, StatusCode, header},
    middleware::Next,
};
use std::sync::Arc;

const PRODUCTION_CONTENT_SECURITY_POLICY: &str = "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self' https://cloudflareinsights.com https://www.jma.go.jp; manifest-src 'self' https://geocode-web-mobile-app.pages.dev; frame-src 'self' https://www.youtube-nocookie.com; font-src 'self' data: https://fonts.gstatic.com; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'";

// Spark の WebAssembly と Blob Worker は SPZ の専用画面でのみ許可する。
const PRODUCTION_SPZ_CONTENT_SECURITY_POLICY: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'";

#[derive(Clone, Copy)]
pub(crate) struct SpzViewerDocument;

// GLTFLoader の埋め込み画像は Blob URL または data URL から読み込む。外部ホストは許可しない。
const PRODUCTION_GLB_CONTENT_SECURITY_POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; img-src blob: data:; connect-src 'self' blob: data:; worker-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'";

#[derive(Clone, Copy)]
pub(crate) struct GlbViewerDocument;

// MOV 変換は専用 Worker の中だけで実行する。シングルスレッド版では子 Worker は不要。
const MOV_WORKER_CONTENT_SECURITY_POLICY: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

#[derive(Clone, Copy)]
pub(crate) struct MovFfmpegWorker;

fn media_content_security_policy(response: &Response<Body>) -> Option<HeaderValue> {
    if response.status() != StatusCode::OK {
        return None;
    }
    if response.extensions().get::<MovFfmpegWorker>().is_some() {
        Some(HeaderValue::from_static(MOV_WORKER_CONTENT_SECURITY_POLICY))
    } else if response.extensions().get::<SpzViewerDocument>().is_some() {
        Some(HeaderValue::from_static(
            PRODUCTION_SPZ_CONTENT_SECURITY_POLICY,
        ))
    } else if response.extensions().get::<GlbViewerDocument>().is_some() {
        Some(HeaderValue::from_static(
            PRODUCTION_GLB_CONTENT_SECURITY_POLICY,
        ))
    } else {
        None
    }
}

fn build_content_security_policy(origins: &[String]) -> HeaderValue {
    let base = PRODUCTION_CONTENT_SECURITY_POLICY;
    let policy = if origins.is_empty() {
        base.to_string()
    } else {
        base.replace(
            "img-src 'self' data: blob: https:;",
            &format!("img-src 'self' data: blob: https: {};", origins.join(" ")),
        )
    };
    HeaderValue::from_str(&policy).expect("validated image origins must form a valid CSP header")
}

fn with_vector_tile_policy(policy: &HeaderValue, origins: &[String]) -> HeaderValue {
    let mut value = policy.to_str().expect("valid CSP").to_owned();
    if !origins.is_empty() {
        value = value.replace(
            "connect-src 'self' https://cloudflareinsights.com https://www.jma.go.jp;",
            &format!(
                "connect-src 'self' https://cloudflareinsights.com https://www.jma.go.jp {};",
                origins.join(" ")
            ),
        );
    }
    value.push_str("; worker-src 'self'");
    HeaderValue::from_str(&value).expect("validated vector origins must form a valid CSP header")
}

pub fn content_security_policy() -> &'static HeaderValue {
    static POLICY: once_cell::sync::Lazy<HeaderValue> = once_cell::sync::Lazy::new(|| {
        content_security_policy_for_origins(
            &CONFIG.http_image_allowed_origins,
            &CONFIG.vector_tile_allowed_origins,
        )
    });
    &POLICY
}

pub fn content_security_policy_for_origins(
    image_origins: &[String],
    vector_origins: &[String],
) -> HeaderValue {
    with_vector_tile_policy(
        &build_content_security_policy(image_origins),
        vector_origins,
    )
}

pub async fn security_headers_and_origin(req: Request, next: Next) -> Response<Body> {
    // マイクは認証済みの親画面と別画面地図だけで使い、公開地図には許可しない。
    let microphone_allowed = matches!(req.uri().path(), "/index" | "/map-another");
    let ai_response = req.uri().path().starts_with("/ai/")
        || req.uri().path() == "/admin/ai-settings"
        || req.uri().path().starts_with("/admin/ai-settings/");
    if is_state_changing(req.method()) {
        if let Some(origin) = req
            .headers()
            .get(header::ORIGIN)
            .and_then(|value| value.to_str().ok())
        {
            let host = req
                .headers()
                .get(header::HOST)
                .and_then(|value| value.to_str().ok());
            if !origin_is_allowed(origin, host) {
                return Response::builder()
                    .status(StatusCode::FORBIDDEN)
                    .header(header::CACHE_CONTROL, "no-store")
                    .body(Body::from("Forbidden origin"))
                    .expect("valid forbidden response");
            }
        }
    }

    let tile_policy = req
        .extensions()
        .get::<Arc<TileSettings>>()
        .map(|settings| settings.snapshot().vector_policy);
    let mut response = next.run(req).await;
    // パスでは判定せず、専用 HTML や変換 Worker の配信に成功した応答だけを識別する。
    let policy = media_content_security_policy(&response)
        .or(tile_policy)
        .unwrap_or_else(|| content_security_policy().clone());
    let headers = response.headers_mut();
    if ai_response {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    headers.insert("X-Frame-Options", HeaderValue::from_static("SAMEORIGIN"));
    headers.insert(
        "Permissions-Policy",
        HeaderValue::from_static(if microphone_allowed {
            "camera=(), microphone=(self), geolocation=(self)"
        } else {
            "camera=(), microphone=(), geolocation=(self)"
        }),
    );
    headers.insert(header::CONTENT_SECURITY_POLICY, policy);
    if CONFIG.secure_cookie {
        headers.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000; includeSubDomains"),
        );
    }
    response
}

fn is_state_changing(method: &Method) -> bool {
    matches!(
        *method,
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    )
}

fn origin_is_allowed(origin: &str, host: Option<&str>) -> bool {
    let configured = CONFIG
        .allow_origins
        .split(',')
        .map(str::trim)
        .any(|allowed| !allowed.is_empty() && allowed == origin);
    if configured {
        return true;
    }

    let Some(host) = host else {
        return false;
    };
    origin == format!("https://{host}") || origin == format!("http://{host}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mov_worker_allows_only_same_origin_and_wasm_on_success() {
        let mut response = Response::new(Body::empty());
        assert!(media_content_security_policy(&response).is_none());
        response.extensions_mut().insert(MovFfmpegWorker);
        let policy = media_content_security_policy(&response).unwrap();
        let directives: Vec<_> = policy.to_str().unwrap().split("; ").collect();
        assert!(directives.contains(&"default-src 'none'"));
        assert!(directives.contains(&"script-src 'self' 'wasm-unsafe-eval'"));
        assert!(directives.contains(&"connect-src 'self'"));
        assert!(directives.contains(&"worker-src 'none'"));
        assert!(directives.contains(&"frame-ancestors 'none'"));
        *response.status_mut() = StatusCode::NOT_FOUND;
        assert!(media_content_security_policy(&response).is_none());
    }

    #[test]
    fn spz_policy_limits_scripts_workers_and_frame_ancestors() {
        let mut response = Response::new(Body::empty());
        response.extensions_mut().insert(SpzViewerDocument);
        let policy = media_content_security_policy(&response).unwrap();
        let directives: Vec<_> = policy.to_str().unwrap().split("; ").collect();
        assert!(directives.contains(&"default-src 'none'"));
        assert!(directives.contains(&"script-src 'self' 'wasm-unsafe-eval'"));
        assert!(directives.contains(&"worker-src 'self' blob:"));
        assert!(directives.contains(&"connect-src 'self'"));
        assert!(directives.contains(&"style-src 'self'"));
        assert!(directives.contains(&"frame-ancestors 'self'"));
        assert!(!PRODUCTION_CONTENT_SECURITY_POLICY.contains("'wasm-unsafe-eval'"));
        *response.status_mut() = StatusCode::NOT_FOUND;
        assert!(media_content_security_policy(&response).is_none());
    }

    #[test]
    fn glb_policy_allows_embedded_textures_only_for_the_viewer_document() {
        let mut response = Response::new(Body::empty());
        assert!(media_content_security_policy(&response).is_none());
        response.extensions_mut().insert(GlbViewerDocument);
        let policy = media_content_security_policy(&response).unwrap();
        let directives: Vec<_> = policy.to_str().unwrap().split("; ").collect();
        assert!(directives.contains(&"default-src 'none'"));
        assert!(directives.contains(&"script-src 'self'"));
        assert!(directives.contains(&"worker-src 'none'"));
        assert!(directives.contains(&"img-src blob: data:"));
        assert!(directives.contains(&"connect-src 'self' blob: data:"));
        assert!(directives.contains(&"frame-ancestors 'self'"));
        *response.status_mut() = StatusCode::NOT_FOUND;
        assert!(media_content_security_policy(&response).is_none());
    }

    #[test]
    fn csp_allows_same_origin_map_frames() {
        assert!(PRODUCTION_CONTENT_SECURITY_POLICY.contains("frame-src 'self'"));
    }

    #[test]
    fn csp_allows_nowcast_times_without_widening_other_connections() {
        assert_eq!(
            PRODUCTION_CONTENT_SECURITY_POLICY
                .split(';')
                .map(str::trim)
                .find(|part| part.starts_with("connect-src")),
            Some("connect-src 'self' https://cloudflareinsights.com https://www.jma.go.jp")
        );
    }

    #[test]
    fn csp_allows_configured_pwa_manifest_and_cloudflare_insights() {
        assert!(
            PRODUCTION_CONTENT_SECURITY_POLICY
                .contains("manifest-src 'self' https://geocode-web-mobile-app.pages.dev")
        );
        assert!(
            PRODUCTION_CONTENT_SECURITY_POLICY.contains(
                "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com"
            )
        );
        assert!(
            PRODUCTION_CONTENT_SECURITY_POLICY
                .contains("connect-src 'self' https://cloudflareinsights.com")
        );
    }
}
