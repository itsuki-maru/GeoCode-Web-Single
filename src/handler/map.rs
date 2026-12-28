use super::admin::load_clustering_min_zoom;
use crate::error::AppError;
use crate::model::{
    LayerObject, MapAnotherWindowQueryParams, MapObjectQueryResponse, MapObjectQuerySearchParams,
    MapReadQueryPrams, MarkerObject, ShapeObject,
};
use crate::routing::{Osrm, TravelMode};
use crate::utils::{check_ismaster_handler, vec_to_hashmap};
use axum::{
    Json,
    extract::{Extension, Query},
    http::{HeaderMap, header::CACHE_CONTROL},
    response::{Html, IntoResponse},
};
use sqlx::query_as;
use sqlx::sqlite::SqlitePool;
use std::sync::Arc;
use tera::{Context, Tera};
use tokio::sync::Mutex;

const DEFAULT_ANOTHER_MAP_LATITUDE: f64 = 37.65;
const DEFAULT_ANOTHER_MAP_LONGITUDE: f64 = 138.0;
const DEFAULT_ANOTHER_MAP_ZOOM: i32 = 6;

async fn osrm_modes(pool: &SqlitePool) -> Vec<TravelMode> {
    Osrm::configured()
        .available_modes(pool)
        .await
        .inspect_err(|_| tracing::warn!("OSRM mode settings could not be loaded"))
        .unwrap_or_default()
}

fn escape_like_term(term: &str) -> String {
    term.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

pub async fn query_map_objects_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Query(params): Query<MapObjectQuerySearchParams>,
) -> Result<Json<MapObjectQueryResponse>, AppError> {
    let layer_filter = if check_ismaster_handler(&user_id, &params.layer, &pool).await {
        None
    } else {
        Some(params.layer)
    };
    let query1 =
        (!params.query1.is_empty()).then(|| format!("%{}%", escape_like_term(&params.query1)));
    let query2 =
        (!params.query2.is_empty()).then(|| format!("%{}%", escape_like_term(&params.query2)));

    let markers = sqlx::query_as::<_, MarkerObject>(
        r#"
        SELECT id, layer_id, marker_name, latitude, longitude, detail, update_at
        FROM marker_info_model
        WHERE user_id = $1
          AND ($2 IS NULL OR layer_id = $2)
          AND ($3 IS NULL OR marker_name LIKE $3 ESCAPE '\' OR detail LIKE $3 ESCAPE '\')
          AND ($4 IS NULL OR marker_name LIKE $4 ESCAPE '\' OR detail LIKE $4 ESCAPE '\')
        "#,
    )
    .bind(&user_id)
    .bind(layer_filter.as_deref())
    .bind(query1.as_deref())
    .bind(query2.as_deref())
    .fetch_all(&pool)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    let shape_ids = sqlx::query_scalar::<_, String>(
        r#"
        SELECT id
        FROM shape_model
        WHERE user_id = $1
          AND ($2 IS NULL OR layer_id = $2)
          AND (
            $3 IS NULL
            OR COALESCE(name, '') LIKE $3 ESCAPE '\'
            OR COALESCE(json_extract(geojson, '$.properties.memo'), '') LIKE $3 ESCAPE '\'
          )
          AND (
            $4 IS NULL
            OR COALESCE(name, '') LIKE $4 ESCAPE '\'
            OR COALESCE(json_extract(geojson, '$.properties.memo'), '') LIKE $4 ESCAPE '\'
          )
        ORDER BY created_at ASC
        "#,
    )
    .bind(&user_id)
    .bind(layer_filter.as_deref())
    .bind(query1.as_deref())
    .bind(query2.as_deref())
    .fetch_all(&pool)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    Ok(Json(MapObjectQueryResponse {
        markers: vec_to_hashmap(markers, |marker| marker.id.clone()),
        shape_ids,
    }))
}

// HTML地図の取得ハンドラー
pub async fn map_get_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Extension(tera): Extension<Arc<Mutex<Tera>>>,
    Query(params): Query<MapReadQueryPrams>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    render_editor(user_id, pool, tera, params, headers, None).await
}

/// 地域地図は端末のカタログだけから選ぶ。外部URLを持つ背景設定は引き継がない。
pub(crate) struct DeviceView {
    pub map: Option<crate::offline_maps::MapInfo>,
    pub modes: Vec<TravelMode>,
}

pub(crate) async fn render_editor(
    user_id: String,
    pool: SqlitePool,
    tera: Arc<Mutex<Tera>>,
    params: MapReadQueryPrams,
    headers: HeaderMap,
    device: Option<DeviceView>,
) -> Result<impl IntoResponse, AppError> {
    let is_mobile = crate::mobile_layout(&headers);
    let offline = device.is_some();
    let region = device.as_ref().and_then(|device| device.map.as_ref());
    let (tile_servers, fallback) = if offline {
        let tile = crate::model::TileServers {
            id: 1,
            kind: "raster".into(),
            provider: "generic".into(),
            style_url: None,
            google_map_type: None,
            enabled: true,
            allow_temporary_share: false,
            allow_live_map: false,
            include_foreign_tiles: true,
            layer_name: "端末内".into(),
            label: region.map_or_else(|| "座標グリッド".into(), |m| tera::escape_html(&m.name)),
            url: format!(
                "/offline-tiles/{}/{{z}}/{{x}}/{{y}}.png",
                region.map_or("grid", |m| m.id.as_str())
            ),
            attribution: region.map_or_else(String::new, |m| tera::escape_html(&m.attribution)),
            min_zoom: Some(0),
            max_zoom: Some(22),
            create_at: String::new(),
            updated_at: String::new(),
        };
        (vec![tile], Some(1))
    } else {
        let catalog =
            crate::db::load_available_tile_servers(&pool, crate::db::BasemapScope::Normal).await?;
        (catalog.tiles, catalog.fallback_id)
    };
    let tile_servers_hash_map = vec_to_hashmap(tile_servers, |t| t.id);

    let marker_id = params.marker_id;
    let latitude = params
        .latitude
        .unwrap_or_else(|| region.map_or(39.200, |m| (m.bbox[1] + m.bbox[3]) / 2.0));
    let longitude = params
        .longitude
        .unwrap_or_else(|| region.map_or(138.500, |m| (m.bbox[0] + m.bbox[2]) / 2.0));
    let layer = params.layer;
    let is_master = params.is_master.unwrap_or(true);
    let parent_data = params.data_source.as_deref() == Some("parent");

    let render_html = if is_mobile {
        "map-mobile.html"
    } else {
        "map.html"
    };

    let mut context = Context::new();

    let zoom = match marker_id {
        Some(id) => {
            context.insert("markerId", &id);
            18
        },
        None => {
            context.insert("markerId", "0");
            region.map_or(6, |m| m.min_zoom)
        },
    };

    let markers = if parent_data {
        Ok(Vec::new())
    } else if is_master {
        query_as!(
            MarkerObject,
            r#"
            SELECT
                id,
                layer_id,
                marker_name,
                latitude,
                longitude,
                detail,
                update_at
            FROM marker_info_model
            WHERE user_id = $1
            "#,
            user_id,
        )
        .fetch_all(&pool)
        .await
    } else {
        query_as!(
            MarkerObject,
            r#"
            SELECT
                id,
                layer_id,
                marker_name,
                latitude,
                longitude,
                detail,
                update_at
            FROM marker_info_model
            WHERE user_id = $1 AND layer_id = $2
            "#,
            user_id,
            layer,
        )
        .fetch_all(&pool)
        .await
    }
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    let markers_hash_map = vec_to_hashmap(markers, |m| m.id.clone());

    let layers = sqlx::query_as::<_, LayerObject>(
        r#"
        SELECT
            layer_model.id,
            layer_model.user_id,
            layer_model.layer_name,
            layer_model.is_master,
            layer_model.restrict_free_text,
            layer_model.marker_icon_id,
            marker_icon_model.uuid_filename AS marker_icon_filename
        FROM layer_model
        LEFT JOIN marker_icon_model
            ON marker_icon_model.id = layer_model.marker_icon_id
        WHERE layer_model.user_id = $1
        "#,
    )
    .bind(&user_id)
    .fetch_all(&pool)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    let layers_hash_map = vec_to_hashmap(layers, |l| l.id.clone());

    let shapes = sqlx::query_as::<_, ShapeObject>(if is_master {
        r#"
        SELECT
            id,
            user_id,
            layer_id,
            shape_type,
            name,
            geojson,
            created_at,
            updated_at
        FROM shape_model
        WHERE user_id = $1
        ORDER BY created_at ASC
        "#
    } else {
        r#"
        SELECT
            id,
            user_id,
            layer_id,
            shape_type,
            name,
            geojson,
            created_at,
            updated_at
        FROM shape_model
        WHERE user_id = $1 AND layer_id = $2
        ORDER BY created_at ASC
        "#
    });
    let shapes = if parent_data {
        Ok(Vec::new())
    } else if is_master {
        shapes.bind(&user_id).fetch_all(&pool).await
    } else {
        shapes
            .bind(&user_id)
            .bind(layer.as_deref())
            .fetch_all(&pool)
            .await
    }
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    context.insert("layer", &layer);
    context.insert("is_master", &is_master);
    context.insert("latitude", &latitude);
    context.insert("longitude", &longitude);
    context.insert("zoom", &zoom);
    context.insert("clusteringMinZoom", &load_clustering_min_zoom(&pool).await?);
    context.insert("tileServers", &tile_servers_hash_map);
    if let Some(id) = fallback {
        context.insert("fallbackTileServerId", &id.to_string());
    }
    context.insert("offline", &offline);
    context.insert("offlineMapId", region.map_or("", |m| m.id.as_str()));
    let modes = if let Some(device) = device {
        device.modes
    } else {
        osrm_modes(&pool).await
    };
    context.insert("osrmModes", &modes);
    context.insert(
        "geocoderCsis",
        &(!offline && crate::config::CONFIG.geocoder.uses_csis()),
    );
    context.insert("tileVisibilityAccountId", &user_id);
    if offline {
        context.insert("tileOverlays", &serde_json::json!([]));
    } else {
        context.insert(
            "tileOverlays",
            &crate::handler::tile_overlays::selected_tiles(&pool, &user_id).await?,
        );
    }
    context.insert(
        "mapDataSource",
        if parent_data { "parent" } else { "server" },
    );
    context.insert("layersFromAxum", &layers_hash_map);
    context.insert("markersFromAxum", &markers_hash_map);
    context.insert("shapesFromAxum", &shapes);

    let tera = tera.lock().await;
    match tera.render(render_html, &context) {
        Ok(rendered) => Ok(([(CACHE_CONTROL, "no-store")], Html(rendered)).into_response()),
        Err(e) => {
            tracing::error!("{}", e);
            Err(AppError::InternalServerError)
        },
    }
}

// 地図別画面HTMLの取得ハンドラー
pub async fn map_another_get_handler(
    Extension(user_id): Extension<String>,
    Extension(pool): Extension<SqlitePool>,
    Extension(tera): Extension<Arc<Mutex<Tera>>>,
    Query(params): Query<MapAnotherWindowQueryParams>,
) -> Result<impl IntoResponse, AppError> {
    // タイルサーバの一覧を取得
    let basemaps =
        crate::db::load_available_tile_servers(&pool, crate::db::BasemapScope::Normal).await?;
    let tile_servers = basemaps.tiles;

    // タイルサーバをハッシュマップに変換
    let tile_servers_hash_map = vec_to_hashmap(tile_servers, |t| t.id);

    // マーカーをクラスタリングするかどうか
    let is_cluster = params.is_cluster.unwrap_or(true);

    // レイヤーを取得
    let layers = sqlx::query_as::<_, LayerObject>(
        r#"
        SELECT
            layer_model.id,
            layer_model.user_id,
            layer_model.layer_name,
            layer_model.is_master,
            layer_model.restrict_free_text,
            layer_model.marker_icon_id,
            marker_icon_model.uuid_filename AS marker_icon_filename
        FROM layer_model
        LEFT JOIN marker_icon_model
            ON marker_icon_model.id = layer_model.marker_icon_id
        WHERE layer_model.user_id = $1
        "#,
    )
    .bind(&user_id)
    .fetch_all(&pool)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "database error.");
        AppError::Sqlx(e)
    })?;

    // レイヤーをハッシュマップに変換
    let layers_hash_map = vec_to_hashmap(layers, |l| l.id.clone());

    let mut context = Context::new();
    context.insert("latitude", &DEFAULT_ANOTHER_MAP_LATITUDE);
    context.insert("longitude", &DEFAULT_ANOTHER_MAP_LONGITUDE);
    context.insert("zoom", &DEFAULT_ANOTHER_MAP_ZOOM);
    context.insert("tileServers", &tile_servers_hash_map);
    if let Some(id) = basemaps.fallback_id {
        context.insert("fallbackTileServerId", &id.to_string());
    }
    context.insert("osrmModes", &osrm_modes(&pool).await);
    context.insert("geocoderCsis", &crate::config::CONFIG.geocoder.uses_csis());
    context.insert("tileVisibilityAccountId", &user_id);
    context.insert(
        "tileOverlays",
        &crate::handler::tile_overlays::selected_tiles(&pool, &user_id).await?,
    );
    context.insert("is_cluster", &is_cluster);
    context.insert("clusteringMinZoom", &load_clustering_min_zoom(&pool).await?);
    // 開発用Viteの親だけを明示的に許可し、リリース版は同一originに限定する。
    context.insert(
        "shareParentOrigins",
        &if cfg!(debug_assertions) {
            vec!["http://localhost:5173"]
        } else {
            vec![]
        },
    );
    context.insert("layersFromAxum", &layers_hash_map);
    // 地物はグループ選択時にキャッシュまたはレイヤ別APIから読み込む。
    context.insert("markersFromAxum", &serde_json::json!({}));
    context.insert("shapesFromAxum", &serde_json::json!([]));

    let tera = tera.lock().await;
    match tera.render("map-anather.html", &context) {
        Ok(rendered) => Ok(([(CACHE_CONTROL, "no-store")], Html(rendered)).into_response()),
        Err(e) => {
            tracing::error!("{}", e);
            Err(AppError::InternalServerError)
        },
    }
}
