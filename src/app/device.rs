//! 端末内のファイル操作は認証済みの固定エンドポイントに限る。
//! ブラウザーが渡したファイル名や端末上の絶対パスを保存先に使わない。
use super::roads::{self, MAX_GRAPH, Roads};
use crate::{
    error::AppError,
    handler::{assets, map},
    model::MapReadQueryPrams,
    offline_maps::{MAX_PACKAGE_BYTES, MapStore},
    tilegen::tile::{GeoBbox, TileId, TilePlan},
};
use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Multipart, Path, Query},
    http::{HeaderMap, StatusCode, header},
    response::{Html, IntoResponse},
    routing::{delete, get, post, put},
};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use std::{path::PathBuf, sync::Arc};
use tokio::{
    io::AsyncWriteExt,
    sync::{Mutex, Semaphore},
    task::spawn_blocking,
};

#[derive(Clone)]
pub(super) struct Files {
    maps: Option<MapStore>,
    pub roads: Option<Roads>,
    root: PathBuf,
    writes: Arc<Semaphore>,
}

impl Files {
    pub async fn open(root: PathBuf) -> Result<Self, String> {
        spawn_blocking(move || {
            // 補助データの破損で、調査記録の閲覧・救出まで止めない。
            let maps = MapStore::open(&root).ok();
            let roads = Roads::open(&root).ok();
            Self {
                maps,
                roads,
                root,
                writes: Arc::new(Semaphore::new(1)),
            }
        })
        .await
        .map_err(|_| "端末内データの確認を中断しました。".to_string())
    }

    fn maps(&self) -> anyhow::Result<&MapStore> {
        self.maps
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("地図の保存先を開けません。"))
    }

    fn roads(&self) -> anyhow::Result<&Roads> {
        self.roads
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("道路網の保存先を開けません。"))
    }
}

pub fn routes() -> Router {
    Router::new()
        .route(
            "/device",
            get(async || Html(include_str!("../../setup/device.html"))),
        )
        .route("/device/status", get(status))
        .route(
            "/device/maps",
            post(install_map).layer(DefaultBodyLimit::max(MAX_PACKAGE_BYTES as usize + 65536)),
        )
        .route("/device/maps/select", put(select_map))
        .route("/device/maps/{id}", delete(remove_map))
        .route(
            "/device/roads",
            post(install_roads)
                .delete(detach_roads)
                .layer(DefaultBodyLimit::max(MAX_GRAPH as usize + 131072)),
        )
        .route(
            "/osrm/routes/compute",
            post(roads::compute).layer(DefaultBodyLimit::max(4096)),
        )
        .route("/map", get(editor))
        .route("/offline-tiles/{id}/{z}/{x}/{y}", get(tile))
        .route(
            "/images/html/{image_name}",
            get(assets::private_image_preview),
        )
        .route(
            "/images/spz/{image_name}",
            get(assets::spz_viewer_html_get_handler),
        )
        .route(
            "/images/glb/{image_name}",
            get(assets::glb_viewer_html_get_handler),
        )
        .route("/static/images/{image_name}", get(assets::serve_image_file))
        .route(
            "/static/marker-icons/{icon_name}",
            get(assets::serve_marker_icon_file),
        )
}

async fn editor(
    Extension(user): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Extension(tera): Extension<Arc<Mutex<tera::Tera>>>,
    Extension(files): Extension<Files>,
    Query(query): Query<MapReadQueryPrams>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    let modes = files
        .roads
        .as_ref()
        .and_then(Roads::active)
        .map(|r| r.modes)
        .unwrap_or_default();
    let map = spawn_blocking(move || files.maps()?.active())
        .await
        .ok()
        .and_then(Result::ok)
        .flatten();
    map::render_editor(
        user,
        pool,
        tera,
        query,
        headers,
        Some(map::DeviceView { map, modes }),
    )
    .await
}

async fn tile(
    Extension(files): Extension<Files>,
    Extension(grid): Extension<Bytes>,
    Path((id, z, x, y)): Path<(String, u8, u32, String)>,
) -> Result<impl IntoResponse, StatusCode> {
    let y = y
        .strip_suffix(".png")
        .and_then(|n| n.parse().ok())
        .ok_or(StatusCode::NOT_FOUND)?;
    let tile = TileId::new(z, x, y).map_err(|_| StatusCode::NOT_FOUND)?;
    let data = if id == "grid" {
        grid
    } else {
        spawn_blocking(move || {
            let maps = files.maps().map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
            let map = maps
                .active()
                .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
                .filter(|m| m.id == id)
                .ok_or(StatusCode::NOT_FOUND)?;
            let [w, s, e, n] = map.bbox;
            let plan = GeoBbox::new(w, s, e, n)
                .and_then(|bbox| TilePlan::new(bbox, map.min_zoom, map.max_zoom))
                .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
            if !plan.contains(tile) {
                return Ok(grid);
            }
            maps.tile(&id, z, x, y)
                .ok()
                .flatten()
                .map(Bytes::from)
                .ok_or(StatusCode::SERVICE_UNAVAILABLE)
        })
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)??
    };
    Ok(([(header::CONTENT_TYPE, "image/png")], data))
}

async fn status(Extension(files): Extension<Files>) -> Result<Json<Value>, AppError> {
    spawn_blocking(move || {
        let maps = files.maps().and_then(MapStore::list);
        let active = files.maps().and_then(MapStore::active);
        Json(json!({
            "mapError": maps.is_err() || active.is_err(),
            "maps": maps.unwrap_or_default(),
            "selected": active.ok().flatten().map(|m|m.id),
            "roadError": files.roads.is_none(),
            "roads": files.roads.as_ref().and_then(Roads::active),
            "free": fs2::available_space(&files.root).ok()
        }))
    })
    .await
    .map_err(|_| AppError::InternalServerError)
}

fn write_permit(files: &Files) -> Result<tokio::sync::OwnedSemaphorePermit, AppError> {
    files
        .writes
        .clone()
        .try_acquire_owned()
        .map_err(|_| AppError::TooManyRequests("別の取り込み・切替を処理中です。".into()))
}

async fn change(
    files: Files,
    work: impl FnOnce(Files) -> anyhow::Result<Value> + Send + 'static,
) -> Result<Json<Value>, AppError> {
    let permit = write_permit(&files)?;
    spawn_blocking(move || {
        let _permit = permit;
        work(files).map(Json).map_err(|_| {
            AppError::Validation("地図・道路網の指定または保存先を確認してください。".into())
        })
    })
    .await
    .map_err(|_| AppError::InternalServerError)?
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    id: String,
}
async fn select_map(
    Extension(files): Extension<Files>,
    Json(selection): Json<Selection>,
) -> Result<Json<Value>, AppError> {
    change(files, move |f| {
        f.maps()?
            .select((selection.id != "grid").then_some(&selection.id))?;
        Ok(json!({}))
    })
    .await
}
async fn remove_map(
    Extension(files): Extension<Files>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    change(files, move |f| {
        f.maps()?.remove(&id)?;
        Ok(json!({}))
    })
    .await
}
async fn detach_roads(Extension(files): Extension<Files>) -> Result<Json<Value>, AppError> {
    change(files, |f| {
        f.roads()?.detach()?;
        Ok(json!({}))
    })
    .await
}
async fn install_map(
    Extension(files): Extension<Files>,
    body: Multipart,
) -> Result<Json<Value>, AppError> {
    import(files, body, false).await
}
async fn install_roads(
    Extension(files): Extension<Files>,
    body: Multipart,
) -> Result<Json<Value>, AppError> {
    import(files, body, true).await
}

async fn import(files: Files, mut body: Multipart, roads: bool) -> Result<Json<Value>, AppError> {
    let permit = write_permit(&files)?;
    let no_space = || AppError::Validation("端末の空き容量と保存先を確認してください。".into());
    let dir = tempfile::Builder::new()
        .prefix(".incoming-")
        .tempdir_in(&files.root)
        .map_err(|_| no_space())?;
    let free = fs2::available_space(&files.root).map_err(|_| no_space())?;
    let mut total = 0u64;
    while let Some(mut field) = body.next_field().await.map_err(|_| AppError::BadRequest)? {
        let (name, limit) = match (roads, field.name()) {
            (false, Some("file")) => ("region.gcmap", MAX_PACKAGE_BYTES),
            (true, Some("manifest")) => ("generation.json", 65536),
            (true, Some("graph")) => ("graph.sqlite", MAX_GRAPH),
            _ => return Err(AppError::BadRequest),
        };
        let mut output = tokio::fs::File::create_new(dir.path().join(name))
            .await
            .map_err(|_| AppError::BadRequest)?;
        let mut bytes = 0u64;
        while let Some(chunk) = field.chunk().await.map_err(|_| AppError::BadRequest)? {
            bytes += chunk.len() as u64;
            total += chunk.len() as u64;
            if bytes > limit {
                return Err(AppError::PayloadTooLarge(
                    "ファイルの上限を超えています。".into(),
                ));
            }
            if total * (if roads { 1 } else { 2 }) + 16 * 1024 * 1024 > free {
                return Err(no_space());
            }
            output.write_all(&chunk).await.map_err(|_| no_space())?;
        }
        output.flush().await.map_err(|_| no_space())?;
        output.sync_all().await.map_err(|_| no_space())?;
    }
    spawn_blocking(move || {
        let _permit = permit;
        let result = if roads {
            files
                .roads()
                .and_then(|store| store.install(dir))
                .map(|m| json!(m))
        } else {
            files
                .maps()
                .and_then(|store| store.install(&dir.path().join("region.gcmap")))
                .map(|m| json!(m))
        };
        result.map(Json).map_err(|_| {
            AppError::Validation(
                "ファイルの形式、世代、破損の有無と空き容量を確認してください。".into(),
            )
        })
    })
    .await
    .map_err(|_| AppError::InternalServerError)?
}
