use super::{
    AppError, MAX_KEYS, Result, denied,
    flow::{self, Action, Finish, Purpose},
    session, site,
};
use crate::{
    auth::{attempts::Scope, keyed_hash},
    model::Token,
};
use axum::{
    Extension, Json,
    extract::ConnectInfo,
    http::HeaderMap,
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{SqliteConnection, SqlitePool, types::Json as DbJson};
use std::net::{IpAddr, SocketAddr};
use webauthn_rs::prelude::{
    AuthenticationResult, Passkey, PasskeyAuthentication, PublicKeyCredential,
};

#[derive(Deserialize)]
pub(super) struct Login {
    username: String,
}

#[derive(Serialize, Deserialize)]
struct Pending {
    webauthn: PasskeyAuthentication,
    revisions: Vec<(String, i64)>,
}
pub(super) struct Verified {
    pub user: String,
    pub version: i64,
    key: String,
    revision: i64,
    result: AuthenticationResult,
}

async fn throttle(
    pool: &SqlitePool,
    scope: &str,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: &HeaderMap,
) -> Result<()> {
    let ip = peer.map(|Extension(ConnectInfo(addr))| addr.ip());
    let mut client = ip;
    if ip.is_some() && ip == site()?.proxy {
        client = headers
            .get("x-real-ip")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<IpAddr>().ok())
            .or(ip);
    }
    flow::reserve(
        pool,
        scope,
        client.map(|i| i.to_string()).unwrap_or_default().as_bytes(),
        30,
        60,
    )
    .await
}

pub(super) async fn login_start(
    Extension(pool): Extension<SqlitePool>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(input): Json<Login>,
) -> Result<Response> {
    throttle(&pool, "login-start", peer, &headers).await?;
    if input.username.is_empty() || input.username.len() > 1024 {
        return Err(AppError::BadRequest);
    }
    let owner = sqlx::query_as::<_, (String, i64)>(
        "SELECT id,auth_version FROM user_model WHERE username=$1 AND NOT is_locked
         AND julianday(next_challenge_time)<=julianday('now')",
    )
    .bind(&input.username)
    .fetch_optional(&pool)
    .await?;
    start(&pool, owner, Action::Login, Some(&input.username)).await
}

pub(super) async fn start(
    pool: &SqlitePool,
    owner: Option<(String, i64)>,
    action: Action,
    login: Option<&str>,
) -> Result<Response> {
    let site = site()?;
    let exclude = match &action {
        Action::Remove { id } => Some(id.to_string()),
        _ => None,
    };
    let rows = sqlx::query_as::<_, (String, i64, DbJson<Passkey>)>(
        "SELECT id,revision,passkey FROM account_passkey
          WHERE user_id=$1 AND rp_id=$2 AND id IS NOT $3 ORDER BY id",
    )
    .bind(owner.as_ref().map(|o| &o.0))
    .bind(&site.rp)
    .bind(exclude)
    .fetch_all(pool)
    .await?;
    let (revisions, keys): (Vec<_>, Vec<_>) = rows
        .into_iter()
        .map(|(id, rev, DbJson(key))| ((id, rev), key))
        .unzip();
    let (options, webauthn) = site
        .webauthn
        .start_passkey_authentication(&keys)
        .map_err(|_| denied())?;
    let mut options = json!(options.public_key);
    let purpose = if let Some(username) = login {
        // 候補数・転送方式の有無でアカウントの存在を公開しない。検証対象は実際の登録鍵のみ。
        let mut ids: Vec<_> = keys
            .iter()
            .map(|k| URL_SAFE_NO_PAD.encode(k.cred_id()))
            .collect();
        for index in ids.len()..MAX_KEYS {
            let fake = keyed_hash("passkey-padding", format!("{index}:{username}").as_bytes());
            ids.push(URL_SAFE_NO_PAD.encode(fake));
        }
        ids.sort();
        options["allowCredentials"] = Value::Array(
            ids.into_iter()
                .map(|id| json!({"id":id,"type":"public-key"}))
                .collect(),
        );
        Purpose::Login
    } else {
        if keys.is_empty() {
            return Err(AppError::Conflict);
        }
        Purpose::Reauth
    };
    let real_owner = owner.filter(|_| !keys.is_empty());
    let state = real_owner.as_ref().map(|_| {
        json!(Pending {
            webauthn,
            revisions
        })
    });
    flow::issue(pool, purpose, real_owner, action, state, options).await
}

pub(super) async fn verify(
    pool: &SqlitePool,
    headers: &HeaderMap,
    finish: Finish,
    actor: Option<&Token>,
    action: Action,
) -> Result<Verified> {
    let purpose = if actor.is_some() {
        Purpose::Reauth
    } else {
        Purpose::Login
    };
    let stored = flow::consume(
        pool,
        purpose,
        headers,
        finish.flow_id,
        actor.map(|a| a.sub.as_str()),
    )
    .await?;
    if stored.action_data != action || actor.is_some_and(|a| a.auth_version != stored.auth_version)
    {
        return Err(denied());
    }
    // 期限切れや別操作のチャレンジを失敗に数えず、署名検証前に操作者の枠を確保する。
    if let Some(actor) = actor {
        let db = pool.clone();
        return Scope::Reauth
            .verify(pool, &actor.sub, move |_| async move {
                match verify_credential(&db, stored, finish.credential).await {
                    Ok(proof) => Ok(Some(proof)),
                    Err(AppError::Unauthorized(_)) => Ok(None),
                    Err(error) => Err(error),
                }
            })
            .await?
            .ok_or_else(denied);
    }
    verify_credential(pool, stored, finish.credential).await
}

async fn verify_credential(
    pool: &SqlitePool,
    stored: flow::State,
    credential: Value,
) -> Result<Verified> {
    let state: Pending = serde_json::from_value(stored.state).map_err(|_| denied())?;
    let key: PublicKeyCredential = serde_json::from_value(credential).map_err(|_| denied())?;
    super::check_client_data(&key.response.client_data_json)?;
    if key.type_ != "public-key"
        || key.id != URL_SAFE_NO_PAD.encode(&key.raw_id)
        || key
            .get_user_unique_id()
            .is_some_and(|id| id != super::user_handle(&stored.user_id).as_bytes())
    {
        return Err(denied());
    }
    let result = site()?
        .webauthn
        .finish_passkey_authentication(&key, &state.webauthn)
        .map_err(|_| denied())?;
    if !result.user_verified() {
        return Err(denied());
    }
    let id = sqlx::query_scalar::<_, String>(
        "SELECT id FROM account_passkey WHERE user_id=$1 AND credential_id=$2 AND rp_id=$3",
    )
    .bind(&stored.user_id)
    .bind(result.cred_id())
    .bind(&site()?.rp)
    .fetch_optional(pool)
    .await?
    .ok_or_else(denied)?;
    let (_, revision) = state
        .revisions
        .into_iter()
        .find(|(row, _)| *row == id)
        .ok_or_else(denied)?;
    Ok(Verified {
        user: stored.user_id,
        version: stored.auth_version,
        key: id,
        revision,
        result,
    })
}

impl Verified {
    // 書き込み権を確保して認証世代を照合した後に、利用した鍵の版も照合する。
    pub(super) async fn apply(self, db: &mut SqliteConnection) -> Result<()> {
        let DbJson(mut key) = sqlx::query_scalar::<_, DbJson<Passkey>>(
            "SELECT passkey FROM account_passkey WHERE id=$1 AND user_id=$2 AND revision=$3
                AND rp_id=$4",
        )
        .bind(&self.key)
        .bind(self.user)
        .bind(self.revision)
        .bind(&site()?.rp)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(denied)?;
        key.update_credential(&self.result).ok_or_else(denied)?;
        sqlx::query(
            "UPDATE account_passkey SET passkey=$1, last_used_at=CURRENT_TIMESTAMP, revision=revision+1
              WHERE id=$2",
        )
        .bind(DbJson(key))
        .bind(self.key)
        .execute(db)
        .await?;
        Ok(())
    }
}

pub(super) async fn login_finish(
    Extension(pool): Extension<SqlitePool>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(finish): Json<Finish>,
) -> Result<Response> {
    throttle(&pool, "login-finish", peer, &headers).await?;
    let proof = verify(&pool, &headers, finish, None, Action::Login).await?;
    let (id, version) = (proof.user.clone(), proof.version);
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let username = sqlx::query_scalar::<_, String>(
        "UPDATE user_model SET failed_count=0 WHERE id=$1 AND auth_version=$2
         AND NOT is_locked AND julianday(next_challenge_time)<=julianday('now') RETURNING username",
    )
    .bind(&id)
    .bind(version)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(denied)?;
    proof.apply(&mut tx).await?;
    let response = session(
        Json(json!({"success":true,"user":username,"id":id,"totp_required":false})).into_response(),
        &id,
        version,
    )?;
    tx.commit().await?;
    Ok(response)
}
