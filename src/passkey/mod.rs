//! WebAuthn は環境ごとに固定した一つの RP とオリジンだけを扱う。
mod assertion;
mod flow;
mod manage;
mod startup;

pub(crate) use manage::passkey_revision;
use startup::configured_site;
pub use startup::{check_config, expire_challenges};
pub(crate) use startup::{validate_maintenance_origin, validate_setup};

use crate::{
    auth::{refresh_access_token, with_auth_cookies},
    config::CONFIG,
    error::AppError,
    middleware::cookie_validator::CookieValidator,
};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Request},
    http::{Method, StatusCode, header},
    middleware::{Next, from_fn},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use sqlx::SqlitePool;
use std::{net::IpAddr, time::Duration};
use uuid::Uuid;
use webauthn_rs::prelude::Webauthn;

const MAX_KEYS: usize = 5;
type Result<T> = std::result::Result<T, AppError>;

struct Site {
    rp: String,
    origin: String,
    webauthn: Webauthn,
    proxy: Option<IpAddr>,
}

pub(crate) fn rp_id() -> Option<&'static str> {
    configured_site().map(|s| s.rp.as_str())
}
pub(crate) fn origin() -> Option<&'static str> {
    configured_site().map(|s| s.origin.as_str())
}
fn site() -> Result<&'static Site> {
    configured_site().ok_or(AppError::NotFound)
}
fn denied() -> AppError {
    AppError::Unauthorized("Unauthorized".into())
}
fn forbidden() -> AppError {
    AppError::Forbidden("Forbidden".into())
}

// 署名対象の clientDataJSON でも、埋め込みと別オリジンからの操作を拒否する。
fn check_client_data(data: &[u8]) -> Result<()> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ClientData {
        origin: String,
        #[serde(default)]
        cross_origin: bool,
        top_origin: Option<String>,
    }
    let client: ClientData = serde_json::from_slice(data).map_err(|_| denied())?;
    if client.cross_origin || client.top_origin.is_some() || client.origin != site()?.origin {
        return Err(denied());
    }
    Ok(())
}

// SQLite の旧ユーザー ID は任意の文字列。WebAuthn の登録時と照合時に同じ
// ハンドルを用い、DB の検索には元の文字列を使う。表記違いの ID も区別する。
fn user_handle(user: &str) -> Uuid {
    if let Ok(uuid) = Uuid::parse_str(user) {
        if user == uuid.to_string() {
            return uuid;
        }
    }
    use sha2::{Digest, Sha256};
    let hash = Sha256::new()
        .chain_update(b"geocode-user-handle-v1\0")
        .chain_update(user.as_bytes())
        .finalize();
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&hash[..16]);
    uuid::Builder::from_custom_bytes(bytes).into_uuid()
}

fn session(response: Response, user: &str, version: i64) -> Result<Response> {
    let tokens = refresh_access_token(user.to_owned(), version)
        .map_err(|_| AppError::InternalServerError)?;
    with_auth_cookies(response, &tokens.access_token, &tokens.refresh_token)
}

pub(crate) fn routes() -> Router {
    let mut routes = Router::new()
        .route("/account/passkeys", get(manage::list))
        .route(
            "/account/passkeys/register/start",
            post(manage::register_start),
        )
        .route(
            "/account/passkeys/register/finish",
            post(manage::register_finish),
        )
        .route("/account/passkeys/remove", post(manage::remove))
        .route("/account/passkeys/reauth/start", post(manage::reauth_start))
        .route("/account/password-login", put(manage::self_policy))
        .route(
            "/admin/users/{user_id}/password-login",
            put(manage::admin_policy),
        )
        .route(
            "/admin/users/{user_id}/passkeys/revoke-all",
            post(manage::revoke_all),
        );
    if CONFIG.allow_user_update_password {
        routes = routes.route(
            "/account/passkeys/password-update",
            post(manage::password_update),
        );
    }
    routes
        .layer(CookieValidator)
        .route(
            "/account/passkeys/login/start",
            post(assertion::login_start),
        )
        .route(
            "/account/passkeys/login/finish",
            post(assertion::login_finish),
        )
        .layer(DefaultBodyLimit::max(128 * 1024))
        .layer(from_fn(guard))
}

async fn guard(req: Request, next: Next) -> Response {
    let route = req
        .extensions()
        .get::<axum::extract::MatchedPath>()
        .map(|p| p.as_str());
    let recovery = matches!(
        (req.method(), route),
        (&Method::PUT, Some("/admin/users/{user_id}/password-login"))
            | (
                &Method::POST,
                Some("/admin/users/{user_id}/passkeys/revoke-all")
            )
    );
    let mut origins = req.headers().get_all(header::ORIGIN).iter();
    let allowed = match origins.next() {
        None => req.method() == Method::GET,
        Some(value) => {
            value.to_str().ok().is_some_and(|s| {
                if let Some(expected) = origin() {
                    return s == expected;
                }
                // WebAuthn 停止時も管理者の個別復旧だけは維持する。
                recovery
                    && s != "null"
                    && !s.is_empty()
                    && CONFIG.allow_origins.split(',').any(|v| v.trim() == s)
            }) && origins.next().is_none()
        },
    };
    let mut response = if origin().is_none() && !recovery {
        AppError::NotFound.into_response()
    } else if !allowed {
        forbidden().into_response()
    } else {
        let result = next.run(req).await;
        // JSONのデコードエラーに入力値を含めない。
        match result.status() {
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => {
                AppError::BadRequest.into_response()
            },
            _ => result,
        }
    };
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response
}

pub fn start_cleanup(pool: SqlitePool) {
    tokio::spawn(async move {
        // 一度に削除する件数を制限し、長時間の書き込みロックを避ける。
        let mut interval = tokio::time::interval(Duration::from_secs(60));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            if pool.is_closed() {
                break;
            }
            if crate::auth::attempts::cleanup(&pool).await.is_err() {
                tracing::warn!("Authentication attempt cleanup failed");
            }
            for sql in [
                "DELETE FROM passkey_challenge WHERE id IN (
                    SELECT id FROM passkey_challenge WHERE expires_at<=unixepoch()
                    ORDER BY expires_at LIMIT 1000
                )",
                "DELETE FROM passkey_rate_limit WHERE (scope,subject_hash) IN (
                    SELECT scope,subject_hash FROM passkey_rate_limit
                    WHERE window_started_at<unixepoch()-600
                    LIMIT 1000
                )",
            ] {
                if sqlx::query(sql).execute(&pool).await.is_err() {
                    tracing::warn!("Passkey state cleanup failed");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_handle_preserves_uuid_and_distinguishes_legacy_ids() {
        let id = Uuid::parse_str("0193ec77-902b-732e-a123-820051e3aa21").unwrap();
        assert_eq!(user_handle(&id.to_string()), id);
        // SQLite の TEXT 主キーでは大文字小文字や区切り文字の違いも別の利用者になる。
        assert_ne!(user_handle(&id.to_string().to_uppercase()), id);
        assert_ne!(user_handle(&id.simple().to_string()), id);
        assert_eq!(user_handle("旧ユーザー"), user_handle("旧ユーザー"));
        assert_ne!(user_handle("旧ユーザー"), user_handle("旧ユーザー2"));
    }
}
