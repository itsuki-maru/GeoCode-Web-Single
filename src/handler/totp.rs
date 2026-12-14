use crate::auth::{
    attempts::Scope, build_auth_cookie_response, refresh_access_token, with_auth_cookies,
};
use crate::config::CONFIG;
use crate::error::AppError;
use crate::model::{MessageApi, Token, TotpLoginPayload, TotpSetupResponse, TotpVerifyRequest};
use axum::{
    Json,
    extract::Extension,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use base32::Alphabet;
use chrono::Utc;
use rand::Rng;
use serde_json::json;
use sqlx::{SqliteConnection, SqlitePool};
use totp_rs::{Algorithm, TOTP};

const STEP_SECONDS: u64 = 30;

// 許容する前後1ステップを個別に照合し、実際に一致したカウンタを保存する。
fn matching_step(secret: &str, token: &str, seconds: u64) -> Result<Option<i64>, AppError> {
    if secret.is_empty() || token.len() != 6 || !token.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(None);
    }
    let totp = TOTP::new(
        Algorithm::SHA1,
        6,
        0,
        STEP_SECONDS,
        secret.as_bytes().to_vec(),
        None,
        String::new(),
    )
    .map_err(|_| AppError::InternalServerError)?;
    let step = seconds / STEP_SECONDS;
    let mut matched = None;
    for candidate in step.saturating_sub(1)..=step + 1 {
        if totp.check(token, candidate * STEP_SECONDS) {
            matched = Some(candidate as i64);
        }
    }
    Ok(matched)
}

fn verify_totp(secret: &str, token: &str) -> Result<Option<i64>, AppError> {
    matching_step(secret, token, Utc::now().timestamp() as u64)
}

// 操作者の本人確認をここで確定する。後続の競合や端末操作の中断でも再利用させない。
pub(crate) async fn consume_for_reauth(
    db: &mut SqliteConnection,
    actor: &Token,
    secret: &str,
    token: &str,
) -> Result<Option<()>, AppError> {
    // 試行を確定する書き込みトランザクション内で、利用者情報が変わっていた場合は誤入力に数えない。
    sqlx::query(
        "SELECT id FROM user_model WHERE id=$1 AND auth_version=$2 AND totp_secret=$3
         AND password_login_allowed AND NOT is_locked",
    )
    .bind(&actor.sub)
    .bind(actor.auth_version)
    .bind(secret)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(|| AppError::Unauthorized("Unauthorized".into()))?;
    let Some(step) = verify_totp(secret, token)? else {
        return Ok(None);
    };
    let consumed = sqlx::query(
        "UPDATE user_model SET totp_last_used_step=$1
         WHERE id=$2 AND auth_version=$3 AND totp_secret=$4
           AND password_login_allowed AND NOT is_locked
           AND (totp_last_used_step IS NULL OR totp_last_used_step < $1)",
    )
    .bind(step)
    .bind(&actor.sub)
    .bind(actor.auth_version)
    .bind(secret)
    .execute(db)
    .await?;
    Ok((consumed.rows_affected() == 1).then_some(()))
}

// TOTP有効化ハンドラー
pub async fn totp_setup_handler(
    Extension(claims): Extension<Token>,
    Extension(pool): Extension<SqlitePool>,
) -> Result<impl IntoResponse, AppError> {
    let secret_bytes: [u8; 20] = rand::thread_rng().r#gen(); // 2024 Editionで `gen` は予約語であるため修正
    let secret_base32 = base32::encode(Alphabet::RFC4648 { padding: false }, &secret_bytes);

    let username = sqlx::query_scalar::<_, String>(
        r#"
        UPDATE user_model
        SET totp_temp_secret = $1
        WHERE id = $2 AND auth_version = $3 AND NOT is_locked AND totp_secret = ''
        RETURNING username
        "#,
    )
    .bind(&secret_base32)
    .bind(&claims.sub)
    .bind(claims.auth_version)
    .fetch_optional(&pool)
    .await?
    .ok_or(AppError::BadRequest)?;

    let totp = TOTP::new(
        Algorithm::SHA1,
        6,
        1,
        STEP_SECONDS,
        secret_base32.clone().into(),
        CONFIG.service_name.clone().into(),
        username,
    )
    .map_err(|_| AppError::InternalServerError)?;
    Ok(Json(TotpSetupResponse {
        otpauth_url: totp.get_url(),
        secret_base32,
    }))
}

// TOTP有効化検証ハンドラー
pub async fn totp_verify_handler(
    Extension(claims): Extension<Token>,
    Extension(pool): Extension<SqlitePool>,
    Json(payload): Json<TotpVerifyRequest>,
) -> Result<Response, AppError> {
    let user_id = &claims.sub;
    let mut attempt = Scope::Reauth.begin(&pool, user_id).await?;
    let temp_secret = sqlx::query_scalar::<_, String>(
        r#"
        SELECT totp_temp_secret FROM user_model
        WHERE id = $1 AND auth_version = $2 AND NOT is_locked AND totp_secret = ''
        "#,
    )
    .bind(user_id)
    .bind(claims.auth_version)
    .fetch_optional(attempt.db())
    .await?
    .ok_or_else(|| AppError::Unauthorized("Unauthorized".into()))?;
    if temp_secret.is_empty() {
        return Err(AppError::Unauthorized("Unauthorized".into()));
    }
    let Some(step) = verify_totp(&temp_secret, &payload.token)? else {
        attempt.finish(None::<()>).await?;
        return Err(AppError::Unauthorized("Unauthorized".into()));
    };

    // 検証成功時は本番用に昇格し、現在のセッション用トークンを更新する。
    let auth_version = sqlx::query_scalar::<_, i64>(
        r#"
        UPDATE user_model
        SET
            totp_secret = $1,
            totp_temp_secret = '',
            totp_last_used_step = $4,
            auth_version = auth_version + 1,
            totp_challenge_id = NULL,
            totp_challenge_expires_at = NULL,
            totp_challenge_attempts = 0
        WHERE id = $2
            AND totp_temp_secret = $1
            AND totp_temp_secret <> '' AND totp_secret = ''
            AND auth_version = $3 AND NOT is_locked
        RETURNING auth_version
        "#,
    )
    .bind(&temp_secret)
    .bind(user_id)
    .bind(claims.auth_version)
    .bind(step)
    .fetch_optional(attempt.db())
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?
    .ok_or(AppError::BadRequest)?;

    let new_tokens = refresh_access_token(claims.sub, auth_version)
        .map_err(|_| AppError::InternalServerError)?;
    let response = with_auth_cookies(
        Json(MessageApi {
            message: "Success TOTP 2FA enabled.".to_string(),
        })
        .into_response(),
        &new_tokens.access_token,
        &new_tokens.refresh_token,
    )?;
    attempt.finish(Some(())).await?;
    Ok(response)
}

// TOTPによるログインハンドラー
pub async fn token_totp_handler(
    Extension(pool): Extension<SqlitePool>,
    Json(payload): Json<TotpLoginPayload>,
) -> Result<impl IntoResponse, AppError> {
    #[derive(sqlx::FromRow)]
    struct TotpLoginUser {
        id: String,
        username: String,
        totp_secret: String,
        auth_version: i64,
    }

    let user = sqlx::query_as::<_, TotpLoginUser>(
        r#"
        SELECT id, username, totp_secret, auth_version
        FROM user_model
        WHERE totp_challenge_id = $1
          AND julianday(totp_challenge_expires_at) > julianday('now')
          AND totp_challenge_attempts < 5
          AND password_login_allowed AND NOT is_locked
        "#,
    )
    .bind(&payload.challenge_id)
    .fetch_optional(&pool)
    .await?
    .ok_or_else(|| AppError::Unauthorized("Time Over.".into()))?;

    let mut attempt = Scope::TotpLogin.begin(&pool, &user.id).await?;
    let verified = async {
        if let Some(step) = verify_totp(&user.totp_secret, &payload.totp_token)? {
            // チャレンジとコードを同時に消費する。他の操作が先に使った場合も成功しない。
            let consumed = sqlx::query(
                "UPDATE user_model
                     SET failed_count = 0, totp_last_used_step = $4,
                         totp_challenge_id = NULL, totp_challenge_expires_at = NULL,
                         totp_challenge_attempts = 0, is_basic_authed = false
                     WHERE id = $1 AND totp_challenge_id = $2 AND auth_version = $3
                       AND password_login_allowed AND NOT is_locked AND totp_secret = $5
                       AND julianday(totp_challenge_expires_at) > julianday('now')
                       AND totp_challenge_attempts < 5
                       AND (totp_last_used_step IS NULL OR totp_last_used_step < $4)",
            )
            .bind(&user.id)
            .bind(&payload.challenge_id)
            .bind(user.auth_version)
            .bind(step)
            .bind(&user.totp_secret)
            .execute(attempt.db())
            .await?;
            if consumed.rows_affected() == 1 {
                return Ok(Some(()));
            }
        }

        // 期限切れ、他の要求で消費済み、再発行後の旧チャレンジは失敗に数えない。
        let failed = sqlx::query(
            "UPDATE user_model
                 SET totp_challenge_attempts = totp_challenge_attempts + 1,
                     totp_challenge_id = CASE WHEN totp_challenge_attempts + 1 < 5
                         THEN totp_challenge_id END,
                     totp_challenge_expires_at = CASE WHEN totp_challenge_attempts + 1 < 5
                         THEN totp_challenge_expires_at END
                 WHERE id = $1 AND totp_challenge_id = $2 AND auth_version = $3
                   AND password_login_allowed AND NOT is_locked
                   AND julianday(totp_challenge_expires_at) > julianday('now')
                   AND totp_challenge_attempts < 5",
        )
        .bind(&user.id)
        .bind(&payload.challenge_id)
        .bind(user.auth_version)
        .execute(attempt.db())
        .await?;
        if failed.rows_affected() == 0 {
            return Err(AppError::Unauthorized("Time Over.".into()));
        }
        Ok(None)
    }
    .await?;
    attempt
        .finish(verified)
        .await?
        .ok_or_else(|| AppError::Unauthorized("NoAuth".into()))?;

    let tokens = refresh_access_token(user.id, user.auth_version)
        .map_err(|_| AppError::InternalServerError)?;
    let body = json!({
        "success": true,
        "user": user.username,
        "totp_required": false,
    })
    .to_string();

    build_auth_cookie_response(
        &tokens.access_token,
        &tokens.refresh_token,
        StatusCode::OK,
        axum::body::Body::from(body),
    )
}

// TOTP無効化ハンドラー
pub async fn totp_disable_handler(
    Extension(claims): Extension<Token>,
    Extension(pool): Extension<SqlitePool>,
    Json(payload): Json<TotpVerifyRequest>,
) -> Result<Response, AppError> {
    let user_id = &claims.sub;
    let mut attempt = Scope::Reauth.begin(&pool, user_id).await?;
    let current_secret = sqlx::query_scalar::<_, String>(
        "SELECT totp_secret FROM user_model WHERE id = $1 AND auth_version = $2 AND NOT is_locked",
    )
    .bind(user_id)
    .bind(claims.auth_version)
    .fetch_optional(attempt.db())
    .await?
    .ok_or_else(|| AppError::Unauthorized("Failed TOTP 2FA disable.".into()))?;
    if current_secret.is_empty() {
        return Err(AppError::BadRequest);
    }
    let result = disable_totp(attempt.db(), &claims, &current_secret, &payload.token).await?;
    attempt
        .finish(result)
        .await?
        .ok_or_else(|| AppError::Unauthorized("Invalid TOTP token.".into()))
}

async fn disable_totp(
    db: &mut SqliteConnection,
    claims: &Token,
    current_secret: &str,
    token: &str,
) -> Result<Option<Response>, AppError> {
    let Some(step) = verify_totp(current_secret, token)? else {
        return Ok(None);
    };
    let auth_version = sqlx::query_scalar::<_, i64>(
        r#"
        UPDATE user_model
        SET
            totp_secret = '',
            totp_temp_secret = '',
            totp_last_used_step = NULL,
            auth_version = auth_version + 1,
            totp_challenge_id = NULL,
            totp_challenge_expires_at = NULL,
            totp_challenge_attempts = 0
        WHERE id = $1
            AND totp_secret = $2
            AND auth_version = $3 AND NOT is_locked
            AND (totp_last_used_step IS NULL OR totp_last_used_step < $4)
        RETURNING auth_version
        "#,
    )
    .bind(&claims.sub)
    .bind(current_secret)
    .bind(claims.auth_version)
    .bind(step)
    .fetch_optional(db)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;
    let Some(auth_version) = auth_version else {
        return Ok(None);
    };

    let new_tokens = refresh_access_token(claims.sub.clone(), auth_version)
        .map_err(|_| AppError::InternalServerError)?;
    let response = with_auth_cookies(
        Json(MessageApi {
            message: "Success TOTP 2FA disabled.".to_string(),
        })
        .into_response(),
        &new_tokens.access_token,
        &new_tokens.refresh_token,
    )?;
    Ok(Some(response))
}

#[cfg(test)]
mod tests {
    use super::*;

    // 許容範囲内で実際に一致したステップを返し、範囲外や不正な入力を拒否する。
    #[test]
    fn totp_records_the_matching_step_including_clock_skew() {
        let secret = "12345678901234567890";
        let totp = TOTP::new(
            Algorithm::SHA1,
            6,
            1,
            STEP_SECONDS,
            secret.as_bytes().to_vec(),
            None,
            String::new(),
        )
        .unwrap();
        let step = 56_000_000_u64;
        for now in [step * STEP_SECONDS, (step + 1) * STEP_SECONDS - 1] {
            for candidate in step - 2..=step + 2 {
                let token = totp.generate(candidate * STEP_SECONDS);
                assert_eq!(
                    matching_step(secret, &token, now).unwrap(),
                    (step.abs_diff(candidate) <= 1).then_some(candidate as i64)
                );
            }
            for invalid in ["", "12345", "1234567", "12345a"] {
                assert_eq!(matching_step(secret, invalid, now).unwrap(), None);
            }
        }
    }
}
