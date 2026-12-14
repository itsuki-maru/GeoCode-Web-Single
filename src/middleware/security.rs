use crate::{config::CONFIG, tile_settings::TileSettings};
use axum::{
    body::Body,
    extract::Request,
    http::{HeaderValue, Method, Response, StatusCode, header},
    middleware::Next,
};
use std::sync::Arc;

const CONTENT_SECURITY_POLICY: &str = "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self' https://cloudflareinsights.com https://www.jma.go.jp; manifest-src 'self' https://geocode-web-mobile-app.pages.dev; frame-src 'self' https://www.youtube-nocookie.com; font-src 'self' data: https://fonts.gstatic.com; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'";

fn build_content_security_policy(origins: &[String]) -> HeaderValue {
    let base = CONTENT_SECURITY_POLICY;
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
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        tile_policy.unwrap_or_else(|| content_security_policy().clone()),
    );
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
    use super::CONTENT_SECURITY_POLICY;

    #[test]
    fn csp_allows_same_origin_map_frames() {
        assert!(CONTENT_SECURITY_POLICY.contains("frame-src 'self'"));
    }

    #[test]
    fn csp_allows_nowcast_times_without_widening_other_connections() {
        assert_eq!(
            CONTENT_SECURITY_POLICY
                .split(';')
                .map(str::trim)
                .find(|part| part.starts_with("connect-src")),
            Some("connect-src 'self' https://cloudflareinsights.com https://www.jma.go.jp")
        );
    }

    #[test]
    fn csp_allows_configured_pwa_manifest_and_cloudflare_insights() {
        assert!(
            CONTENT_SECURITY_POLICY
                .contains("manifest-src 'self' https://geocode-web-mobile-app.pages.dev")
        );
        assert!(
            CONTENT_SECURITY_POLICY.contains(
                "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com"
            )
        );
        assert!(
            CONTENT_SECURITY_POLICY.contains("connect-src 'self' https://cloudflareinsights.com")
        );
    }
}
