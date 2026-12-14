use axum::{
    Extension, Json,
    http::{HeaderValue, StatusCode, header::CACHE_CONTROL},
    response::{IntoResponse, Response},
};
use bcrypt::{DEFAULT_COST, hash, verify};
use chrono::{NaiveDateTime, TimeDelta, Utc};
use serde_json::json;
use sqlx::sqlite::SqlitePool;
use sqlx::{SqliteExecutor, query, query_as};
use uuid::Uuid;

use crate::auth::{
    attempts::Scope, build_auth_cookie_response, build_clear_auth_cookie_response,
    password::verify_current_password, refresh_access_token, with_cleared_auth_cookies,
};
use crate::db::create_user_with_master_layer;
use crate::error::AppError;
use crate::model::{
    AccountPrivacyInfo, AuthenticatedUser, IsExists, LoginPayload, MessageApi, ReturningId,
    SignupPayload, Token, UpdateAccountPasswordPayload, UpdateAccountPrivacyPayload,
    UserAccountModel,
};
use crate::utils::validate_password;

// ユーザー登録用 API。
pub async fn signup_handler(
    Extension(pool): Extension<SqlitePool>,
    Json(payload): Json<SignupPayload>,
) -> Result<Json<ReturningId>, AppError> {
    validate_password(&payload.password)?;

    // 既に同名のユーザーが存在するか確認
    let user_exists = query_as!(
        IsExists,
        r#"
        SELECT EXISTS(
            SELECT 1 FROM user_model WHERE username = $1
        ) as exists_flag
        "#,
        payload.username
    )
    .fetch_one(&pool)
    .await
    .map_err(|e| AppError::Sqlx(e))?;

    // `i64`を`bool`に変換
    let user_exists = user_exists.exists_flag != 0;

    // 同名のユーザーが既に存在する場合はエラーを返す
    if user_exists {
        return Err(AppError::Conflict);
    }

    // パスワードをハッシュ化(ソルト値はハッシュ値に組み込んで管理)
    let hashed_password =
        hash(payload.password, DEFAULT_COST).map_err(|_| AppError::InternalServerError)?;

    let returning_user_id =
        create_user_with_master_layer(&pool, &payload.username, &hashed_password, false).await?;

    Ok(Json(returning_user_id))
}

// ログインハンドラー
pub async fn token_handler(
    Extension(pool): Extension<SqlitePool>,
    Json(payload): Json<LoginPayload>,
) -> Result<impl IntoResponse, AppError> {
    // application_settingsの値を格納する構造体
    struct ApplicationSettings {
        setting_key: String,
        setting_value: String,
    }

    let result_settings = query_as!(
        ApplicationSettings,
        r#"
        SELECT
            setting_key,
            setting_value
        FROM application_settings
        "#,
    )
    .fetch_all(&pool)
    .await;

    let mut parsed_login_limit = 15;
    let mut parsed_minutes = 5;
    let mut parsed_challenge_limit_start = 5;
    if let Ok(setting) = result_settings {
        for row in setting {
            if row.setting_key == "login_attempts_limit" {
                let login_attempts_limit = row.setting_value;
                parsed_login_limit = parsed_i64_to_string(login_attempts_limit).unwrap_or(15);
            } else if row.setting_key == "next_challenge_minutes" {
                let next_challenge_minutes = row.setting_value;
                parsed_minutes = parsed_i64_to_string(next_challenge_minutes).unwrap_or(5);
            } else if row.setting_key == "challenge_limit_start" {
                let challenge_limit_start = row.setting_value;
                parsed_challenge_limit_start =
                    parsed_i64_to_string(challenge_limit_start).unwrap_or(5);
            }
        }
    }

    // ユーザー名からユーザーを取得
    let user = sqlx::query_as::<_, UserAccountModel>(
        r#"
        SELECT
            id,
            username,
            password,
            create_at,
            is_superuser,
            failed_count,
            next_challenge_time,
            is_locked,
            is_private,
            is_basic_authed,
            is_basic_authed_at,
            totp_secret,
            totp_temp_secret,
            auth_version
        FROM user_model
        WHERE username = $1 AND password_login_allowed
        "#,
    )
    .bind(&payload.username)
    .fetch_optional(&pool)
    .await?
    .ok_or_else(|| AppError::Unauthorized("Unauthorized".into()))?;

    // アカウントがロックされている場合はエラーレスポンス
    if user.is_locked {
        return Err(AppError::Unauthorized("LockedAccount".into()));
    }

    // すでに設定回数以上失敗し、次にチャレンジできる時間に達していなければエラーレスポンス
    let current_datetime = Utc::now().naive_utc();
    // SQLiteでの文字列から日付型に戻す
    match parse_naive_datetime(&user.next_challenge_time) {
        Some(next) if next > current_datetime => {
            return Err(AppError::Unauthorized("PleaseWait".into()));
        },
        Some(_) => {},
        None => {
            return Err(AppError::Unauthorized("Parse Error.".into()));
        },
    }

    // ログイン失敗回数が上限に達している場合はアカウントをロックしてエラーレスポンス（カウントをリセット）
    if user.failed_count == parsed_login_limit.saturating_sub(1) {
        let locked = sqlx::query(
            r#"
            UPDATE user_model
            SET is_locked = true,
                failed_count = 0,
                auth_version = auth_version + 1,
                totp_temp_secret = '',
                totp_challenge_id = NULL,
                totp_challenge_expires_at = NULL,
                totp_challenge_attempts = 0
            WHERE id = $1 AND auth_version = $2 AND failed_count = $3
              AND password_login_allowed AND NOT is_locked
            "#,
        )
        .bind(&user.id)
        .bind(user.auth_version)
        .bind(user.failed_count)
        .execute(&pool)
        .await?;
        return Err(AppError::Unauthorized(if locked.rows_affected() == 1 {
            "Locked".into()
        } else {
            "Unauthorized".into()
        }));
    }

    // 照合中のパスワード変更、禁止への切替、ロックをすべての更新条件で再確認する。
    // 待機期限は小数秒や日付の区切り方が異なる既存の日時も比較できるようにする。
    if !verify(&payload.password, &user.password).map_err(|_| AppError::InternalServerError)? {
        let timestamp = Utc::now().naive_utc();
        let retry_at = TimeDelta::try_minutes(parsed_minutes)
            .and_then(|delay| timestamp.checked_add_signed(delay))
            .ok_or(AppError::InternalServerError)?;
        let failures = sqlx::query_scalar::<_, i64>(
            r#"
            UPDATE user_model
            SET failed_count = failed_count + 1,
                next_challenge_time = CASE WHEN failed_count + 1 >= $3 THEN $4
                    ELSE next_challenge_time END
            WHERE id = $1 AND auth_version = $2 AND password_login_allowed AND NOT is_locked
              AND julianday(next_challenge_time) <= julianday($5) AND failed_count < $6
            RETURNING failed_count
            "#,
        )
        .bind(&user.id)
        .bind(user.auth_version)
        .bind(parsed_challenge_limit_start)
        .bind(retry_at)
        .bind(timestamp)
        .bind(parsed_login_limit.saturating_sub(1))
        .fetch_optional(&pool)
        .await?;
        if failures.is_some_and(|count| count >= parsed_challenge_limit_start) {
            return Err(AppError::Unauthorized("UnauthorizedPleaseWait".into()));
        }
        return Err(AppError::Unauthorized("Unauthorized".into()));
    }

    // TOTPが有効であれば、一回限りの短時間チャレンジを要求
    if !user.totp_secret.is_empty() {
        Scope::TotpLogin.check(&pool, &user.id).await?;
        let challenge_id = Uuid::new_v4().to_string();
        let now = Utc::now().naive_utc();
        let issued = sqlx::query(
            r#"
            UPDATE user_model
            SET totp_challenge_id = $1,
                totp_challenge_expires_at = $2,
                totp_challenge_attempts = 0,
                is_basic_authed = false
            WHERE id = $3 AND auth_version = $4 AND password_login_allowed AND NOT is_locked
              AND julianday(next_challenge_time) <= julianday($5) AND totp_secret = $6
            "#,
        )
        .bind(&challenge_id)
        .bind(now + TimeDelta::minutes(3))
        .bind(&user.id)
        .bind(user.auth_version)
        .bind(now)
        .bind(&user.totp_secret)
        .execute(&pool)
        .await?;
        if issued.rows_affected() != 1 {
            return Err(AppError::Unauthorized("Unauthorized".into()));
        }

        return Ok(Json(json!({
            "success": false,
            "user": payload.username,
            "challenge_id": challenge_id,
            "totp_required": true,
        }))
        .into_response());
    }

    let authenticated = sqlx::query(
        r#"
        UPDATE user_model
        SET failed_count = 0
        WHERE id = $1 AND auth_version = $2 AND password_login_allowed AND NOT is_locked
          AND julianday(next_challenge_time) <= julianday($3) AND totp_secret = ''
        "#,
    )
    .bind(&user.id)
    .bind(user.auth_version)
    .bind(Utc::now().naive_utc())
    .execute(&pool)
    .await?;
    if authenticated.rows_affected() != 1 {
        return Err(AppError::Unauthorized("Unauthorized".into()));
    }

    let tokens = refresh_access_token(user.id.clone(), user.auth_version)
        .map_err(|_| AppError::InternalServerError)?;
    let body = json!({
        "success": true,
        "user": payload.username,
        "id": user.id,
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

// 認証確認ハンドラー
pub async fn auth_check_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
) -> Result<Json<AuthenticatedUser>, AppError> {
    // SQLクエリの実行
    let user = sqlx::query_as::<_, AuthenticatedUser>(
        r#"
        SELECT id, username, can_share_live_location
        FROM user_model WHERE id = $1
        "#,
    )
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .map_err(AppError::Sqlx)?;

    Ok(Json(user))
}

fn parsed_i64_to_string(string_int: String) -> Result<i64, std::num::ParseIntError> {
    match string_int.parse::<i64>() {
        Ok(parsed_int) => return Ok(parsed_int),
        Err(e) => return Err(e),
    };
}

// リフレッシュトークンの再取得ハンドラ
pub async fn refresh_token_handler(
    Extension(claims): Extension<Token>,
    Extension(pool): Extension<SqlitePool>,
) -> Result<impl IntoResponse, AppError> {
    // ミドルウェア通過後に世代が変わった場合も、古いCookieから新世代を発行しない。
    sqlx::query_scalar::<_, i64>(
        "SELECT auth_version FROM user_model WHERE id = $1 AND auth_version = $2 AND NOT is_locked",
    )
    .bind(&claims.sub)
    .bind(claims.auth_version)
    .fetch_optional(&pool)
    .await?
    .ok_or_else(|| AppError::Unauthorized("Unauthorized".into()))?;

    match refresh_access_token(claims.sub, claims.auth_version) {
        Ok(new_tokens) => {
            let response = build_auth_cookie_response(
                &new_tokens.access_token,
                &new_tokens.refresh_token,
                StatusCode::OK,
                axum::body::Body::empty(),
            )?;
            Ok(response)
        },
        Err(err) => {
            tracing::error!("{}", err);
            return Err(AppError::InternalServerError);
        },
    }
}

// アカウントの非公開・非公開設定ハンドラー
pub async fn account_privacy_update_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Json(payload): Json<UpdateAccountPrivacyPayload>,
) -> Result<Json<MessageApi>, AppError> {
    let result = query!(
        r#"
        UPDATE user_model
        SET is_private = $1
        WHERE id = $2
        "#,
        payload.is_private,
        user_id,
    )
    .execute(&pool)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    let affected_rows = result.rows_affected();
    if affected_rows > 0 {
        return Ok(Json(MessageApi {
            message: "User privacy successfully updated.".to_string(),
        }));
    } else {
        return Err(AppError::BadRequest);
    }
}

// アカウントのパスワード更新ハンドラー
pub async fn account_password_update_handler(
    Extension(claims): Extension<Token>,
    Extension(pool): Extension<SqlitePool>,
    Json(payload): Json<UpdateAccountPasswordPayload>,
) -> Result<Response, AppError> {
    validate_password(&payload.new_password)?;
    let current_hash = password_hash_for_update(&pool, &claims).await?;
    let check_hash = current_hash.clone();
    Scope::Reauth
        .verify(&pool, &claims.sub, move |deadline| async move {
            let valid =
                verify_current_password(deadline, payload.current_password, check_hash).await?;
            Ok(valid.then_some(()))
        })
        .await?
        .ok_or_else(|| AppError::Unauthorized("Invalid credentials".into()))?;
    let hashed_password = hash_new_password(payload.new_password).await?;
    save_password_change(&pool, &claims, &current_hash, &hashed_password).await
}

pub(crate) async fn password_hash_for_update(
    pool: &SqlitePool,
    claims: &Token,
) -> Result<String, AppError> {
    sqlx::query_scalar::<_, String>(
        r#"
        SELECT
            password
        FROM user_model
        WHERE id = $1
            AND auth_version = $2 AND password_login_allowed AND NOT is_locked
        "#,
    )
    .bind(&claims.sub)
    .bind(claims.auth_version)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::Unauthorized("Invalid credentials".into()))
}

pub(crate) async fn hash_new_password(password: String) -> Result<String, AppError> {
    tokio::task::spawn_blocking(move || hash(password, DEFAULT_COST))
        .await
        .map_err(|_| AppError::InternalServerError)?
        .map_err(|_| AppError::InternalServerError)
}

// 本人確認の方法にかかわらず、許可状態と認証世代を再確認して全セッションを失効させる。
pub(crate) async fn save_password_change(
    db: impl SqliteExecutor<'_>,
    claims: &Token,
    current_hash: &str,
    hashed_password: &str,
) -> Result<Response, AppError> {
    let result = sqlx::query(
        r#"
        UPDATE user_model
        SET password = $1,
            totp_temp_secret = '',
            totp_challenge_id = NULL,
            totp_challenge_expires_at = NULL,
            totp_challenge_attempts = 0,
            auth_version = auth_version + 1
        WHERE id = $2 AND password = $3 AND auth_version = $4
            AND password_login_allowed AND NOT is_locked
        "#,
    )
    .bind(hashed_password)
    .bind(&claims.sub)
    .bind(current_hash)
    .bind(claims.auth_version)
    .execute(db)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    if result.rows_affected() > 0 {
        let response = Json(MessageApi {
            message: "Password successfully updated.".to_string(),
        })
        .into_response();
        with_cleared_auth_cookies(response)
    } else {
        Err(AppError::BadRequest)
    }
}

// アカウント情報取得ハンドラー
pub async fn get_account_info_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
) -> Result<impl IntoResponse, AppError> {
    #[derive(sqlx::FromRow)]
    struct AccountPrivacyRow {
        is_private: bool,
        is_totp_enabled: bool,
        password_login_allowed: bool,
        password_login_revision: i64,
        has_verified_passkey: bool,
    }

    let user_info = sqlx::query_as::<_, AccountPrivacyRow>(
        r#"
        SELECT is_private,
            totp_secret <> '' AS is_totp_enabled,
            password_login_allowed,
            password_login_revision,
            EXISTS (
                SELECT 1 FROM account_passkey p
                WHERE p.user_id = user_model.id AND p.rp_id = $2 AND p.last_used_at IS NOT NULL
            ) AS has_verified_passkey
        FROM user_model WHERE id = $1
        "#,
    )
    .bind(user_id)
    .bind(crate::passkey::rp_id())
    .fetch_one(&pool)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    let response = AccountPrivacyInfo {
        is_private: user_info.is_private,
        is_totp_enabled: user_info.is_totp_enabled,
        password_login_allowed: user_info.password_login_allowed,
        password_login_revision: user_info.password_login_revision,
        has_verified_passkey: user_info.has_verified_passkey,
        legacy_totp_status: if user_info.is_totp_enabled {
            "configured".to_string()
        } else {
            String::new()
        },
    };

    Ok((
        [(CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        Json(response),
    ))
}

fn parse_naive_datetime(s: &str) -> Option<NaiveDateTime> {
    // 小数秒あり/なし、スペース/T 区切りの両方を許容
    let fmts: [&str; 4] = [
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
    ];
    for f in fmts {
        if let Ok(dt) = NaiveDateTime::parse_from_str(s, f) {
            return Some(dt);
        }
    }
    None
}

// サーバー側で全セッションを失効させ、認証Cookieを削除
pub async fn disable_token(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
) -> Result<impl IntoResponse, AppError> {
    let updated = sqlx::query_scalar::<_, i64>(
        r#"
        UPDATE user_model
        SET totp_temp_secret = '',
            totp_challenge_id = NULL,
            totp_challenge_expires_at = NULL,
            totp_challenge_attempts = 0,
            auth_version = auth_version + 1
        WHERE id = $1
        RETURNING
            auth_version
        "#,
    )
    .bind(user_id)
    .fetch_optional(&pool)
    .await?;
    if updated.is_none() {
        return Err(AppError::Unauthorized("Unauthorized".into()));
    }
    build_clear_auth_cookie_response()
}
