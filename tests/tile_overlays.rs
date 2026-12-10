#[allow(dead_code)]
mod common;
#[path = "support/sqlite_contention.rs"]
mod sqlite_contention;

use axum::{
    Json,
    extract::{Extension, Path},
};
use geocode_web_single::handler::tile_overlays::*;
use serde_json::json;

fn definition(enabled: bool) -> TileOverlayInput {
    serde_json::from_value(json!({"name":"洪水", "url":"https://example.com/{z}/{x}/{y}.png", "attribution":"出典", "min_zoom":0,"max_zoom":18,"opacity":0.7,"sort_order":0,"enabled":enabled})).unwrap()
}
fn selection(selected: bool) -> Json<SelectionInput> {
    Json(serde_json::from_value(json!({"selected":selected})).unwrap())
}

async fn html(response: impl axum::response::IntoResponse) -> String {
    let response = response.into_response();
    assert_eq!(response.status(), axum::http::StatusCode::OK);
    String::from_utf8(
        axum::body::to_bytes(response.into_body(), 2_000_000)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap()
}

#[tokio::test]
async fn all_map_pages_load_their_owners_latest_tiles() {
    let pool = common::test_pool().await;
    use axum::{extract::Query, http::HeaderMap};
    use geocode_web_single::handler::{
        live_map::live_map_page_handler,
        map::{map_another_get_handler, map_get_handler},
        onetime_url::temporary_map_get_handler,
    };
    use uuid::Uuid;
    let owner = common::create_test_admin(&pool, "map-tile-owner").await;
    let other = common::create_test_admin(&pool, "other-tile-admin").await;
    let Json(tile) = admin_create(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Json(definition(true)),
    )
    .await
    .unwrap();
    let other_definition = definition(true);
    // ID を分け、共有地図が全管理者ではなく作成者の設定を参照することを検証する。
    let Json(other_tile) = admin_create(
        Extension(other.clone()),
        Extension(pool.clone()),
        Json(other_definition),
    )
    .await
    .unwrap();
    let _ = user_select(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
        selection(true),
    )
    .await
    .unwrap();
    let _ = user_select(
        Extension(other.clone()),
        Extension(pool.clone()),
        Path(other_tile.id.clone()),
        selection(true),
    )
    .await
    .unwrap();
    let tera = geocode_web_single::build_tera_extension().unwrap();
    // 配布用の成果物が古い場合でも、現在のソースにあるテンプレートを検証する。
    {
        let mut templates = tera.lock().await;
        for name in [
            "map",
            "map-mobile",
            "map-anather",
            "temporary-map",
            "temporary-map-mobile",
            "live-map",
        ] {
            let path = format!("src/templates/{name}.html");
            templates
                .add_raw_template(
                    &format!("{name}.html"),
                    &std::fs::read_to_string(path).unwrap(),
                )
                .unwrap();
        }
    }
    let temp_id = Uuid::new_v4().to_string();
    sqlx::query(
        r#"
        INSERT INTO temporary_urls (
            id,
            user_id,
            url,
            expiration,
            layers,
            markers,
            shapes,
            include_tile_overlays,
            create_at
        ) VALUES (
            $1,
            $2,
            '/test',
            datetime('now', '+1 hour'),
            '{}',
            '{}',
            '{}',
            1,
            CURRENT_TIMESTAMP
        )
        "#,
    )
    .bind(&temp_id)
    .bind(&owner)
    .execute(&pool)
    .await
    .unwrap();
    let public_id = Uuid::new_v4().to_string();
    sqlx::query(
        r#"
        INSERT INTO live_map (
            id,
            public_id,
            name,
            created_by,
            expires_at
        ) VALUES ($1, $2, 'test', $3, datetime('now', '+1 hour'))
        "#,
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&public_id)
    .bind(&owner)
    .execute(&pool)
    .await
    .unwrap();
    let mut pages = Vec::new();
    for agent in ["Desktop", "Mobile"] {
        let mut headers = HeaderMap::new();
        headers.insert("user-agent", agent.parse().unwrap());
        pages.push(
            html(
                map_get_handler(
                    Extension(owner.clone()),
                    Extension(pool.clone()),
                    Extension(tera.clone()),
                    Query(serde_json::from_value(json!({})).unwrap()),
                    headers.clone(),
                )
                .await
                .unwrap(),
            )
            .await,
        );
        pages.push(
            html(
                temporary_map_get_handler(
                    headers,
                    Extension(pool.clone()),
                    Extension(tera.clone()),
                    Query(serde_json::from_value(json!({})).unwrap()),
                    Ok(Path(temp_id.clone())),
                )
                .await
                .unwrap(),
            )
            .await,
        );
    }
    pages.push(
        html(
            map_another_get_handler(
                Extension(owner.clone()),
                Extension(pool.clone()),
                Extension(tera.clone()),
                Query(serde_json::from_value(json!({})).unwrap()),
            )
            .await
            .unwrap(),
        )
        .await,
    );
    pages.push(
        html(
            live_map_page_handler(
                HeaderMap::new(),
                Extension(tera.clone()),
                Extension(pool.clone()),
                Path(public_id.to_string()),
                axum::extract::Query(Default::default()),
            )
            .await
            .unwrap(),
        )
        .await,
    );
    for (index, page) in pages.into_iter().enumerate() {
        assert!(
            page.contains(&tile.id.to_string()),
            "page {index} must contain owner tile"
        );
        assert!(!page.contains(&other_tile.id.to_string()));
    }
    let _ = user_select(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
        selection(false),
    )
    .await
    .unwrap();
    let refreshed = html(
        live_map_page_handler(
            HeaderMap::new(),
            Extension(tera),
            Extension(pool),
            Path(public_id.to_string()),
            axum::extract::Query(Default::default()),
        )
        .await
        .unwrap(),
    )
    .await;
    assert!(!refreshed.contains(&tile.id.to_string()));
}

#[tokio::test]
async fn permissions_selection_isolation_and_definition_lifecycle() {
    let pool = common::test_pool().await;
    let admin = common::create_test_admin(&pool, "tile-admin").await;
    let user = common::create_test_user(&pool, "tile-user").await;
    assert!(
        admin_create(
            Extension(user.clone()),
            Extension(pool.clone()),
            Json(definition(true))
        )
        .await
        .is_err()
    );
    assert!(
        admin_list(Extension(user.clone()), Extension(pool.clone()))
            .await
            .is_err()
    );
    let Json(tile) = admin_create(
        Extension(admin.clone()),
        Extension(pool.clone()),
        Json(definition(true)),
    )
    .await
    .unwrap();
    assert!(
        admin_update(
            Extension(user.clone()),
            Extension(pool.clone()),
            Path(tile.id.clone()),
            Json(definition(false))
        )
        .await
        .is_err()
    );
    assert!(
        admin_delete(
            Extension(user.clone()),
            Extension(pool.clone()),
            Path(tile.id.clone())
        )
        .await
        .is_err()
    );
    for _ in 0..2 {
        let Json(selected) = user_select(
            Extension(user.clone()),
            Extension(pool.clone()),
            Path(tile.id.clone()),
            selection(true),
        )
        .await
        .unwrap();
        assert_eq!(selected.len(), 1);
    }
    assert!(selected_tiles(&pool, &admin).await.unwrap().is_empty());
    // 別のアカウントから、このユーザーの選択を解除できないことを検証する。
    let _ = user_select(
        Extension(admin.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
        selection(false),
    )
    .await
    .unwrap();
    assert_eq!(selected_tiles(&pool, &user).await.unwrap().len(), 1);
    let _ = admin_update(
        Extension(admin.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
        Json(definition(false)),
    )
    .await
    .unwrap();
    assert!(selected_tiles(&pool, &user).await.unwrap().is_empty());
    assert!(
        user_select(
            Extension(user.clone()),
            Extension(pool.clone()),
            Path(tile.id.clone()),
            selection(true)
        )
        .await
        .is_err()
    );
    let _ = admin_update(
        Extension(admin.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
        Json(definition(true)),
    )
    .await
    .unwrap();
    assert_eq!(selected_tiles(&pool, &user).await.unwrap().len(), 1);
    let _ = user_select(
        Extension(user.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
        selection(false),
    )
    .await
    .unwrap();
    assert!(selected_tiles(&pool, &user).await.unwrap().is_empty());
    let _ = user_select(
        Extension(user.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
        selection(true),
    )
    .await
    .unwrap();
    let _ = admin_delete(
        Extension(admin.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
    )
    .await
    .unwrap();
    let remaining: i64 = sqlx::query_scalar(
        r#"
        SELECT
            COUNT(*)
        FROM user_tile_overlay_model
        "#,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(remaining, 0);
}

#[tokio::test]
async fn upgrade_preserves_existing_data_and_cascades_user_deletion() {
    let pool = common::test_pool().await;
    let user = common::create_test_admin(&pool, "upgrade-tile-user").await;
    // この機能のマイグレーションを適用する直前のスキーマを再現する。
    sqlx::raw_sql(
        r#"
        DROP TABLE user_tile_overlay_model;

        DROP TABLE tile_overlay_model;

        DELETE FROM schema_migrations
        WHERE version = 11;
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    geocode_web_single::db::run_migrations(&pool).await.unwrap();
    geocode_web_single::db::run_migrations(&pool).await.unwrap();
    let Json(tile) = admin_create(
        Extension(user.clone()),
        Extension(pool.clone()),
        Json(definition(true)),
    )
    .await
    .unwrap();
    let _ = user_select(
        Extension(user.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
        selection(true),
    )
    .await
    .unwrap();
    assert_eq!(selected_tiles(&pool, &user).await.unwrap().len(), 1);
    sqlx::query(
        r#"
        DELETE FROM user_model
        WHERE id = $1
        "#,
    )
    .bind(&user)
    .execute(&pool)
    .await
    .unwrap();
    let count: i64 = sqlx::query_scalar(
        r#"
        SELECT
            COUNT(*)
        FROM user_tile_overlay_model
        "#,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(count, 0);
    let invalid = sqlx::query(
        r#"
        UPDATE tile_overlay_model
        SET
            opacity = 2
        WHERE id = $1
        "#,
    )
    .bind(&tile.id)
    .execute(&pool)
    .await;
    assert!(invalid.is_err());
}

#[tokio::test]
async fn selection_waits_for_concurrent_disable() {
    use sqlx::sqlite::SqliteConnectOptions;
    use std::time::Duration;
    let path = common::test_files_dir().join(format!("tile-race-{}.sqlite", uuid::Uuid::new_v4()));
    let contention = sqlite_contention::SqliteContention::new();
    let pool = contention
        .pool_options(2)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(&path)
                .create_if_missing(true)
                .foreign_keys(true)
                .busy_timeout(Duration::from_secs(5)),
        )
        .await
        .unwrap();
    geocode_web_single::db::run_migrations(&pool).await.unwrap();
    let user = common::create_test_admin(&pool, "race-user").await;
    let Json(tile) = admin_create(
        Extension(user.clone()),
        Extension(pool.clone()),
        Json(definition(true)),
    )
    .await
    .unwrap();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
    sqlx::query(
        r#"
        UPDATE tile_overlay_model
        SET
            enabled = false
        WHERE id = $1
        "#,
    )
    .bind(&tile.id)
    .execute(&mut *tx)
    .await
    .unwrap();
    let worker_pool = pool.clone();
    let task = contention.spawn(async move {
        user_select(
            Extension(user),
            Extension(worker_pool),
            Path(tile.id),
            selection(true),
        )
        .await
    });
    let result = tokio::time::timeout(Duration::from_secs(15), async {
        contention.wait_until_busy().await;
        assert!(!task.is_finished());
        tx.commit().await.unwrap();
        task.finish().await
    })
    .await
    .expect("concurrent overlay selection did not finish");
    assert!(matches!(
        result,
        Err(geocode_web_single::error::AppError::NotFound)
    ));
    let count: i64 = sqlx::query_scalar(
        r#"
        SELECT
            COUNT(*)
        FROM user_tile_overlay_model
        "#,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(count, 0);
    pool.close().await;
    // Windows ではプールを閉じた直後もファイルが使用中の場合があるため、
    // 共有・ロック違反だけを再試行し、ほかのエラーや継続するロックは見逃さない。
    for attempt in 0..50 {
        match std::fs::remove_file(&path) {
            Ok(()) => break,
            Err(error)
                if cfg!(windows)
                    && matches!(error.raw_os_error(), Some(32 | 33))
                    && attempt < 49 =>
            {
                tokio::time::sleep(Duration::from_millis(100)).await;
            },
            Err(error) => panic!("failed to remove test database {}: {error}", path.display()),
        }
    }
}

#[tokio::test]
async fn dropping_a_contended_worker_releases_its_sqlite_connection() {
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use std::time::Duration;
    let root = tempfile::tempdir().unwrap();
    let options = SqliteConnectOptions::new()
        .filename(root.path().join("contention.sqlite"))
        .create_if_missing(true);
    let writer = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options.clone())
        .await
        .unwrap();
    let contention = sqlite_contention::SqliteContention::new();
    let worker = contention
        .pool_options(1)
        .connect_with(options)
        .await
        .unwrap();
    let tx = writer.begin_with("BEGIN IMMEDIATE").await.unwrap();
    let worker_pool = worker.clone();
    let task = contention
        .spawn(async move { worker_pool.begin_with("BEGIN IMMEDIATE").await.map(|_| ()) });
    contention.wait_until_busy().await;
    drop(task);
    // writerのロックを解放しなくても、取消でblocking SQLite workerが終了する。
    tokio::time::timeout(Duration::from_secs(5), worker.close())
        .await
        .expect("cancelled SQLite worker retained its connection");
    tx.rollback().await.unwrap();
    writer.close().await;
}

#[tokio::test]
async fn live_map_query_controls_initial_overlay_visibility() {
    use axum::extract::Query;
    use geocode_web_single::handler::live_map::live_map_page_handler;
    let pool = common::test_pool().await;
    let owner = common::create_test_admin(&pool, "query-owner").await;
    let public_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        r#"
        INSERT INTO live_map (
            id,
            public_id,
            name,
            created_by,
            expires_at
        ) VALUES ($1, $2, 'query-test', $3, datetime('now', '+1 hour'))
        "#,
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(&public_id)
    .bind(owner)
    .execute(&pool)
    .await
    .unwrap();
    let tera = geocode_web_single::build_tera_extension().unwrap();
    tera.lock()
        .await
        .add_raw_template(
            "live-map.html",
            &std::fs::read_to_string("src/templates/live-map.html").unwrap(),
        )
        .unwrap();
    for (query, expected) in [
        ("", false),
        ("?is_check_overlay=true", true),
        ("?is_check_overlay=false", false),
        ("?is_check_overlay=invalid", false),
    ] {
        let uri = format!("/live/{public_id}{query}").parse().unwrap();
        let page = html(
            live_map_page_handler(
                axum::http::HeaderMap::new(),
                Extension(tera.clone()),
                Extension(pool.clone()),
                Path(public_id.clone()),
                Query::try_from_uri(&uri).unwrap(),
            )
            .await
            .unwrap(),
        )
        .await;
        assert!(page.contains(&format!("isCheckOverlay: {expected}")));
    }
}

#[tokio::test]
async fn temporary_overlay_sharing_is_opt_in_and_query_only_controls_visibility() {
    let pool = common::test_pool().await;
    use axum::{Form, extract::Query, http::HeaderMap};
    use geocode_web_single::handler::onetime_url::{
        generate_url_handler, temporary_map_auth_handler, temporary_map_get_handler,
    };
    use geocode_web_single::model::OnetimePasswordForm;
    use std::sync::Arc;
    use tokio::sync::Mutex;
    let owner = common::create_test_admin(&pool, "temporary-overlay-owner").await;
    let layer = common::master_layer_id(&pool, &owner).await;
    let Json(tile) = admin_create(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Json(definition(true)),
    )
    .await
    .unwrap();
    let _ = user_select(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
        selection(true),
    )
    .await
    .unwrap();
    let mut tera = tera::Tera::default();
    for name in ["temporary-map.html", "temporary-map-mobile.html"] {
        tera.add_raw_template(
            name,
            "{{ tileOverlays | length }}|{{ isOverlayTile }}|{{ isChecked }}",
        )
        .unwrap();
    }
    tera.add_raw_template("temporary-password.html", "{{ mapStateQuery }}")
        .unwrap();
    let tera = Arc::new(Mutex::new(tera));
    let mut previous_id: Option<String> = None;
    for enabled in [false, true, false] {
        let Json(created) = generate_url_handler(
            Extension(owner.clone()),
            Extension(pool.clone()),
            None,
            Json(
                serde_json::from_value(json!({
                    "minutes": 60, "layers": [layer], "update_url": previous_id.is_some(),
                    "target_id": previous_id, "label": "タイル共有",
                    "include_tile_overlays": enabled
                }))
                .unwrap(),
            ),
        )
        .await
        .unwrap();
        if let Some(ref id) = previous_id {
            assert_eq!(&created.id, id);
        }
        previous_id = Some(created.id.clone());
        let saved: bool = sqlx::query_scalar(
            r#"
            SELECT
                include_tile_overlays
            FROM temporary_urls
            WHERE id = $1
            "#,
        )
        .bind(&created.id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(saved, enabled);
        for agent in ["Desktop", "Mobile"] {
            for (query, visible) in [
                (None, true),
                (Some("true"), true),
                (Some("false"), false),
                (Some("FALSE"), false),
                (Some("invalid"), true),
            ] {
                let mut headers = HeaderMap::new();
                headers.insert("user-agent", agent.parse().unwrap());
                let params = || {
                    Query(
                        serde_json::from_value(
                            json!({"is_overlay_tile": query, "is_checked":"false"}),
                        )
                        .unwrap(),
                    )
                };
                let body = html(
                    temporary_map_get_handler(
                        headers.clone(),
                        Extension(pool.clone()),
                        Extension(tera.clone()),
                        params(),
                        Ok(Path(created.id.clone())),
                    )
                    .await
                    .unwrap(),
                )
                .await;
                assert_eq!(body, format!("{}|{}|false", usize::from(enabled), visible));
                // パスワード入力、再試行の失敗、認証成功の後も、同じ選択が維持されることを検証する。
                sqlx::query(
                    r#"
                    UPDATE temporary_urls
                    SET
                        password_hash = $1
                    WHERE id = $2
                    "#,
                )
                .bind(bcrypt::hash("pass1234", 4).unwrap())
                .bind(&created.id)
                .execute(&pool)
                .await
                .unwrap();
                let prompt = html(
                    temporary_map_get_handler(
                        headers.clone(),
                        Extension(pool.clone()),
                        Extension(tera.clone()),
                        params(),
                        Ok(Path(created.id.clone())),
                    )
                    .await
                    .unwrap(),
                )
                .await;
                assert!(prompt.contains(&format!("is_overlay_tile={visible}")));
                let failed = html(
                    temporary_map_auth_handler(
                        headers.clone(),
                        Extension(pool.clone()),
                        Extension(tera.clone()),
                        params(),
                        Path(created.id.clone()),
                        Form(OnetimePasswordForm {
                            password: "wrong".into(),
                        }),
                    )
                    .await
                    .unwrap(),
                )
                .await;
                assert_eq!(failed, prompt);
                let authenticated = html(
                    temporary_map_auth_handler(
                        headers,
                        Extension(pool.clone()),
                        Extension(tera.clone()),
                        params(),
                        Path(created.id.clone()),
                        Form(OnetimePasswordForm {
                            password: "pass1234".into(),
                        }),
                    )
                    .await
                    .unwrap(),
                )
                .await;
                assert_eq!(authenticated, body);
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
            }
        }
    }
}

#[tokio::test]
async fn live_map_tile_usage_is_saved_and_cannot_be_overridden_by_url() {
    let pool = common::test_pool().await;
    use axum::{extract::Query, http::HeaderMap};
    use geocode_web_single::handler::live_map::*;
    use geocode_web_single::model::CreateLiveMapPayload;
    use uuid::Uuid;
    let owner = common::create_test_admin(&pool, "usage-owner").await;
    let editor = common::create_test_admin(&pool, "usage-editor").await;
    sqlx::query(
        r#"
        UPDATE user_model
        SET
            can_share_live_location = true
        WHERE id = $1
        "#,
    )
    .bind(&owner)
    .execute(&pool)
    .await
    .unwrap();
    let Json(tile) = admin_create(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Json(definition(true)),
    )
    .await
    .unwrap();
    let _ = user_select(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Path(tile.id.clone()),
        selection(true),
    )
    .await
    .unwrap();
    let payload = |enabled| -> CreateLiveMapPayload {
        serde_json::from_value(json!({
            "name":"usage-test", "expires_at":chrono::Utc::now()+chrono::Duration::hours(1),
            "use_tile_overlays": enabled,
            "members":[{"user_id":owner,"display_name":"owner","marker_color":"#1a73e8"}]
        }))
        .unwrap()
    };
    let Json(created) = create_live_map_handler(
        Extension(owner.clone()),
        Extension(pool.clone()),
        Extension(None),
        Json(payload(false)),
    )
    .await
    .unwrap();
    let tera = geocode_web_single::build_tera_extension().unwrap();
    tera.lock()
        .await
        .add_raw_template(
            "live-map.html",
            "{{ tileOverlays | length }}|{{ isCheckOverlay }}",
        )
        .unwrap();
    let mut public_id: Uuid = created
        .share_url
        .rsplit('/')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    for enabled in [false, true, false] {
        update_live_map_handler(
            Extension(editor.clone()),
            Extension(pool.clone()),
            Extension(None),
            Path(created.id.clone()),
            Json(payload(enabled)),
        )
        .await
        .unwrap();
        let Json(maps) = list_live_maps_handler(Extension(editor.clone()), Extension(pool.clone()))
            .await
            .unwrap();
        assert_eq!(maps[0].use_tile_overlays, enabled);
        let stored_owner: String = sqlx::query_scalar(
            r#"
            SELECT
                created_by
            FROM live_map
            WHERE id = $1
            "#,
        )
        .bind(&created.id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(stored_owner, owner);
        for agent in ["Desktop", "Mobile"] {
            for (query, checked) in [
                (None, false),
                (Some("true"), true),
                (Some("false"), false),
                (Some("invalid"), false),
            ] {
                let mut headers = HeaderMap::new();
                headers.insert("user-agent", agent.parse().unwrap());
                let body = html(
                    live_map_page_handler(
                        headers,
                        Extension(tera.clone()),
                        Extension(pool.clone()),
                        Path(public_id.to_string()),
                        Query(serde_json::from_value(json!({"is_check_overlay":query})).unwrap()),
                    )
                    .await
                    .unwrap(),
                )
                .await;
                assert_eq!(body, format!("{}|{}", usize::from(enabled), checked));
            }
        }
        sqlx::query(
            r#"
            UPDATE live_map
            SET
                password_hash = $1
            WHERE id = $2
            "#,
        )
        .bind(bcrypt::hash("test-password", 4).unwrap())
        .bind(&created.id)
        .execute(&pool)
        .await
        .unwrap();
        let auth = authenticate_live_map_handler(
            HeaderMap::new(),
            Extension(pool.clone()),
            Extension(tera.clone()),
            Path(public_id.to_string()),
            Query(serde_json::from_value(json!({"is_check_overlay":"true"})).unwrap()),
            axum::Form(geocode_web_single::model::LiveMapPasswordForm {
                password: "test-password".into(),
            }),
        )
        .await
        .unwrap();
        assert_eq!(auth.status(), axum::http::StatusCode::SEE_OTHER);
        let cookie = auth.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("cookie", cookie.parse().unwrap());
        let authenticated = html(
            live_map_page_handler(
                headers,
                Extension(tera.clone()),
                Extension(pool.clone()),
                Path(public_id.to_string()),
                Query(serde_json::from_value(json!({"is_check_overlay":"true"})).unwrap()),
            )
            .await
            .unwrap(),
        )
        .await;
        assert_eq!(authenticated, format!("{}|true", usize::from(enabled)));
        sqlx::query(
            r#"
            UPDATE live_map
            SET
                password_hash = NULL
            WHERE id = $1
            "#,
        )
        .bind(&created.id)
        .execute(&pool)
        .await
        .unwrap();
        let Json(rotated) = rotate_live_map_url_handler(
            Extension(editor.clone()),
            Extension(pool.clone()),
            Extension(None),
            Path(created.id.clone()),
        )
        .await
        .unwrap();
        public_id = rotated
            .share_url
            .rsplit('/')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let Json(maps) = list_live_maps_handler(Extension(owner.clone()), Extension(pool.clone()))
            .await
            .unwrap();
        assert_eq!(maps[0].use_tile_overlays, enabled);
    }
}
