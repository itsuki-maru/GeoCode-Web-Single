use crate::handler::answer_map::answer_map_handler;
use crate::handler::answer_map_filter::filter_handler;
use crate::handler::form_answers::{
    answer_options_handler, check_csv_handler, download_answers_handler, export_answers_handler,
    search_answers_handler,
};
use crate::handler::{background_maps, tile_overlays, tile_server_settings};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Extension},
    http::{
        Method,
        header::{self, HeaderName, HeaderValue},
    },
    middleware,
    routing::{delete, get, post, put},
};
use sqlx::sqlite::SqlitePool;
use std::str::FromStr;
use std::sync::Arc;
use tera::Tera;
use tokio::sync::Mutex;
use tower_http::{cors::CorsLayer, set_header::SetResponseHeaderLayer};

use crate::config::CONFIG;
use crate::handler::account::{
    account_password_update_handler, account_privacy_update_handler, auth_check_handler,
    disable_token, get_account_info_handler, refresh_token_handler, signup_handler, token_handler,
};
use crate::handler::admin::{
    admin_index_get_handler, create_users_handler, get_map_display_settings, get_users_handler,
    unlock_account_handler, update_map_display_settings, update_users_handler,
};
use crate::handler::assets::{
    glb_viewer_html_get_handler, image_preview_html_get_handler, serve_image_file,
    serve_marker_icon_file, serve_static_file, spz_viewer_html_get_handler,
};
use crate::handler::external_site::{
    get_external_site_url_handler, update_external_site_url_handler,
};
use crate::handler::files::{export_json_handler, import_json_handler};
use crate::handler::images::{
    delete_image_handler, get_enable_images_handler, get_enable_images_limit_handler,
    query_image_handler, upload_image_handler,
};
use crate::handler::layers::{
    create_layer_handler, delete_layer_handler, get_all_layers_handler, master_layer_get_handler,
    update_layername_handler,
};
use crate::handler::live_location::{
    create_live_location_session_handler, delete_live_location_session_handler,
    stop_live_location_session_handler, update_live_location_session_handler,
};
use crate::handler::live_map::{
    authenticate_live_map_handler, create_live_map_handler, get_admin_live_locations_handler,
    get_public_live_map_positions_handler, list_live_maps_handler, live_map_page_handler,
    revoke_live_map_handler, rotate_live_map_url_handler, update_live_location_permission_handler,
    update_live_map_handler,
};
use crate::handler::map::{map_another_get_handler, map_get_handler, query_map_objects_handler};
use crate::handler::marker_forms::{
    create_common_form_handler, delete_common_form_handler, get_common_form_handler,
    get_marker_form_config_handler, get_shape_form_config_handler, list_common_forms_handler,
    public_marker_form_get_handler, public_shape_form_get_handler, rotate_marker_form_url_handler,
    rotate_shape_form_url_handler, submit_marker_form_handler, submit_shape_form_handler,
    update_common_form_handler, update_marker_form_config_handler,
    update_shape_form_config_handler,
};
use crate::handler::marker_icons::{
    delete_marker_icon_handler, get_marker_icons_handler, search_marker_icons_handler,
    upload_marker_icon_handler,
};
use crate::handler::markers::{
    create_marker_handler, delete_marker_handler, marker_get_handler, query_marker_handler,
    update_marker_info_handler, update_marker_position_handler,
};
use crate::handler::onetime_url::{
    current_url_handler, generate_url_handler, invalidate_url_handler, list_urls_handler,
    temporary_map_auth_handler, temporary_map_get_handler,
};
use crate::handler::shapes::{
    create_shape_handler, delete_shape_handler, shapes_get_handler, update_shape_geometry_handler,
    update_shape_handler,
};
use crate::handler::tiles::{proxy_tile_handler, tile_proxy_revision_script};
use crate::handler::totp::{
    token_totp_handler, totp_disable_handler, totp_setup_handler, totp_verify_handler,
};
use crate::middleware::{
    cookie_validator::CookieValidator, flexible_cookie_validator::FlexibleCookieValidator,
    print_req_res::print_request_response, refresh_cookie_validator::RefreshCookieValidator,
    security::security_headers_and_origin,
};

use crate::tile_settings::TileSettings;

pub fn build_router(
    pool: SqlitePool,
    tera: Arc<Mutex<Tera>>,
    tile_cache: Option<redis::aio::ConnectionManager>,
) -> Router {
    build_router_with_tile_settings(pool, tera, tile_cache, Arc::new(TileSettings::from_env()))
}

pub fn build_router_with_tile_settings(
    pool: SqlitePool,
    tera: Arc<Mutex<Tera>>,
    tile_cache: Option<redis::aio::ConnectionManager>,
    tile_settings: Arc<TileSettings>,
) -> Router {
    let local_tiles = crate::local_tiles::LocalTiles::new(CONFIG.local_tiles.clone(), pool.clone());
    build_router_with_local_tiles(pool, tera, tile_cache, tile_settings, local_tiles)
}

pub fn build_router_with_local_tiles(
    pool: SqlitePool,
    tera: Arc<Mutex<Tera>>,
    tile_cache: Option<redis::aio::ConnectionManager>,
    tile_settings: Arc<TileSettings>,
    local_tiles: Arc<crate::local_tiles::LocalTiles>,
) -> Router {
    build_router_with_local_services(
        pool,
        tera,
        tile_cache,
        tile_settings,
        local_tiles,
        Router::new(),
    )
}

pub fn build_router_with_local_services(
    pool: SqlitePool,
    tera: Arc<Mutex<Tera>>,
    tile_cache: Option<redis::aio::ConnectionManager>,
    tile_settings: Arc<TileSettings>,
    local_tiles: Arc<crate::local_tiles::LocalTiles>,
    local_routes: Router,
) -> Router {
    // CORSの設定
    let mut cors = CorsLayer::new()
        .allow_methods(vec![Method::GET, Method::POST, Method::PUT, Method::DELETE])
        .allow_headers(vec![
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::ACCEPT,
            header::ORIGIN,
            HeaderName::from_str("X-Requested-With").unwrap(),
            HeaderName::from_static("idempotency-key"),
            HeaderName::from_static("x-import-account"),
            HeaderName::from_static("x-ai-account-id"),
        ])
        .allow_credentials(true)
        .expose_headers(vec![header::CONTENT_TYPE, header::RETRY_AFTER]);

    let mut allowed_origins: Vec<HeaderValue> = CONFIG
        .allow_origins
        .split(',')
        .filter_map(|origin| origin.trim().parse::<HeaderValue>().ok())
        .collect();
    if cfg!(debug_assertions) {
        allowed_origins.push(HeaderValue::from_static("http://localhost:5173"));
    }
    if !allowed_origins.is_empty() {
        cors = cors.allow_origin(allowed_origins);
    }

    let map_settings_routes = Router::new()
        .route(
            "/admin/google-maps-settings",
            get(crate::google_maps::admin_get).put(crate::google_maps::admin_update),
        )
        .route(
            "/admin/google-maps-settings/check",
            post(crate::google_maps::admin_check),
        )
        .route(
            "/admin/google-maps-settings/routes",
            get(crate::google_maps::routes::admin_get)
                .put(crate::google_maps::routes::admin_update),
        )
        .route(
            "/admin/osrm-settings",
            get(crate::routing::osrm_admin_get)
                .put(crate::routing::osrm_admin_update)
                .layer(DefaultBodyLimit::max(48 * 1024)),
        )
        .route(
            "/admin/osrm-settings/check",
            post(crate::routing::osrm_admin_check),
        )
        .route(
            "/admin/tile-server-settings",
            get(tile_server_settings::get_settings),
        )
        .route(
            "/admin/tile-server-settings/proxy",
            put(tile_server_settings::update_proxy),
        )
        .route(
            "/admin/tile-server-settings/proxy/check",
            post(tile_server_settings::check_proxy),
        )
        .route(
            "/admin/tile-server-settings/vector-origins",
            put(tile_server_settings::update_vector_origins),
        )
        .layer(DefaultBodyLimit::max(16 * 1024));

    // アクセストークンによる認可を要する
    let mut secured_routes = editor_routes()
        .route("/map", get(map_get_handler))
        .merge(map_settings_routes)
        .merge(
            Router::new()
                .route(
                    "/admin/ai-settings",
                    get(crate::handler::ai::admin_get).put(crate::handler::ai::admin_update),
                )
                .route(
                    "/admin/ai-settings/check",
                    post(crate::handler::ai::admin_check),
                )
                .route("/ai/capabilities", get(crate::handler::ai::capabilities))
                .route("/ai/chat", post(crate::handler::ai::chat))
                .route("/ai/suggestions", post(crate::ai::suggestions::suggest))
                .route("/ai/execute", post(crate::ai::actions::execute))
                .route("/ai/assist/execute", post(crate::ai::assistant::execute))
                .route(
                    "/ai/operations/prepare",
                    post(crate::ai::operations::prepare),
                )
                .route("/ai/operations/commit", post(crate::ai::operations::commit))
                .route("/ai/operations/{id}", get(crate::ai::operations::status))
                .layer(DefaultBodyLimit::max(256 * 1024)),
        )
        .merge(
            Router::new()
                .route("/ai/transcribe", post(crate::handler::ai::transcribe))
                .layer(DefaultBodyLimit::max(11 * 1024 * 1024)),
        )
        .route(
            "/admin/map-display-settings",
            get(get_map_display_settings).put(update_map_display_settings),
        )
        .route(
            "/admin/background-maps",
            get(background_maps::admin_list).post(background_maps::admin_create),
        )
        .route(
            "/admin/background-maps/fallbacks",
            put(background_maps::admin_update_fallbacks),
        )
        .route(
            "/admin/background-maps/{id}",
            put(background_maps::admin_update).delete(background_maps::admin_delete),
        )
        .route("/tile-overlays", get(tile_overlays::user_list))
        .route("/tile-overlays/{id}", put(tile_overlays::user_select))
        .route(
            "/admin/tile-overlays",
            get(tile_overlays::admin_list).post(tile_overlays::admin_create),
        )
        .route(
            "/admin/tile-overlays/{id}",
            put(tile_overlays::admin_update).delete(tile_overlays::admin_delete),
        )
        .route("/map-another", get(map_another_get_handler))
        .route(
            "/marker/{marker_id}/form/rotate-url",
            post(rotate_marker_form_url_handler),
        )
        .route(
            "/shape/{shape_id}/form/rotate-url",
            post(rotate_shape_form_url_handler),
        )
        .route("/file/export/{layer_id}", get(export_json_handler))
        .route("/admin", get(admin_index_get_handler))
        .route("/tile-server-settings", get(admin_index_get_handler))
        .route("/google-maps-settings", get(admin_index_get_handler))
        .route("/osrm-settings", get(admin_index_get_handler))
        .route("/admin/users", get(get_users_handler))
        .route(
            "/admin/user/password-reset/{update_user_id}",
            post(update_users_handler),
        )
        .route(
            "/admin/user/unlock/{unlock_user_id}",
            post(unlock_account_handler),
        )
        .route("/admin/user/create", post(create_users_handler))
        .route(
            "/onetimeurl/generate",
            post(generate_url_handler).layer(DefaultBodyLimit::max(33 * 1024 * 1024)),
        )
        .merge(
            Router::new()
                .route("/onetimeurl/list", get(list_urls_handler))
                .route("/onetimeurl/current", get(current_url_handler))
                .layer(SetResponseHeaderLayer::overriding(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("no-store"),
                )),
        )
        .route(
            "/onetimeurl/delete/{id_url}",
            delete(invalidate_url_handler),
        )
        .route("/account/privacy", put(account_privacy_update_handler))
        .route("/account/totp/setup", post(totp_setup_handler))
        .route("/account/totp/verify", post(totp_verify_handler))
        .route("/account/totp/disable", post(totp_disable_handler))
        .route(
            "/external-site-url",
            get(get_external_site_url_handler).put(update_external_site_url_handler),
        );

    secured_routes = secured_routes
        .route(
            "/live-camera/capabilities",
            get(crate::handler::live_camera::capabilities),
        )
        .route(
            "/live-location/session/{id}/camera",
            post(crate::handler::live_camera::start),
        )
        .route(
            "/live-camera/sessions/{id}",
            delete(crate::handler::live_camera::stop),
        )
        .route(
            "/live-camera/sessions/{id}/exchange",
            post(crate::handler::live_camera::publisher_exchange),
        )
        .route(
            "/live-location/session",
            post(create_live_location_session_handler),
        )
        .route(
            "/live-location/session/{session_id}",
            put(update_live_location_session_handler).delete(delete_live_location_session_handler),
        )
        .route(
            "/live-location/session/{session_id}/stop",
            post(stop_live_location_session_handler),
        )
        .route(
            "/admin/live-locations",
            get(get_admin_live_locations_handler),
        )
        .route(
            "/admin/users/{user_id}/live-location-permission",
            put(update_live_location_permission_handler),
        )
        .route(
            "/admin/live-map-layers",
            get(crate::handler::live_map_layers::candidates),
        )
        .route(
            "/admin/live-maps",
            get(list_live_maps_handler).post(create_live_map_handler),
        )
        .route(
            "/admin/live-maps/{map_id}",
            put(update_live_map_handler).delete(revoke_live_map_handler),
        )
        .route(
            "/admin/live-maps/{map_id}/rotate-url",
            post(rotate_live_map_url_handler),
        );

    if CONFIG.allow_user_update_password {
        secured_routes = secured_routes.route(
            "/account/password-update",
            post(account_password_update_handler),
        );
    }

    let secured_routes = secured_routes
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .layer(CookieValidator);

    let native_form_routes = Router::new()
        .route(
            "/form-answers/map-csv-download",
            post(crate::handler::answer_map_csv::download_handler),
        )
        .route("/form-answers/map", post(answer_map_handler))
        .route(
            "/form-answers/map-print",
            post(crate::handler::answer_map::answer_map_print_handler),
        )
        .route("/form-answers/download", post(download_answers_handler))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .layer(CookieValidator)
        .layer(axum::middleware::from_fn(
            crate::middleware::native_form_auth::notify_auth_error,
        ));

    let route_search = Router::new()
        .route(
            "/google-maps/routes/compute",
            post(crate::google_maps::routes::compute),
        )
        .route("/osrm/routes/compute", post(crate::routing::compute_osrm))
        .layer(DefaultBodyLimit::max(4 * 1024))
        .layer(CookieValidator)
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ));

    let import_route = Router::new()
        .route("/file/import", post(import_json_handler))
        .layer(DefaultBodyLimit::max(21 * 1024 * 1024))
        .layer(CookieValidator);

    // アクセストークン不要
    let mut not_secured_routes = entry_routes()
        .route("/health-check", get(crate::health_check_handler))
        // 共有ページのトークンまたはアカウントをハンドラーで確認する。
        .route("/google-maps/context", post(crate::google_maps::context))
        .route(
            "/google-maps/tiles/{z}/{x}/{y}",
            get(crate::google_maps::tile),
        )
        .route("/google-maps/viewport", get(crate::google_maps::viewport))
        .route("/geocode", post(crate::handler::geocoding::search_handler))
        .route(
            "/live-api/maps/{public}/members/{member}/camera/viewers",
            post(crate::handler::live_camera::join).layer(DefaultBodyLimit::max(262_144)),
        )
        .route(
            "/live-api/maps/{public}/camera/viewers/{id}/exchange",
            post(crate::handler::live_camera::viewer_exchange)
                .layer(DefaultBodyLimit::max(262_144)),
        )
        .route(
            "/live-api/maps/{public}/camera/viewers/{id}",
            delete(crate::handler::live_camera::leave).layer(DefaultBodyLimit::max(4096)),
        )
        .route("/live/{public_id}", get(live_map_page_handler))
        .route(
            "/live/{public_id}/authenticate",
            post(authenticate_live_map_handler),
        )
        .route(
            "/live-api/maps/{public_id}/positions",
            get(get_public_live_map_positions_handler),
        )
        .route(
            "/onetime/{url_id}",
            get(temporary_map_get_handler).post(temporary_map_auth_handler),
        )
        .route(
            "/images/html/{image_name}",
            get(image_preview_html_get_handler),
        );

    // 環境変数によりルート登録を切り替え
    if CONFIG.allow_user_create_account {
        not_secured_routes = not_secured_routes.route("/account/signup", post(signup_handler));
    }
    let not_secured_routes = not_secured_routes.layer(DefaultBodyLimit::max(1024 * 1024));

    let public_form_routes = Router::new()
        .route(
            "/forms/{public_id}",
            get(public_marker_form_get_handler).post(submit_marker_form_handler),
        )
        .route(
            "/shape-forms/{public_id}",
            get(public_shape_form_get_handler).post(submit_shape_form_handler),
        )
        .layer(DefaultBodyLimit::max(6 * 1024 * 1024));

    // リフレッシュトークンを要する
    let token_refresh_routes = Router::new()
        .route("/account/refresh", post(refresh_token_handler))
        .layer(RefreshCookieValidator);

    // アクセストークンを持たない場合においても内部サービスへ接続
    let flex_secured_routes = Router::new()
        .route("/images/spz/{image_name}", get(spz_viewer_html_get_handler))
        .route("/images/glb/{image_name}", get(glb_viewer_html_get_handler))
        .route("/static/images/{image_name}", get(serve_image_file))
        .route(
            "/static/marker-icons/{icon_name}",
            get(serve_marker_icon_file),
        )
        .route("/tile/{z}/{x}/{y_png}", get(proxy_tile_handler))
        .route(
            "/local-tiles/{dataset}/{profile}/{z}/{x}/{y_png}",
            get(crate::handler::local_tiles::tile),
        )
        .layer(FlexibleCookieValidator);

    // 最終的なAPIルート
    Router::new()
        .merge(secured_routes)
        .merge(crate::passkey::routes())
        .merge(native_form_routes)
        .merge(not_secured_routes)
        .merge(public_form_routes)
        .merge(upload_routes(CONFIG.upload_limits.request_bytes()).layer(CookieValidator))
        .merge(route_search)
        .merge(local_routes)
        .merge(import_route)
        .merge(token_refresh_routes)
        .merge(flex_secured_routes)
        .route("/tile-proxy-revision.js", get(tile_proxy_revision_script))
        .layer(Extension(crate::model::Capabilities {
            offline: false,
            sharing: true,
            public_forms: true,
            live: true,
            external_services: true,
            local_routing: false,
            portable_records: true,
        }))
        .layer(cors)
        .layer(Extension(
            crate::handler::live_camera::CameraConfig::from_env(),
        ))
        .layer(Extension(pool))
        .layer(Extension(
            crate::handler::geocoding::GeocoderClient::default(),
        ))
        .layer(Extension(tile_cache))
        .layer(Extension(tera))
        .layer(middleware::from_fn(print_request_response))
        .layer(middleware::from_fn(security_headers_and_origin))
        .layer(Extension(tile_settings))
        .layer(Extension(Arc::new(
            crate::google_maps::GoogleMaps::default(),
        )))
        .layer(Extension(crate::routing::Osrm::configured()))
        .layer(Extension(local_tiles))
        // 個別に上限を指定していないルートの既定値。ファイルの設定は /images/upload のみ。
        .layer(DefaultBodyLimit::max(105 * 1024 * 1024))
        .fallback(crate::custom_not_found_handler)
}

// 端末内で利用できる入口と編集機能。認証と本文サイズの制限は呼び出し側で適用する。
pub(crate) fn entry_routes() -> Router {
    Router::new()
        .route("/", get(crate::root_handler))
        .route("/index", get(crate::index_handler))
        .route("/app-init", get(crate::get_app_init_handler))
        .route("/favicon.ico", get(crate::serve_favicon))
        .route("/assets/{uri}", get(serve_static_file))
        .route("/account/token", post(token_handler))
        .route("/account/totp/token", post(token_totp_handler))
        .route("/licanses", get(crate::licenses_get_handler))
}

pub(crate) fn upload_routes(image_limit: usize) -> Router {
    Router::new()
        .route(
            "/images/upload",
            post(upload_image_handler).layer(DefaultBodyLimit::max(image_limit)),
        )
        .route(
            "/marker-icons/upload",
            post(upload_marker_icon_handler).layer(DefaultBodyLimit::max(6 * 1024 * 1024)),
        )
        .route(
            "/file/portable/import",
            post(crate::portable_records::import_handler).layer(DefaultBodyLimit::max(
                crate::portable_records::REQUEST_LIMIT,
            )),
        )
        .route(
            "/file/portable/export/{layer_id}",
            get(crate::portable_records::export_handler),
        )
        .route(
            "/file/portable",
            get(async || axum::response::Html(include_str!("../setup/device.html"))),
        )
}

pub(crate) fn editor_routes() -> Router {
    Router::new()
        .route(
            "/form-answers/{kind}/{answer_id}",
            get(crate::handler::marker_forms::answer_edit::get_handler)
                .put(crate::handler::marker_forms::answer_edit::update_handler)
                .delete(crate::handler::marker_forms::answer_edit::delete_handler)
                .layer(DefaultBodyLimit::max(6 * 1024 * 1024)),
        )
        .route("/images/eneble-images", get(get_enable_images_handler))
        .route("/images/eneble-images/search", get(query_image_handler))
        .route("/images/delete/{image_id}", delete(delete_image_handler))
        .route("/marker-icons/search", get(search_marker_icons_handler))
        .route(
            "/marker-icons/{icon_id}",
            delete(delete_marker_icon_handler),
        )
        .route(
            "/common-forms",
            get(list_common_forms_handler).post(create_common_form_handler),
        )
        .route(
            "/common-forms/{id}",
            get(get_common_form_handler)
                .put(update_common_form_handler)
                .delete(delete_common_form_handler),
        )
        .route("/form-answers/options", post(answer_options_handler))
        .route("/form-answers/search", post(search_answers_handler))
        .route("/form-answers/map-filter", post(filter_handler))
        .route(
            "/form-answers/map-presets",
            get(crate::handler::answer_map_presets::list_handler)
                .post(crate::handler::answer_map_presets::create_handler)
                .layer(tower_http::set_header::SetResponseHeaderLayer::overriding(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("no-store"),
                )),
        )
        .route(
            "/form-answers/map-presets/data",
            post(crate::handler::answer_map_preset_data::data_handler),
        )
        .route(
            "/form-answers/map-presets/text-fold",
            post(crate::handler::answer_map_preset_text::fold_handler),
        )
        .route(
            "/form-answers/map-presets/evaluate",
            post(crate::handler::answer_map_presets::evaluate_handler),
        )
        .route(
            "/form-answers/map-presets/{id}",
            delete(crate::handler::answer_map_presets::delete_handler).layer(
                tower_http::set_header::SetResponseHeaderLayer::overriding(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("no-store"),
                ),
            ),
        )
        .route(
            "/form-answers/map-csv-check",
            post(crate::handler::answer_map_csv::check_handler),
        )
        .route("/form-answers/csv", post(export_answers_handler))
        .route("/form-answers/csv-check", post(check_csv_handler))
        .route(
            "/marker/{marker_id}/form",
            get(get_marker_form_config_handler).put(update_marker_form_config_handler),
        )
        .route(
            "/marker/{marker_id}/form/input",
            get(crate::handler::marker_forms::get_marker_input_handler),
        )
        .route(
            "/marker/{marker_id}/form/submissions",
            post(crate::handler::marker_forms::submit_marker_input_handler)
                .layer(DefaultBodyLimit::max(6 * 1024 * 1024)),
        )
        .route(
            "/shape/{shape_id}/form/input",
            get(crate::handler::marker_forms::get_shape_input_handler),
        )
        .route(
            "/shape/{shape_id}/form/submissions",
            post(crate::handler::marker_forms::submit_shape_input_handler)
                .layer(DefaultBodyLimit::max(6 * 1024 * 1024)),
        )
        .route(
            "/shape/{shape_id}/form",
            get(get_shape_form_config_handler).put(update_shape_form_config_handler),
        )
        .route(
            "/shape/{id}/form/body",
            get(crate::handler::marker_forms::answer_edit::shape_body_handler),
        )
        .route(
            "/marker/{id}/form/body",
            get(crate::handler::marker_forms::answer_edit::marker_body_handler),
        )
        .route(
            "/images/eneble-images/{limit}",
            get(get_enable_images_limit_handler),
        )
        .route("/marker-icons", get(get_marker_icons_handler))
        .route("/account/auth", get(auth_check_handler))
        .route("/layer", post(create_layer_handler))
        .route("/layer/masterid", get(master_layer_get_handler))
        .route(
            "/layer/read/all",
            get(get_all_layers_handler).layer(
                tower_http::set_header::SetResponseHeaderLayer::overriding(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("no-store"),
                ),
            ),
        )
        .route(
            "/layer/{layer_id}/input-policy",
            put(crate::handler::layer_input_policy::update_handler),
        )
        .route("/layer/delete/{layer_id}", delete(delete_layer_handler))
        .route("/layer/update/{layer_id}", put(update_layername_handler))
        .route(
            "/layer/{layer_id}/form",
            get(crate::handler::layer_forms::get_handler),
        )
        .route("/marker", post(create_marker_handler))
        .route("/marker/read/all", get(marker_get_handler))
        .route("/marker/delete/{marker_id}", delete(delete_marker_handler))
        .route(
            "/marker/update-marker-latlng",
            put(update_marker_position_handler),
        )
        .route(
            "/marker/update/{marker_id}",
            put(update_marker_info_handler),
        )
        .route("/marker/read/query", get(query_marker_handler))
        .route("/map-objects/read/query", get(query_map_objects_handler))
        .route(
            "/map-objects/search/attributes",
            post(crate::handler::map_attribute_search::search_handler),
        )
        .route("/shapes", get(shapes_get_handler))
        .route("/shape", post(create_shape_handler))
        .route("/shape/{shape_id}", put(update_shape_handler))
        .route("/shape/{shape_id}", delete(delete_shape_handler))
        .route(
            "/shape/{shape_id}/geometry",
            put(update_shape_geometry_handler),
        )
        .route("/account/info", get(get_account_info_handler))
        .route("/account/token/disable", post(disable_token))
}
