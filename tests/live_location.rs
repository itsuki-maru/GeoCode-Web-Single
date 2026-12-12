#[allow(dead_code)]
mod common;

use axum::{
    Form, Json,
    body::to_bytes,
    extract::{Extension, Path},
    http::{HeaderMap, HeaderValue, StatusCode, header::COOKIE},
    response::IntoResponse,
};
use chrono::{Duration, Utc};
use geocode_web_single::{
    handler::{
        live_location::{
            create_live_location_session_handler, update_live_location_session_handler,
        },
        live_map::{
            authenticate_live_map_handler, create_live_map_handler,
            get_public_live_map_positions_handler, list_live_maps_handler, live_map_page_handler,
            revoke_live_map_handler, update_live_location_permission_handler,
            update_live_map_handler,
        },
    },
    model::{
        CreateLiveMapMemberPayload, CreateLiveMapPayload, LiveLocationPositionPayload,
        LiveMapPasswordAction, LiveMapPasswordForm, UpdateLiveLocationPermissionPayload,
    },
};

fn position(sequence_no: i64) -> LiveLocationPositionPayload {
    LiveLocationPositionPayload {
        latitude: 35.681236,
        longitude: 139.767125,
        accuracy_m: Some(5.0),
        heading_deg: Some(90.0),
        speed_mps: Some(8.0),
        observed_at: Utc::now(),
        sequence_no,
    }
}

fn map_payload(user_id: &str, name: &str) -> CreateLiveMapPayload {
    CreateLiveMapPayload {
        name: name.into(),
        expires_at: Utc::now() + Duration::hours(1),
        members: vec![CreateLiveMapMemberPayload {
            user_id: user_id.to_string(),
            display_name: "共有者A".into(),
            marker_color: "#1a73e8".into(),
            group_id: None,
        }],
        groups: None,
        use_tile_overlays: true,
        layer_ids: None,
        password_action: LiveMapPasswordAction::Remove,
        share_password: None,
    }
}

fn public_id(share_url: &str) -> String {
    share_url
        .rsplit('/')
        .next()
        .expect("share URL should contain a public ID")
        .to_string()
}

/// 既存地図にグループを設定し、旧形式の更新・所属変更・全解除を同じURLで閲覧できる。
#[tokio::test]
async fn live_map_group_edits_preserve_legacy_members_and_the_public_link() {
    use serde_json::{Value, json};
    use uuid::Uuid;

    let pool = common::test_pool().await;
    let admin = common::create_test_admin(&pool, "group-admin").await;
    let user = common::create_test_user(&pool, "group-user").await;
    sqlx::query("UPDATE user_model SET can_share_live_location = true WHERE id IN (?, ?)")
        .bind(&admin)
        .bind(&user)
        .execute(&pool)
        .await
        .unwrap();
    let legacy = json!({
        "name": "巡回地図",
        "expires_at": Utc::now() + Duration::hours(1),
        "members": [
            {"user_id": admin, "display_name": "先頭", "marker_color": "#112233"},
            {"user_id": user, "display_name": "後続", "marker_color": "#445566"}
        ]
    });
    let Json(created) = create_live_map_handler(
        Extension(admin.clone()),
        Extension(pool.clone()),
        Extension(None),
        Json(serde_json::from_value(legacy.clone()).unwrap()),
    )
    .await
    .unwrap();
    let public = public_id(&created.share_url);
    let update = async |payload: Value| {
        update_live_map_handler(
            Extension(admin.clone()),
            Extension(pool.clone()),
            Extension(None),
            Path(created.id.clone()),
            Json(serde_json::from_value(payload).unwrap()),
        )
        .await
    };
    let snapshot = async || {
        let response = get_public_live_map_positions_handler(
            Extension(pool.clone()),
            Extension(None),
            Path(public.clone()),
            HeaderMap::new(),
        )
        .await
        .unwrap();
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice::<Value>(&body).unwrap()
    };

    let before = snapshot().await;
    assert_eq!(before["groups"], json!([]));
    assert_eq!(before["positions"][0].get("group_id"), Some(&Value::Null));
    let patrol = Uuid::new_v4();
    let standby = Uuid::new_v4();
    let mut grouped = legacy.clone();
    grouped["groups"] =
        json!([{"id": patrol, "name": " 巡回班 "}, {"id": standby, "name": "待機班"}]);
    grouped["members"][0]["group_id"] = json!(patrol);
    update(grouped.clone()).await.unwrap();
    update(legacy.clone()).await.unwrap();

    let current = snapshot().await;
    assert_eq!(
        current["groups"],
        json!([{"id": patrol, "name": "巡回班"}, {"id": standby, "name": "待機班"}])
    );
    assert_eq!(current["positions"][0]["id"], before["positions"][0]["id"]);
    assert_eq!(current["positions"][0]["group_id"], json!(patrol));
    assert_eq!(current["positions"][1].get("group_id"), Some(&Value::Null));
    let Json(maps) = list_live_maps_handler(Extension(admin.clone()), Extension(pool.clone()))
        .await
        .unwrap();
    assert_eq!(maps.len(), 1);
    assert_eq!(maps[0].share_url, created.share_url);
    let saved = serde_json::to_value(&maps[0]).unwrap();
    assert_eq!(saved["groups"], current["groups"]);
    assert_eq!(saved["members"][0]["group_id"], json!(patrol));

    // グループの保存後に公開レイヤの検証に失敗しても、地図と所属をまとめて元に戻す。
    let mut invalid = legacy.clone();
    invalid["groups"] = json!([]);
    invalid["layer_ids"] = json!([Uuid::new_v4()]);
    assert_eq!(
        update(invalid).await.unwrap_err().into_response().status(),
        StatusCode::BAD_REQUEST
    );
    let retained = snapshot().await;
    assert_eq!(retained["groups"], current["groups"]);
    assert_eq!(retained["positions"], current["positions"]);

    grouped["groups"] = json!([{"id": standby, "name": "予備班"}]);
    grouped["members"][0]["group_id"] = Value::Null;
    grouped["members"][1]["group_id"] = json!(standby);
    update(grouped.clone()).await.unwrap();
    let moved = snapshot().await;
    assert_eq!(moved["groups"], grouped["groups"]);
    assert_eq!(moved["positions"][0].get("group_id"), Some(&Value::Null));
    assert_eq!(moved["positions"][1]["group_id"], json!(standby));

    let mut cleared = legacy;
    cleared["groups"] = json!([]);
    update(cleared).await.unwrap();
    let after = snapshot().await;
    assert_eq!(after["groups"], json!([]));
    assert_eq!(after["positions"], before["positions"]);
}

#[tokio::test]
async fn shares_the_latest_position_without_redis_and_revokes_public_access() {
    let pool = common::test_pool().await;
    let admin_id = common::create_test_admin(&pool, "live-map-admin").await;
    let user_id = common::create_test_user(&pool, "location-user-01").await;

    let denied = create_live_location_session_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Json(position(0)),
    )
    .await
    .expect_err("sharing should require account permission")
    .into_response();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);

    update_live_location_permission_handler(
        Extension(admin_id.clone()),
        Extension(pool.clone()),
        Path(user_id.clone()),
        Json(UpdateLiveLocationPermissionPayload { enabled: true }),
    )
    .await
    .expect("admin should enable location sharing");

    let Json(session) = create_live_location_session_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Json(position(0)),
    )
    .await
    .expect("permitted account should start sharing");

    sqlx::query(
        r#"
        UPDATE live_location_session
        SET
            received_at = datetime('now', '-2 seconds')
        WHERE user_id = $1
        "#,
    )
    .bind(&user_id)
    .execute(&pool)
    .await
    .expect("test should move the rate-limit timestamp");
    update_live_location_session_handler(
        Extension(user_id.clone()),
        Extension(pool.clone()),
        Path(session.session_id),
        Json(position(1)),
    )
    .await
    .expect("newer position should replace the previous one");

    let stored_rows: i64 = sqlx::query_scalar(
        r#"
        SELECT
            COUNT(*)
        FROM live_location_session
        WHERE user_id = $1
        "#,
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("session row count should be available");
    assert_eq!(stored_rows, 1);

    let Json(created_map) = create_live_map_handler(
        Extension(admin_id.clone()),
        Extension(pool.clone()),
        Extension(None::<redis::aio::ConnectionManager>),
        Json(map_payload(&user_id, "現在位置共有マップ")),
    )
    .await
    .expect("admin should create a live map without Redis");

    let duplicate = create_live_map_handler(
        Extension(admin_id.clone()),
        Extension(pool.clone()),
        Extension(None::<redis::aio::ConnectionManager>),
        Json(map_payload(&user_id, "2件目")),
    )
    .await
    .expect_err("only one unrevoked map may exist")
    .into_response();
    assert_eq!(duplicate.status(), StatusCode::CONFLICT);

    let Json(maps) = list_live_maps_handler(Extension(admin_id.clone()), Extension(pool.clone()))
        .await
        .expect("admin should retrieve the current map");
    assert_eq!(maps.len(), 1);
    assert_eq!(maps[0].share_url, created_map.share_url);
    assert_eq!(maps[0].members[0].display_name, "共有者A");

    let member_id_before: String = sqlx::query_scalar(
        r#"
        SELECT
            id
        FROM live_map_member
        WHERE map_id = $1
            AND user_id = $2
        "#,
    )
    .bind(&created_map.id)
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("member ID should be available");
    update_live_map_handler(
        Extension(admin_id.clone()),
        Extension(pool.clone()),
        Extension(None::<redis::aio::ConnectionManager>),
        Path(created_map.id.clone()),
        Json(map_payload(&user_id, "更新後の現在位置共有マップ")),
    )
    .await
    .expect("current map should be editable without Redis");
    let member_id_after: String = sqlx::query_scalar(
        r#"
        SELECT
            id
        FROM live_map_member
        WHERE map_id = $1
            AND user_id = $2
        "#,
    )
    .bind(&created_map.id)
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("updated member ID should be available");
    assert_eq!(member_id_after, member_id_before);

    let public_id = public_id(&created_map.share_url);
    let response = get_public_live_map_positions_handler(
        Extension(pool.clone()),
        Extension(None::<redis::aio::ConnectionManager>),
        Path(public_id.clone()),
        HeaderMap::new(),
    )
    .await
    .expect("SQLite should provide positions when Redis is absent");
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("public response should be readable");
    let snapshot: serde_json::Value =
        serde_json::from_slice(&body).expect("public response should be JSON");
    assert_eq!(snapshot["positions"][0]["display_name"], "共有者A");
    assert_eq!(snapshot["positions"][0]["status"], "live");

    revoke_live_map_handler(
        Extension(admin_id.clone()),
        Extension(pool.clone()),
        Extension(None::<redis::aio::ConnectionManager>),
        Path(created_map.id),
    )
    .await
    .expect("admin should revoke the live map");
    let revoked = get_public_live_map_positions_handler(
        Extension(pool.clone()),
        Extension(None::<redis::aio::ConnectionManager>),
        Path(public_id.clone()),
        HeaderMap::new(),
    )
    .await
    .expect_err("revoked map should no longer be public")
    .into_response();
    assert_eq!(revoked.status(), StatusCode::NOT_FOUND);

    let invalid_url_page = live_map_page_handler(
        HeaderMap::new(),
        Extension(geocode_web_single::build_tera_extension().unwrap()),
        Extension(pool),
        Path("invalid-public-id".to_string()),
        axum::extract::Query(Default::default()),
    )
    .await
    .expect("invalid URL should render the not-found page");
    assert_eq!(invalid_url_page.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn password_protects_live_map_when_redis_is_absent() {
    let pool = common::test_pool().await;
    let admin_id = common::create_test_admin(&pool, "protected-map-admin").await;
    let user_id = common::create_test_user(&pool, "protected-location-user").await;
    update_live_location_permission_handler(
        Extension(admin_id.clone()),
        Extension(pool.clone()),
        Path(user_id.clone()),
        Json(UpdateLiveLocationPermissionPayload { enabled: true }),
    )
    .await
    .expect("admin should enable location sharing");

    let mut payload = map_payload(&user_id, "パスワード保護マップ");
    payload.password_action = LiveMapPasswordAction::Set;
    payload.share_password = Some("test-password".into());
    let Json(created) = create_live_map_handler(
        Extension(admin_id.clone()),
        Extension(pool.clone()),
        Extension(None::<redis::aio::ConnectionManager>),
        Json(payload),
    )
    .await
    .expect("password-protected map should be created without Redis");
    let public_id = public_id(&created.share_url);

    let denied = get_public_live_map_positions_handler(
        Extension(pool.clone()),
        Extension(None::<redis::aio::ConnectionManager>),
        Path(public_id.clone()),
        HeaderMap::new(),
    )
    .await
    .expect_err("password-protected API should reject an unauthenticated request")
    .into_response();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);

    let tera = geocode_web_single::build_tera_extension().unwrap();
    tera.lock()
        .await
        .add_raw_template(
            "live-map-password.html",
            &std::fs::read_to_string("src/templates/live-map-password.html").unwrap(),
        )
        .unwrap();
    let query = || {
        axum::extract::Query(geocode_web_single::handler::live_map::LiveMapViewParams {
            is_check_overlay: Some("true".into()),
        })
    };
    let password_page = live_map_page_handler(
        HeaderMap::new(),
        Extension(tera.clone()),
        Extension(pool.clone()),
        Path(public_id.clone()),
        query(),
    )
    .await
    .unwrap();
    let body = String::from_utf8(
        to_bytes(password_page.into_body(), 1_000_000)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    assert!(body.contains(&format!(
        "/live/{public_id}/authenticate?is_check_overlay=true"
    )));
    let failed = authenticate_live_map_handler(
        HeaderMap::new(),
        Extension(pool.clone()),
        Extension(tera.clone()),
        Path(public_id.clone()),
        query(),
        Form(LiveMapPasswordForm {
            password: "wrong-password".into(),
        }),
    )
    .await
    .unwrap();
    let body = String::from_utf8(
        to_bytes(failed.into_body(), 1_000_000)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    assert!(body.contains("authenticate?is_check_overlay=true"));

    let auth_response = authenticate_live_map_handler(
        HeaderMap::new(),
        Extension(pool.clone()),
        Extension(geocode_web_single::build_tera_extension().unwrap()),
        Path(public_id.clone()),
        query(),
        Form(LiveMapPasswordForm {
            password: "test-password".into(),
        }),
    )
    .await
    .expect("correct password should authenticate");
    assert_eq!(auth_response.status(), StatusCode::SEE_OTHER);
    assert_eq!(
        auth_response.headers()["location"],
        format!("/live/{public_id}?is_check_overlay=true")
    );
    let cookie = auth_response
        .headers()
        .get("set-cookie")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .expect("authentication should issue a cookie");
    let mut headers = HeaderMap::new();
    headers.insert(COOKIE, HeaderValue::from_str(cookie).unwrap());
    let allowed = get_public_live_map_positions_handler(
        Extension(pool.clone()),
        Extension(None::<redis::aio::ConnectionManager>),
        Path(public_id.clone()),
        headers.clone(),
    )
    .await
    .expect("authenticated request should access positions without Redis");
    assert_eq!(allowed.status(), StatusCode::OK);

    let mut changed = map_payload(&user_id, "パスワード保護マップ");
    changed.password_action = LiveMapPasswordAction::Set;
    changed.share_password = Some("new-password".into());
    update_live_map_handler(
        Extension(admin_id),
        Extension(pool.clone()),
        Extension(None::<redis::aio::ConnectionManager>),
        Path(created.id),
        Json(changed),
    )
    .await
    .expect("password should be changed");
    let expired_cookie = get_public_live_map_positions_handler(
        Extension(pool),
        Extension(None::<redis::aio::ConnectionManager>),
        Path(public_id),
        headers,
    )
    .await
    .expect_err("password change should invalidate an existing viewer cookie")
    .into_response();
    assert_eq!(expired_cookie.status(), StatusCode::UNAUTHORIZED);
}
