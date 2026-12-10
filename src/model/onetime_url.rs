use chrono::{NaiveDateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::FromRow;
use std::{collections::HashMap, time::Duration};
use thiserror::Error;

use super::layer::LayerObjectFromRow;
use super::marker::MarkerObjectFromRow;
use super::shape::ShapeObject;

// URL作成のエラーハンドリング
#[derive(Debug, Error)]
pub enum TempUrlError {
    #[error("Time error: {0}")]
    TimeError(#[from] std::time::SystemTimeError),
    #[error("Duration overflow")]
    DurationOverflow,
}

// 一時URLと有効期限を保存するデータ構造
#[derive(Debug, Serialize, Deserialize, FromRow)]
pub struct TemporaryUrl {
    pub id: String,
    pub user_id: String,
    pub url: String,
    pub expiration: NaiveDateTime,
    pub password_hash: Option<String>,
    pub layers: HashMap<String, LayerObjectFromRow>,
    pub markers: HashMap<String, MarkerObjectFromRow>,
    pub shapes: HashMap<String, ShapeObject>,
    pub include_tile_overlays: bool,
    pub map_snapshot: Option<Value>,
}

impl TemporaryUrl {
    pub fn new(
        uuid: String,
        user_id: String,
        url: String,
        ttl: Duration,
        password_hash: Option<String>,
        layers: HashMap<String, LayerObjectFromRow>,
        markers: HashMap<String, MarkerObjectFromRow>,
        shapes: HashMap<String, ShapeObject>,
        include_tile_overlays: bool,
    ) -> Result<Self, TempUrlError> {
        let expiration = Utc::now()
            .naive_utc()
            .checked_add_signed(
                chrono::Duration::from_std(ttl).map_err(|_| TempUrlError::DurationOverflow)?,
            )
            .ok_or(TempUrlError::DurationOverflow)?;
        Ok(Self {
            id: uuid,
            user_id,
            url,
            expiration,
            password_hash,
            layers,
            markers,
            shapes,
            include_tile_overlays,
            map_snapshot: None,
        })
    }
}

#[derive(Debug, Serialize, Deserialize, FromRow)]
pub struct TemporaryUrlFromDB {
    pub id: String,
    pub user_id: String,
    pub url: String,
    pub expiration: String,
    pub password_hash: Option<String>,
    pub layers: String,
    pub markers: String,
    pub shapes: String,
    pub include_tile_overlays: bool,
    pub map_snapshot: Option<String>,
    pub create_at: String,
}

pub fn is_expired(expiration: &str) -> bool {
    // SQLiteの既存日時形式と小数秒の精度を維持する。
    NaiveDateTime::parse_from_str(expiration, "%Y-%m-%d %H:%M:%S%.f")
        .map(|expiration| expiration < Utc::now().naive_utc())
        .unwrap_or(false)
}

impl TemporaryUrlFromDB {
    pub fn is_expired(&self) -> bool {
        is_expired(&self.expiration)
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GenarateUrlPayload {
    pub minutes: u64,
    pub layers: Vec<String>,
    pub update_url: bool,
    pub target_id: Option<uuid::Uuid>,
    pub label: Option<String>,
    pub share_password: Option<String>,
    #[serde(default)]
    pub include_shapes: bool,
    #[serde(default)]
    pub include_tile_overlays: bool,
    #[serde(default)]
    pub snapshot: Option<Value>,
}

// 一時URL作成・更新後のレスポンス構造体
#[derive(Debug, Serialize, Deserialize, FromRow)]
pub struct CreateUpdatedTemporaryUrlResponse {
    pub id: String,
    pub url: String,
    pub expiration: String,
    #[sqlx(default)]
    #[serde(default)]
    pub background_replaced: bool,
}

#[derive(Debug, Serialize, Deserialize, FromRow)]
pub struct CurrentTemporaryUrlResponse {
    pub id: String,
    pub url: String,
    pub expiration: String,
    pub is_password_protected: bool,
    pub label: Option<String>,
    pub is_snapshot: bool,
}

#[derive(Debug, Deserialize)]
pub struct OnetimePasswordForm {
    pub password: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct MapStateParams {
    pub is_checked: Option<String>,
    pub is_overlay_tile: Option<String>,
    pub lat: Option<f64>,
    pub lng: Option<f64>,
    pub zoom: Option<i32>,
    #[serde(rename = "isMapUiHidden", alias = "is_map_ui_hidden")]
    pub is_map_ui_hidden: Option<String>,
}
