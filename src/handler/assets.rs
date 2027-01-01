use axum::{
    body::Body,
    extract::{Extension, OriginalUri, Path, Query},
    http::{
        HeaderMap, HeaderValue, Method, Request, Response, StatusCode,
        header::{CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE},
    },
    response::{Html, IntoResponse, Response as HttpResponse},
};
use sqlx::query_as;
use sqlx::sqlite::SqlitePool;
use std::path::{Path as StdPath, PathBuf};
use std::sync::Arc;
use tera::{Context, Tera};
use tokio::fs::File;
use tokio::sync::Mutex;
use tokio_util::codec::{BytesCodec, FramedRead};
use tower::ServiceExt;
use tower_http::services::ServeFile;
use uuid::Uuid;

use crate::Asset;
use crate::config::CONFIG;
use crate::error::AppError;
use crate::middleware::security::{GlbViewerDocument, MovFfmpegWorker, SpzViewerDocument};
use crate::model::ThumbnailQueryParams;

// 変換用の Worker と Wasm はフロントエンドで固定した同じバージョンを配信する。
const MOV_WORKER: &str = "mov-ffmpeg-worker-0.13.0.js";
const MOV_WASM: &str = "mov-ffmpeg-core-0.13.0.wasm";
const MOV_SOURCES: &str = "mov-ffmpeg-sources-0.13.0.zip";
const FRONTEND_SOURCES: &str = "geocode-frontend-sources.zip";

pub async fn serve_static_file(Path(uri): Path<String>) -> Result<Response<Body>, AppError> {
    if sanitize_filename(&uri).as_deref() != Some(uri.as_str()) {
        return Err(AppError::NotFound);
    }
    // 対応ソースの大きな ZIP と Wasm を別々の RustEmbed に重複して埋め込まない。
    let content = Asset::get(&format!("assets/{uri}")).ok_or(AppError::NotFound)?;
    // WebKitGTK ではオフライン時に外部フォントの @import が失敗すると、
    // Vite がログイン画面の CSS 全体を読み込めない。内蔵画面だけ代替フォントを使う。
    if uri.starts_with("LoginView-")
        && uri.ends_with(".css")
        && crate::config::runtime::is_webkitgtk_desktop()
        && let Some(css) = content
            .data
            .strip_prefix(br#"@import"https://fonts.googleapis.com/css?family=Open+Sans";"#)
    {
        return Ok(static_asset_response(&uri, Body::from(css.to_vec())));
    }
    // 埋め込みデータをそのまま返し、大きな Wasm をリクエストごとに複製しない。
    Ok(static_asset_response(&uri, Body::from(content.data)))
}

fn static_asset_response(uri: &str, body: Body) -> Response<Body> {
    let content_type = match uri.rsplit('.').next() {
        Some("css") => "text/css",
        Some("js") | Some("mjs") => "application/javascript",
        Some("wasm") => "application/wasm",
        Some("zip") => "application/zip",
        Some("txt") => "text/plain; charset=utf-8",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("svg") => "image/svg+xml",
        Some("html") => "text/html",
        Some("json") => "application/json",
        Some("webmanifest") => "application/manifest+json",
        _ => "application/octet-stream",
    };
    let builder = Response::builder().header(CONTENT_TYPE, content_type);
    // ファイル名全体が一致したものに限る。通常の JS や他の Worker は対象外。
    let builder = match uri {
        MOV_WORKER => builder.extension(MovFfmpegWorker),
        MOV_WASM => builder.header(CACHE_CONTROL, "public, max-age=31536000, immutable"),
        MOV_SOURCES | FRONTEND_SOURCES => builder
            .header(CONTENT_DISPOSITION, "attachment")
            .header(CACHE_CONTROL, "no-cache"),
        _ => builder,
    };
    builder.body(body).expect("Failed to construct response")
}

// 専用画面と本体で同じ所有者・公開設定を確認する。SQLite の利用者IDは TEXT で保存される。
async fn check_media_access(
    pool: &SqlitePool,
    user_id: &str,
    filename: &str,
    missing: AppError,
) -> Result<(), AppError> {
    struct MediaOwner {
        user_id: String,
        is_private: bool,
    }

    let owner = query_as!(
        MediaOwner,
        r#"
        SELECT i.user_id, u.is_private
        FROM image_model i
        JOIN user_model u ON u.id = i.user_id
        WHERE i.uuid_filename = $1
        "#,
        filename,
    )
    .fetch_optional(pool)
    .await?
    .ok_or(missing)?;
    if owner.user_id != user_id && owner.is_private {
        return Err(AppError::NotFound);
    }
    Ok(())
}

#[derive(Clone, Copy)]
enum ModelFormat {
    Spz,
    Glb,
}

impl ModelFormat {
    // 大文字の拡張子を含めて通常の画像ルートから分離し、本体の認可時には正規の保存名に限定する。
    fn from_filename(filename: &str) -> Option<Self> {
        match filename.rsplit_once('.')?.1 {
            ext if ext.eq_ignore_ascii_case("spz") => Some(Self::Spz),
            ext if ext.eq_ignore_ascii_case("glb") => Some(Self::Glb),
            _ => None,
        }
    }

    fn content_type(self) -> &'static str {
        match self {
            Self::Spz => "application/octet-stream",
            Self::Glb => "model/gltf-binary",
        }
    }
}

// 形式、保存名、閲覧権限、ファイルの存在を HTML・本体のどちらの要求でも確認する。
async fn authorized_model_file(
    pool: &SqlitePool,
    user_id: &str,
    filename: &str,
    format: ModelFormat,
) -> Result<(PathBuf, u64), AppError> {
    let suffix = match format {
        ModelFormat::Spz => ".spz",
        ModelFormat::Glb => ".glb",
    };
    let stem = filename.strip_suffix(suffix).ok_or(AppError::NotFound)?;
    let id = Uuid::parse_str(stem).map_err(|_| AppError::NotFound)?;
    if id.to_string() != stem {
        return Err(AppError::NotFound);
    }
    check_media_access(pool, user_id, filename, AppError::NotFound).await?;
    let path = PathBuf::from(&CONFIG.images_path)
        .join(&stem[..5])
        .join(filename);
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|_| AppError::NotFound)?;
    if !metadata.is_file() {
        return Err(AppError::NotFound);
    }
    Ok((path, metadata.len()))
}

// 公開設定の変更や削除を反映するため、部分応答・エラー応答もキャッシュさせない。
fn model_response(response: impl IntoResponse) -> HttpResponse {
    ([(CACHE_CONTROL, "private, no-store")], response).into_response()
}

pub async fn spz_viewer_html_get_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Extension(tera): Extension<Arc<Mutex<Tera>>>,
    Path(filename): Path<String>,
    OriginalUri(uri): OriginalUri,
) -> HttpResponse {
    viewer_html(ModelFormat::Spz, &user_id, &pool, &tera, &filename, uri).await
}

pub async fn glb_viewer_html_get_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Extension(tera): Extension<Arc<Mutex<Tera>>>,
    Path(filename): Path<String>,
    OriginalUri(uri): OriginalUri,
) -> HttpResponse {
    viewer_html(ModelFormat::Glb, &user_id, &pool, &tera, &filename, uri).await
}

// 専用ルートと保存名の形式を一致させ、取得先の URL は同一オリジンに固定する。
async fn viewer_html(
    format: ModelFormat,
    user_id: &str,
    pool: &SqlitePool,
    tera: &Mutex<Tera>,
    filename: &str,
    uri: axum::http::Uri,
) -> HttpResponse {
    if uri.query().is_some() {
        return model_response(AppError::NotFound);
    }
    let file_size = match authorized_model_file(pool, user_id, filename, format).await {
        Ok((_, size)) => size,
        Err(error) => return model_response(error),
    };

    let mut context = Context::new();
    context.insert("filename", filename);
    let template = match format {
        ModelFormat::Spz => "spz-viewer.html",
        ModelFormat::Glb => {
            // 登録後にアップロード上限が下がっても閲覧できるよう、保存済みの実サイズを渡す。
            context.insert("file_size", &file_size);
            "glb-viewer.html"
        },
    };
    match tera.lock().await.render(template, &context) {
        Ok(html) => match format {
            ModelFormat::Spz => model_response((Extension(SpzViewerDocument), Html(html))),
            ModelFormat::Glb => model_response((Extension(GlbViewerDocument), Html(html))),
        },
        Err(error) => {
            tracing::error!(%error, template, "failed to render 3D viewer");
            model_response(AppError::InternalServerError)
        },
    }
}

// 認可後に Range と条件付き要求を処理する。SPZ の圧縮はファイル形式の一部として保持する。
async fn serve_media_file(
    path: PathBuf,
    headers: HeaderMap,
    content_type: &'static str,
) -> Result<HttpResponse, AppError> {
    let mut request = Request::builder()
        .method(Method::GET)
        .uri("/")
        .body(Body::empty())
        .map_err(|_| AppError::InternalServerError)?;
    *request.headers_mut() = headers;
    let response = ServeFile::new(path)
        .oneshot(request)
        .await
        .map_err(|_| AppError::InternalServerError)?;
    let (mut parts, body) = response.into_parts();
    parts
        .headers
        .insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    Ok(Response::from_parts(parts, Body::new(body)))
}

// ユーザーがアップロードした画像を返す。
pub async fn serve_image_file(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Path(image_name): Path<String>,
    Query(params): Query<ThumbnailQueryParams>,
    request_headers: HeaderMap,
) -> Result<Response<Body>, AppError> {
    if let Some(format) = ModelFormat::from_filename(&image_name) {
        // サムネイルのない3D空間は、一覧で本体の誤取得が起きないようにする。
        if params.thumb == Some(true) {
            return Ok(model_response(AppError::NotFound));
        }
        let path = match authorized_model_file(&pool, &user_id, &image_name, format).await {
            Ok((path, _)) => path,
            Err(error) => return Ok(model_response(error)),
        };
        let result = serve_media_file(path, request_headers, format.content_type()).await;
        return Ok(model_response(result));
    }

    // 指定されたファイル名を検証する（ディレクトリトラバーサル攻撃対策）
    if let Some(safe_file_name) = sanitize_filename(&image_name) {
        check_media_access(&pool, &user_id, &image_name, AppError::BadRequest).await?;

        // サムネイル用のパス
        let mut thumb_file_path = PathBuf::from(&CONFIG.images_path);
        // サムネイルが存在しなかった場合のオリジナルファイル
        let mut origin_file_path = PathBuf::from(&CONFIG.images_path);

        // ファイル名のUUID文字列から先頭5文字を取得
        let sub_dir = safe_file_name.get(..5).ok_or(AppError::NotFound)?;

        // サブディレクトリを結合
        thumb_file_path.push(sub_dir);
        origin_file_path.push(sub_dir);

        // 要求に?thumb=trueを含むか検証
        match params.thumb {
            Some(is_thumb) => {
                if is_thumb {
                    thumb_file_path.push("thumb");
                }
            },
            None => {},
        }

        // ファイル名を結合
        let requested_file_name = safe_file_name.trim_start_matches('/');
        let thumb_file_name = match params.thumb {
            Some(true)
                if matches!(safe_file_name.rsplit('.').next(), Some("mp4") | Some("MP4")) =>
            {
                let stem = StdPath::new(requested_file_name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .ok_or(AppError::NotFound)?;
                format!("{}.jpg", stem)
            },
            _ => requested_file_name.to_string(),
        };

        thumb_file_path.push(&thumb_file_name);
        origin_file_path.push(safe_file_name.trim_start_matches('/'));

        if thumb_file_path.is_dir() {
            return Err(AppError::NotFound);
        }

        // レスポンス対象ファイル実体パスをサムネイルファイルが、万が一存在しなければオリジナルに変更
        let mut read_file = thumb_file_path.clone();
        if !thumb_file_path.exists() {
            read_file = origin_file_path.clone();
        }

        let content_type = match read_file.extension().and_then(|ext| ext.to_str()) {
            Some("jpg") | Some("JPG") | Some("jpeg") => "image/jpeg",
            Some("png") | Some("PNG") => "image/png",
            Some("gif") | Some("GIF") => "image/gif",
            Some("webp") | Some("WEBP") => "image/webp",
            Some("mp4") | Some("MP4") => "video/mp4",
            Some("pdf") => "application/pdf",
            _ => "application/octet-stream", // 不明なファイルタイプ
        };

        let mut response = serve_media_file(read_file, request_headers, content_type).await?;
        response.headers_mut().insert(
            CACHE_CONTROL,
            HeaderValue::from_static(&CONFIG.cache_control),
        );
        Ok(response)
    // 存在しないファイル
    } else {
        Err(AppError::NotFound)
    }
}

// ユーザーのマーカーアイコンを返す。
pub async fn serve_marker_icon_file(
    Extension(pool): Extension<SqlitePool>,
    Path(icon_name): Path<String>,
) -> Result<Response<Body>, AppError> {
    let safe_file_name = sanitize_filename(&icon_name).ok_or(AppError::NotFound)?;
    let icon_exists = sqlx::query_scalar::<_, bool>(
        r#"
        SELECT EXISTS (
            SELECT 1 FROM marker_icon_model WHERE uuid_filename = $1
        )
        "#,
    )
    .bind(&safe_file_name)
    .fetch_one(&pool)
    .await?;
    if !icon_exists {
        return Err(AppError::NotFound);
    }
    let file_path = PathBuf::from(&CONFIG.images_path)
        .join("marker-icons")
        .join(&safe_file_name);
    if file_path.is_dir() {
        return Err(AppError::NotFound);
    }
    let file = File::open(file_path)
        .await
        .map_err(|_| AppError::NotFound)?;
    let stream = FramedRead::new(file, BytesCodec::new());
    let mut builder = HttpResponse::builder();
    if let Some(headers) = builder.headers_mut() {
        headers.append(
            "Cache-Control",
            HeaderValue::from_static(&CONFIG.cache_control),
        );
        headers.append(CONTENT_TYPE, HeaderValue::from_static("image/png"));
    }
    builder
        .status(StatusCode::OK)
        .body(Body::from_stream(stream))
        .map_err(|_| AppError::InternalServerError)
}

// アップロード画像のファイル名を安全な形式にする。
fn sanitize_filename(file_name: &str) -> Option<String> {
    let file_name = file_name.split('/').last()?;

    if file_name.contains("..") || file_name.contains("\\") || file_name.contains("/") {
        return None;
    }
    Some(file_name.to_string())
}

// 画像プレビュー用の HTML を返す。
pub async fn image_preview_html_get_handler(
    Extension(tera): Extension<Arc<Mutex<Tera>>>,
    Path(image_name): Path<String>,
) -> impl IntoResponse {
    if ModelFormat::from_filename(&image_name).is_some() {
        return Ok(model_response(AppError::NotFound));
    }
    if image_name.contains(['?', '#', '%', '/', '\\']) {
        return Err(AppError::NotFound);
    }
    let url = format!("/static/images/{}", image_name);

    let mut context = Context::new();
    context.insert("url", &url);

    let tera = tera.lock().await;

    match tera.render("image-preview.html", &context) {
        Ok(rendered) => Ok(Html(rendered).into_response()),
        Err(e) => {
            tracing::error!("{}", e);
            Err(AppError::InternalServerError)
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_downloads_and_license_text_use_the_expected_headers() {
        for name in [MOV_SOURCES, FRONTEND_SOURCES] {
            let response = static_asset_response(name, Body::empty());
            assert_eq!(response.headers()[CONTENT_TYPE], "application/zip");
            assert_eq!(response.headers()[CONTENT_DISPOSITION], "attachment");
            assert_eq!(response.headers()[CACHE_CONTROL], "no-cache");
            assert!(response.extensions().get::<MovFfmpegWorker>().is_none());
        }
        let licenses = static_asset_response("template-third-party-licenses.txt", Body::empty());
        assert_eq!(
            licenses.headers()[CONTENT_TYPE],
            "text/plain; charset=utf-8"
        );
        assert!(!licenses.headers().contains_key(CONTENT_DISPOSITION));
        let other = static_asset_response("other.zip", Body::empty());
        assert!(!other.headers().contains_key(CONTENT_DISPOSITION));
        assert!(!other.headers().contains_key(CACHE_CONTROL));
    }

    #[test]
    fn mov_assets_use_exact_worker_and_versioned_wasm_names() {
        let worker = static_asset_response(MOV_WORKER, Body::empty());
        assert_eq!(worker.headers()[CONTENT_TYPE], "application/javascript");
        assert!(worker.extensions().get::<MovFfmpegWorker>().is_some());
        assert!(!worker.headers().contains_key(CACHE_CONTROL));

        let wasm = static_asset_response(MOV_WASM, Body::empty());
        assert_eq!(wasm.headers()[CONTENT_TYPE], "application/wasm");
        assert_eq!(
            wasm.headers()[CACHE_CONTROL],
            "public, max-age=31536000, immutable"
        );
        assert!(wasm.extensions().get::<MovFfmpegWorker>().is_none());

        for other in [
            "service-worker.js",
            "mov-ffmpeg-core-0.13.0.js",
            "other/mov-ffmpeg-worker-0.13.0.js",
            "mov-ffmpeg-worker-0.13.0.js.html",
            "other.wasm",
        ] {
            let response = static_asset_response(other, Body::empty());
            assert!(response.extensions().get::<MovFfmpegWorker>().is_none());
            assert!(!response.headers().contains_key(CACHE_CONTROL));
        }
    }
}
