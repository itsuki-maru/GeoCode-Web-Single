#[allow(dead_code)]
#[path = "support/uuid_fixtures.rs"]
mod common;
#[path = "common/glb.rs"]
mod glb;
use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    http::{Request, StatusCode},
    response::Response,
};
use common::sqlite::TEST_UPLOAD_MIB;
use flate2::{Compression, write::GzEncoder};
use futures_util::{StreamExt, stream};
use geocode_web_single::{auth::create_token, config::CONFIG};
use glb::triangle_glb;
use image::{DynamicImage, ImageFormat};
use serde_json::Value;
use sqlx::SqlitePool;
use std::{
    collections::BTreeSet,
    io::{Cursor, Write},
    path::PathBuf,
};
use tower::ServiceExt;
use uuid::Uuid;
static FILE_TESTS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn app(pool: &SqlitePool) -> Router {
    geocode_web_single::router::build_router(
        pool.clone(),
        geocode_web_single::build_tera_extension().unwrap(),
        None,
    )
}
async fn send(
    app: &Router,
    user: Option<Uuid>,
    method: &str,
    path: &str,
    content_type: &str,
    body: impl Into<Body>,
    range: Option<&str>,
) -> Response {
    let mut request = Request::builder().method(method).uri(path);
    if let Some(user) = user {
        request = request.header(
            "cookie",
            format!(
                "access_token={}",
                create_token(&user.to_string(), 30, "access_token", 0).unwrap()
            ),
        );
    }
    if !content_type.is_empty() {
        request = request.header("content-type", content_type);
    }
    if let Some(range) = range {
        request = request.header("range", range);
    }
    app.clone()
        .oneshot(request.body(body.into()).unwrap())
        .await
        .unwrap()
}
async fn bytes(response: Response) -> Vec<u8> {
    to_bytes(response.into_body(), 8 * 1024 * 1024)
        .await
        .unwrap()
        .to_vec()
}
async fn json(response: Response) -> Value {
    serde_json::from_slice(&bytes(response).await).unwrap()
}
fn png(width: u32, height: u32) -> Vec<u8> {
    let image = DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
        width,
        height,
        image::Rgba([150, 80, 30, 255]),
    ));
    let mut data = Cursor::new(Vec::new());
    image.write_to(&mut data, ImageFormat::Png).unwrap();
    data.into_inner()
}
fn multipart(kind: &str, name: &str, data: &[u8], poster: Option<&[u8]>) -> Vec<u8> {
    let mut body=format!("--media-test\r\nContent-Disposition: form-data; name=\"asset_kind\"\r\n\r\n{kind}\r\n--media-test\r\nContent-Disposition: form-data; name=\"ignored_field\"\r\n\r\nignored\r\n").into_bytes();
    if let Some(poster) = poster {
        body.extend_from_slice(b"--media-test\r\nContent-Disposition: form-data; name=\"poster_file\"; filename=\"poster.png\"\r\nContent-Type: image/png\r\n\r\n");
        body.extend_from_slice(poster);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--media-test\r\nContent-Disposition: form-data; name=\"upload_file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes());
    body.extend_from_slice(data);
    body.extend_from_slice(b"\r\n--media-test--\r\n");
    body
}
async fn upload(
    app: &Router,
    user: Uuid,
    kind: &str,
    name: &str,
    data: &[u8],
    poster: Option<&[u8]>,
) -> Response {
    upload_body(app, Some(user), multipart(kind, name, data, poster)).await
}

async fn upload_body(app: &Router, user: Option<Uuid>, body: impl Into<Body>) -> Response {
    send(
        app,
        user,
        "POST",
        "/images/upload",
        "multipart/form-data; boundary=media-test",
        body,
        None,
    )
    .await
}
fn disk(name: &str) -> PathBuf {
    PathBuf::from(&CONFIG.upload_file_path)
        .join(&name[..5])
        .join(name)
}
async fn get(app: &Router, user: Option<Uuid>, path: &str) -> Response {
    send(app, user, "GET", path, "", Vec::new(), None).await
}
async fn delete(app: &Router, user: Uuid, id: &str) -> Response {
    send(
        app,
        Some(user),
        "DELETE",
        &format!("/images/delete/{id}"),
        "",
        Vec::new(),
        None,
    )
    .await
}

// SH 0 次の 2 点だけを格納する。上限超過の試験ではヘッダーの宣言値だけを変更する。
fn gzip_spz(version: u8, count: u32, sh: u8) -> Vec<u8> {
    let mut header = [0u8; 16];
    header[..4].copy_from_slice(b"NGSP");
    header[4] = version;
    header[8..12].copy_from_slice(&count.to_le_bytes());
    header[12] = sh;
    header[13] = 12;
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(&header).unwrap();
    encoder.write_all(&[0; 32]).unwrap();
    if version == 2 {
        encoder.write_all(&[128; 6]).unwrap();
    } else {
        encoder.write_all(&[0, 0, 0, 192].repeat(2)).unwrap();
    }
    encoder.finish().unwrap()
}

fn zstd_spz() -> Vec<u8> {
    let mut data = vec![0; 32 + 5 * 16];
    data[..4].copy_from_slice(b"NGSP");
    data[4] = 4;
    data[8] = 2;
    data[13] = 12;
    data[15] = 5;
    data[16] = 32;
    for (index, size) in [18, 2, 6, 6, 8].into_iter().enumerate() {
        let frame = zstd::bulk::compress(&vec![0; size], 1).unwrap();
        let offset = 32 + 16 * index;
        data[offset..offset + 8].copy_from_slice(&(frame.len() as u64).to_le_bytes());
        data[offset + 8..offset + 16].copy_from_slice(&(size as u64).to_le_bytes());
        data.extend(frame);
    }
    data
}

// 独自拡張子の MIME 型を送らないクライアント、および asset_kind が後置される場合。
fn files_first(names: &[&str], data: &[u8], kinds: &[&str]) -> Vec<u8> {
    let mut body = Vec::new();
    for name in names {
        write!(body, "--media-test\r\nContent-Disposition: form-data; name=\"upload_file\"; filename=\"{name}\"\r\n\r\n").unwrap();
        body.extend_from_slice(data);
        body.extend_from_slice(b"\r\n");
    }
    for kind in kinds {
        write!(
            body,
            "--media-test\r\nContent-Disposition: form-data; name=\"asset_kind\"\r\n\r\n{kind}\r\n"
        )
        .unwrap();
    }
    body.extend_from_slice(b"--media-test--\r\n");
    body
}

async fn check_model_delivery(
    app: &Router,
    user: Option<Uuid>,
    path: &str,
    mime: &str,
    expected: Option<&[u8]>,
) {
    let full = get(app, user, path).await;
    let head = send(app, user, "HEAD", path, "", Body::empty(), None).await;
    let range = send(
        app,
        user,
        "GET",
        path,
        "",
        Body::empty(),
        Some("bytes=4-11"),
    )
    .await;
    for response in [&full, &head, &range] {
        assert_eq!(response.headers()["cache-control"], "private, no-store");
    }
    let Some(data) = expected else {
        for denied in [full, head, range] {
            assert_eq!(denied.status(), StatusCode::NOT_FOUND);
            assert!(!denied.headers().contains_key("content-range"));
        }
        return;
    };
    assert_eq!(full.status(), StatusCode::OK);
    assert_eq!(head.status(), StatusCode::OK);
    assert_eq!(range.status(), StatusCode::PARTIAL_CONTENT);
    for allowed in [&full, &head, &range] {
        let headers = allowed.headers();
        assert_eq!(headers["content-type"], mime);
        assert_eq!(headers["accept-ranges"], "bytes");
        assert!(!headers.contains_key("content-encoding"));
    }
    assert_eq!(head.headers()["content-length"], data.len().to_string());
    assert_eq!(
        range.headers()["content-range"],
        format!("bytes 4-11/{}", data.len())
    );
    assert_eq!(bytes(full).await, data);
    assert!(bytes(head).await.is_empty());
    assert_eq!(bytes(range).await, &data[4..12]);
}

#[tokio::test]
async fn spz_upload_viewer_and_range_requests_share_the_owners_visibility() {
    check_model_access("spz", gzip_spz(3, 2, 0)).await;
}

#[tokio::test]
async fn glb_upload_viewer_and_range_requests_share_the_owners_visibility() {
    check_model_access("glb", triangle_glb(|_| {})).await;
}

async fn check_model_access(kind: &str, data: Vec<u8>) {
    let pool = common::test_pool().await;
    let _serial = FILE_TESTS.lock().await;
    let (ext, other_kind, mime, template) = match kind {
        "spz" => (
            "SpZ",
            "glb",
            "application/octet-stream",
            include_str!("../src/templates/spz-viewer.html"),
        ),
        "glb" => (
            "GLB",
            "spz",
            "model/gltf-binary",
            include_str!("../src/templates/glb-viewer.html"),
        ),
        _ => unreachable!(),
    };
    let owner = common::create_test_user(&pool, &format!("{kind}-owner")).await;
    let other = common::create_test_user(&pool, &format!("{kind}-other")).await;
    let templates = geocode_web_single::build_tera_extension().unwrap();
    // フロントエンドのビルド前でも現行のテンプレートでルートを検証する。
    templates
        .lock()
        .await
        .add_raw_template(&format!("{kind}-viewer.html"), template)
        .unwrap();
    let app = geocode_web_single::router::build_router(pool.clone(), templates.clone(), None);
    let normal_csp =
        get(&app, None, "/health-check").await.headers()["content-security-policy"].clone();
    assert!(!normal_csp.to_str().unwrap().contains("wasm-unsafe-eval"));

    // 登録したファイルの元名、内容は保持し、保存用の拡張子だけ小文字に統一する。
    let original = format!("{}scan.{ext}", "室".repeat(92));
    let upload_data = files_first(&[&original], &data, &[kind]);
    assert_eq!(
        upload_body(&app, None, upload_data.clone()).await.status(),
        StatusCode::UNAUTHORIZED
    );
    let uploaded = upload_body(&app, Some(owner), upload_data).await;
    assert_eq!(uploaded.status(), StatusCode::OK);
    let saved = json(uploaded).await;
    let filename = saved["uuid_filename"].as_str().unwrap();
    let id = saved["new_image_id"].as_str().unwrap();
    let suffix = format!(".{kind}");
    let stem = filename.strip_suffix(&suffix).unwrap();
    assert_eq!(Uuid::parse_str(stem).unwrap().to_string(), stem);
    assert_eq!(saved["filename"], original);
    assert_eq!(saved["user_id"], owner.to_string());
    // SQLiteでは所有者IDとファイルIDをUUIDの正規表記で保持する。
    let stored = sqlx::query_as::<_, (String, String)>(
        "SELECT id, user_id FROM image_model WHERE uuid_filename = ?",
    )
    .bind(filename)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, (id.to_string(), owner.to_string()));
    let file = disk(filename);
    assert_eq!(std::fs::read(&file).unwrap(), data);
    let thumb = file.parent().unwrap().join("thumb");
    assert!(!thumb.join(filename).exists() && !thumb.join(format!("{stem}.jpg")).exists());
    let path = format!("/images/{kind}/{filename}");
    let raw = format!("/static/images/{filename}");
    for url in [
        format!("{raw}?thumb=true"),
        format!("/images/html/{filename}"),
        format!("/images/{other_kind}/{filename}"),
    ] {
        let response = get(&app, Some(owner), &url).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(response.headers()["cache-control"], "private, no-store");
    }

    // DB に登録されていても通常の保存名に一致しないものは開かない。
    let invalid = [
        format!("01913080-E977-7ABC-8DEF-0123456789AB.{kind}"),
        format!("{}.{kind}", stem.replace('-', "")),
        format!("{stem}.{}", kind.to_ascii_uppercase()),
        format!("{stem}.jpg"),
        format!("scan.{kind}"),
        format!("{}.{kind}", Uuid::now_v7()), // 正規名だがファイル実体なし
    ];
    for name in &invalid {
        sqlx::query(
            "INSERT INTO image_model (id, user_id, filename, uuid_filename, create_at)
             VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)",
        )
        .bind(Uuid::now_v7().to_string())
        .bind(owner.to_string())
        .bind(format!("original.{kind}"))
        .bind(name)
        .execute(&pool)
        .await
        .unwrap();
    }
    let head = send(&app, Some(owner), "HEAD", &raw, "", Body::empty(), None).await;
    let last_modified = &head.headers()["last-modified"];
    for private in [false, true] {
        sqlx::query("UPDATE user_model SET is_private = $1 WHERE id = $2")
            .bind(private)
            .bind(owner.to_string())
            .execute(&pool)
            .await
            .unwrap();
        for user in [Some(owner), Some(other), None] {
            let response = get(&app, user, &path).await;
            let allowed = !private || user == Some(owner);
            check_model_delivery(&app, user, &raw, mime, allowed.then_some(data.as_slice())).await;
            let headers = response.headers();
            assert_eq!(headers["cache-control"], "private, no-store");
            if !allowed {
                assert_eq!(response.status(), StatusCode::NOT_FOUND);
                assert_eq!(headers["content-security-policy"], normal_csp);
                continue;
            }
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(headers["content-type"], "text/html; charset=utf-8");
            let policy = headers["content-security-policy"].to_str().unwrap();
            if kind == "spz" {
                assert!(policy.contains("'wasm-unsafe-eval'"));
                assert!(policy.contains("worker-src 'self' blob:"));
            } else {
                assert!(policy.contains("script-src 'self';"));
                assert!(policy.contains("img-src blob: data:;"));
                assert!(policy.contains("connect-src 'self' blob: data:;"));
                assert!(policy.contains("worker-src 'none';"));
            }
            assert!(!policy.contains("'unsafe-inline'"));
            let html = String::from_utf8(bytes(response).await).unwrap();
            assert!(html.contains(&format!("/assets/template-{kind}-viewer.js")));
            assert!(html.contains(&format!("/assets/template-{kind}-viewer.css")));
            assert!(html.contains(&format!("data-{kind}-filename=\"{filename}\"")));
            if kind == "glb" {
                assert!(html.contains(&format!("data-glb-size=\"{}\"", data.len())));
            }
            assert!(!html.contains(&original));
        }
        // 公開中でも、所有者以外は一覧・検索から取得できない。
        for url in [
            "/images/eneble-images",
            "/images/eneble-images/search?query=scan",
        ] {
            let mine = json(get(&app, Some(owner), url).await).await;
            assert_eq!(mine[id]["uuid_filename"], filename);
            assert_eq!(mine[id]["filename"], original);
            let theirs = json(get(&app, Some(other), url).await).await;
            assert!(theirs.as_object().unwrap().is_empty());
        }
        let conditional = Request::get(raw.as_str())
            .header("if-modified-since", last_modified)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(conditional).await.unwrap();
        if private {
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
        } else {
            assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
            assert_eq!(response.headers()["cache-control"], "private, no-store");
        }
    }
    let response = send(
        &app,
        Some(owner),
        "GET",
        &raw,
        "",
        Body::empty(),
        Some("bytes=999999-"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(response.headers()["cache-control"], "private, no-store");
    for name in invalid.into_iter().chain([
        format!("{}.{kind}", Uuid::now_v7()),
        format!("{filename}?url=https://example.org/x.{kind}"),
        format!("https%3A%2F%2Fexample.org%2F{filename}"),
    ]) {
        let response = get(&app, Some(owner), &format!("/images/{kind}/{name}")).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{name}");
        assert_eq!(response.headers()["content-security-policy"], normal_csp);
        if name.to_ascii_lowercase().ends_with(&suffix) && !name.contains(['?', '%']) {
            let response = get(&app, Some(owner), &format!("/static/images/{name}")).await;
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "{name}");
        }
    }

    *templates.lock().await = tera::Tera::default();
    let response = get(&app, Some(owner), &path).await;
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(response.headers()["content-security-policy"], normal_csp);

    assert_eq!(
        delete(&app, other, id).await.status(),
        StatusCode::NOT_FOUND
    );
    assert!(file.is_file());
    assert_eq!(delete(&app, owner, id).await.status(), StatusCode::OK);
    assert!(!file.exists());
    for url in [&path, &raw] {
        assert_eq!(
            get(&app, Some(owner), url).await.status(),
            StatusCode::NOT_FOUND
        );
    }
    let mine = json(get(&app, Some(owner), "/images/eneble-images").await).await;
    assert!(mine.get(id).is_none());
}

#[tokio::test]
async fn spz_gzip_and_zstd_roundtrip_without_reencoding() {
    let pool = common::test_pool().await;
    let _serial = FILE_TESTS.lock().await;
    let owner = common::create_test_user(&pool, "spz-roundtrip").await;
    let app = app(&pool);
    for (name, data) in [("scan.SPZ", gzip_spz(2, 2, 0)), ("scan.spz", zstd_spz())] {
        let response = upload(&app, owner, "spz", name, &data, None).await;
        assert_eq!(response.status(), StatusCode::OK, "{name}");
        let saved = json(response).await;
        let id = saved["new_image_id"].as_str().unwrap();
        let filename = saved["uuid_filename"].as_str().unwrap();
        assert!(filename.ends_with(".spz"));
        let path = format!("/static/images/{filename}");
        assert_eq!(bytes(get(&app, Some(owner), &path).await).await, data);
        if name == "scan.SPZ" {
            // 不完全な復元などで実体が欠けた場合も、所有者は壊れた参照を削除できる。
            std::fs::remove_file(disk(filename)).unwrap();
            assert_eq!(
                get(&app, Some(owner), &path).await.status(),
                StatusCode::NOT_FOUND
            );
        }
        assert_eq!(delete(&app, owner, id).await.status(), StatusCode::OK);
    }
}

// 一時ファイル名を仮定せず、テスト用の保存先に増えたファイルがないことを確認する。
fn uploaded_files() -> BTreeSet<PathBuf> {
    let mut files = BTreeSet::new();
    let mut dirs = vec![PathBuf::from(&CONFIG.upload_file_path)];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_dir() {
                dirs.push(entry.path());
            } else {
                files.insert(entry.path());
            }
        }
    }
    files
}

// 全体を確保せず、ヘッダーや境界を含まない主ファイルだけの上限を検査する。
fn model_at_upload_limit(kind: &str, extra_byte: bool) -> Body {
    let mut first = multipart(kind, &format!("limit.{kind}"), &[], None);
    let mut last = first.split_off(first.len() - b"\r\n--media-test--\r\n".len());
    if extra_byte {
        last.insert(0, 0);
    }
    padded_body(first, last, TEST_UPLOAD_MIB * 1024 * 1024)
}

fn padded_body(first: Vec<u8>, last: Vec<u8>, size: usize) -> Body {
    const MIB: usize = 1024 * 1024;
    let block = Bytes::from(vec![0; MIB]);
    let parts = std::iter::once(Bytes::from(first))
        .chain(std::iter::repeat_n(block.clone(), size / MIB))
        .chain([block.slice(..size % MIB), Bytes::from(last)]);
    Body::from_stream(stream::iter(parts).then(|part| async move {
        tokio::task::yield_now().await;
        Ok::<_, std::io::Error>(part)
    }))
}

#[tokio::test]
async fn rejected_spz_leaves_neither_database_rows_nor_files() {
    let data = gzip_spz(2, 2, 0);
    let mut bad_crc = data.clone();
    let crc = bad_crc.len() - 8;
    bad_crc[crc] ^= 1;
    let mut truncated = zstd_spz();
    truncated.pop();
    check_model_rejections(
        "spz",
        &data,
        &[
            ("非対応バージョン", gzip_spz(1, 2, 0)),
            ("CRC不一致", bad_crc),
            ("末尾の欠落", truncated),
            ("GLBの拡張子変更", triangle_glb(|_| {})),
        ],
        &[gzip_spz(3, 5_000_001, 0), gzip_spz(3, 4_900_000, 3)],
    )
    .await;
}

#[tokio::test]
async fn rejected_glb_leaves_neither_database_rows_nor_files() {
    let data = triangle_glb(|_| {});
    let mut old_version = data.clone();
    old_version[4] = 1;
    let mut truncated = data.clone();
    truncated.pop();
    let external_image = triangle_glb(|doc| {
        doc["images"][0] = serde_json::json!({"uri":"https://example.org/texture.png"});
    });
    let external_buffer = triangle_glb(|doc| doc["buffers"][0]["uri"] = "mesh.bin".into());
    let invalid_view = triangle_glb(|doc| doc["bufferViews"][0]["byteOffset"] = 8192.into());
    let oversized = triangle_glb(|doc| doc["accessors"][0]["count"] = 50_000_000.into());
    check_model_rejections(
        "glb",
        &data,
        &[
            ("非対応バージョン", old_version),
            ("末尾の欠落", truncated),
            ("SPZの拡張子変更", gzip_spz(3, 2, 0)),
            ("外部画像", external_image),
            ("外部バッファ", external_buffer),
            ("範囲外のバッファビュー", invalid_view),
        ],
        &[oversized],
    )
    .await;
}

async fn check_model_rejections(
    kind: &str,
    data: &[u8],
    malformed: &[(&str, Vec<u8>)],
    oversized: &[Vec<u8>],
) {
    let pool = common::test_pool().await;
    let _serial = FILE_TESTS.lock().await;
    let owner = common::create_test_user(&pool, &format!("{kind}-rejected")).await;
    let app = app(&pool);
    let before = uploaded_files();
    let name = format!("a.{kind}");
    let icon = send(
        &app,
        Some(owner),
        "POST",
        "/marker-icons/upload",
        "multipart/form-data; boundary=media-test",
        files_first(&[&name], data, &[]),
        None,
    )
    .await;
    assert_eq!(icon.status(), StatusCode::BAD_REQUEST);
    let long = format!("{}.{kind}", "室".repeat(97));
    let other_kind = if kind == "spz" { "glb" } else { "spz" };
    for (case, request) in [
        ("ファイル種別の省略", files_first(&[&name], data, &[])),
        ("種別が不一致", files_first(&[&name], data, &["video"])),
        (
            "他の3D形式の指定",
            files_first(&[&name], data, &[other_kind]),
        ),
        ("種別の重複", files_first(&[&name], data, &["image", kind])),
        (
            "ファイルの重複",
            files_first(&[&name, &format!("b.{kind}")], data, &[kind]),
        ),
        (
            "動画ポスターの指定",
            multipart(kind, &name, data, Some(&png(2, 2))),
        ),
        ("拡張子が不一致", multipart(kind, "a.png", &png(2, 2), None)),
        (
            "3Dファイルの画像拡張子への変更",
            multipart("image", "a.png", data, None),
        ),
        ("内容が不一致", multipart(kind, &name, &png(2, 2), None)),
        ("ファイル名の長さ超過", multipart(kind, &long, data, None)),
    ] {
        let response = upload_body(&app, Some(owner), request).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{case}");
        assert_eq!(uploaded_files(), before, "{case}");
    }
    for (case, invalid) in malformed {
        let response = upload(&app, owner, kind, &name, invalid, None).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{case}");
        assert_eq!(uploaded_files(), before, "{case}");
    }
    for invalid in oversized {
        let response = upload(&app, owner, kind, &name, invalid, None).await;
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
    // 上限ちょうどなら形式検査で不合格。1 バイト超過なら受信時点で拒否。
    for (extra, status) in [
        (false, StatusCode::BAD_REQUEST),
        (true, StatusCode::PAYLOAD_TOO_LARGE),
    ] {
        let response = upload_body(&app, Some(owner), model_at_upload_limit(kind, extra)).await;
        assert_eq!(response.status(), status);
        if extra {
            let message = format!("ファイルは{TEST_UPLOAD_MIB} MiB以下");
            assert!(
                json(response).await["error"]
                    .as_str()
                    .unwrap()
                    .contains(&message)
            );
        }
    }
    // 正しいモデルに補助パートを加え、主ファイルの上限とは別にリクエスト全体の境界を検証する。
    for extra in [0, 1] {
        let first =
            b"--media-test\r\nContent-Disposition: form-data; name=\"padding\"\r\n\r\n".to_vec();
        let mut last = b"\r\n".to_vec();
        last.extend(multipart(kind, &name, data, None));
        let request_mib = TEST_UPLOAD_MIB + 6;
        let padding = request_mib * 1024 * 1024 + extra - first.len() - last.len();
        let response = upload_body(&app, Some(owner), padded_body(first, last, padding)).await;
        if extra == 0 {
            assert_eq!(response.status(), StatusCode::OK);
            let result = json(response).await;
            assert_eq!(
                delete(&app, owner, result["new_image_id"].as_str().unwrap())
                    .await
                    .status(),
                StatusCode::OK
            );
        } else {
            assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
            let message = format!("アップロード全体は{request_mib} MiB以下");
            assert!(
                json(response).await["error"]
                    .as_str()
                    .unwrap()
                    .contains(&message)
            );
        }
    }
    // テスト用SQLite接続の一時トリガーでINSERTを失敗させ、検証済みの実体も消えることを確かめる。
    sqlx::query(
        "CREATE TEMP TRIGGER reject_insert BEFORE INSERT ON image_model
         BEGIN SELECT RAISE(ABORT, 'テスト用の登録失敗'); END",
    )
    .execute(&pool)
    .await
    .unwrap();
    let response = upload(&app, owner, kind, &name, data, None).await;
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(uploaded_files(), before);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM image_model")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn image_upload_creates_a_thumbnail_and_enforces_read_and_delete_ownership() {
    let pool = common::test_pool().await;
    let _serial = FILE_TESTS.lock().await;
    let owner = common::create_test_user(&pool, "media-owner").await;
    let other = common::create_test_user(&pool, "media-other").await;
    let app = app(&pool);
    let response = upload(&app, owner, "image", "photo.png", &png(800, 400), None).await;
    let status = response.status();
    let body = bytes(response).await;
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    let saved: Value = serde_json::from_slice(&body).unwrap();
    let filename = saved["uuid_filename"].as_str().unwrap();
    let id = saved["new_image_id"].as_str().unwrap();
    assert_eq!(saved["filename"], "photo.png");
    assert_eq!(saved["user_id"], owner.to_string());
    let file = disk(filename);
    let thumb = file.parent().unwrap().join("thumb").join(filename);
    assert_eq!(image::open(&file).unwrap().width(), 800);
    let thumbnail = image::open(&thumb).unwrap();
    assert_eq!((thumbnail.width(), thumbnail.height()), (450, 225));
    let path = format!("/static/images/{filename}");
    sqlx::query(
        r#"
        UPDATE user_model
        SET
            is_private = false
        WHERE id = $1
        "#,
    )
    .bind(owner.to_string())
    .execute(&pool)
    .await
    .unwrap();
    for user in [Some(owner), Some(other), None] {
        let response = get(&app, user, &path).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["content-type"], "image/png");
        assert!(image::load_from_memory(&bytes(response).await).is_ok());
    }
    sqlx::query(
        r#"
        UPDATE user_model
        SET
            is_private = true
        WHERE id = $1
        "#,
    )
    .bind(owner.to_string())
    .execute(&pool)
    .await
    .unwrap();
    for user in [Some(other), None] {
        assert_eq!(get(&app, user, &path).await.status(), StatusCode::NOT_FOUND);
    }
    assert_eq!(get(&app, Some(owner), &path).await.status(), StatusCode::OK);
    let response = delete(&app, other, id).await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(json(response).await["error"], "not found");
    assert!(file.is_file() && thumb.is_file());
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            r#"
            SELECT
                count(*)
            FROM image_model
            WHERE id = $1
            "#,
        )
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap(),
        1
    );
    let response = delete(&app, owner, id).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert!(!file.exists() && !thumb.exists());
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            r#"
            SELECT
                count(*)
            FROM image_model
            WHERE id = $1
            "#,
        )
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap(),
        0
    );
}

#[tokio::test]
async fn video_and_poster_can_both_reach_their_limits() {
    let pool = common::test_pool().await;
    let _serial = FILE_TESTS.lock().await;
    let owner = common::create_test_user(&pool, "video-limits").await;
    let app = app(&pool);
    let init = json(get(&app, None, "/app-init").await).await;
    assert_eq!(init["max_upload_file_size_mb"], TEST_UPLOAD_MIB);

    // 本体とポスターがともに上限ちょうどでも、multipart の境界を含めて登録できる。
    let mut poster = png(2, 2);
    poster.resize(5 * 1024 * 1024, 0);
    let header = b"\0\0\0\x18ftypisom";
    let mut first = multipart("video", "limit.mp4", header, Some(&poster));
    let last = first.split_off(first.len() - b"\r\n--media-test--\r\n".len());
    let size = TEST_UPLOAD_MIB * 1024 * 1024;
    let body = padded_body(first, last, size - header.len());
    let response = upload_body(&app, Some(owner), body).await;
    assert_eq!(response.status(), StatusCode::OK);
    let saved = json(response).await;
    let file = disk(saved["uuid_filename"].as_str().unwrap());
    assert_eq!(file.metadata().unwrap().len(), size as u64);
    let id = saved["new_image_id"].as_str().unwrap();
    assert_eq!(delete(&app, owner, id).await.status(), StatusCode::OK);
}

#[tokio::test]
async fn video_poster_range_requests_and_file_cleanup_work_together() {
    let pool = common::test_pool().await;
    let _serial = FILE_TESTS.lock().await;
    let owner = common::create_test_user(&pool, "video-owner").await;
    let app = app(&pool);
    let video = b"\0\0\0\x18ftypisomfixture-video-data";
    let response = upload(
        &app,
        owner,
        "video",
        "clip.mp4",
        video,
        Some(&png(800, 400)),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let saved = json(response).await;
    let filename = saved["uuid_filename"].as_str().unwrap();
    let id = saved["new_image_id"].as_str().unwrap();
    let file = disk(filename);
    let stem = file.file_stem().unwrap().to_str().unwrap();
    let poster = file
        .parent()
        .unwrap()
        .join("thumb")
        .join(format!("{stem}.jpg"));
    assert!(poster.is_file());
    let response = get(
        &app,
        Some(owner),
        &format!("/static/images/{filename}?thumb=true"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-type"], "image/jpeg");
    let decoded = image::load_from_memory(&bytes(response).await).unwrap();
    assert!(decoded.width() <= 450 && decoded.height() <= 450);
    let response = send(
        &app,
        Some(owner),
        "GET",
        &format!("/static/images/{filename}"),
        "",
        Vec::new(),
        Some("bytes=0-7"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(response.headers()["content-type"], "video/mp4");
    assert_eq!(response.headers()["accept-ranges"], "bytes");
    assert_eq!(
        response.headers()["content-range"],
        format!("bytes 0-7/{}", video.len())
    );
    assert_eq!(bytes(response).await, &video[..8]);
    let response = delete(&app, owner, id).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert!(!file.exists() && !poster.exists());
}

#[tokio::test]
async fn image_search_escapes_wildcards_limits_blank_queries_and_never_leaks_other_owners() {
    let pool = common::test_pool().await;
    let _serial = FILE_TESTS.lock().await;
    let owner = common::create_test_user(&pool, "search-owner").await;
    let other = common::create_test_user(&pool, "search-other").await;
    let app = app(&pool);
    // UTC を明示したテストデータで、セッションのタイムゾーン変換と作成時刻の重複を避ける。
    let base = chrono::DateTime::parse_from_rfc3339("2025-01-01T00:00:00Z")
        .unwrap()
        .naive_utc();
    for index in 0..53u128 {
        let user = if index == 52 { other } else { owner };
        let id = Uuid::from_u128(index + 1000);
        let name = if index >= 51 {
            "literal%_back\\slash.png".to_string()
        } else {
            format!("item-{index}.png")
        };
        sqlx::query(
            r#"
            INSERT INTO image_model (
                id,
                user_id,
                filename,
                uuid_filename,
                create_at
            ) VALUES ($1, $2, $3, $4, $5)
            "#,
        )
        .bind(id.to_string())
        .bind(user.to_string())
        .bind(name)
        .bind(format!("{id}.png"))
        .bind(base + chrono::Duration::seconds(index as i64))
        .execute(&pool)
        .await
        .unwrap();
    }
    let response = get(&app, Some(owner), "/images/eneble-images").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(json(response).await.as_object().unwrap().len(), 52);
    for (query, count) in [
        ("query=%20&limit=0", 1),
        ("query=&limit=999", 50),
        ("query=", 50),
    ] {
        let response = get(
            &app,
            Some(owner),
            &format!("/images/eneble-images/search?{query}"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let results = json(response).await;
        assert_eq!(results.as_object().unwrap().len(), count);
        assert!(results.get(Uuid::from_u128(1051).to_string()).is_some());
    }
    for query in ["%25", "%5F", "%5C", "%20LITERAL%20"] {
        for (user, id) in [(owner, 1051), (other, 1052)] {
            let response = get(
                &app,
                Some(user),
                &format!("/images/eneble-images/search?query={query}"),
            )
            .await;
            assert_eq!(response.status(), StatusCode::OK);
            let results = json(response).await;
            assert_eq!(results.as_object().unwrap().len(), 1, "{query}: {results}");
            assert!(results.get(Uuid::from_u128(id).to_string()).is_some());
        }
    }
    let response = get(
        &app,
        Some(owner),
        "/images/eneble-images/search?query=absent",
    )
    .await;
    assert!(json(response).await.as_object().unwrap().is_empty());
    assert_eq!(
        get(&app, None, "/images/eneble-images").await.status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn invalid_document_headers_extensions_and_oversized_posters_create_no_database_rows() {
    let pool = common::test_pool().await;
    let _serial = FILE_TESTS.lock().await;
    let owner = common::create_test_user(&pool, "invalid-media").await;
    let app = app(&pool);
    for (name, kind) in [
        ("fake.pdf", "pdf"),
        ("fake.mp4", "video"),
        ("payload.exe", "file"),
        ("no-extension", "file"),
    ] {
        assert_eq!(
            upload(&app, owner, kind, name, b"<script>invalid</script>", None)
                .await
                .status(),
            StatusCode::BAD_REQUEST
        );
    }
    assert_eq!(
        upload(
            &app,
            owner,
            "video",
            "valid.mp4",
            b"\0\0\0\x18ftypisomfixture",
            Some(&vec![0; 5 * 1024 * 1024 + 1])
        )
        .await
        .status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    let response = send(
        &app,
        Some(owner),
        "POST",
        "/images/upload",
        "multipart/form-data; boundary=media-test",
        b"--media-test--\r\n".to_vec(),
        None,
    )
    .await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            r#"
            SELECT
                count(*)
            FROM image_model
            WHERE user_id = $1
            "#,
        )
        .bind(owner.to_string())
        .fetch_one(&pool)
        .await
        .unwrap(),
        0
    );
}
