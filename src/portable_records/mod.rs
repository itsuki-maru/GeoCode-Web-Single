//! 持ち運び用 .gcr。JSON v3・添付対応表・実体をまとめ、SQLiteの確定点で公開する。
mod archive;
mod references;
mod storage;
#[cfg(test)]
mod tests;

use crate::{
    config::CONFIG,
    error::AppError,
    handler::{
        answer_sqlite,
        files::{
            idempotency::{self, ImportRequest},
            v3, validation,
        },
    },
    image::validator::{FileAllowExtension, check_file_extension},
    model::transfer::TransferPackage,
};
use axum::{
    Json,
    body::Body,
    extract::{Extension, Multipart, Path},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use chrono::Utc;
use references::{Reason, References, Skipped};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use std::{
    collections::{BTreeSet, HashMap},
    fs::File,
    path::{Path as FsPath, PathBuf},
};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

const MIB: usize = 1024 * 1024;
const FILE_LIMIT: usize = 256 * MIB;
pub const REQUEST_LIMIT: usize = FILE_LIMIT + MIB;
const MAX_FILES: usize = 1024;

fn invalid(message: &str) -> AppError {
    AppError::Validation(message.to_owned())
}
fn too_large() -> AppError {
    AppError::PayloadTooLarge(
        "持ち運び用ファイルは256MiB、添付とアイコンは計1024件までです。レイヤを分けてください。"
            .into(),
    )
}
fn io_error(error: std::io::Error) -> AppError {
    tracing::error!(%error, "portable record storage failed");
    AppError::InternalServerError
}
fn task_error(_: tokio::task::JoinError) -> AppError {
    AppError::InternalServerError
}

fn extension(name: &str) -> Result<FileAllowExtension, AppError> {
    let (id, ext) = name.rsplit_once('.').ok_or(AppError::BadRequest)?;
    if !Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id) {
        return Err(AppError::BadRequest);
    }
    check_file_extension(ext.into()).map_err(|_| AppError::BadRequest)
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct Entry {
    // ファイル内専用の名前。保存先では再採番し、ファイル名をパスとして使わない。
    name: String,
    filename: String,
    size: u64,
    layers: Vec<String>,
}
impl Entry {
    fn icon(&self) -> bool {
        !self.layers.is_empty()
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Index {
    files: Vec<Entry>,
    skipped: BTreeSet<Skipped>,
}

struct Package {
    records: TransferPackage,
    index: Index,
}

async fn export(
    pool: &SqlitePool,
    user: &str,
    layer: &str,
    root: &FsPath,
) -> Result<(File, usize), AppError> {
    let mut tx = answer_sqlite::begin_read(pool).await?;
    let (mut records, icons) = v3::snapshot(&mut tx, user, layer).await?;
    // 取り込み先には既に管理用の全レイヤがある。空の全レイヤを往復ごとに増やさない。
    if records.layers.len() > 1 {
        records.layers.retain(|l| {
            !l.is_master
                || l.common_form.is_some()
                || l.restrict_free_text
                || icons.contains_key(&l.key)
                || records.markers.iter().any(|m| m.layer_key == l.key)
                || records.shapes.iter().any(|s| s.layer_key == l.key)
        });
    }
    let mut refs = References::default();
    refs.rewrite(&mut records, None, false)?;
    let mut mapping = HashMap::new();
    let mut files = Vec::new();
    let mut sources = Vec::new();
    for name in &refs.names {
        let filename: Option<String> = sqlx::query_scalar(
            "SELECT filename FROM image_model WHERE user_id=$1 AND uuid_filename=$2",
        )
        .bind(user)
        .bind(name)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(filename) = filename else { continue };
        let Some((path, size)) = storage::source(root, name, false)? else {
            continue;
        };
        let key = format!("{}.{}", Uuid::new_v4(), extension(name)?);
        mapping.insert(name.clone(), key.clone());
        sources.push(path);
        files.push(Entry {
            name: key,
            filename,
            size,
            layers: vec![],
        });
    }
    let mut grouped = HashMap::<String, Vec<String>>::new();
    for (layer, icon) in icons {
        grouped.entry(icon).or_default().push(layer);
    }
    for (id, layers) in grouped {
        let icon: Option<(String, String)> = sqlx::query_as(
            "SELECT filename, uuid_filename FROM marker_icon_model WHERE user_id=$1 AND id=$2",
        )
        .bind(user)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some((filename, name)) = icon
            && let Some((path, size)) = storage::source(root, &name, true)?
        {
            sources.push(path);
            files.push(Entry {
                name: format!("{}.png", Uuid::new_v4()),
                filename,
                size,
                layers,
            });
        } else {
            for layer in layers {
                refs.skipped.insert(Skipped {
                    record: format!("レイヤ {layer}"),
                    reason: Reason::Icon,
                });
            }
        }
    }
    tx.commit().await?;
    refs.rewrite(&mut records, Some(&mapping), false)?;
    let skipped = refs.skipped.len();
    let package = Package {
        records,
        index: Index {
            files,
            skipped: refs.skipped,
        },
    };
    let file = tokio::task::spawn_blocking(move || archive::write(package, sources))
        .await
        .map_err(task_error)??;
    Ok((file, skipped))
}

pub async fn export_handler(
    Extension(user): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Path(layer): Path<String>,
) -> Result<Response, AppError> {
    let (file, skipped) = export(&pool, &user, &layer, FsPath::new(&CONFIG.images_path)).await?;
    let length = file.metadata().map_err(io_error)?.len();
    Response::builder()
        .header("Content-Type", "application/octet-stream")
        .header(
            "Content-Disposition",
            "attachment; filename=\"records.gcr\"",
        )
        .header("Cache-Control", "private, no-store")
        .header("Content-Length", length)
        .header("X-Portable-Skipped", skipped)
        .body(Body::from_stream(tokio_util::io::ReaderStream::new(
            tokio::fs::File::from_std(file),
        )))
        .map_err(|_| AppError::InternalServerError)
}

fn multipart_error(error: axum::extract::multipart::MultipartError) -> AppError {
    if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        too_large()
    } else {
        AppError::BadRequest
    }
}

async fn receive(mut payload: Multipart) -> Result<(File, [u8; 32]), AppError> {
    let mut field = payload
        .next_field()
        .await
        .map_err(multipart_error)?
        .ok_or(AppError::BadRequest)?;
    if field.name() != Some("file") || field.file_name().is_none() {
        return Err(AppError::BadRequest);
    }
    let mut file = tokio::fs::File::from_std(tempfile::tempfile().map_err(io_error)?);
    let mut total = 0usize;
    let mut hash = Sha256::new();
    while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
        total = total.saturating_add(chunk.len());
        if total > FILE_LIMIT {
            return Err(too_large());
        }
        hash.update(&chunk);
        file.write_all(&chunk).await.map_err(io_error)?;
    }
    drop(field);
    if payload
        .next_field()
        .await
        .map_err(multipart_error)?
        .is_some()
    {
        return Err(invalid("持ち運び用ファイルは1件だけ指定してください。"));
    }
    file.flush().await.map_err(io_error)?;
    Ok((file.into_std().await, hash.finalize().into()))
}

fn storage_root() -> Result<PathBuf, AppError> {
    let path = FsPath::new(&CONFIG.images_path);
    if FsPath::new(&CONFIG.upload_file_path) != path {
        return Err(invalid(
            "添付の保存先と配信元を同じフォルダーに設定してください。",
        ));
    }
    Ok(path.to_path_buf())
}

/// 起動時に、保留されたファイルのうちDBに確定しなかった分だけを回収する。
pub async fn recover(pool: &SqlitePool) -> Result<(), AppError> {
    let root = FsPath::new(&CONFIG.images_path);
    if !root
        .join(storage::LOCK_FILE)
        .try_exists()
        .map_err(io_error)?
    {
        return Ok(());
    }
    let lock = storage::lock(pool, root).await?;
    storage::recover(pool, root, &lock).await
}

async fn restore(
    pool: &SqlitePool,
    user: &str,
    root: PathBuf,
    file: File,
    limit: usize,
    request: ImportRequest,
) -> Result<Vec<String>, AppError> {
    // 完了済み要求では添付の再展開が不要。空き容量や受入上限が変わっても同じ結果を返す。
    if idempotency::is_completed(pool, user, Some(&request)).await? {
        return tokio::task::spawn_blocking(move || {
            let (package, _) = archive::read(file, FILE_LIMIT)?;
            Ok(package.index.skipped.iter().map(Skipped::message).collect())
        })
        .await
        .map_err(task_error)?;
    }
    // 保存先のロックを保持して中断回収・ファイル準備を行い、検査中にSQLiteの書き込みを止めない。
    let lock = storage::lock(pool, &root).await?;
    storage::recover(pool, &root, &lock).await?;
    let (mut package, mut stage) = tokio::task::spawn_blocking(move || {
        let (package, mut file) = archive::read(file, limit)?;
        let stage = storage::prepare(&root, &package.index.files, &mut file, lock)?;
        Ok::<_, AppError>((package, stage))
    })
    .await
    .map_err(task_error)??;
    let skipped = package.index.skipped.iter().map(Skipped::message).collect();
    let mut refs = References::default();
    refs.rewrite(&mut package.records, Some(&stage.names), true)?;
    refs.check(&package.index.files)?;
    validation::validate(&package.records)?;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    stage.check_database(&mut tx).await?;
    sqlx::query("SELECT id FROM user_model WHERE id=$1")
        .bind(user)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(AppError::NotFound)?;
    if idempotency::is_completed(&mut *tx, user, Some(&request)).await? {
        tx.rollback().await?;
        return Ok(skipped);
    }
    let mut icons = HashMap::new();
    for entry in &package.index.files {
        let id = Uuid::now_v7().to_string();
        let query = if entry.icon() {
            for key in &entry.layers {
                icons.insert(key.clone(), id.clone());
            }
            "INSERT INTO marker_icon_model (id,user_id,filename,uuid_filename,create_at) VALUES ($1,$2,$3,$4,$5)"
        } else {
            "INSERT INTO image_model (id,user_id,filename,uuid_filename,create_at) VALUES ($1,$2,$3,$4,$5)"
        };
        sqlx::query(query)
            .bind(id)
            .bind(user)
            .bind(&entry.filename)
            .bind(&stage.names[&entry.name])
            .bind(Utc::now().naive_utc())
            .execute(&mut *tx)
            .await?;
    }
    v3::insert_records(&mut tx, user, &package.records, &icons).await?;
    idempotency::record_completion(&mut *tx, user, Some(&request)).await?;
    let mut stage = tokio::task::spawn_blocking(move || {
        stage.publish()?;
        Ok::<_, AppError>(stage)
    })
    .await
    .map_err(task_error)??;
    // COMMIT 中に呼び出し元が切断した場合、次回の回収でDBを参照し確定状況を判断する。
    stage.pending();
    tx.commit().await?;
    stage.finish();
    Ok(skipped)
}

pub async fn import_handler(
    Extension(user): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    headers: HeaderMap,
    payload: Multipart,
) -> Result<Json<serde_json::Value>, AppError> {
    if !headers.contains_key("x-import-account") {
        return Err(AppError::ImportAccountConflict);
    }
    idempotency::verify_account(&headers, &user)?;
    let (file, hash) = receive(payload).await?;
    let request = ImportRequest::portable(&headers, hash)?;
    let skipped = restore(
        &pool,
        &user,
        storage_root()?,
        file,
        CONFIG.upload_limits.file_bytes(),
        request,
    )
    .await?;
    Ok(Json(
        serde_json::json!({ "message": "取り込みました。", "skipped": skipped }),
    ))
}
