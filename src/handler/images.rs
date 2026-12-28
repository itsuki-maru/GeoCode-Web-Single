use crate::config::{CONFIG, MAX_POSTER_FILE_SIZE_BYTES};
use crate::error::AppError;
use crate::image::glb::validate_glb;
use crate::image::resize::resizer;
use crate::image::spz::validate_spz;
use crate::image::validator::{FileAllowExtension, check_file_extension};
use crate::model::{
    DeletedImageResponse, ImageData, ImageIdNameDeleted, ImageQuerySearchParams, ReturningId,
    UploadResponseImage,
};
use crate::utils::{ensure_dir, vec_to_hashmap};
use axum::extract::multipart::{Field, MultipartError};
use axum::{
    Json,
    extract::{Extension, Path, Query},
};
use chrono::Utc;
use image::{ImageFormat, ImageReader};
use sqlx::query_as;
use sqlx::sqlite::SqlitePool;
use std::collections::HashMap;
use std::io::{Cursor, Read};
use std::path::Path as StdPath;
use std::path::PathBuf;
use tempfile::TempPath;
use tokio::{fs::File, io::AsyncWriteExt};
use uuid::Uuid;

const MAX_IMAGE_DIMENSION: u32 = 12_000;
const DEFAULT_IMAGE_LIST_LIMIT: i64 = 50;

fn normalize_image_list_limit(limit: Option<i64>) -> i64 {
    limit
        .unwrap_or(DEFAULT_IMAGE_LIST_LIMIT)
        .clamp(1, DEFAULT_IMAGE_LIST_LIMIT)
}

fn escape_like_query(query: &str) -> String {
    let mut escaped = String::new();
    for ch in query.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    format!("%{}%", escaped)
}

// SPZ の展開と GLB のメッシュ・テクスチャ検査で同じ実行枠を使う（プロセス単位）。
static MODEL_VALIDATIONS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

pub(crate) fn validation_permit(
    extension: &FileAllowExtension,
) -> Result<Option<tokio::sync::SemaphorePermit<'static>>, AppError> {
    if !matches!(extension, FileAllowExtension::Spz | FileAllowExtension::Glb) {
        return Ok(None);
    }
    MODEL_VALIDATIONS.try_acquire().map(Some).map_err(|_| {
        AppError::TooManyRequests(
            "3D空間のファイルを検査中です。時間をおいて再度お試しください。".into(),
        )
    })
}

fn multipart_error(error: MultipartError) -> AppError {
    if error.status() == axum::http::StatusCode::PAYLOAD_TOO_LARGE {
        AppError::PayloadTooLarge(format!(
            "アップロード全体は{} MiB以下にしてください。",
            CONFIG.upload_limits.request_mib()
        ))
    } else {
        AppError::BadRequest
    }
}

fn storage_error(error: std::io::Error) -> AppError {
    tracing::error!(%error, "upload storage error");
    AppError::InternalServerError
}

struct Upload {
    original_name: String,
    extension: FileAllowExtension,
    path: TempPath,
}

async fn stage_upload(field: Field<'_>) -> Result<Upload, AppError> {
    let original_name = field.file_name().ok_or(AppError::BadRequest)?.to_owned();
    if original_name.chars().count() > 100 || original_name.chars().any(char::is_control) {
        return Err(AppError::Validation(
            "ファイル名は制御文字を含めず、100文字以内にしてください。".into(),
        ));
    }
    let ext = StdPath::new(&original_name)
        .extension()
        .and_then(|ext| ext.to_str())
        .ok_or(AppError::BadRequest)?;
    let extension = check_file_extension(ext.to_string()).map_err(|_| AppError::BadRequest)?;

    // 同じファイルシステム内で検査後に移動する。切断や後続パートのエラーでも自動削除する。
    let (file, path) = tempfile::Builder::new()
        .prefix(".upload-")
        .suffix(&format!(".{extension}"))
        .tempfile_in(&CONFIG.upload_file_path)
        .map_err(storage_error)?
        .into_parts();
    let mut file = File::from_std(file);
    write_field_to_file_with_limit(field, &mut file, CONFIG.upload_limits.file_bytes()).await?;
    Ok(Upload {
        original_name,
        extension,
        path,
    })
}

async fn write_field_to_file_with_limit(
    mut field: Field<'_>,
    file: &mut File,
    max_size_bytes: usize,
) -> Result<(), AppError> {
    let mut file = tokio::io::BufWriter::new(file);
    let mut total = 0usize;
    while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
        total = total.saturating_add(chunk.len());
        if total > max_size_bytes {
            return Err(AppError::PayloadTooLarge(format!(
                "ファイルは{} MiB以下にしてください。",
                max_size_bytes / (1024 * 1024)
            )));
        }
        file.write_all(&chunk).await.map_err(storage_error)?;
    }

    // 別のハンドルで読み込む前に、Tokio 内部の書き込み完了を待つ。
    file.flush().await.map_err(storage_error)
}

async fn read_field_with_limit(
    mut field: Field<'_>,
    max_size_bytes: usize,
    error_message: &'static str,
) -> Result<Vec<u8>, AppError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
        if bytes.len().saturating_add(chunk.len()) > max_size_bytes {
            return Err(AppError::PayloadTooLarge(error_message.to_string()));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn decode_uploaded_image(bytes: &[u8]) -> Result<image::DynamicImage, AppError> {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_DIMENSION);
    limits.max_image_height = Some(MAX_IMAGE_DIMENSION);
    limits.max_alloc = Some(256 * 1024 * 1024);

    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| AppError::BadRequest)?;
    reader.limits(limits);
    reader.decode().map_err(|_| AppError::BadRequest)
}

// 保存先を決める前に全パートを受け取り、拡張子から判定した種別との整合を確認する。
async fn receive_upload(
    mut payload: axum::extract::Multipart,
) -> Result<(Upload, Option<Vec<u8>>), AppError> {
    let mut upload = None;
    let mut kind = None;
    let mut poster = None;

    while let Some(field) = payload.next_field().await.map_err(multipart_error)? {
        match field.name() {
            Some("upload_file") if upload.is_none() => upload = Some(stage_upload(field).await?),
            Some("asset_kind") if kind.is_none() && field.file_name().is_none() => {
                let bytes = read_field_with_limit(field, 32, "asset_kind が長すぎます。").await?;
                kind = Some(String::from_utf8(bytes).map_err(|_| AppError::BadRequest)?);
            },
            Some("poster_file") if poster.is_none() => {
                poster = Some(
                    read_field_with_limit(
                        field,
                        MAX_POSTER_FILE_SIZE_BYTES,
                        "動画ポスターは5 MiB以下にしてください。",
                    )
                    .await?,
                );
            },
            Some("upload_file" | "asset_kind" | "poster_file") => return Err(AppError::BadRequest),
            _ if field.file_name().is_some() => return Err(AppError::BadRequest),
            _ => {},
        }
    }

    let upload = upload.ok_or(AppError::BadRequest)?;
    // 従来のクライアントは種別を省略する場合や、PDFを file として送る場合がある。
    let valid = match upload.extension {
        FileAllowExtension::Spz => kind.as_deref() == Some("spz") && poster.is_none(),
        FileAllowExtension::Glb => kind.as_deref() == Some("glb") && poster.is_none(),
        FileAllowExtension::Mp4 | FileAllowExtension::MP4 => {
            matches!(kind.as_deref(), None | Some("video"))
        },
        FileAllowExtension::Pdf => {
            matches!(kind.as_deref(), None | Some("file" | "pdf")) && poster.is_none()
        },
        _ => matches!(kind.as_deref(), None | Some("image")) && poster.is_none(),
    };
    if !valid {
        return Err(AppError::Validation(
            "ファイル種別・拡張子・ポスターの組み合わせが正しくありません。".into(),
        ));
    }
    Ok((upload, poster))
}

pub(crate) fn validate_saved_document(
    path: &StdPath,
    extension: &FileAllowExtension,
) -> Result<(), AppError> {
    let mut file = std::fs::File::open(path).map_err(storage_error)?;
    let mut header = [0u8; 16];
    let read = file.read(&mut header).map_err(storage_error)?;
    let valid = match extension {
        FileAllowExtension::Pdf => header[..read].starts_with(b"%PDF-"),
        FileAllowExtension::Mp4 | FileAllowExtension::MP4 => read >= 12 && &header[4..8] == b"ftyp",
        _ => false,
    };
    if valid {
        Ok(())
    } else {
        Err(AppError::BadRequest)
    }
}

struct SavedUpload {
    original_name: String,
    saved_name: String,
    file: TempPath,
    thumbnail: Option<TempPath>,
}

fn prepare_upload(upload: Upload, poster: Option<Vec<u8>>) -> Result<SavedUpload, AppError> {
    let Upload {
        original_name,
        extension,
        path,
    } = upload;
    let uuid = Uuid::now_v7();
    let saved_name = format!("{uuid}.{extension}");
    let directory = std::path::absolute(&CONFIG.upload_file_path)
        .map_err(storage_error)?
        .join(&saved_name[..5]);
    let thumb_dir = directory.join("thumb");
    let thumbnail = match extension {
        FileAllowExtension::Spz => {
            validate_spz(&path)?;
            None
        },
        FileAllowExtension::Glb => {
            validate_glb(&path)?;
            None
        },
        FileAllowExtension::Pdf | FileAllowExtension::Mp4 | FileAllowExtension::MP4 => {
            validate_saved_document(&path, &extension)?;
            if let Some(bytes) = poster {
                let image = decode_uploaded_image(&bytes)?.thumbnail(450, 450);
                std::fs::create_dir_all(&thumb_dir).map_err(storage_error)?;
                let thumb = TempPath::try_from_path(thumb_dir.join(format!("{uuid}.jpg")))
                    .map_err(storage_error)?;
                image
                    .save_with_format(&thumb, ImageFormat::Jpeg)
                    .map_err(|_| AppError::InternalServerError)?;
                Some(thumb)
            } else {
                None
            }
        },
        _ => {
            let image = decode_uploaded_image(&std::fs::read(&path).map_err(storage_error)?)?;
            std::fs::create_dir_all(&thumb_dir).map_err(storage_error)?;
            let thumb =
                TempPath::try_from_path(thumb_dir.join(&saved_name)).map_err(storage_error)?;
            resizer(&path.to_path_buf(), thumb_dir, 450, &saved_name)
                .map_err(|_| AppError::InternalServerError)?;
            // 元画像の EXIF を参照したサムネイル作成後、再エンコードしてメタデータを除去する。
            image
                .save(&path)
                .map_err(|_| AppError::InternalServerError)?;
            Some(thumb)
        },
    };

    std::fs::create_dir_all(&directory).map_err(storage_error)?;
    let target = directory.join(&saved_name);
    path.persist_noclobber(&target)
        .map_err(|error| storage_error(error.error))?;
    // DB 登録成功までは確定名のファイルも仮扱いにする。
    let file = TempPath::try_from_path(target).map_err(storage_error)?;
    Ok(SavedUpload {
        original_name,
        saved_name,
        file,
        thumbnail,
    })
}

// 件数を指定して画像を取得する。
pub async fn get_enable_images_limit_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Path(limit): Path<i64>,
) -> Result<Json<HashMap<String, ImageData>>, AppError> {
    let images = query_as!(
        ImageData,
        r#"
        SELECT
            id,
            user_id,
            filename,
            uuid_filename
        FROM image_model
        WHERE user_id = $1
        ORDER BY id DESC
        LIMIT $2
        "#,
        user_id,
        limit,
    )
    .fetch_all(&pool)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    let images_hash_map = vec_to_hashmap(images, |i| i.id.clone());
    Ok(Json(images_hash_map))
}

// 画像を検索する。
pub async fn query_image_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Query(params): Query<ImageQuerySearchParams>,
) -> Result<Json<HashMap<String, ImageData>>, AppError> {
    let limit = normalize_image_list_limit(params.limit);
    let query = params.query.trim();

    let images = if query.is_empty() {
        query_as!(
            ImageData,
            r#"
            SELECT
                id,
                user_id,
                filename,
                uuid_filename
            FROM image_model
            WHERE user_id = $1
            ORDER BY id DESC
            LIMIT $2
            "#,
            user_id,
            limit,
        )
        .fetch_all(&pool)
        .await
    } else {
        let like_query = escape_like_query(query);
        query_as!(
            ImageData,
            r#"
            SELECT
                id,
                user_id,
                filename,
                uuid_filename
            FROM image_model
            WHERE user_id = $1
                AND filename LIKE $2 ESCAPE '\'
            ORDER BY id DESC
            "#,
            user_id,
            like_query,
        )
        .fetch_all(&pool)
        .await
    }
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    let images_hash_map = vec_to_hashmap(images, |i| i.id.clone());
    Ok(Json(images_hash_map))
}

// すべての画像を取得する。
pub async fn get_enable_images_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
) -> Result<Json<HashMap<String, ImageData>>, AppError> {
    let images = query_as!(
        ImageData,
        r#"
        SELECT
                    id,
                    user_id,
                    filename,
                    uuid_filename
                FROM image_model
                WHERE user_id = $1
        "#,
        user_id,
    )
    .fetch_all(&pool)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    let images_hash_map = vec_to_hashmap(images, |i| i.id.clone());
    Ok(Json(images_hash_map))
}

// 画像・動画・PDF・3D空間を登録する。
pub async fn upload_image_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    payload: axum::extract::Multipart,
) -> Result<Json<UploadResponseImage>, AppError> {
    ensure_dir(StdPath::new(&CONFIG.upload_file_path))
        .await
        .map_err(storage_error)?;
    let (upload, poster) = receive_upload(payload).await?;
    let permit = validation_permit(&upload.extension)?;
    // リクエストが中断されても検査タスクが終了するまで同時実行枠を保持する。
    let mut saved = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        prepare_upload(upload, poster)
    })
    .await
    .map_err(|_| AppError::InternalServerError)??;
    let now = Utc::now().naive_utc();
    let new_image_id = Uuid::now_v7().to_string();

    query_as!(
        ReturningId,
        r#"
        INSERT INTO image_model (
            id,
            user_id,
            filename,
            uuid_filename,
            create_at
        ) VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        "#,
        new_image_id,
        user_id,
        saved.original_name,
        saved.saved_name,
        now,
    )
    .fetch_one(&pool)
    .await?;

    saved.file.disable_cleanup(true);
    if let Some(thumb) = &mut saved.thumbnail {
        thumb.disable_cleanup(true);
    }
    Ok(Json(UploadResponseImage {
        new_image_id,
        user_id,
        filename: saved.original_name,
        uuid_filename: saved.saved_name,
    }))
}

// 所有者のファイルだけを削除する。
pub async fn delete_image_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Path(image_id): Path<String>,
) -> Result<Json<DeletedImageResponse>, AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let deleted_image = query_as!(
        ImageIdNameDeleted,
        r#"
        DELETE FROM image_model
        WHERE id = $1 AND user_id = $2
        RETURNING id, uuid_filename
        "#,
        image_id,
        user_id
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;

    let name = &deleted_image.uuid_filename;
    let prefix = name.get(..5).ok_or(AppError::InternalServerError)?;
    if name.contains(['/', '\\', ':']) {
        return Err(AppError::InternalServerError);
    }
    let dir = PathBuf::from(&CONFIG.upload_file_path).join(prefix);
    // 実体がない場合も一覧から削除できる。権限エラー等で削除できない場合は DB を戻す。
    if let Err(error) = tokio::fs::remove_file(dir.join(name)).await {
        if error.kind() != std::io::ErrorKind::NotFound {
            return Err(storage_error(error));
        }
    }
    tx.commit().await?;

    if !name.ends_with(".spz") && !name.ends_with(".glb") {
        let thumb = dir.join("thumb").join(name);
        let _ = tokio::fs::remove_file(&thumb).await;
        if name.to_ascii_lowercase().ends_with(".mp4") {
            let _ = tokio::fs::remove_file(thumb.with_extension("jpg")).await;
        }
    }
    Ok(Json(DeletedImageResponse {
        id: deleted_image.id,
        message: "Delete Ok.".to_string(),
    }))
}

#[cfg(test)]
mod tests {
    use super::{FileAllowExtension, validation_permit, write_field_to_file_with_limit};
    use axum::{
        body::Body,
        extract::{FromRequest, Multipart},
        http::{Request, StatusCode, header::CONTENT_TYPE},
        response::IntoResponse,
    };
    use std::{io::Cursor, task::Poll};
    use tokio::{fs::File, io::AsyncWriteExt};

    #[test]
    fn glb_and_spz_share_two_validation_slots_without_blocking_photos() {
        let spz = validation_permit(&FileAllowExtension::Spz).unwrap();
        let _glb = validation_permit(&FileAllowExtension::Glb).unwrap();
        for ext in [FileAllowExtension::Spz, FileAllowExtension::Glb] {
            let error = validation_permit(&ext).unwrap_err();
            assert_eq!(
                error.into_response().status(),
                StatusCode::TOO_MANY_REQUESTS
            );
        }
        assert!(
            validation_permit(&FileAllowExtension::Png)
                .unwrap()
                .is_none()
        );
        drop(spz);
        assert!(
            validation_permit(&FileAllowExtension::Glb)
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn multipart_write_waits_until_uploaded_bytes_are_readable() {
        let temp_dir = tempfile::tempdir().unwrap();
        let path = temp_dir.path().join("upload.png");
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(1, 1)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let png = png.into_inner();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .max_blocking_threads(1)
            .build()
            .unwrap();

        runtime.block_on(async {
            let mut body = b"--completion-test\r\nContent-Disposition: form-data; name=\"upload_file\"; filename=\"upload.png\"\r\nContent-Type: image/png\r\n\r\n".to_vec();
            body.extend_from_slice(&png);
            body.extend_from_slice(b"\r\n--completion-test--\r\n");
            let request = Request::builder()
                .header(CONTENT_TYPE, "multipart/form-data; boundary=completion-test")
                .body(Body::from(body))
                .unwrap();
            let mut multipart = Multipart::from_request(request, &()).await.unwrap();
            let field = multipart.next_field().await.unwrap().unwrap();
            let mut file = File::from_std(std::fs::File::create(&path).unwrap());

            // 書き込み処理を止め、保存前に完了してしまう競合を確実に再現する。
            let (started_tx, started_rx) = tokio::sync::oneshot::channel();
            let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
            let blocker = tokio::task::spawn_blocking(move || {
                let _ = started_tx.send(());
                // 途中でテストが失敗した場合も送信側の破棄で待機を終了する。
                let _ = release_rx.recv();
            });
            started_rx.await.unwrap();

            let mut write = Box::pin(write_field_to_file_with_limit(field, &mut file, png.len()));
            let initial_poll = futures_util::poll!(write.as_mut());
            let completed_before_write = initial_poll.is_ready();

            // 検証の成否にかかわらず、待機中の処理を先に解放する。
            drop(release_tx);
            let result = match initial_poll {
                Poll::Ready(result) => result,
                Poll::Pending => write.as_mut().await,
            };
            drop(write);
            blocker.await.unwrap();
            file.flush().await.unwrap();
            drop(file);

            result.unwrap();
            assert!(
                !completed_before_write,
                "書き込みが完了していないのにアップロード処理が完了しました"
            );
            assert_eq!(std::fs::read(&path).unwrap(), png);
        });
    }
}
