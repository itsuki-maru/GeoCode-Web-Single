use super::{
    AppError, MAX_KEYS, Result, assertion, denied,
    flow::{self, Action, Finish, Purpose},
    forbidden, session, site,
};
use crate::{
    auth::{attempts::Scope, keyed_hash, password::verify_current_password},
    config::CONFIG,
    handler::{account, admin::require_superuser, totp::consume_for_reauth},
    model::Token,
    utils::validate_password,
};
use axum::{
    Extension, Json,
    extract::Path,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Sqlite, SqliteConnection, SqlitePool, Transaction, types::Json as DbJson};
use uuid::Uuid;
use webauthn_rs::prelude::{PasskeyRegistration, RegisterPublicKeyCredential};

#[derive(sqlx::FromRow, Serialize)]
struct Item {
    id: String,
    label: String,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Reauth {
    Key(Finish),
    Password {
        current_password: String,
        totp_token: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Registration {
    label: String,
    reauth: Reauth,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Removal {
    id: Uuid,
    reauth: Reauth,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PasswordUpdate {
    new_password: String,
    reauth: Finish,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Policy {
    allowed: bool,
    expected_revision: i64,
    reauth: Reauth,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Revocation {
    expected_revision: String,
    reauth: Reauth,
}

// 画面が確認した全RPの登録集合と対象者の認証世代をまとめて照合する。
// 登録行のUUIDは両方のクエリで昇順。最終利用時刻の更新だけでは版を変えない。
pub(crate) fn passkey_revision(user: &str, version: i64, ids: &[String]) -> String {
    // ID は可変長の TEXT なので、連結しても各値の境界が曖昧にならないようにする。
    let mut input = (user.len() as u64).to_be_bytes().to_vec();
    input.extend_from_slice(user.as_bytes());
    input.extend_from_slice(&version.to_be_bytes());
    for id in ids {
        input.extend_from_slice(&(id.len() as u64).to_be_bytes());
        input.extend_from_slice(id.as_bytes());
    }
    URL_SAFE_NO_PAD.encode(keyed_hash("admin-passkey-revision-v1", &input))
}

#[derive(sqlx::FromRow)]
struct Account {
    id: String,
    username: String,
    auth_version: i64,
    is_locked: bool,
    is_superuser: bool,
    password_login_allowed: bool,
    password_login_revision: i64,
}

pub(super) async fn list(
    Extension(pool): Extension<SqlitePool>,
    Extension(actor): Extension<Token>,
) -> Result<Json<Value>> {
    let items = sqlx::query_as::<_, Item>(
        "SELECT id,label,created_at,last_used_at FROM account_passkey
         WHERE user_id=$1 AND rp_id=$2 ORDER BY created_at,id",
    )
    .bind(&actor.sub)
    .bind(&site()?.rp)
    .fetch_all(&pool)
    .await?;
    Ok(Json(json!({"items":items,"max_count":MAX_KEYS})))
}

fn check_label(label: &str) -> Result<()> {
    if label.trim().is_empty() || label.chars().count() > 64 || label.chars().any(char::is_control)
    {
        return Err(AppError::BadRequest);
    }
    Ok(())
}

async fn check_admin(pool: &SqlitePool, actor: &str, target: &str) -> Result<()> {
    if actor == target {
        return Err(forbidden());
    }
    require_superuser(actor.to_owned(), pool)
        .await
        .map_err(|e| match e {
            AppError::Unauthorized(_) => forbidden(),
            other => other,
        })
}

pub(super) async fn reauth_start(
    Extension(pool): Extension<SqlitePool>,
    Extension(actor): Extension<Token>,
    Json(action): Json<Action>,
) -> Result<Response> {
    if let Some(id) = action.admin_target() {
        check_admin(&pool, &actor.sub, &id).await?;
    }
    match &action {
        Action::Login => return Err(AppError::BadRequest),
        Action::PasswordUpdate => {
            if !CONFIG.allow_user_update_password {
                return Err(AppError::NotFound);
            }
            account::password_hash_for_update(&pool, &actor).await?;
        },
        Action::Register { label } => check_label(label)?,
        Action::RevokeAllPasskeys {
            expected_revision, ..
        } if expected_revision.len() > 64 => {
            return Err(AppError::BadRequest);
        },
        _ => {},
    }
    Scope::Reauth.check(&pool, &actor.sub).await?;
    flow::reserve(&pool, "reauth-start", actor.sub.as_bytes(), 30, 60).await?;
    assertion::start(&pool, Some((actor.sub, actor.auth_version)), action, None).await
}

async fn check_password(
    pool: &SqlitePool,
    actor: &Token,
    password: String,
    code: Option<String>,
) -> Result<()> {
    let (hash, secret) = sqlx::query_as::<_, (String, String)>(
        "SELECT password,totp_secret FROM user_model
          WHERE id=$1 AND auth_version=$2 AND password_login_allowed AND NOT is_locked",
    )
    .bind(&actor.sub)
    .bind(actor.auth_version)
    .fetch_optional(pool)
    .await?
    .ok_or_else(denied)?;
    let claims = actor.clone();
    Scope::Reauth
        .verify_then(
            pool,
            &actor.sub,
            move |deadline| async move {
                Ok(verify_current_password(deadline, password, hash)
                    .await?
                    .then_some(()))
            },
            move |db, ()| {
                Box::pin(async move {
                    if secret.is_empty() {
                        return Ok(Some(()));
                    }
                    consume_for_reauth(db, &claims, &secret, code.as_deref().unwrap_or("")).await
                })
            },
        )
        .await?
        .ok_or_else(denied)
}

struct Change<'a> {
    tx: Transaction<'a, Sqlite>,
    target: Account,
}

// 高負荷の検証は書き込みトランザクションの外で実行し、確定前に同じ認証世代であることを確認する。
async fn authorize<'a>(
    pool: &'a SqlitePool,
    actor: &Token,
    headers: &HeaderMap,
    action: Action,
    reauth: Reauth,
) -> Result<Change<'a>> {
    let admin_target = action.admin_target();
    if let Some(id) = &admin_target {
        check_admin(pool, &actor.sub, id).await?;
    }
    let proof = match reauth {
        Reauth::Password {
            current_password,
            totp_token,
        } => {
            if matches!(
                action,
                Action::PasswordLogin {
                    target_user_id: None,
                    ..
                }
            ) {
                return Err(forbidden());
            }
            check_password(pool, actor, current_password, totp_token).await?;
            None
        },
        Reauth::Key(finish) => {
            site()?;
            Some(assertion::verify(pool, headers, finish, Some(actor), action).await?)
        },
    };
    let mut change = lock_accounts(pool, actor, admin_target.as_deref()).await?;
    if let Some(proof) = proof {
        proof.apply(&mut change.tx).await?;
    }
    Ok(change)
}

pub(super) async fn password_update(
    Extension(pool): Extension<SqlitePool>,
    Extension(actor): Extension<Token>,
    headers: HeaderMap,
    Json(input): Json<PasswordUpdate>,
) -> Result<Response> {
    validate_password(&input.new_password)?;
    let current_hash = account::password_hash_for_update(&pool, &actor).await?;
    let proof = assertion::verify(
        &pool,
        &headers,
        input.reauth,
        Some(&actor),
        Action::PasswordUpdate,
    )
    .await?;
    let hashed_password = account::hash_new_password(input.new_password).await?;
    // user_model を先に更新し、鍵の失効・同時利用を検出した場合は変更全体を取り消す。
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let response =
        account::save_password_change(&mut *tx, &actor, &current_hash, &hashed_password).await?;
    proof.apply(&mut tx).await?;
    tx.commit().await?;
    Ok(response)
}

async fn lock_accounts<'a>(
    pool: &'a SqlitePool,
    actor: &Token,
    admin_target: Option<&str>,
) -> Result<Change<'a>> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let target = admin_target.unwrap_or(&actor.sub);
    let accounts = sqlx::query_as::<_, Account>(
        "SELECT id, username, auth_version, is_locked, is_superuser,
                password_login_allowed, password_login_revision
           FROM user_model WHERE id IN ($1,$2) ORDER BY id",
    )
    .bind(&actor.sub)
    .bind(target)
    .fetch_all(&mut *tx)
    .await?;
    let operator = accounts
        .iter()
        .find(|a| a.id == actor.sub)
        .ok_or_else(denied)?;
    if operator.is_locked || operator.auth_version != actor.auth_version {
        return Err(denied());
    }
    if admin_target.is_some() && (!operator.is_superuser || target == actor.sub) {
        return Err(forbidden());
    }
    let target = accounts
        .into_iter()
        .find(|a| a.id == target)
        .ok_or(AppError::NotFound)?;
    Ok(Change { tx, target })
}

async fn keys(db: &mut SqliteConnection, user: &str) -> Result<Vec<Vec<u8>>> {
    Ok(sqlx::query_scalar(
        "SELECT credential_id FROM account_passkey WHERE user_id=$1 AND rp_id=$2",
    )
    .bind(user)
    .bind(&site()?.rp)
    .fetch_all(db)
    .await?)
}

async fn rotate(db: &mut SqliteConnection, id: &str) -> Result<i64> {
    Ok(sqlx::query_scalar(
        "UPDATE user_model SET auth_version=auth_version+1,totp_challenge_id=NULL,
         totp_challenge_expires_at=NULL,totp_challenge_attempts=0,totp_temp_secret=''
         WHERE id=$1 RETURNING auth_version",
    )
    .bind(id)
    .fetch_one(db)
    .await?)
}

pub(super) async fn register_start(
    Extension(pool): Extension<SqlitePool>,
    Extension(actor): Extension<Token>,
    headers: HeaderMap,
    Json(input): Json<Registration>,
) -> Result<Response> {
    check_label(&input.label)?;
    let action = Action::Register {
        label: input.label.clone(),
    };
    let Change { mut tx, target } =
        authorize(&pool, &actor, &headers, action, input.reauth).await?;
    let existing = keys(&mut tx, &actor.sub).await?;
    if existing.len() >= MAX_KEYS {
        return Err(AppError::Conflict);
    }
    tx.commit().await?;
    let (options, state) = site()?
        .webauthn
        .start_passkey_registration(
            super::user_handle(&actor.sub),
            &target.username,
            &target.username,
            Some(existing),
        )
        .map_err(|_| AppError::BadRequest)?;
    flow::issue(
        &pool,
        Purpose::Register,
        Some((actor.sub, actor.auth_version)),
        Action::Register {
            label: input.label.trim().to_owned(),
        },
        Some(json!(state)),
        json!(options.public_key),
    )
    .await
}

pub(super) async fn register_finish(
    Extension(pool): Extension<SqlitePool>,
    Extension(actor): Extension<Token>,
    headers: HeaderMap,
    Json(input): Json<Finish>,
) -> Result<Response> {
    let state = flow::consume(
        &pool,
        Purpose::Register,
        &headers,
        input.flow_id,
        Some(&actor.sub),
    )
    .await?;
    let Action::Register { label } = state.action_data else {
        return Err(denied());
    };
    if state.auth_version != actor.auth_version {
        return Err(denied());
    }
    let registration: PasskeyRegistration =
        serde_json::from_value(state.state).map_err(|_| denied())?;
    let credential: RegisterPublicKeyCredential =
        serde_json::from_value(input.credential).map_err(|_| denied())?;
    super::check_client_data(&credential.response.client_data_json)?;
    let site = site()?;
    let key = site
        .webauthn
        .finish_passkey_registration(&credential, &registration)
        .map_err(|_| denied())?;
    if credential.type_ != "public-key"
        || credential.raw_id != *key.cred_id()
        || credential.id != URL_SAFE_NO_PAD.encode(key.cred_id())
        || !(1..=1023).contains(&key.cred_id().len())
    {
        return Err(denied());
    }
    let Change { mut tx, .. } = lock_accounts(&pool, &actor, None).await?;
    if keys(&mut tx, &actor.sub).await?.len() >= MAX_KEYS {
        return Err(AppError::Conflict);
    }
    let item = sqlx::query_as::<_, Item>(
        "INSERT INTO account_passkey(id,user_id,rp_id,credential_id,passkey,label)
            VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(credential_id) DO NOTHING
            RETURNING id,label,created_at,last_used_at",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&actor.sub)
    .bind(&site.rp)
    .bind(key.cred_id())
    .bind(DbJson(&key))
    .bind(label)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::Conflict)?;
    let version = rotate(&mut tx, &actor.sub).await?;
    let response = session(
        (StatusCode::CREATED, Json(item)).into_response(),
        &actor.sub,
        version,
    )?;
    tx.commit().await?;
    tracing::info!(user=%actor.sub,"Passkey registered");
    Ok(response)
}

pub(super) async fn remove(
    Extension(pool): Extension<SqlitePool>,
    Extension(actor): Extension<Token>,
    headers: HeaderMap,
    Json(input): Json<Removal>,
) -> Result<Response> {
    let Change { mut tx, target } = authorize(
        &pool,
        &actor,
        &headers,
        Action::Remove { id: input.id },
        input.reauth,
    )
    .await?;
    let deleted =
        sqlx::query("DELETE FROM account_passkey WHERE id=$1 AND user_id=$2 AND rp_id=$3")
            .bind(input.id.to_string())
            .bind(&actor.sub)
            .bind(&site()?.rp)
            .execute(&mut *tx)
            .await?;
    if deleted.rows_affected() != 1 {
        return Err(AppError::NotFound);
    }
    // reauth/start の候補から削除対象を外し、残す鍵での再認証を必須にする。
    if !target.password_login_allowed && !verified_key_exists(&mut tx, &actor.sub).await? {
        return Err(AppError::Conflict);
    }
    let version = rotate(&mut tx, &actor.sub).await?;
    let response = session(
        Json(json!({"success":true})).into_response(),
        &actor.sub,
        version,
    )?;
    tx.commit().await?;
    tracing::info!(user=%actor.sub,"Passkey removed");
    Ok(response)
}

async fn verified_key_exists(db: &mut SqliteConnection, user: &str) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM account_passkey
        WHERE user_id=$1 AND rp_id=$2 AND last_used_at IS NOT NULL)",
    )
    .bind(user)
    .bind(super::rp_id())
    .fetch_one(db)
    .await?)
}

pub(super) async fn self_policy(
    Extension(pool): Extension<SqlitePool>,
    Extension(actor): Extension<Token>,
    headers: HeaderMap,
    Json(input): Json<Policy>,
) -> Result<Response> {
    change_policy(&pool, actor, headers, input, None).await
}

pub(super) async fn admin_policy(
    Extension(pool): Extension<SqlitePool>,
    Extension(actor): Extension<Token>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Policy>,
) -> Result<Response> {
    change_policy(&pool, actor, headers, input, Some(id)).await
}

pub(super) async fn revoke_all(
    Extension(pool): Extension<SqlitePool>,
    Extension(actor): Extension<Token>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Revocation>,
) -> Result<Json<Value>> {
    let action = Action::RevokeAllPasskeys {
        target_user_id: id,
        expected_revision: input.expected_revision.clone(),
    };
    let Change { mut tx, target } =
        authorize(&pool, &actor, &headers, action, input.reauth).await?;
    // 先に別操作でパスワードログインを再許可する。失効と同時に許可状態を変えない。
    if !target.password_login_allowed {
        return Err(AppError::Conflict);
    }
    let ids = sqlx::query_scalar::<_, String>(
        "SELECT id FROM account_passkey WHERE user_id=$1 ORDER BY id",
    )
    .bind(&target.id)
    .fetch_all(&mut *tx)
    .await?;
    if ids.is_empty()
        || input.expected_revision != passkey_revision(&target.id, target.auth_version, &ids)
    {
        return Err(AppError::Conflict);
    }

    let revoked_count = sqlx::query("DELETE FROM account_passkey WHERE user_id=$1")
        .bind(&target.id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if revoked_count != ids.len() as u64 {
        return Err(AppError::Conflict);
    }
    sqlx::query("DELETE FROM passkey_challenge WHERE user_id=$1")
        .bind(&target.id)
        .execute(&mut *tx)
        .await?;
    rotate(&mut tx, &target.id).await?;
    tx.commit().await?;
    tracing::info!(
        actor = %actor.sub, target = %target.id, revoked_count,
        occurred_at = %Utc::now().to_rfc3339(),
        "All passkeys revoked by administrator"
    );
    Ok(Json(json!({"revoked_count":revoked_count})))
}

async fn change_policy(
    pool: &SqlitePool,
    actor: Token,
    headers: HeaderMap,
    input: Policy,
    target_user_id: Option<String>,
) -> Result<Response> {
    let Policy {
        allowed,
        expected_revision,
        reauth,
    } = input;
    let own_account = target_user_id.is_none();
    let action = Action::PasswordLogin {
        target_user_id,
        allowed,
        expected_revision,
    };
    let Change { mut tx, target } = authorize(pool, &actor, &headers, action, reauth).await?;
    if expected_revision != target.password_login_revision {
        return Err(AppError::Conflict);
    }
    let mut revision = expected_revision;
    let mut version = target.auth_version;
    let changed = target.password_login_allowed != allowed;
    if changed {
        if !allowed && !verified_key_exists(&mut tx, &target.id).await? {
            return Err(AppError::Conflict);
        }
        revision = sqlx::query_scalar(
            "UPDATE user_model SET password_login_allowed=$1,
                    password_login_revision=password_login_revision+1
              WHERE id=$2 RETURNING password_login_revision",
        )
        .bind(allowed)
        .bind(&target.id)
        .fetch_one(&mut *tx)
        .await?;
        version = rotate(&mut tx, &target.id).await?;
    }
    let mut response =
        Json(json!({"password_login_allowed":allowed,"password_login_revision":revision}))
            .into_response();
    if own_account {
        response = session(response, &actor.sub, version)?;
    }
    tx.commit().await?;
    if changed {
        tracing::info!(
            actor = %actor.sub, target = %target.id,
            previous = target.password_login_allowed, allowed, revision,
            "Password login policy changed"
        );
    }
    Ok(response)
}
