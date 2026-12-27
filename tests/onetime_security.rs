#[allow(dead_code)]
#[path = "support/uuid_fixtures.rs"]
mod common;

use axum::{
    Extension, Json, Router,
    body::{Body, to_bytes},
    extract::Path,
    http::{Request, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::NaiveDateTime;
use geocode_web_single::{
    handler::onetime_url::*,
    model::{CreateUpdatedTemporaryUrlResponse, GenarateUrlPayload},
};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use std::sync::Arc;
use tera::Tera;
use tokio::sync::Mutex;
use tower::ServiceExt;
use uuid::Uuid;

fn at(value: &str) -> NaiveDateTime {
    chrono::DateTime::parse_from_rfc3339(value)
        .unwrap()
        .naive_utc()
}
fn past() -> NaiveDateTime {
    at("2020-01-01T00:00:00Z")
}
fn future() -> NaiveDateTime {
    (chrono::Utc::now() + chrono::Duration::days(2)).naive_utc()
}

#[tokio::test]
async fn sqlite_expiry_precision_is_consistent_between_management_and_public_pages() {
    let pool = common::test_pool().await;
    let (owner, layer, _, _) = fixture(&pool, "expiry-precision").await;
    let public = app(&pool, templates());
    for (at, expired) in [(past(), true), (future(), false)] {
        for format in [
            "%Y-%m-%d %H:%M:%S",
            "%Y-%m-%d %H:%M:%S%.3f",
            "%Y-%m-%d %H:%M:%S%.6f",
            "%Y-%m-%d %H:%M:%S%.9f",
        ] {
            // 保存済み日時の秒精度・小数秒精度のどちらでも、公開ページと管理一覧の判定が一致する。
            let share = create(&pool, owner, vec![layer], None, None).await;
            let expiration = at.format(format).to_string();
            sqlx::query("UPDATE temporary_urls SET expiration = $1 WHERE id = $2")
                .bind(&expiration)
                .bind(&share.id)
                .execute(&pool)
                .await
                .unwrap();
            let row = sqlx::query_as::<_, geocode_web_single::model::TemporaryUrlFromDB>(
                "SELECT * FROM temporary_urls WHERE id = $1",
            )
            .bind(&share.id)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(
                row.is_expired(),
                expired,
                "公開ページの有効期限 {expiration}"
            );
            let Json(urls) =
                list_urls_handler(Extension(owner.to_string()), Extension(pool.clone()))
                    .await
                    .unwrap();
            assert_eq!(
                urls.iter().all(|r| r.id != share.id),
                expired,
                "管理一覧の有効期限 {expiration}"
            );
            assert_eq!(
                body(send(&public, &share.url, None, false).await)
                    .await
                    .starts_with("NOT_FOUND|"),
                expired
            );
        }
    }
}

fn payload(layers: Vec<Uuid>, password: Option<&str>, target: Option<&str>) -> GenarateUrlPayload {
    GenarateUrlPayload {
        minutes: 120,
        layers: layers.into_iter().map(|id| id.to_string()).collect(),
        update_url: target.is_some(),
        target_id: target.map(|id| id.parse().unwrap()),
        label: Some("調査用".into()),
        share_password: password.map(str::to_owned),
        include_shapes: true,
        include_tile_overlays: false,
        snapshot: None,
    }
}

#[test]
fn deserialize_legacy_share_requests_without_snapshots() {
    let mut value = json!({
        "minutes": 60,
        "layers": [Uuid::nil().to_string()],
        "update_url": false,
        "share_password": null
    });
    for explicit_null in [false, true] {
        if explicit_null {
            value["snapshot"] = Value::Null;
        }
        let request: GenarateUrlPayload = serde_json::from_value(value.clone()).unwrap();
        assert!(request.snapshot.is_none());
        assert!(!request.include_shapes);
        assert!(!request.include_tile_overlays);
    }
}

async fn create(
    pool: &SqlitePool,
    user: Uuid,
    layers: Vec<Uuid>,
    password: Option<&str>,
    target: Option<&str>,
) -> CreateUpdatedTemporaryUrlResponse {
    generate_url_handler(
        Extension(user.to_string()),
        Extension(pool.clone()),
        None,
        Json(payload(layers, password, target)),
    )
    .await
    .unwrap()
    .0
}
fn templates() -> Arc<Mutex<Tera>> {
    let mut tera = Tera::default();
    tera.add_raw_template("notfound.html", "NOT_FOUND|{{ viewport_content }}")
        .unwrap();
    tera.add_raw_template(
        "temporary-password.html",
        "PASSWORD|{{ viewport_content }}|{{ error_message }}|{{ url_id }}|{{ mapStateQuery }}",
    )
    .unwrap();
    for (name, kind) in [
        ("temporary-map.html", "MAP_PC"),
        ("temporary-map-mobile.html", "MAP_MOBILE"),
    ] {
        tera.add_raw_template(name,&format!("{kind}|{{{{ latitude }}}}|{{{{ longitude }}}}|{{{{ zoom }}}}|{{{{ isChecked }}}}|{{{{ isMapUiHidden }}}}|{{{{ isOverlayTile }}}}|{{{{ markersObj | json_encode() | safe }}}}|{{{{ shapesObj | json_encode() | safe }}}}")).unwrap();
    }
    Arc::new(Mutex::new(tera))
}
fn app(pool: &SqlitePool, tera: Arc<Mutex<Tera>>) -> Router {
    Router::new()
        .route(
            "/onetime/{url_id}",
            get(temporary_map_get_handler).post(temporary_map_auth_handler),
        )
        .layer(Extension(pool.clone()))
        .layer(Extension(tera))
}
async fn send(app: &Router, path: &str, password: Option<&str>, mobile: bool) -> Response {
    let mut request = Request::builder()
        .method(if password.is_some() { "POST" } else { "GET" })
        .uri(path);
    if mobile {
        request = request.header("user-agent", "Fixture Mobile");
    }
    if password.is_some() {
        request = request.header("content-type", "application/x-www-form-urlencoded");
    }
    let response = app
        .clone()
        .oneshot(
            request
                .body(Body::from(
                    password
                        .map(|p| format!("password={p}"))
                        .unwrap_or_default(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    if response.status() == StatusCode::OK {
        // 地図・パスワード・未検出の公開HTMLをブラウザへ保存させない。
        assert_eq!(response.headers()["cache-control"], "no-store");
    }
    response
}
async fn body(response: Response) -> String {
    String::from_utf8(
        to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap()
}
async fn snapshot(pool: &SqlitePool, id: &str) -> Value {
    sqlx::query_scalar(
        r#"
        SELECT
            json_object(
                'id',
                id,
                'user_id',
                user_id,
                'url',
                url,
                'expiration',
                expiration,
                'layers',
                json(layers),
                'markers',
                json(markers),
                'shapes',
                json(shapes),
                'password_hash',
                password_hash,
                'include_tile_overlays',
                include_tile_overlays,
                'label', label,
                'map_snapshot',
                json(map_snapshot),
                'create_at',
                create_at
            )
        FROM temporary_urls
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .unwrap()
}
async fn set_expiration(pool: &SqlitePool, id: String, expiration: NaiveDateTime) {
    sqlx::query(
        r#"
        UPDATE temporary_urls
        SET
            expiration = $1
        WHERE id = $2
        "#,
    )
    .bind(expiration)
    .bind(id.to_string())
    .execute(pool)
    .await
    .unwrap();
}
async fn fixture(pool: &SqlitePool, name: &str) -> (Uuid, Uuid, Uuid, Uuid) {
    let user = common::create_test_user(pool, name).await;
    let layer = common::master_layer_id(pool, &user).await;
    let marker = Uuid::new_v4();
    let shape = Uuid::new_v4();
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
        ) VALUES ($1, $2, $3, 'fixture', 35, 139, 'private snapshot', $4, $4)
        "#,
    )
    .bind(marker.to_string())
    .bind(user.to_string())
    .bind(layer.to_string())
    .bind(past())
    .execute(pool)
    .await
    .unwrap();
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
        ) VALUES ($1, $2, $3, 'circle', 'fixture', $4, $5, $5)
        "#,
    )
        .bind(shape.to_string()).bind(user.to_string()).bind(layer.to_string()).bind(json!({"type":"Feature","properties":{"radius":10},"geometry":{"type":"Point","coordinates":[139,35]}})).bind(past()).execute(pool).await.unwrap();
    (user, layer, marker, shape)
}
async fn assert_error(response: Response, status: StatusCode) {
    assert_eq!(response.status(), status);
    let text = body(response).await;
    assert!(
        !text.contains("fixture rejection"),
        "database details must not be exposed: {text}"
    );
    assert!(!text.contains("private snapshot"));
}

#[tokio::test]
async fn shares_snapshot_only_owned_records_and_refresh_independently_without_leaking_foreign_data()
{
    let pool = common::test_pool().await;
    let (owner, layer, marker, shape) = fixture(&pool, "share-owner").await;
    let (other, foreign_layer, foreign_marker, foreign_shape) = fixture(&pool, "share-other").await;
    let created = create(&pool, owner, vec![layer, foreign_layer, layer], None, None).await;
    let initial = snapshot(&pool, &created.id).await;
    for (key, id, foreign) in [
        ("layers", layer, foreign_layer),
        ("markers", marker, foreign_marker),
        ("shapes", shape, foreign_shape),
    ] {
        assert_eq!(initial[key].as_object().unwrap().len(), 1);
        assert!(initial[key].get(id.to_string()).is_some());
        assert!(initial[key].get(foreign.to_string()).is_none());
    }
    sqlx::query(
        r#"
        UPDATE marker_info_model
        SET
            detail = 'updated snapshot'
        WHERE id = $1
        "#,
    )
    .bind(marker.to_string())
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        snapshot(&pool, &created.id).await,
        initial,
        "a saved share remains a snapshot before explicit refresh"
    );
    let refreshed = create(&pool, owner, vec![layer], None, Some(&created.id)).await;
    assert_eq!(
        (refreshed.id.clone(), refreshed.url.clone()),
        (created.id.clone(), created.url.clone())
    );
    assert_eq!(
        snapshot(&pool, &created.id).await["markers"][marker.to_string()]["detail"],
        "updated snapshot"
    );
    let foreign = create(&pool, other, vec![foreign_layer], None, None).await;
    let mut request = payload(vec![layer], None, None);
    request.include_shapes = false;
    let rotated = generate_url_handler(
        Extension(owner.to_string()),
        Extension(pool.clone()),
        None,
        Json(request),
    )
    .await
    .unwrap()
    .0;
    assert_ne!(rotated.id, created.id);
    assert_eq!(snapshot(&pool, &rotated.id).await["shapes"], json!({}));
    assert_eq!(
        snapshot(&pool, &created.id).await["shapes"],
        initial["shapes"]
    );
    assert_eq!(
        snapshot(&pool, &foreign.id).await["id"],
        foreign.id.to_string()
    );
    let public = app(&pool, templates());
    assert!(
        !body(send(&public, &format!("/onetime/{}", created.id), None, false).await)
            .await
            .starts_with("NOT_FOUND|")
    );
}

// 新規発行時のラベルと更新対象の指定を検証し、既存の両行を照合する。
#[tokio::test]
async fn new_labels_and_explicit_update_targets_are_required() {
    let pool = common::test_pool().await;
    let (owner, layer, _, _) = fixture(&pool, "label-validation").await;
    let first = create(&pool, owner, vec![layer], None, None).await;
    let second = create(&pool, owner, vec![layer], None, None).await;
    let first_before = snapshot(&pool, &first.id).await;
    let second_before = snapshot(&pool, &second.id).await;
    for label in [None, Some(""), Some("　 \t")] {
        let mut request = payload(vec![layer], None, None);
        request.label = label.map(str::to_owned);
        assert_error(
            generate_url_handler(
                Extension(owner.to_string()),
                Extension(pool.clone()),
                None,
                Json(request),
            )
            .await
            .into_response(),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    for (update_url, target_id) in [(true, None), (false, Some(&first.id[..]))] {
        let mut request = payload(vec![layer], None, target_id);
        request.update_url = update_url;
        assert_error(
            generate_url_handler(
                Extension(owner.to_string()),
                Extension(pool.clone()),
                None,
                Json(request),
            )
            .await
            .into_response(),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    let Json(rows) = list_urls_handler(Extension(owner.to_string()), Extension(pool.clone()))
        .await
        .unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(snapshot(&pool, &first.id).await, first_before);
    assert_eq!(snapshot(&pool, &second.id).await, second_before);
}

// 旧スキーマのパスワード付きURLを実際に移行し、再実行と別URLの発行後も閲覧できることを確かめる。
#[tokio::test]
async fn migrate_existing_protected_share_and_preserve_nullable_label() {
    for sql_first in [false, true] {
        let pool = common::test_pool().await;
        let (owner, layer, _, _) = fixture(&pool, "migration-owner").await;
        let id = Uuid::now_v7().to_string();
        let expiration = future();
        let url = format!("/onetime/{id}");
        let password_hash = bcrypt::hash("legacy-pass", 4).unwrap();
        sqlx::raw_sql("ALTER TABLE temporary_urls DROP COLUMN label; DELETE FROM schema_migrations WHERE version = 33;")
            .execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO temporary_urls (id,user_id,url,expiration,password_hash,layers,markers,shapes,include_tile_overlays,create_at) VALUES ($1,$2,$3,$4,$5,'{}','{}','{}',false,'2020-01-01 00:00:00')")
            .bind(&id).bind(owner.to_string()).bind(&url).bind(expiration).bind(&password_hash)
            .execute(&pool).await.unwrap();
        if sql_first {
            sqlx::raw_sql(include_str!(
                "../migrations/20261210090000_add_temporary_url_label.sql"
            ))
            .execute(&pool)
            .await
            .unwrap();
        }
        geocode_web_single::db::run_migrations(&pool).await.unwrap();
        geocode_web_single::db::run_migrations(&pool).await.unwrap();
        let before = snapshot(&pool, &id).await;
        assert_eq!(before["url"], url);
        assert_eq!(before["password_hash"], password_hash);
        assert_eq!(before["expiration"], expiration.to_string());
        assert!(before["label"].is_null());
        let second = create(&pool, owner, vec![layer], None, None).await;
        let Json(rows) = list_urls_handler(Extension(owner.to_string()), Extension(pool.clone()))
            .await
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, second.id);
        assert_eq!(rows[1].id, id);
        assert!(rows[1].label.is_none() && rows[1].is_password_protected && !rows[1].is_snapshot);
        let public = app(&pool, templates());
        assert!(
            body(send(&public, &url, None, false).await)
                .await
                .starts_with("PASSWORD|")
        );
        assert!(
            body(send(&public, &url, Some("legacy-pass"), true).await)
                .await
                .starts_with("MAP_MOBILE|")
        );
        assert_eq!(snapshot(&pool, &id).await, before);
        let second_before = snapshot(&pool, &second.id).await;
        let mut update = payload(vec![layer], None, Some(&id));
        update.label = None;
        let Json(updated) = generate_url_handler(
            Extension(owner.to_string()),
            Extension(pool.clone()),
            None,
            Json(update),
        )
        .await
        .unwrap();
        assert_eq!(updated.url, url);
        assert!(snapshot(&pool, &id).await["label"].is_null());
        assert_eq!(snapshot(&pool, &second.id).await, second_before);
    }
}

#[tokio::test]
async fn invalid_passwords_and_empty_layers_preserve_existing_share_and_password_boundaries() {
    let pool = common::test_pool().await;
    let (owner, layer, _, _) = fixture(&pool, "share-validation").await;
    let created = create(&pool, owner, vec![layer], Some("  pass  "), None).await;
    let before = snapshot(&pool, &created.id).await;
    assert!(bcrypt::verify("pass", before["password_hash"].as_str().unwrap()).unwrap());
    for request in [
        payload(vec![], None, None),
        payload(vec![layer], Some("abc"), None),
        payload(vec![layer], Some(&"a".repeat(65)), Some(&created.id)),
    ] {
        let response = generate_url_handler(
            Extension(owner.to_string()),
            Extension(pool.clone()),
            None,
            Json(request),
        )
        .await
        .into_response();
        assert_error(response, StatusCode::BAD_REQUEST).await;
        assert_eq!(snapshot(&pool, &created.id).await, before);
    }
    create(
        &pool,
        owner,
        vec![layer],
        Some(&"a".repeat(64)),
        Some(&created.id),
    )
    .await;
    assert!(
        bcrypt::verify(
            "a".repeat(64),
            snapshot(&pool, &created.id).await["password_hash"]
                .as_str()
                .unwrap()
        )
        .unwrap()
    );
    create(&pool, owner, vec![layer], Some(" \t "), Some(&created.id)).await;
    assert!(snapshot(&pool, &created.id).await["password_hash"].is_null());
}

#[tokio::test]
async fn expired_shares_are_removed_without_waiting() {
    let pool = common::test_pool().await;
    {
        let name = "expiry-user";
        let (owner, layer, _, _) = fixture(&pool, name).await;
        let public = app(&pool, templates());
        assert_eq!(
            current_url_handler(Extension(owner.to_string()), Extension(pool.clone()))
                .await
                .err()
                .unwrap()
                .into_response()
                .status(),
            StatusCode::NOT_FOUND
        );
        for mode in ["current", "get", "post"] {
            let created = create(&pool, owner, vec![layer], None, None).await;
            set_expiration(&pool, created.id.clone(), future()).await;
            assert!(
                current_url_handler(Extension(owner.to_string()), Extension(pool.clone()))
                    .await
                    .is_ok()
            );
            set_expiration(&pool, created.id.clone(), past()).await;
            if mode == "current" {
                assert_eq!(
                    current_url_handler(Extension(owner.to_string()), Extension(pool.clone()))
                        .await
                        .err()
                        .unwrap()
                        .into_response()
                        .status(),
                    StatusCode::NOT_FOUND
                );
            } else {
                let response = send(
                    &public,
                    &format!("/onetime/{}", created.id),
                    if mode == "post" { Some("unused") } else { None },
                    true,
                )
                .await;
                // 既存の公開 HTML ハンドラーは、未検出ページを HTTP 200 で描画する。
                assert_eq!(response.status(), StatusCode::OK);
                assert_eq!(body(response).await, "NOT_FOUND|0.7");
            }
            assert_eq!(
                sqlx::query_scalar::<_, i64>(
                    r#"
                    SELECT
                        count(*)
                    FROM temporary_urls
                    WHERE user_id = $1
                    "#
                )
                .bind(owner.to_string())
                .fetch_one(&pool)
                .await
                .unwrap(),
                0
            );
        }
        pool.close().await;
    }
}

#[tokio::test]
async fn password_pages_never_expose_snapshot_and_preserve_normalized_map_state() {
    let pool = common::test_pool().await;
    let (owner, layer, _, _) = fixture(&pool, "password-pages").await;
    let created = create(&pool, owner, vec![layer], Some("secure-pass"), None).await;
    set_expiration(&pool, created.id.clone(), future()).await;
    let public = app(&pool, templates());
    let path = format!(
        "/onetime/{}?lat=NaN&lng=181&zoom=23&is_checked=FALSE&isMapUiHidden=false&is_overlay_tile=false",
        created.id
    );
    for password in [None, Some("wrong")] {
        let response = send(&public, &path, password, true).await;
        assert_eq!(response.status(), StatusCode::OK);
        let text = body(response).await;
        assert!(text.starts_with("PASSWORD|0.7|"), "{text}");
        assert!(!text.contains("private snapshot"));
        for param in [
            "lat=39.2",
            "lng=138.5",
            "zoom=6",
            "is_checked=false",
            "isMapUiHidden=false",
            "is_overlay_tile=false",
        ] {
            assert!(text.contains(param), "{text}");
        }
        if password.is_some() {
            assert!(text.contains("パスワードが正しくありません。"));
        }
    }
    for (mobile, kind) in [(false, "MAP_PC"), (true, "MAP_MOBILE")] {
        let text = body(send(&public, &path, Some("secure-pass"), mobile).await).await;
        assert!(
            text.starts_with(&format!("{kind}|39.2|138.5|6|false|false|false|")),
            "{text}"
        );
        assert!(text.contains("private snapshot"));
    }
    sqlx::query(
        r#"
        UPDATE temporary_urls
        SET
            password_hash = 'invalid-hash'
        WHERE id = $1
        "#,
    )
    .bind(&created.id)
    .execute(&pool)
    .await
    .unwrap();
    assert!(
        body(send(&public, &path, Some("secure-pass"), false).await)
            .await
            .starts_with("PASSWORD|1.0|")
    );
    sqlx::query(
        r#"
        UPDATE temporary_urls
        SET
            password_hash = NULL
        WHERE id = $1
        "#,
    )
    .bind(&created.id)
    .execute(&pool)
    .await
    .unwrap();
    assert!(
        body(send(&public, &path, Some("unused"), true).await)
            .await
            .starts_with("MAP_MOBILE|")
    );
    for path in [
        "/onetime/not-a-uuid".to_string(),
        format!("/onetime/{}", Uuid::nil()),
    ] {
        assert_eq!(
            body(send(&public, &path, None, false).await).await,
            "NOT_FOUND|1.0"
        );
    }
    assert_eq!(
        body(
            send(
                &public,
                &format!("/onetime/{}", Uuid::nil()),
                Some("unused"),
                true
            )
            .await
        )
        .await,
        "NOT_FOUND|0.7"
    );
}

#[tokio::test]
async fn management_requires_login_and_invalidation_is_scoped_to_the_authenticated_owner() {
    let pool = common::test_pool().await;
    let (owner, layer, _, _) = fixture(&pool, "manage-owner").await;
    let (other, foreign_layer, _, _) = fixture(&pool, "manage-other").await;
    let created = create(&pool, owner, vec![layer], None, None).await;
    let foreign = create(&pool, other, vec![foreign_layer], None, None).await;
    let router = geocode_web_single::router::build_router(
        pool.clone(),
        geocode_web_single::build_tera_extension().unwrap(),
        None,
    );
    for (method, path) in [
        ("POST", "/onetimeurl/generate".to_string()),
        ("GET", "/onetimeurl/current".to_string()),
        ("GET", "/onetimeurl/list".to_string()),
        ("DELETE", format!("/onetimeurl/delete/{}", created.id)),
    ] {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(&path)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
    let token =
        geocode_web_single::auth::create_token(&owner.to_string(), 30, "access_token", 0).unwrap();
    for path in ["/onetimeurl/list", "/onetimeurl/current"] {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(path)
                    .header("cookie", format!("access_token={token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let result: Value = serde_json::from_str(&body(response).await).unwrap();
        let row = if path == "/onetimeurl/list" {
            assert_eq!(result.as_array().unwrap().len(), 1);
            &result[0]
        } else {
            &result
        };
        assert_eq!(row["id"], created.id);
        assert_eq!(row["label"], "調査用");
        assert_eq!(row["is_snapshot"], false);
        assert!(row.get("password_hash").is_none() && row.get("markers").is_none());
    }
    let response = router
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/onetimeurl/delete/{}", created.id))
                .header(
                    "cookie",
                    format!(
                        "access_token={}",
                        geocode_web_single::auth::create_token(
                            &other.to_string(),
                            30,
                            "access_token",
                            0
                        )
                        .unwrap()
                    ),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        snapshot(&pool, &created.id).await["id"],
        created.id.to_string()
    );
    assert_eq!(
        current_url_handler(Extension(other.to_string()), Extension(pool.clone()))
            .await
            .unwrap()
            .0
            .id,
        foreign.id
    );
}

#[tokio::test]
async fn authenticate_and_check_ownership_before_saving_snapshots_as_independent_shares() {
    let pool = common::test_pool().await;
    let (owner, layer, _, _) = fixture(&pool, "snapshot-manage-owner").await;
    let (other, foreign_layer, _, _) = fixture(&pool, "snapshot-manage-other").await;
    let original = create(&pool, owner, vec![layer], None, None).await;
    let foreign = create(&pool, other, vec![foreign_layer], None, None).await;
    let owner_before = snapshot(&pool, &original.id).await;
    let other_before = snapshot(&pool, &foreign.id).await;
    sqlx::query(
        r#"
        INSERT INTO tileserver_model (
            id,
            layer_name,
            label,
            url,
            attribution,
            include_foreign_tiles,
            min_zoom,
            max_zoom,
            create_at,
            updated_at
        ) VALUES (
            1,
            'fixture',
            '標準地図',
            '/tiles/{z}/{x}/{y}.png',
            '出典',
            false,
            0,
            22,
            CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP
        )
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    let mut request = payload(vec![layer], None, None);
    request.snapshot = Some(json!({
        "version": 1,
        "state": {
            "view": {"latitude": 35.5, "longitude": 139.25, "zoom": 12},
            "tileServerId": "1", "overlays": {},
            "markersVisible": true, "shapesVisible": true, "shapeNamesVisible": false,
            "layerIds": [layer], "markerIds": [], "shapeIds": []
        },
        "layers": {layer.to_string(): {
            "id": layer, "user_id": owner, "layer_name": "captured layer", "is_master": true,
            "restrict_free_text": false, "marker_icon_id": null, "marker_icon_filename": null
        }},
        "markers": {}, "shapes": [],
        "tileServers": {"1": {
            "id": 1, "layer_name": "fixture", "label": "標準地図",
            "url": "/tiles/{z}/{x}/{y}.png", "attribution": "出典",
            "include_foreign_tiles": false, "min_zoom": 0, "max_zoom": 22
        }},
        "tileOverlays": []
    }));
    let router = geocode_web_single::router::build_router(
        pool.clone(),
        geocode_web_single::build_tera_extension().unwrap(),
        None,
    );
    for (user, expected) in [
        (None, StatusCode::UNAUTHORIZED),
        (Some(other), StatusCode::BAD_REQUEST),
        (Some(owner), StatusCode::OK),
    ] {
        let mut builder = Request::builder()
            .method("POST")
            .uri("/onetimeurl/generate")
            .header("content-type", "application/json");
        if let Some(user) = user {
            let token =
                geocode_web_single::auth::create_token(&user.to_string(), 30, "access_token", 0)
                    .unwrap();
            builder = builder.header("cookie", format!("access_token={token}"));
        }
        let response = router
            .clone()
            .oneshot(
                builder
                    .body(Body::from(serde_json::to_vec(&request).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), expected);
        if expected != StatusCode::OK {
            assert_eq!(snapshot(&pool, &original.id).await, owner_before);
        } else {
            let issued: CreateUpdatedTemporaryUrlResponse =
                serde_json::from_str(&body(response).await).unwrap();
            assert_ne!(issued.id, original.id);
            assert_eq!(snapshot(&pool, &original.id).await, owner_before);
            let stored = snapshot(&pool, &issued.id).await;
            assert_eq!(stored["id"], issued.id);
            assert_eq!(stored["map_snapshot"]["version"], 1);
            assert_eq!(stored["map_snapshot"]["state"]["view"]["latitude"], 35.5);
        }
        assert_eq!(snapshot(&pool, &foreign.id).await, other_before);
    }
}

#[tokio::test]
async fn storage_failures_are_reported_and_failed_updates_keep_the_existing_snapshot() {
    let pool = common::test_pool().await;
    let (owner, layer, _, _) = fixture(&pool, "storage-errors").await;
    for (hide, restore) in [
        (
            "ALTER TABLE marker_info_model RENAME TO fixture_hidden",
            "ALTER TABLE fixture_hidden RENAME TO marker_info_model",
        ),
        (
            "ALTER TABLE layer_model RENAME TO fixture_hidden",
            "ALTER TABLE fixture_hidden RENAME TO layer_model",
        ),
        (
            "ALTER TABLE shape_model RENAME TO fixture_hidden",
            "ALTER TABLE fixture_hidden RENAME TO shape_model",
        ),
        (
            "ALTER TABLE temporary_urls RENAME TO fixture_hidden",
            "ALTER TABLE fixture_hidden RENAME TO temporary_urls",
        ),
    ] {
        sqlx::query(hide).execute(&pool).await.unwrap();
        assert_error(
            generate_url_handler(
                Extension(owner.to_string()),
                Extension(pool.clone()),
                None,
                Json(payload(vec![layer], None, None)),
            )
            .await
            .into_response(),
            StatusCode::INTERNAL_SERVER_ERROR,
        )
        .await;
        sqlx::query(restore).execute(&pool).await.unwrap();
    }

    sqlx::query(
        r#"
        CREATE TRIGGER reject_share
        BEFORE INSERT ON temporary_urls
        BEGIN
            SELECT RAISE(ABORT, 'fixture rejection');
        END
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_error(
        generate_url_handler(
            Extension(owner.to_string()),
            Extension(pool.clone()),
            None,
            Json(payload(vec![layer], None, None)),
        )
        .await
        .into_response(),
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    sqlx::query(
        r#"
        DROP TRIGGER reject_share
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    let created = create(&pool, owner, vec![layer], None, None).await;
    let before = snapshot(&pool, &created.id).await;
    sqlx::query(
        r#"
        CREATE TRIGGER reject_share
        BEFORE UPDATE ON temporary_urls
        BEGIN
            SELECT RAISE(ABORT, 'fixture rejection');
        END
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_error(
        generate_url_handler(
            Extension(owner.to_string()),
            Extension(pool.clone()),
            None,
            Json(payload(vec![layer], None, Some(&created.id))),
        )
        .await
        .into_response(),
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    assert_eq!(snapshot(&pool, &created.id).await, before);
    sqlx::query(
        r#"
        DROP TRIGGER reject_share
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    set_expiration(&pool, created.id.clone(), past()).await;
    sqlx::query(
        r#"
        CREATE TRIGGER reject_share
        BEFORE DELETE ON temporary_urls
        BEGIN
            SELECT RAISE(ABORT, 'fixture rejection');
        END
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_error(
        invalidate_url_handler(
            Extension(owner.to_string()),
            Extension(pool.clone()),
            Path(created.id.parse().unwrap()),
        )
        .await
        .into_response(),
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    assert_error(
        current_url_handler(Extension(owner.to_string()), Extension(pool.clone()))
            .await
            .into_response(),
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    let public = app(&pool, templates());
    for password in [None, Some("unused")] {
        assert_error(
            send(
                &public,
                &format!("/onetime/{}", created.id),
                password,
                false,
            )
            .await,
            StatusCode::INTERNAL_SERVER_ERROR,
        )
        .await;
    }
    assert_eq!(
        snapshot(&pool, &created.id).await["id"],
        created.id.to_string()
    );
}

#[tokio::test]
async fn database_and_template_failures_do_not_render_private_snapshots() {
    let pool = common::test_pool().await;
    let (owner, layer, _, _) = fixture(&pool, "render-errors").await;
    let created = create(&pool, owner, vec![layer], None, None).await;
    set_expiration(&pool, created.id.clone(), future()).await;
    let path = format!("/onetime/{}", created.id);
    let broken = app(&pool, Arc::new(Mutex::new(Tera::default())));
    assert_error(
        send(&broken, &path, None, false).await,
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    assert_error(
        send(&broken, "/onetime/invalid", None, false).await,
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    sqlx::query(
        r#"
        UPDATE temporary_urls
        SET
            password_hash = 'invalid-hash'
        WHERE id = $1
        "#,
    )
    .bind(&created.id)
    .execute(&pool)
    .await
    .unwrap();
    assert_error(
        send(&broken, &path, None, false).await,
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    sqlx::query(
        r#"
        UPDATE temporary_urls
        SET
            password_hash = NULL
        WHERE id = $1
        "#,
    )
    .bind(&created.id)
    .execute(&pool)
    .await
    .unwrap();
    let public = app(&pool, templates());
    sqlx::query(
        r#"
        ALTER TABLE tileserver_model
        RENAME TO fixture_tiles
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_error(
        send(&public, &path, None, false).await,
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    sqlx::query(
        r#"
        ALTER TABLE fixture_tiles
        RENAME TO tileserver_model
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;
    assert_error(
        current_url_handler(Extension(owner.to_string()), Extension(pool.clone()))
            .await
            .into_response(),
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    assert_error(
        send(&public, &path, Some("unused"), false).await,
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    assert_eq!(
        body(send(&public, &path, None, false).await).await,
        "NOT_FOUND|1.0"
    );
}
