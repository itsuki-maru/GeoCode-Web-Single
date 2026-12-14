mod common;

use axum::{
    Form, Json, Router,
    body::{Body, to_bytes},
    extract::{Extension, Path, Query},
    http::{HeaderMap, Request, StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use chrono::Utc;
use geocode_web_single::{
    auth::{create_token, verify_access_token, verify_refresh_token},
    handler::{
        account::{
            account_password_update_handler, account_privacy_update_handler, auth_check_handler,
            disable_token, get_account_info_handler, refresh_token_handler, signup_handler,
            token_handler,
        },
        admin::{
            admin_index_get_handler, create_users_handler, get_users_handler,
            unlock_account_handler, update_users_handler,
        },
        assets::{image_preview_html_get_handler, serve_image_file, serve_static_file},
        files::{export_json_handler, import_json_handler},
        images::{
            delete_image_handler, get_enable_images_handler, get_enable_images_limit_handler,
            upload_image_handler,
        },
        layers::{
            create_layer_handler, delete_layer_handler, get_all_layers_handler,
            master_layer_get_handler, update_layername_handler,
        },
        map::{map_another_get_handler, map_get_handler, query_map_objects_handler},
        markers::{
            create_marker_handler, delete_marker_handler, marker_get_handler, query_marker_handler,
            update_marker_info_handler, update_marker_position_handler,
        },
        onetime_url::{
            current_url_handler, generate_url_handler, invalidate_url_handler,
            temporary_map_auth_handler, temporary_map_get_handler,
        },
        shapes::{
            create_shape_handler, delete_shape_handler, shapes_get_handler, update_shape_handler,
        },
        totp::{token_totp_handler, totp_disable_handler, totp_setup_handler, totp_verify_handler},
    },
    middleware::token_is_active,
    model::{
        GenarateUrlPayload, LayerCreateQueryParams, LayerNameUpdatePayload, LoginPayload,
        MapAnotherWindowQueryParams, MapObjectQuerySearchParams, MapReadQueryPrams, MapStateParams,
        MarkerCreateRequestParams, MarkerInfoUpdateJsonData, MarkerMoveRequestParams,
        MarkerQuerySearchParams, MarkerReadQueryPrams, OnetimePasswordForm, ShapeCreateJsonData,
        ShapeReadQueryParams, ShapeUpdateJsonData, SignupPayload, ThumbnailQueryParams,
        TotpLoginPayload, TotpVerifyRequest, UpdateAccountPasswordPayload,
        UpdateAccountPrivacyPayload, UpdateUserData,
    },
};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use std::sync::Arc;
use tera::Tera;
use tokio::sync::Mutex;
use totp_rs::{Algorithm, TOTP};
use tower::ServiceExt;

fn auth_cookie_value(headers: &HeaderMap, cookie_name: &str) -> String {
    let prefix = format!("{cookie_name}=");
    headers
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .find_map(|cookie| {
            cookie
                .strip_prefix(&prefix)
                .and_then(|value| value.split(';').next())
                .map(str::to_string)
        })
        .unwrap_or_else(|| panic!("{cookie_name} should be set"))
}

fn valid_polygon_geojson() -> Value {
    json!({
        "type": "Feature",
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [[
                [139.0, 35.0],
                [140.0, 35.0],
                [140.0, 36.0],
                [139.0, 35.0]
            ]]
        }
    })
}

fn valid_rectangle_geojson() -> Value {
    json!({
        "type": "Feature",
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [[
                [139.0, 35.0],
                [140.0, 35.0],
                [140.0, 36.0],
                [139.0, 36.0],
                [139.0, 35.0]
            ]]
        }
    })
}

fn valid_circle_geojson() -> Value {
    json!({
        "type": "Feature",
        "properties": {"radius": 100.0},
        "geometry": {"type": "Point", "coordinates": [139.0, 35.0]}
    })
}

// マーカー作成ヘルパー関数
async fn insert_marker(pool: &SqlitePool, user_id: &str, layer_id: &str) -> String {
    let marker_id = uuid::Uuid::now_v7().to_string();
    let now = Utc::now().naive_utc();
    sqlx::query(
        r#"
        INSERT INTO marker_info_model (
            id,
            user_id,
            layer_id,
            marker_name,
            latitude,
            longitude,
            detail,
            create_at,
            update_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        "#,
    )
    .bind(&marker_id)
    .bind(user_id)
    .bind(layer_id)
    .bind("marker")
    .bind(35.0)
    .bind(139.0)
    .bind("detail")
    .bind(now)
    .bind(now)
    .execute(pool)
    .await
    .expect("test marker should be inserted");
    marker_id
}

// シェイプ作成ヘルパー関数
async fn insert_shape(pool: &SqlitePool, user_id: &str, layer_id: &str) -> String {
    let shape_id = uuid::Uuid::now_v7().to_string();
    let now = Utc::now().naive_utc();
    sqlx::query(
        r#"
        INSERT INTO shape_model (
            id,
            user_id,
            layer_id,
            shape_type,
            name,
            geojson,
            created_at,
            updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(&shape_id)
    .bind(user_id)
    .bind(layer_id)
    .bind("polygon")
    .bind("shape")
    .bind(valid_polygon_geojson().to_string())
    .bind(now)
    .bind(now)
    .execute(pool)
    .await
    .expect("test shape should be inserted");
    shape_id
}

// Tera テンプレートエンジン
fn test_tera() -> Arc<Mutex<Tera>> {
    Arc::new(Mutex::new(
        geocode_web_single::build_tera_from_embed().expect("embedded templates should load"),
    ))
}

// 共有URLハンドラーからテンプレートへ渡される値を検証するための最小テンプレート。
fn onetime_url_test_tera() -> Arc<Mutex<Tera>> {
    let mut tera = Tera::default();
    tera.add_raw_template("temporary-password.html", "{{ url_id }}|{{ isChecked }}")
        .expect("password template should load");
    tera.add_raw_template("temporary-map.html", "{{ isChecked }}")
        .expect("temporary map template should load");
    Arc::new(Mutex::new(tera))
}

// レイヤの取得・作成・更新・削除と、マスターレイヤが削除拒否されることを確認する。
#[tokio::test]
async fn layer_handlers_cover_create_read_update_delete() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "layer-user").await;

    let Json(master) =
        master_layer_get_handler(Extension(user_id.clone()), Extension(pool.clone()))
            .await
            .expect("master layer should be returned");
    assert!(!master.id.is_empty());

    let Json(created) = create_layer_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Query(LayerCreateQueryParams {
            name: Some("field notes".to_string()),
        }),
    )
    .await
    .expect("layer should be created");

    let _ = update_layername_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Path(created.id.clone()),
        Json(LayerNameUpdatePayload {
            name: "renamed layer".to_string(),
            marker_icon_id: None,
            update_marker_icon: false,
            ..Default::default()
        }),
    )
    .await
    .expect("layer should be updated");

    let Json(layers) = get_all_layers_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        HeaderMap::new(),
    )
    .await
    .expect("layers should be returned");
    assert_eq!(layers.get(&created.id).unwrap().layer_name, "renamed layer");

    delete_layer_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Path(created.id.clone()),
    )
    .await
    .expect("non-master layer should be deleted");

    assert!(
        delete_layer_handler(Extension(user_id), Extension(pool), Path(master.id))
            .await
            .is_err(),
        "master layer deletion should be rejected"
    );
}

// マーカーの作成・位置更新・情報更新・一覧取得・検索・削除を確認する。
#[tokio::test]
async fn marker_handlers_cover_create_read_update_delete() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "marker-user").await;
    let layer_id = common::master_layer_id(&pool, &user_id).await;

    let Json(created) = create_marker_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Query(MarkerCreateRequestParams {
            layer_id: Some(layer_id.clone()),
            latitude: Some(35.681236),
            longitude: Some(139.767125),
        }),
    )
    .await
    .expect("marker should be created");

    assert_eq!(created.id, created.object.id);
    assert_eq!(created.object.marker_name, "");
    assert_eq!(created.object.layer_id, Some(layer_id.clone()));
    assert_eq!(created.object.latitude, 35.681236);
    let Json(initial_markers) = marker_get_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Query(MarkerReadQueryPrams {
            layer: Some(layer_id.clone()),
            is_master: Some(false),
        }),
    )
    .await
    .unwrap();
    assert_eq!(
        serde_json::to_value(&created.object).unwrap(),
        serde_json::to_value(initial_markers.get(&created.id).unwrap()).unwrap()
    );

    let Json(moved) = update_marker_position_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Query(MarkerMoveRequestParams {
            marker_id: Some(created.id.clone()),
            latitude: Some(35.0),
            longitude: Some(139.0),
        }),
    )
    .await
    .expect("marker position should be updated");

    assert_eq!(moved.object.id, created.id);
    assert_eq!(moved.object.latitude, 35.0);
    assert_eq!(moved.object.longitude, 139.0);
    assert!(moved.object.update_at >= created.object.update_at);

    let Json(updated) = update_marker_info_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Path(created.id.clone()),
        Json(MarkerInfoUpdateJsonData {
            free_text: None,
            body_token: None,
            name: "Tokyo".to_string(),
            detail: "Station area".to_string(),
            layer_id,
        }),
    )
    .await
    .expect("marker info should be updated");

    let Json(markers) = marker_get_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Query(MarkerReadQueryPrams {
            layer: None,
            is_master: None,
        }),
    )
    .await
    .expect("markers should be returned");
    let marker = markers.get(&created.id).unwrap();
    assert_eq!(
        serde_json::to_value(&updated.object).unwrap(),
        serde_json::to_value(marker).unwrap()
    );
    assert_eq!(marker.marker_name, "Tokyo");
    assert_eq!(marker.latitude, 35.0);

    let Json(query_results) = query_marker_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Query(MarkerQuerySearchParams {
            query1: "Tokyo".to_string(),
            query2: String::new(),
            layer: marker.layer_id.clone().unwrap(),
        }),
    )
    .await
    .expect("marker search should return matching markers");
    assert!(query_results.contains_key(&created.id));

    delete_marker_handler(Extension(user_id), Extension(pool), Path(created.id))
        .await
        .expect("marker should be deleted");
}

// 統合検索がマーカー名・詳細と図形名・メモを対象にし、他ユーザーのデータを除外する。
#[tokio::test]
async fn map_object_query_returns_matching_markers_and_shapes() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "map-object-search-user").await;
    let layer_id = common::master_layer_id(&pool, &user_id).await;
    let marker_id = insert_marker(&pool, &user_id, &layer_id).await;
    let shape_id = insert_shape(&pool, &user_id, &layer_id).await;

    sqlx::query(
        r#"
        UPDATE marker_info_model
        SET
            marker_name = '避難対象',
            detail = '駅前'
        WHERE id = $1
        "#,
    )
    .bind(&marker_id)
    .execute(&pool)
    .await
    .expect("marker search data should update");

    let mut shape_geojson = valid_polygon_geojson();
    shape_geojson["properties"]["memo"] = json!("立入禁止");
    sqlx::query(
        r#"
        UPDATE shape_model
        SET
            name = '避難対象区域',
            geojson = $1
        WHERE id = $2
        "#,
    )
    .bind(shape_geojson.to_string())
    .bind(&shape_id)
    .execute(&pool)
    .await
    .expect("shape search data should update");

    let foreign_user_id = common::create_test_user(&pool, "foreign-map-object-search-user").await;
    let foreign_layer_id = common::master_layer_id(&pool, &foreign_user_id).await;
    let foreign_shape_id = insert_shape(&pool, &foreign_user_id, &foreign_layer_id).await;
    sqlx::query(
        r#"
        UPDATE shape_model
        SET
            name = '避難対象区域'
        WHERE id = $1
        "#,
    )
    .bind(&foreign_shape_id)
    .execute(&pool)
    .await
    .expect("foreign shape search data should update");

    let Json(name_results) = query_map_objects_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Query(MapObjectQuerySearchParams {
            query1: "避難対象".to_string(),
            query2: String::new(),
            layer: layer_id.clone(),
        }),
    )
    .await
    .expect("name search should succeed");
    assert!(name_results.markers.contains_key(&marker_id));
    assert!(name_results.shape_ids.contains(&shape_id));
    assert!(!name_results.shape_ids.contains(&foreign_shape_id));

    let Json(memo_results) = query_map_objects_handler(
        Extension(user_id),
        Extension(pool),
        Query(MapObjectQuerySearchParams {
            query1: "避難対象".to_string(),
            query2: "立入禁止".to_string(),
            layer: layer_id,
        }),
    )
    .await
    .expect("two-term shape memo search should succeed");
    assert!(memo_results.markers.is_empty());
    assert_eq!(memo_results.shape_ids, vec![shape_id]);
}

// 図形の作成・一覧取得・更新・削除と、不正な shape_type の拒否を確認する。
#[tokio::test]
async fn shape_handlers_cover_create_read_delete_and_validation() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "shape-user").await;
    let layer_id = common::master_layer_id(&pool, &user_id).await;

    let Json(created) = create_shape_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Json(ShapeCreateJsonData {
            layer_id: layer_id.clone(),
            shape_type: "rectangle".to_string(),
            name: Some("Area".to_string()),
            geojson: valid_rectangle_geojson(),
        }),
    )
    .await
    .expect("shape should be created");

    assert!(
        create_shape_handler(
            Extension(user_id.clone()),
            Extension(pool.clone()),
            Json(ShapeCreateJsonData {
                layer_id: layer_id.clone(),
                shape_type: "triangle".to_string(),
                name: None,
                geojson: json!({}),
            }),
        )
        .await
        .is_err(),
        "unsupported shape type should be rejected"
    );

    let invalid_polygon = json!({
        "type": "Feature",
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [[[139.0, 35.0], [140.0, 36.0], [139.0, 35.0]]]
        }
    });
    assert!(
        create_shape_handler(
            Extension(user_id.clone()),
            Extension(pool.clone()),
            Json(ShapeCreateJsonData {
                layer_id: layer_id.clone(),
                shape_type: "polygon".to_string(),
                name: Some("Invalid polygon".to_string()),
                geojson: invalid_polygon.clone(),
            }),
        )
        .await
        .is_err(),
        "polygon below the minimum vertex count should be rejected"
    );

    let Json(shapes) = shapes_get_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Query(ShapeReadQueryParams {
            layer_id: Some(layer_id),
            is_master: Some(false),
        }),
    )
    .await
    .expect("shapes should be returned");
    assert_eq!(shapes.len(), 1);
    assert_eq!(shapes[0].id, created.id);
    assert_eq!(
        serde_json::to_value(&created.object).unwrap(),
        serde_json::to_value(&shapes[0]).unwrap()
    );

    let valid_polygon = valid_polygon_geojson();
    let Json(updated) = update_shape_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Path(created.id.clone()),
        Json(ShapeUpdateJsonData {
            free_text: None,
            body_token: None,
            name: Some("Updated Area".to_string()),
            layer_id: None,
            shape_type: Some("polygon".to_string()),
            geojson: Some(valid_polygon.clone()),
        }),
    )
    .await
    .expect("shape should update");

    let Json(updated_shapes) = shapes_get_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Query(ShapeReadQueryParams {
            layer_id: None,
            is_master: Some(true),
        }),
    )
    .await
    .expect("updated shapes should be returned");
    assert_eq!(
        serde_json::to_value(&updated.object).unwrap(),
        serde_json::to_value(&updated_shapes[0]).unwrap()
    );
    assert_eq!(updated_shapes[0].shape_type, "polygon");
    assert_eq!(updated_shapes[0].geojson, valid_polygon);

    assert!(
        update_shape_handler(
            Extension(user_id.clone()),
            Extension(pool.clone()),
            Path(created.id.clone()),
            Json(ShapeUpdateJsonData {
                free_text: None,
                body_token: None,
                name: Some("Invalid update".to_string()),
                layer_id: None,
                shape_type: None,
                geojson: Some(invalid_polygon),
            }),
        )
        .await
        .is_err(),
        "invalid geometry update should be rejected"
    );
    let stored_geojson: Value = sqlx::query_scalar(
        r#"
        SELECT
            geojson
        FROM shape_model
        WHERE id = $1
        "#,
    )
    .bind(&created.id)
    .fetch_one(&pool)
    .await
    .expect("stored shape should be returned");
    assert_eq!(stored_geojson, valid_polygon);

    assert!(
        update_shape_handler(
            Extension(user_id.clone()),
            Extension(pool.clone()),
            Path(created.id.clone()),
            Json(ShapeUpdateJsonData {
                free_text: None,
                body_token: None,
                name: Some("Updated Area".to_string()),
                layer_id: None,
                shape_type: Some("triangle".to_string()),
                geojson: None,
            }),
        )
        .await
        .is_err(),
        "unsupported shape type update should be rejected"
    );

    let _ = delete_shape_handler(Extension(user_id), Extension(pool), Path(created.id))
        .await
        .expect("shape should be deleted");
}

// アカウント作成、ログイン、認証確認、プライバシー/パスワード更新、トークン発行/無効化を確認する。
#[tokio::test]
async fn account_handlers_cover_signup_login_profile_and_tokens() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "account-user").await;

    let Json(created) = signup_handler(
        Extension(pool.clone()),
        Json(SignupPayload {
            username: "signed-up-user".to_string(),
            password: "password123".to_string(),
        }),
    )
    .await
    .expect("signup should create a user");
    assert!(!created.id.is_empty());

    let login_response = token_handler(
        Extension(pool.clone()),
        Json(LoginPayload {
            username: "account-user".to_string(),
            password: "password123".to_string(),
        }),
    )
    .await
    .expect("login should succeed")
    .into_response();
    assert_eq!(login_response.status(), StatusCode::OK);
    assert!(
        login_response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .count()
            >= 2
    );

    let Json(authenticated) =
        auth_check_handler(Extension(user_id.clone()), Extension(pool.clone()))
            .await
            .expect("auth check should return user");
    assert_eq!(authenticated.username, "account-user");

    let _ = account_privacy_update_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Json(UpdateAccountPrivacyPayload { is_private: false }),
    )
    .await
    .expect("privacy should update");

    let response = get_account_info_handler(Extension(user_id.clone()), Extension(pool.clone()))
        .await
        .expect("account info should be returned")
        .into_response();
    assert_eq!(
        response.headers().get(header::CACHE_CONTROL).unwrap(),
        "no-store"
    );
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("account info body should be readable");
    let info: serde_json::Value =
        serde_json::from_slice(&bytes).expect("account info should be json");
    assert_eq!(info["is_private"], false);
    assert_eq!(info["password_login_allowed"], true);
    assert_eq!(info["password_login_revision"], 0);
    assert_eq!(info["has_verified_passkey"], false);
    let claims =
        verify_access_token(&auth_cookie_value(login_response.headers(), "access_token")).unwrap();
    let previous_refresh = verify_refresh_token(&auth_cookie_value(
        login_response.headers(),
        "refresh_token",
    ))
    .unwrap();

    let initial_auth_version: i64 = sqlx::query_scalar(
        r#"
        SELECT
            auth_version
        FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("initial auth version should be returned");

    assert!(
        account_password_update_handler(
            Extension(claims.clone()),
            Extension(pool.clone()),
            Json(UpdateAccountPasswordPayload {
                current_password: "wrong-password".to_string(),
                new_password: "newpassword123".to_string(),
            }),
        )
        .await
        .is_err(),
        "incorrect current password must be rejected"
    );
    let password_response = account_password_update_handler(
        Extension(claims),
        Extension(pool.clone()),
        Json(UpdateAccountPasswordPayload {
            current_password: "password123".to_string(),
            new_password: "newpassword123".to_string(),
        }),
    )
    .await
    .expect("password should update")
    .into_response();
    assert_eq!(password_response.status(), StatusCode::OK);
    let cleared_cookies = password_response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|value| value.to_str().expect("set-cookie should be valid"))
        .collect::<Vec<_>>();
    assert_eq!(cleared_cookies.len(), 2);
    assert!(
        cleared_cookies
            .iter()
            .any(|cookie| cookie.starts_with("access_token=") && cookie.contains("Max-Age=0"))
    );
    assert!(cleared_cookies.iter().any(|cookie| {
        cookie.starts_with("refresh_token=")
            && cookie.contains("Max-Age=0")
            && cookie.contains("Path=/account/refresh")
    }));
    let password_auth_version: i64 = sqlx::query_scalar(
        r#"
        SELECT
            auth_version
        FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("password auth version should be returned");
    assert_eq!(password_auth_version, initial_auth_version + 1);

    assert!(
        refresh_token_handler(Extension(previous_refresh), Extension(pool.clone()))
            .await
            .is_err(),
        "パスワード更新前のリフレッシュトークンから新しい認証情報を発行しない"
    );
    let refreshed_claims = verify_refresh_token(
        &create_token(&user_id, 30, "refresh_token", password_auth_version).unwrap(),
    )
    .unwrap();
    let refresh_response =
        refresh_token_handler(Extension(refreshed_claims), Extension(pool.clone()))
            .await
            .expect("refresh token response should be built")
            .into_response();
    assert_eq!(refresh_response.status(), StatusCode::OK);

    let disabled_response = disable_token(Extension(user_id.clone()), Extension(pool.clone()))
        .await
        .expect("disable token response should be built")
        .into_response();
    assert_eq!(disabled_response.status(), StatusCode::OK);
    let logout_auth_version: i64 = sqlx::query_scalar(
        r#"
        SELECT
            auth_version
        FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("logout auth version should be returned");
    assert_eq!(logout_auth_version, password_auth_version + 1);
}

// 管理者権限での管理画面表示、ユーザー一覧、パスワードリセット、ロック解除、ユーザー作成を確認する。
#[tokio::test]
async fn admin_handlers_cover_user_management() {
    let pool = common::test_pool().await;
    let admin_id = common::create_test_admin(&pool, "admin-user").await;
    let target_id = common::create_test_user(&pool, "managed-user").await;

    let admin_html = admin_index_get_handler(Extension(admin_id.clone()), Extension(pool.clone()))
        .await
        .expect("admin index should render for superuser");
    assert!(admin_html.0.contains("<!doctype html>") || admin_html.0.contains("<!DOCTYPE html>"));

    let Json(users) = get_users_handler(Extension(admin_id.clone()), Extension(pool.clone()))
        .await
        .expect("admin should list users");
    assert!(users.contains_key(&target_id));
    let users_json = serde_json::to_value(&users).expect("管理者向け一覧をJSONに変換できる");
    assert!(users[&target_id].password_login_allowed);
    assert_eq!(users[&target_id].password_login_revision, 0);
    assert!(!users[&target_id].has_verified_passkey);
    for user in users_json.as_object().unwrap().values() {
        assert_eq!(user["passkey_count"], 0);
        assert!(
            user["passkey_revision"]
                .as_str()
                .is_some_and(|v| !v.is_empty())
        );
        for field in [
            "password",
            "password_hash",
            "auth_version",
            "totp_secret",
            "totp_last_used_step",
            "credential_id",
            "passkey",
            "passkey_ids",
            "label",
        ] {
            assert!(
                user.get(field).is_none(),
                "管理者向け一覧に{field}を含めない"
            );
        }
    }

    // パスワード再設定やロック解除だけで登録済みの鍵を失効させない。
    sqlx::query(
        "INSERT INTO account_passkey (id,user_id,rp_id,credential_id,passkey,label)
         VALUES ($1,$2,'old.example.org',$3,'{}','old device')",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(&target_id)
    .bind(vec![4_u8, 2])
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        r#"
        UPDATE user_model
        SET password_login_allowed = false, password_login_revision = 1,
            totp_secret = 'TEST-ONLY-TOTP-SECRET', totp_last_used_step = 100,
            totp_challenge_id = $2, totp_challenge_attempts = 2,
            totp_challenge_expires_at = $3
        WHERE id = $1
        "#,
    )
    .bind(&target_id)
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(Utc::now().naive_utc() + chrono::Duration::minutes(3))
    .execute(&pool)
    .await
    .unwrap();
    let _ = update_users_handler(
        Extension(admin_id.clone()),
        Extension(pool.clone()),
        Path(target_id.clone()),
        Json(UpdateUserData {
            new_password: "changed123".to_string(),
        }),
    )
    .await
    .expect("admin should reset password");
    let (pending, step): (bool, Option<i64>) = sqlx::query_as(
        "SELECT totp_challenge_id IS NOT NULL OR totp_challenge_expires_at IS NOT NULL
            OR totp_challenge_attempts <> 0, totp_last_used_step FROM user_model WHERE id = $1",
    )
    .bind(&target_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!pending);
    assert_eq!(
        step,
        Some(100),
        "パスワードの再設定でTOTPの使用履歴を消さない"
    );

    sqlx::query(
        r#"
        UPDATE user_model
        SET
            is_locked = true
        WHERE id = $1
        "#,
    )
    .bind(&target_id)
    .execute(&pool)
    .await
    .expect("target user should be locked for test");

    let _ = unlock_account_handler(
        Extension(admin_id.clone()),
        Extension(pool.clone()),
        Path(target_id.clone()),
    )
    .await
    .expect("admin should unlock account");
    let Json(users) = get_users_handler(Extension(admin_id.clone()), Extension(pool.clone()))
        .await
        .unwrap();
    assert!(!users[&target_id].is_locked);
    assert!(!users[&target_id].password_login_allowed);
    assert_eq!(users[&target_id].password_login_revision, 1);
    assert_eq!(users[&target_id].passkey_count, 1);
    assert!(!users[&target_id].has_verified_passkey);

    let created_response = create_users_handler(
        Extension(admin_id),
        Extension(pool),
        Json(SignupPayload {
            username: "created-by-admin".to_string(),
            password: "password123".to_string(),
        }),
    )
    .await
    .expect("admin should create users")
    .into_response();
    assert_eq!(created_response.status(), StatusCode::OK);
}

// 画像一覧、件数制限一覧、画像ファイル配信、静的アセット配信、プレビューHTML、画像削除を確認する。
#[tokio::test]
async fn image_and_asset_handlers_cover_listing_serving_preview_and_delete() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "image-user").await;
    let uuid_filename = format!("{}{}", "abcde", "-image.png");
    let image_id = uuid::Uuid::now_v7().to_string();
    let now = Utc::now().naive_utc();

    let image_dir = common::test_files_dir().join(&uuid_filename[0..5]);
    tokio::fs::create_dir_all(image_dir.join("thumb"))
        .await
        .expect("image directories should be created");
    tokio::fs::write(image_dir.join(&uuid_filename), b"png bytes")
        .await
        .expect("image file should be written");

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
    .bind(&image_id)
    .bind(&user_id)
    .bind("image.png")
    .bind(&uuid_filename)
    .bind(now)
    .execute(&pool)
    .await
    .expect("image record should be inserted");

    let Json(images) =
        get_enable_images_handler(Extension(user_id.clone()), Extension(pool.clone()))
            .await
            .expect("images should be listed");
    assert!(images.contains_key(&image_id));

    let Json(limited) = get_enable_images_limit_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Path(1),
    )
    .await
    .expect("limited images should be listed");
    assert_eq!(limited.len(), 1);

    let served = serve_image_file(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Path(uuid_filename.clone()),
        Query(ThumbnailQueryParams { thumb: None }),
        HeaderMap::new(),
    )
    .await
    .expect("image file should be served");
    assert_eq!(served.status(), StatusCode::OK);
    assert_eq!(
        served.headers().get(header::ACCEPT_RANGES).unwrap(),
        "bytes"
    );
    assert_eq!(served.headers().get(header::CONTENT_LENGTH).unwrap(), "9");

    let mut range_headers = HeaderMap::new();
    range_headers.insert(header::RANGE, "bytes=0-2".parse().unwrap());
    let partial = serve_image_file(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Path(uuid_filename.clone()),
        Query(ThumbnailQueryParams { thumb: None }),
        range_headers,
    )
    .await
    .expect("image byte range should be served");
    assert_eq!(partial.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        partial.headers().get(header::CONTENT_RANGE).unwrap(),
        "bytes 0-2/9"
    );
    assert_eq!(partial.headers().get(header::CONTENT_LENGTH).unwrap(), "3");
    let partial_body = to_bytes(partial.into_body(), usize::MAX)
        .await
        .expect("partial response body should be readable");
    assert_eq!(&partial_body[..], b"png");

    let static_response = serve_static_file(Path("service-worker.js".to_string()))
        .await
        .expect("embedded static asset should be served");
    assert_eq!(static_response.status(), StatusCode::OK);

    let preview =
        image_preview_html_get_handler(Extension(test_tera()), Path(uuid_filename.clone()))
            .await
            .into_response();
    assert_eq!(preview.status(), StatusCode::OK);

    let Json(deleted) =
        delete_image_handler(Extension(user_id), Extension(pool), Path(image_id.clone()))
            .await
            .expect("image should be deleted");
    assert_eq!(deleted.id, image_id);
}

// Multipart アップロードをRouter経由で実行し、アップロードハンドラが保存とDB登録を完了できることを確認する。
#[tokio::test]
async fn upload_image_handler_accepts_multipart_payload() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "upload-user").await;
    let pdf = b"%PDF-1.7\n% test\n";
    let boundary = "BOUNDARY";
    let mut body = Vec::new();
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(b"Content-Disposition: form-data; name=\"asset_kind\"\r\n\r\nfile\r\n");
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        b"Content-Disposition: form-data; name=\"upload_file\"; filename=\"tiny.pdf\"\r\n",
    );
    body.extend_from_slice(b"Content-Type: application/pdf\r\n\r\n");
    body.extend_from_slice(pdf);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let app = Router::new()
        .route("/upload", post(upload_image_handler))
        .layer(Extension(user_id))
        .layer(Extension(pool));
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/upload")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(body))
                .expect("request should build"),
        )
        .await
        .expect("upload request should execute");

    assert_eq!(response.status(), StatusCode::OK);
}

// マーカー/図形を含むJSONエクスポートと、Multipart JSONインポートによるDB登録を確認する。
#[tokio::test]
async fn file_handlers_cover_export_and_import() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "file-user").await;
    let layer_id = common::master_layer_id(&pool, &user_id).await;
    insert_marker(&pool, &user_id, &layer_id).await;
    insert_shape(&pool, &user_id, &layer_id).await;

    let export_app = Router::new()
        .route("/export/{layer_id}", get(export_json_handler))
        .layer(Extension(user_id.clone()))
        .layer(Extension(pool.clone()));
    let response = export_app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/export/{layer_id}"))
                .body(Body::empty())
                .expect("request should build"),
        )
        .await
        .expect("export request should execute");
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("export body should be readable");
    let package: geocode_web_single::model::transfer::TransferPackage =
        serde_json::from_slice(&bytes).expect("export should be json");
    assert_eq!(package.version, 3);
    assert_eq!(package.markers.len(), 1);
    assert_eq!(package.shapes.len(), 1);

    let boundary = "IMPORT";
    let import_json = json!({
        "version": 2,
        "markers": [{
            "marker_name": "imported",
            "latitude": 1.0,
            "longitude": 2.0,
            "detail": "detail",
            "layer": {"layer_name": "imported layer", "is_master": false}
        }],
        "shapes": [{
            "shape_type": "circle",
            "name": "circle",
            "geojson": valid_circle_geojson(),
            "layer": {"layer_name": "imported layer", "is_master": false}
        }]
    })
    .to_string();
    let body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"import.json\"\r\nContent-Type: application/json\r\n\r\n{import_json}\r\n--{boundary}--\r\n"
    );
    let app = Router::new()
        .route("/import", post(import_json_handler))
        .layer(Extension(user_id.clone()))
        .layer(Extension(pool.clone()));
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/import")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(body))
                .expect("request should build"),
        )
        .await
        .expect("import request should execute");
    assert_eq!(response.status(), StatusCode::OK);

    let imported_count: i64 = sqlx::query_scalar(
        r#"
        SELECT
            COUNT(*)
        FROM marker_info_model
        WHERE user_id = $1
            AND marker_name = 'imported'
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("imported marker count should be returned");
    assert_eq!(imported_count, 1);
}

// 不正な図形を含むインポートが全体を保存せず拒否されることを確認する。
#[tokio::test]
async fn file_import_rejects_invalid_shape_without_partial_writes() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "invalid-file-user").await;
    let boundary = "INVALID_IMPORT";
    let import_json = json!({
        "version": 2,
        "markers": [{
            "marker_name": "must not be imported",
            "latitude": 35.0,
            "longitude": 139.0,
            "detail": "detail",
            "layer": {"layer_name": "invalid imported layer", "is_master": false}
        }],
        "shapes": [{
            "shape_type": "polyline",
            "name": "invalid line",
            "geojson": {
                "type": "Feature",
                "properties": {},
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[139.0, 35.0]]
                }
            },
            "layer": {"layer_name": "invalid imported layer", "is_master": false}
        }]
    })
    .to_string();
    let body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"invalid.json\"\r\nContent-Type: application/json\r\n\r\n{import_json}\r\n--{boundary}--\r\n"
    );
    let app = Router::new()
        .route("/import", post(import_json_handler))
        .layer(Extension(user_id.clone()))
        .layer(Extension(pool.clone()));

    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/import")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(body))
                .expect("request should build"),
        )
        .await
        .expect("import request should execute");
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);

    let marker_count: i64 = sqlx::query_scalar(
        r#"
        SELECT
            COUNT(*)
        FROM marker_info_model
        WHERE user_id = $1
            AND marker_name = 'must not be imported'
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("marker count should be returned");
    let layer_count: i64 = sqlx::query_scalar(
        r#"
        SELECT
            COUNT(*)
        FROM layer_model
        WHERE user_id = $1
            AND layer_name = 'invalid imported layer'
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("layer count should be returned");
    assert_eq!(marker_count, 0);
    assert_eq!(layer_count, 0);
}

// 地図画面と別ウィンドウ地図画面がSQLite上のレイヤ/マーカー/図形/タイル情報で描画できることを確認する。
#[tokio::test]
async fn map_handlers_render_templates_with_sqlite_data() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "map-user").await;
    let layer_id = common::master_layer_id(&pool, &user_id).await;
    insert_marker(&pool, &user_id, &layer_id).await;
    insert_shape(&pool, &user_id, &layer_id).await;

    let response = map_get_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Extension(test_tera()),
        Query(MapReadQueryPrams {
            data_source: None,
            marker_id: None,
            latitude: None,
            longitude: None,
            layer: Some(layer_id),
            is_master: Some(true),
        }),
        HeaderMap::new(),
    )
    .await
    .expect("map should render")
    .into_response();
    assert_eq!(response.status(), StatusCode::OK);

    let tera = test_tera();
    tera.lock().await.add_raw_template(
        "map-anather.html",
        "{{ latitude }}|{{ longitude }}|{{ zoom }}|{{ markersFromAxum | length }}|{{ shapesFromAxum | length }}|{{ layersFromAxum | length }}",
    ).expect("another map test template should load");
    let response = map_another_get_handler(
        Extension(user_id),
        Extension(pool),
        Extension(tera),
        Query(MapAnotherWindowQueryParams {
            is_cluster: Some(false),
        }),
    )
    .await
    .expect("another map should render")
    .into_response();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("another map response body should be readable");
    let body = String::from_utf8(bytes.to_vec()).expect("another map should be utf-8");
    assert_eq!(body, "37.65|138|6|0|0|1");
}

// マスターも単独グループとして絞り込み、ほかのレイヤや所有者のデータを返さない。
#[tokio::test]
async fn map_group_object_apis_filter_layers_and_owners() {
    let pool = common::test_pool().await;
    let owner = common::create_test_user(&pool, "group-owner").await;
    let other = common::create_test_user(&pool, "group-other").await;
    let master = common::master_layer_id(&pool, &owner).await;
    let foreign = common::master_layer_id(&pool, &other).await;
    let Json(created) = create_layer_handler(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Query(LayerCreateQueryParams {
            name: Some("group".into()),
        }),
    )
    .await
    .unwrap();
    let group = created.id;
    let master_marker = insert_marker(&pool, &owner, &master).await;
    let master_shape = insert_shape(&pool, &owner, &master).await;
    let group_marker = insert_marker(&pool, &owner, &group).await;
    let group_shape = insert_shape(&pool, &owner, &group).await;
    insert_marker(&pool, &other, &foreign).await;
    insert_shape(&pool, &other, &foreign).await;
    for (layer, marker, shape) in [
        (&master, &master_marker, &master_shape),
        (&group, &group_marker, &group_shape),
    ] {
        let Json(markers) = marker_get_handler(
            Extension(owner.clone()),
            Extension(pool.clone()),
            Query(MarkerReadQueryPrams {
                layer: Some(layer.clone()),
                is_master: Some(false),
            }),
        )
        .await
        .unwrap();
        let Json(shapes) = shapes_get_handler(
            Extension(owner.clone()),
            Extension(pool.clone()),
            Query(ShapeReadQueryParams {
                layer_id: Some(layer.clone()),
                is_master: Some(false),
            }),
        )
        .await
        .unwrap();
        assert_eq!(markers.len(), 1);
        assert!(markers.contains_key(marker));
        assert_eq!(shapes.len(), 1);
        assert_eq!(&shapes[0].id, shape);
    }
    let Json(markers) = marker_get_handler(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Query(MarkerReadQueryPrams {
            layer: Some(foreign.clone()),
            is_master: Some(false),
        }),
    )
    .await
    .unwrap();
    let Json(shapes) = shapes_get_handler(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Query(ShapeReadQueryParams {
            layer_id: Some(foreign),
            is_master: Some(false),
        }),
    )
    .await
    .unwrap();
    assert!(markers.is_empty());
    assert!(shapes.is_empty());
    let Json(markers) = marker_get_handler(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Query(MarkerReadQueryPrams {
            layer: Some(master.clone()),
            is_master: Some(true),
        }),
    )
    .await
    .unwrap();
    let Json(shapes) = shapes_get_handler(
        Extension(owner),
        Extension(pool),
        Query(ShapeReadQueryParams {
            layer_id: Some(master),
            is_master: Some(true),
        }),
    )
    .await
    .unwrap();
    assert_eq!(markers.len(), 2);
    assert_eq!(shapes.len(), 2);
}

// 共有URLの生成、現在URL取得、表示状態を維持したパスワード認証、無効化を確認する。
#[tokio::test]
async fn onetime_url_handlers_cover_generate_current_render_and_invalidate() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "share-user").await;
    let layer_id = common::master_layer_id(&pool, &user_id).await;
    insert_marker(&pool, &user_id, &layer_id).await;
    insert_shape(&pool, &user_id, &layer_id).await;

    assert!(
        generate_url_handler(
            Extension(user_id.clone()),
            Extension(pool.clone()),
            None,
            Json(GenarateUrlPayload {
                minutes: 10,
                layers: Vec::new(),
                update_url: false,
                target_id: None,
                label: Some("調査用".into()),
                share_password: None,
                include_shapes: false,
                include_tile_overlays: false,
                snapshot: None,
            }),
        )
        .await
        .is_err(),
        "empty layer share should be rejected"
    );

    let Json(created) = generate_url_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        None,
        Json(GenarateUrlPayload {
            minutes: 10,
            layers: vec![layer_id],
            update_url: false,
            target_id: None,
            label: Some("調査用".into()),
            share_password: Some("pass1234".to_string()),
            include_shapes: true,
            include_tile_overlays: true,
            snapshot: None,
        }),
    )
    .await
    .expect("share url should be generated");
    assert!(created.url.starts_with("/onetime/"));

    let Json(current) = current_url_handler(Extension(user_id.clone()), Extension(pool.clone()))
        .await
        .expect("current url should be returned");
    assert!(current.is_password_protected);

    let response = temporary_map_get_handler(
        HeaderMap::new(),
        Extension(pool.clone()),
        Extension(onetime_url_test_tera()),
        Query(MapStateParams {
            is_overlay_tile: Some("false".into()),
            is_checked: Some("false".to_string()),
            lat: Some(35.681236),
            lng: Some(139.767125),
            zoom: Some(14),
            is_map_ui_hidden: Some("false".to_string()),
        }),
        Ok(Path(created.id)),
    )
    .await
    .expect("temporary map request should render password page")
    .into_response();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("password page body should be readable");
    let body = String::from_utf8(bytes.to_vec()).expect("password page should be utf-8");
    assert_eq!(body, format!("{}|false", current.id));

    let response = temporary_map_auth_handler(
        HeaderMap::new(),
        Extension(pool.clone()),
        Extension(onetime_url_test_tera()),
        Query(MapStateParams {
            is_overlay_tile: Some("false".into()),
            is_checked: Some("false".to_string()),
            lat: None,
            lng: None,
            zoom: None,
            is_map_ui_hidden: Some("false".to_string()),
        }),
        Path(current.id.clone()),
        Form(OnetimePasswordForm {
            password: "pass1234".to_string(),
        }),
    )
    .await
    .expect("temporary map password auth should render map")
    .into_response();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("temporary map body should be readable");
    let body = String::from_utf8(bytes.to_vec()).expect("temporary map should be utf-8");
    assert_eq!(body, "false");

    let status = invalidate_url_handler(
        Extension(user_id),
        Extension(pool),
        Path(current.id.parse().unwrap()),
    )
    .await
    .expect("share url should invalidate");
    assert_eq!(status, StatusCode::NO_CONTENT);
}

// TOTPのセットアップ、検証による有効化、TOTPログイン、無効化を確認する。
#[tokio::test]
async fn totp_handlers_cover_setup_verify_login_and_disable() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "totp-user").await;
    let initial_auth_version: i64 = sqlx::query_scalar(
        r#"
        SELECT
            auth_version
        FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("initial auth version should be returned");
    let initial_access_token = create_token(&user_id, 30, "access_token", initial_auth_version)
        .expect("initial access token should be created");

    let initial_claims = verify_access_token(&initial_access_token).unwrap();
    let setup_response =
        totp_setup_handler(Extension(initial_claims.clone()), Extension(pool.clone()))
            .await
            .expect("totp setup should succeed")
            .into_response();
    assert_eq!(setup_response.status(), StatusCode::OK);
    let setup_auth_version: i64 = sqlx::query_scalar(
        r#"
        SELECT
            auth_version
        FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("setup auth version should be returned");
    assert_eq!(setup_auth_version, initial_auth_version);

    let temp_secret: String = sqlx::query_scalar(
        r#"
        SELECT
            totp_temp_secret
        FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("temp secret should be stored");
    let totp = TOTP::new(
        Algorithm::SHA1,
        6,
        1,
        30,
        temp_secret.clone().into(),
        "GeoCode Test".to_string().into(),
        user_id.clone(),
    )
    .expect("totp should build");
    let token = totp
        .generate_current()
        .expect("current token should generate");

    let enable_response = totp_verify_handler(
        Extension(initial_claims),
        Extension(pool.clone()),
        Json(TotpVerifyRequest {
            token: token.clone(),
        }),
    )
    .await
    .expect("totp verification should enable totp")
    .into_response();
    assert_eq!(enable_response.status(), StatusCode::OK);
    let enabled_access_token = auth_cookie_value(enable_response.headers(), "access_token");
    let enabled_refresh_token = auth_cookie_value(enable_response.headers(), "refresh_token");
    let enabled_access_claims =
        verify_access_token(&enabled_access_token).expect("enabled access token should be valid");
    let enabled_refresh_claims = verify_refresh_token(&enabled_refresh_token)
        .expect("enabled refresh token should be valid");
    assert_eq!(enabled_access_claims.auth_version, initial_auth_version + 1);
    assert_eq!(
        enabled_refresh_claims.auth_version,
        initial_auth_version + 1
    );
    assert!(!token_is_active(&pool, &user_id, initial_auth_version).await);
    assert!(
        token_is_active(&pool, &user_id, enabled_access_claims.auth_version).await,
        "newly issued token should use the active auth version"
    );
    assert_eq!(
        verify_access_token(&initial_access_token)
            .expect("old token should remain structurally valid")
            .auth_version,
        initial_auth_version
    );
    let enable_body = to_bytes(enable_response.into_body(), usize::MAX)
        .await
        .expect("enable response body should be readable");
    let enabled_message: serde_json::Value =
        serde_json::from_slice(&enable_body).expect("enable response should be JSON");
    assert_eq!(enabled_message["message"], "Success TOTP 2FA enabled.");

    let challenge_response = token_handler(
        Extension(pool.clone()),
        Json(LoginPayload {
            username: "totp-user".to_string(),
            password: "password123".to_string(),
        }),
    )
    .await
    .expect("password step should issue a TOTP challenge")
    .into_response();
    assert_eq!(challenge_response.status(), StatusCode::OK);
    let challenge_body = to_bytes(challenge_response.into_body(), usize::MAX)
        .await
        .expect("challenge body should be readable");
    let challenge: serde_json::Value =
        serde_json::from_slice(&challenge_body).expect("challenge should be JSON");
    assert_eq!(challenge["totp_required"], true);
    let challenge_id = challenge["challenge_id"]
        .as_str()
        .expect("challenge_id should be present")
        .to_string();

    // 有効化に使用したコードは、有効なログインチャレンジでも受け付けない。
    let replay = token_totp_handler(
        Extension(pool.clone()),
        Json(TotpLoginPayload {
            totp_token: token,
            challenge_id: challenge_id.clone(),
        }),
    )
    .await
    .into_response();
    assert_eq!(replay.status(), StatusCode::UNAUTHORIZED);
    assert!(!replay.headers().contains_key(header::SET_COOKIE));
    common::age_totp_step(&pool, &user_id).await;

    let login_token = totp
        .generate_current()
        .expect("login token should generate");
    let login_response = token_totp_handler(
        Extension(pool.clone()),
        Json(TotpLoginPayload {
            totp_token: login_token.clone(),
            challenge_id: challenge_id.clone(),
        }),
    )
    .await
    .expect("totp login should succeed")
    .into_response();
    assert_eq!(login_response.status(), StatusCode::OK);
    let replay_result = token_totp_handler(
        Extension(pool.clone()),
        Json(TotpLoginPayload {
            totp_token: totp
                .generate_current()
                .expect("replay token should generate"),
            challenge_id,
        }),
    )
    .await;
    assert!(
        replay_result.is_err(),
        "consumed challenge must not be reusable"
    );

    for token in ["not-a-totp-code".to_string(), login_token] {
        let rejected = totp_disable_handler(
            Extension(enabled_access_claims.clone()),
            Extension(pool.clone()),
            Json(TotpVerifyRequest { token }),
        )
        .await
        .into_response();
        assert_eq!(rejected.status(), StatusCode::UNAUTHORIZED);
        assert!(!rejected.headers().contains_key(header::SET_COOKIE));
    }
    let auth_version_after_invalid_disable: i64 = sqlx::query_scalar(
        r#"
        SELECT
            auth_version
        FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("auth version after invalid disable should be returned");
    assert_eq!(
        auth_version_after_invalid_disable,
        enabled_access_claims.auth_version
    );
    common::age_totp_step(&pool, &user_id).await;
    let disable_response = totp_disable_handler(
        Extension(enabled_access_claims.clone()),
        Extension(pool.clone()),
        Json(TotpVerifyRequest {
            token: totp
                .generate_current()
                .expect("disable token should generate"),
        }),
    )
    .await
    .expect("totp should disable")
    .into_response();
    assert_eq!(disable_response.status(), StatusCode::OK);
    let disabled_access_token = auth_cookie_value(disable_response.headers(), "access_token");
    let disabled_refresh_token = auth_cookie_value(disable_response.headers(), "refresh_token");
    let disabled_access_claims =
        verify_access_token(&disabled_access_token).expect("disabled access token should be valid");
    let disabled_refresh_claims = verify_refresh_token(&disabled_refresh_token)
        .expect("disabled refresh token should be valid");
    assert_eq!(
        disabled_access_claims.auth_version,
        initial_auth_version + 2
    );
    assert_eq!(
        disabled_refresh_claims.auth_version,
        initial_auth_version + 2
    );
    assert!(
        !token_is_active(&pool, &user_id, enabled_access_claims.auth_version).await,
        "token issued before disabling should be invalidated"
    );
    assert!(token_is_active(&pool, &user_id, disabled_access_claims.auth_version).await);
    let disable_body = to_bytes(disable_response.into_body(), usize::MAX)
        .await
        .expect("disable response body should be readable");
    let disabled_message: serde_json::Value =
        serde_json::from_slice(&disable_body).expect("disable response should be JSON");
    assert_eq!(disabled_message["message"], "Success TOTP 2FA disabled.");
    let step: Option<i64> =
        sqlx::query_scalar("SELECT totp_last_used_step FROM user_model WHERE id=$1")
            .bind(&user_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(step, None);

    // 無効化後に別の秘密鍵を登録でき、同じ30秒間でも古い鍵の履歴を引き継がない。
    let setup = totp_setup_handler(
        Extension(disabled_access_claims.clone()),
        Extension(pool.clone()),
    )
    .await
    .unwrap()
    .into_response();
    assert_eq!(setup.status(), StatusCode::OK);
    let new_secret: String =
        sqlx::query_scalar("SELECT totp_temp_secret FROM user_model WHERE id=$1")
            .bind(&user_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_ne!(new_secret, temp_secret);
    let new_totp = TOTP::new(
        Algorithm::SHA1,
        6,
        1,
        30,
        new_secret.into_bytes(),
        None,
        String::new(),
    )
    .unwrap();
    let enabled = totp_verify_handler(
        Extension(disabled_access_claims),
        Extension(pool.clone()),
        Json(TotpVerifyRequest {
            token: new_totp.generate_current().unwrap(),
        }),
    )
    .await
    .unwrap();
    assert_eq!(enabled.status(), StatusCode::OK);
}

// 親供給モードだけオブジェクト埋め込みを省き、直接アクセスとPC/モバイルを維持する。
#[tokio::test]
async fn map_parent_data_mode_omits_objects_and_keeps_direct_access() {
    let pool = common::test_pool().await;
    let user_id = common::create_test_user(&pool, "map-parent-data-user").await;
    let layer_id = common::master_layer_id(&pool, &user_id).await;
    insert_marker(&pool, &user_id, &layer_id).await;
    insert_shape(&pool, &user_id, &layer_id).await;
    let mut tera = Tera::default();
    for name in ["map.html", "map-mobile.html"] {
        tera.add_raw_template(name, "{{ mapDataSource }}|{{ markersFromAxum | length }}|{{ shapesFromAxum | length }}|{{ layersFromAxum | length }}").unwrap();
    }
    let tera = Arc::new(Mutex::new(tera));
    for mobile in [false, true] {
        for (data_source, expected) in [
            (None, "server|1|1|1"),
            (Some("parent".to_string()), "parent|0|0|1"),
        ] {
            let mut headers = HeaderMap::new();
            if mobile {
                headers.insert(header::USER_AGENT, "Test Mobile".parse().unwrap());
            }
            let response = map_get_handler(
                Extension(user_id.clone()),
                Extension(pool.clone()),
                Extension(tera.clone()),
                Query(MapReadQueryPrams {
                    marker_id: None,
                    latitude: None,
                    longitude: None,
                    layer: Some(layer_id.clone()),
                    is_master: Some(true),
                    data_source,
                }),
                headers,
            )
            .await
            .unwrap()
            .into_response();
            assert_eq!(response.status(), StatusCode::OK);
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            assert_eq!(String::from_utf8(body.to_vec()).unwrap(), expected);
        }
    }
}

#[tokio::test]
async fn layer_ownership_is_enforced_for_markers_and_shapes() {
    let pool = common::test_pool().await;
    let attacker = common::create_test_user(&pool, "ownership-attacker").await;
    let owner = common::create_test_user(&pool, "ownership-owner").await;
    let foreign_layer = common::master_layer_id(&pool, &owner).await;
    assert_eq!(
        create_marker_handler(
            Extension(attacker.clone()),
            Extension(pool.clone()),
            Query(MarkerCreateRequestParams {
                layer_id: Some(foreign_layer.clone()),
                latitude: Some(35.0),
                longitude: Some(139.0),
            }),
        )
        .await
        .err()
        .unwrap()
        .into_response()
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        create_shape_handler(
            Extension(attacker),
            Extension(pool.clone()),
            Json(ShapeCreateJsonData {
                layer_id: foreign_layer,
                shape_type: "polygon".to_string(),
                name: Some("foreign shape".to_string()),
                geojson: valid_polygon_geojson(),
            }),
        )
        .await
        .err()
        .unwrap()
        .into_response()
        .status(),
        StatusCode::NOT_FOUND
    );
    for table in ["marker_info_model", "shape_model"] {
        assert_eq!(
            sqlx::query_scalar::<_, i64>(&format!(
                r#"
                SELECT
                    count(*)
                FROM {table}
                "#,
            ))
            .fetch_one(&pool)
            .await
            .unwrap(),
            0,
            "rejected creation must not leave a row in {table}"
        );
    }
}
