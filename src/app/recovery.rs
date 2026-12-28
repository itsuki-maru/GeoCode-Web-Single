//! 同梱の設定画面専用。端末内サーバーを起動する前にだけ利用する。
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use uuid::Uuid;

const INVALID: &str = "復旧コードを確認してください。使用済みのコードは使えません。";
const FAILED: &str = "復旧情報を確認・更新できませんでした。";

// 利用者が選ぶパスワードとは別に、乱数から発行したコードの検査値だけを保存する。
fn digest(code: &Uuid) -> Vec<u8> {
    Sha256::digest(code.as_bytes()).to_vec()
}

pub(super) async fn enroll(pool: &SqlitePool, code: &Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "CREATE TABLE device_recovery (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            owner_id TEXT NOT NULL REFERENCES user_model(id) ON DELETE CASCADE,
            code_hash BLOB NOT NULL CHECK (length(code_hash) = 32)
        )",
    )
    .execute(pool)
    .await?;
    let inserted = sqlx::query(
        "INSERT INTO device_recovery (singleton, owner_id, code_hash)
         SELECT 1, id, ? FROM user_model WHERE is_superuser",
    )
    .bind(digest(code))
    .execute(pool)
    .await?;
    if inserted.rows_affected() != 1 {
        return Err(sqlx::Error::Protocol(FAILED.into()));
    }
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reset {
    code: String,
    password: String,
}

pub(super) async fn reset(pool: &SqlitePool, input: Reset) -> Result<String, String> {
    let code = Uuid::parse_str(input.code.trim()).map_err(|_| INVALID)?;
    if crate::utils::validate_password(&input.password).is_err()
        || input.password.len() > 72
        || matches!(input.password.as_str(), "password123" | "P@ssw0rd")
    {
        return Err(
            "新しいパスワードは8文字以上、72バイト以内で、推測されにくい値にしてください。".into(),
        );
    }
    let registered: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='device_recovery')",
    )
    .fetch_one(pool)
    .await
    .map_err(|_| FAILED)?;
    if !registered {
        // 旧試作版を開いても、パスワードなしでは復旧コードを新規発行しない。
        return Err("この端末には復旧コードが登録されていません。".into());
    }
    // 入力誤りではパスワードの再計算を行わない。確定時にも検査値を照合する。
    let matches: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM device_recovery WHERE singleton = 1 AND code_hash = ?)",
    )
    .bind(digest(&code))
    .fetch_one(pool)
    .await
    .map_err(|_| FAILED)?;
    if !matches {
        return Err(INVALID.into());
    }
    let password = crate::handler::account::hash_new_password(input.password)
        .await
        .map_err(|_| FAILED)?;
    let next = Uuid::new_v4();
    let mut tx = pool.begin().await.map_err(|_| FAILED)?;
    // 一致確認と消費を同じUPDATEで行い、ロック解除に失敗した場合は消費も取り消す。
    let owner: String = sqlx::query_scalar(
        "UPDATE device_recovery SET code_hash = ?
         WHERE singleton = 1 AND code_hash = ? RETURNING owner_id",
    )
    .bind(digest(&next))
    .bind(digest(&code))
    .fetch_optional(&mut *tx)
    .await
    .map_err(|_| FAILED)?
    .ok_or(INVALID)?;
    let changed = sqlx::query(
        "UPDATE user_model SET password = ?, is_locked = FALSE, failed_count = 0,
            next_challenge_time = CURRENT_TIMESTAMP, auth_version = auth_version + 1,
            totp_temp_secret = '', totp_challenge_id = NULL,
            totp_challenge_expires_at = NULL, totp_challenge_attempts = 0
         WHERE id = ? AND is_superuser AND password_login_allowed",
    )
    .bind(password)
    .bind(owner)
    .execute(&mut *tx)
    .await
    .map_err(|_| FAILED)?;
    if changed.rows_affected() != 1 {
        return Err(FAILED.into());
    }
    tx.commit().await.map_err(|_| FAILED)?;
    Ok(next.to_string())
}
