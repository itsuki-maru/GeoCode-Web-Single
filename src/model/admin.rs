use serde::{Deserialize, Serialize};
use sqlx::FromRow;

#[derive(Serialize, Deserialize, FromRow)]
pub struct IsSuperuser {
    pub is_superuser: bool,
}

#[derive(Deserialize, Serialize, Debug, FromRow)]
pub struct ResponseUserData {
    pub id: String,
    pub username: String,
    pub create_at: String,
    pub is_superuser: bool,
    pub is_locked: bool,
    pub can_share_live_location: bool,
    pub password_login_allowed: bool,
    pub password_login_revision: i64,
    pub has_verified_passkey: bool,
    #[sqlx(skip)]
    pub passkey_count: usize,
    #[sqlx(skip)]
    pub passkey_revision: String,
}

// ユーザー情報更新構造体
#[derive(Serialize, Deserialize)]
pub struct UpdateUserData {
    pub new_password: String,
}
