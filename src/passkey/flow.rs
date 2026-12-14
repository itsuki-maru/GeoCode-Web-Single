use super::{AppError, Result, denied, site};
use crate::{auth::keyed_hash, config::CONFIG, middleware::extract_cookie_value};
use axum::{
    Json,
    http::{HeaderMap, HeaderValue, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::digest;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use uuid::Uuid;

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Action {
    Login,
    PasswordUpdate,
    Register {
        label: String,
    },
    Remove {
        id: Uuid,
    },
    PasswordLogin {
        target_user_id: Option<String>,
        allowed: bool,
        expected_revision: i64,
    },
    RevokeAllPasskeys {
        target_user_id: String,
        expected_revision: String,
    },
}

impl Action {
    pub(super) fn admin_target(&self) -> Option<String> {
        match self {
            Self::PasswordLogin { target_user_id, .. } => target_user_id.clone(),
            Self::RevokeAllPasskeys { target_user_id, .. } => Some(target_user_id.clone()),
            Self::Login | Self::PasswordUpdate | Self::Register { .. } | Self::Remove { .. } => {
                None
            },
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum Purpose {
    Login,
    Register,
    Reauth,
}
impl Purpose {
    fn parts(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::Login => ("login", "passkey_flow", "/account/passkeys"),
            Self::Register => ("register", "passkey_flow", "/account/passkeys"),
            Self::Reauth => ("reauth", "passkey_reauth", "/"),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Finish {
    pub flow_id: Uuid,
    pub credential: Value,
}

pub(super) struct State {
    pub user_id: String,
    pub auth_version: i64,
    pub action_data: Action,
    pub state: Value,
}

pub(super) async fn issue(
    pool: &SqlitePool,
    purpose: Purpose,
    owner: Option<(String, i64)>,
    action: Action,
    state: Option<Value>,
    options: Value,
) -> Result<Response> {
    let (kind, cookie, path) = purpose.parts();
    let flow_id = Uuid::new_v4();
    let binding = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
    // 準備中に全鍵が失効した場合、削除処理の後から旧世代の要求を登録しない。
    // ログイン用のダミー要求は従来どおり所有者なしで保存する。
    let issued = sqlx::query(
        "INSERT INTO passkey_challenge
            (id, purpose, user_id, auth_version, origin, binding_hash, action_data, state)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8
         WHERE $3 IS NULL OR EXISTS (
             SELECT 1 FROM user_model
             WHERE id=$3 AND auth_version=$4 AND NOT is_locked
         )",
    )
    .bind(flow_id.to_string())
    .bind(kind)
    .bind(owner.as_ref().map(|o| &o.0))
    .bind(owner.as_ref().map(|o| o.1))
    .bind(&site()?.origin)
    .bind(digest::digest(&digest::SHA256, binding.as_bytes()).as_ref())
    .bind(sqlx::types::Json(action))
    .bind(state)
    .execute(pool)
    .await?;
    if issued.rows_affected() != 1 {
        return Err(denied());
    }
    let mut response = Json(json!({"flow_id":flow_id,"options":options})).into_response();
    let secure = if CONFIG.secure_cookie { "; Secure" } else { "" };
    response.headers_mut().append(
        header::SET_COOKIE,
        HeaderValue::from_str(&format!(
            "{cookie}={binding}; Path={path}; Max-Age=180; HttpOnly; SameSite=Strict{secure}"
        ))
        .map_err(|_| AppError::InternalServerError)?,
    );
    Ok(response)
}

// 署名検証や後続処理が失敗しても再試行させない。業務トランザクションとは別に消費する。
pub(super) async fn consume(
    pool: &SqlitePool,
    purpose: Purpose,
    headers: &HeaderMap,
    id: Uuid,
    actor: Option<&str>,
) -> Result<State> {
    let (kind, cookie, _) = purpose.parts();
    let binding = extract_cookie_value(headers, cookie).ok_or_else(denied)?;
    // SQLite では DELETE RETURNING の結果を直接読む。ダミー要求もここで消費し、
    // 所有者と状態が揃ったものだけを検証に進める。
    let (user_id, auth_version, action, state) = sqlx::query_as::<
        _,
        (
            Option<String>,
            Option<i64>,
            sqlx::types::Json<Action>,
            Option<Value>,
        ),
    >(
        "DELETE FROM passkey_challenge WHERE id=$1 AND purpose=$2 AND binding_hash=$3
              AND origin=$4 AND expires_at>unixepoch()
              AND ($5 IS NULL OR user_id=$5)
         RETURNING user_id, auth_version, action_data, state",
    )
    .bind(id.to_string())
    .bind(kind)
    .bind(digest::digest(&digest::SHA256, binding.as_bytes()).as_ref())
    .bind(&site()?.origin)
    .bind(actor)
    .fetch_optional(pool)
    .await?
    .ok_or_else(denied)?;
    Ok(State {
        user_id: user_id.ok_or_else(denied)?,
        auth_version: auth_version.ok_or_else(denied)?,
        action_data: action.0,
        state: state.ok_or_else(denied)?,
    })
}

pub(super) async fn reserve(
    pool: &SqlitePool,
    scope: &str,
    subject: &[u8],
    limit: i32,
    seconds: i32,
) -> Result<()> {
    let count: i32 = sqlx::query_scalar(
        "INSERT INTO passkey_rate_limit AS r(scope,subject_hash,attempt_count) VALUES($1,$2,1)
         ON CONFLICT(scope,subject_hash) DO UPDATE SET
          window_started_at=CASE WHEN r.window_started_at <= unixepoch()-$3
              THEN unixepoch() ELSE r.window_started_at END,
          attempt_count=CASE WHEN r.window_started_at <= unixepoch()-$3
              THEN 1 ELSE min(r.attempt_count+1,$4+1) END RETURNING attempt_count",
    )
    .bind(scope)
    .bind(keyed_hash("passkey-limits", subject))
    .bind(seconds)
    .bind(limit)
    .fetch_one(pool)
    .await?;
    if count > limit {
        return Err(AppError::TooManyRequests("Try again later".into()));
    }
    Ok(())
}
