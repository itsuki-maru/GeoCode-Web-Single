use super::*;
use reqwest::{Client, Response as HttpResponse};
use serde_json::{Value, json};
use std::{env, fs, process::Command};

fn setup() -> SetupForm {
    SetupForm {
        app_title: "GeoCode-Web".into(),
        admin_username: "fielduser".into(),
        admin_password: "LocalTrial-1248".into(),
        failed_account_lock: "15".into(),
        next_challenge_minutes: "5".into(),
        challenge_limit_time_failed_count: "5".into(),
        access_token_exp_minutes: "60".into(),
        refresh_token_exp_minutes: "1440".into(),
    }
}

#[tokio::test]
async fn refuse_invalid_or_incomplete_storage() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    assert!(!is_configured(root).unwrap());
    assert!(storage::open(root, None).await.is_err());
    let mut bad = setup();
    bad.admin_password = "short".into();
    assert!(storage::open(root, Some(bad)).await.is_err());
    assert!(!is_configured(root).unwrap());
    fs::write(root.join("geocode-web.sqlite-wal"), b"orphan").unwrap();
    assert!(storage::open(root, Some(setup())).await.is_err());
    let other = root.join("other");
    fs::create_dir(&other).unwrap();
    let db = other.join("geocode-web.sqlite");
    fs::write(&db, b"not a database").unwrap();
    assert!(storage::open(&other, None).await.is_err());
    assert!(storage::open(&other, Some(setup())).await.is_err());
    assert_eq!(fs::read(db).unwrap(), b"not a database");
}

#[tokio::test]
async fn protects_existing_data_and_snapshots_known_schema_updates() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let db = root.join("geocode-web.sqlite");
    let pool = storage::open(root, Some(setup())).await.unwrap();
    fs::write(root.join("images/test.txt"), b"original").unwrap();
    let last: i64 = sqlx::query_scalar("SELECT MAX(version) FROM schema_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE schema_migrations SET name='foreign' WHERE version=?")
        .bind(last)
        .execute(&pool)
        .await
        .unwrap();
    crate::db::pool::close_pool(&pool).await;
    assert!(storage::open(root, None).await.is_err());
    assert!(!root.join("backups").exists());
    let remove_last = || {
        let conn = rusqlite::Connection::open(&db).unwrap();
        assert_eq!(
            conn.execute("DELETE FROM schema_migrations WHERE version=?", [last])
                .unwrap(),
            1
        );
    };
    remove_last();
    // 退避できなければ更新を行わない。次の試行で前回の内容を退避する。
    fs::write(root.join("backups"), b"unrelated").unwrap();
    assert!(storage::open(root, None).await.is_err());
    fs::rename(root.join("backups"), root.join("unrelated")).unwrap();
    let pool = storage::open(root, None).await.unwrap();
    crate::db::pool::validate_existing_schema(&pool)
        .await
        .unwrap();
    crate::db::pool::close_pool(&pool).await;
    let backup = fs::read_dir(root.join("backups"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(
        fs::read(backup.join("images/test.txt")).unwrap(),
        b"original"
    );
    let conn = rusqlite::Connection::open(backup.join("geocode-web.sqlite")).unwrap();
    assert!(crate::db::pool::existing_schema_needs_upgrade(&conn).unwrap());
    fs::rename(db, root.join("saved")).unwrap();
    assert!(storage::open(root, Some(setup())).await.is_err());
}

#[tokio::test]
async fn reuses_port_and_recovers_from_conflict_or_missing_hint() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let first = storage::listen(root).await.unwrap();
    let addr = first.local_addr().unwrap();
    storage::remember_port(root, addr.port()).unwrap();
    let fallback = storage::listen(root).await.unwrap();
    assert_ne!(fallback.local_addr().unwrap().port(), addr.port());
    drop(first);
    assert_eq!(
        storage::listen(root).await.unwrap().local_addr().unwrap(),
        addr
    );
    fs::write(root.join("last-port"), b"bad").unwrap();
    assert!(
        storage::listen(root)
            .await
            .unwrap()
            .local_addr()
            .unwrap()
            .ip()
            .is_loopback()
    );
}

#[tokio::test]
async fn unavailable_geodata_does_not_block_records() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let dir = root.join("offline-maps");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("index.sqlite"), b"broken catalog").unwrap();
    fs::write(root.join("routing"), b"not a directory").unwrap();
    let files = device::Files::open(root.to_owned()).await.unwrap();
    assert!(files.roads.is_none());
    let pool = storage::open(root, Some(setup())).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM user_model")
            .fetch_one(&pool)
            .await
            .unwrap(),
        1
    );
    pool.close().await;
    assert_eq!(
        fs::read(dir.join("index.sqlite")).unwrap(),
        b"broken catalog"
    );
}

async fn read_json(request: reqwest::RequestBuilder) -> Value {
    let response = request.send().await.unwrap().error_for_status().unwrap();
    serde_json::from_slice(&response.bytes().await.unwrap()).unwrap()
}

fn auth_cookies(response: &HttpResponse) -> String {
    assert_eq!(response.status(), StatusCode::OK);
    let cookies = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|value| {
            let value = value.to_str().unwrap();
            assert!(
                value.contains("HttpOnly")
                    && value.contains("SameSite=Strict")
                    && value.contains("Secure")
            );
            value.split(';').next().unwrap()
        })
        .collect::<Vec<_>>();
    assert_eq!(cookies.len(), 2);
    cookies.join("; ")
}

// CONFIGと認証状態を共有しない別プロセスで、同じDBを2回起動する。
#[test]
fn restart() {
    const ROOT: &str = "GEOCODE_IPAD_RESTART_TEST";
    if let Some(root) = env::var_os(ROOT) {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(exercise(PathBuf::from(root)));
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let mut root = temp.path().join("端末 A");
    for index in 0..2 {
        if index == 1 {
            // アプリコンテナの絶対パスが変わっても再度開けること。
            let moved = temp.path().join("端末 B");
            fs::rename(&root, &moved).unwrap();
            root = moved;
        }
        let status = Command::new(env::current_exe().unwrap())
            .args(["--exact", "app::tests::restart", "--nocapture"])
            .env(ROOT, &root)
            .status()
            .unwrap();
        assert!(status.success());
        assert!(is_configured(&root).unwrap());
        assert!(!root.join("geocode-web-single.env.json").exists());
        assert!(!root.join("tiles").exists());
    }
}

async fn exercise(root: PathBuf) {
    let first = !is_configured(&root).unwrap();
    let app = OfflineApp::start(root.clone(), first.then(setup))
        .await
        .unwrap();
    let base = app.origin();
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let session = format!("{SESSION_COOKIE}={}", app.session());
    let index = format!("{base}/index");
    assert_eq!(
        client.get(&index).send().await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    for (key, value) in [
        (header::HOST, "localhost:3000"),
        (header::ORIGIN, "https://example.invalid"),
    ] {
        let response = client
            .get(&index)
            .header(header::COOKIE, &session)
            .header(key, value)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    let get = |path: &str, cookies: &str| {
        client
            .get(format!("{base}{path}"))
            .header(header::COOKIE, cookies)
    };
    let post = |path: &str, cookies: &str| {
        client
            .post(format!("{base}{path}"))
            .header(header::ORIGIN, base)
            .header(header::COOKIE, cookies)
    };
    let entry = get("/index", &session).send().await.unwrap();
    assert_eq!(entry.headers()[header::CONTENT_SECURITY_POLICY], POLICY);
    assert_eq!(entry.status(), StatusCode::OK);
    assert!(entry.text().await.unwrap().contains("manifest"));
    let init = read_json(get("/app-init", &session)).await;
    assert_eq!(init["allow_origins"], base);
    assert_eq!(init["capabilities"]["offline"], true);
    for feature in ["external_services", "live", "sharing", "public_forms"] {
        assert_eq!(init["capabilities"][feature], false);
    }
    assert_eq!(
        get("/map", &session).send().await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    let response = post("/account/token", &session)
        .header(header::CONTENT_TYPE, "application/json")
        .body(
            json!({"username":setup().admin_username,"password":setup().admin_password})
                .to_string(),
        )
        .send()
        .await
        .unwrap();
    let authenticated = format!("{session}; {}", auth_cookies(&response));
    let refreshed = post("/account/refresh", &authenticated)
        .send()
        .await
        .unwrap();
    let cookies = format!("{session}; {}", auth_cookies(&refreshed));
    for path in [
        "/onetimeurl/list",
        "/onetime/foo",
        "/live/foo",
        "/admin/live-maps",
        "/forms/foo",
        "/shape-forms/foo",
        "/admin",
        "/tile/0/0/0.png",
        "/google-maps/tiles/0/0/0",
    ] {
        assert_eq!(
            get(path, &cookies).send().await.unwrap().status(),
            StatusCode::NOT_FOUND,
            "{path}"
        );
    }
    for path in [
        "/onetimeurl/generate",
        "/live-location/session",
        "/geocode",
        "/ai/chat",
    ] {
        assert_eq!(
            post(path, &cookies).send().await.unwrap().status(),
            StatusCode::NOT_FOUND,
            "{path}"
        );
    }
    let html = get("/map?is_master=true&data_source=parent", &cookies)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(html.contains("map-mobile") && html.contains("/offline-tiles/"));
    assert_eq!(
        html.contains("/offline-tiles/grid/"),
        first || env::var_os("GEOCODE_IPAD_P0_OUTPUT").is_none()
    );
    assert!(!html.contains("cyberjapandata.gsi.go.jp"));
    let png = get("/offline-tiles/grid/0/0/0.png", &cookies)
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    image::load_from_memory_with_format(&png, image::ImageFormat::Png).unwrap();
    if first {
        let layer = read_json(post("/layer?name=Survey", &cookies)).await;
        let path = format!(
            "/marker?layer_id={}&latitude=35.012&longitude=139.001",
            layer["id"].as_str().unwrap()
        );
        assert_eq!(
            post(&path, &cookies).send().await.unwrap().status(),
            StatusCode::OK
        );
    }
    let markers = read_json(get("/marker/read/all", &cookies)).await;
    let records = markers.as_object().unwrap();
    assert_eq!(records.len(), 1);
    let marker = records.values().next().unwrap();
    assert_eq!(marker["latitude"], 35.012);
    assert_eq!(marker["longitude"], 139.001);
    let form = format!("/marker/{}/form", records.keys().next().unwrap());
    let definition = read_json(get(&form, &cookies)).await;
    assert!(definition["form_schema"]["fields"].is_array());
    assert!(definition["public_path"].is_null());
    let mut payload = json!({"enabled":true,"form_title":"点検","form_schema":{"fields":[{"id":"note","label":"メモ","type":"text"}]}});
    let write = |url: &str, data: &Value| {
        client
            .put(format!("{base}{url}"))
            .header(header::COOKIE, &cookies)
            .header(header::ORIGIN, base)
            .header(header::CONTENT_TYPE, "application/json")
            .body(data.to_string())
    };
    assert_eq!(
        write(&form, &payload).send().await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    if first {
        payload["enabled"] = json!(false);
        let result = read_json(write(&form, &payload)).await;
        assert_eq!(result["enabled"], false);
        assert!(result["public_path"].is_null());
        let input = read_json(get(&format!("{form}/input"), &cookies)).await;
        let data = json!({"config_token":input["config_token"],"values":{"note":"確認済み"}});
        let multipart = format!(
            "--field\r\nContent-Disposition: form-data; name=\"submission\"\r\nContent-Type: application/json\r\n\r\n{data}\r\n--field--\r\n"
        );
        read_json(
            post(&format!("{form}/submissions"), &cookies)
                .header(header::CONTENT_TYPE, "multipart/form-data; boundary=field")
                .body(multipart),
        )
        .await;
        let saved = read_json(multipart_files(
            post("/images/upload", &cookies),
            &[("upload_file", "photo.png", &png)],
        ))
        .await;
        assert!(saved["uuid_filename"].as_str().unwrap().ends_with(".png"));
        fs::write(
            root.join("test-image"),
            saved["uuid_filename"].as_str().unwrap(),
        )
        .unwrap();
    } else {
        assert_eq!(definition["form_schema"]["fields"][0]["id"], "note");
    }
    let filename = fs::read_to_string(root.join("test-image")).unwrap();
    let image = format!("/static/images/{filename}");
    assert_eq!(
        get(&image, &session).send().await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    let response = get(&image, &cookies).send().await.unwrap();
    assert!(response.status().is_success());
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let pool = SqlitePool::connect_with(
        sqlx::sqlite::SqliteConnectOptions::new().filename(root.join("geocode-web.sqlite")),
    )
    .await
    .unwrap();
    // 元の公開設定に関係なく他者の添付を返さない。
    let other = crate::db::pool::create_user_with_master_layer(
        &pool,
        if first { "otherA" } else { "otherB" },
        "disabled",
        false,
    )
    .await
    .unwrap();
    sqlx::query("UPDATE user_model SET is_private=false WHERE id=?")
        .bind(&other.id)
        .execute(&pool)
        .await
        .unwrap();
    let owner: String = sqlx::query_scalar("SELECT user_id FROM image_model WHERE uuid_filename=?")
        .bind(&filename)
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE image_model SET user_id=? WHERE uuid_filename=?")
        .bind(other.id)
        .bind(&filename)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        get(&image, &cookies).send().await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    sqlx::query("UPDATE image_model SET user_id=? WHERE uuid_filename=?")
        .bind(owner)
        .bind(&filename)
        .execute(&pool)
        .await
        .unwrap();
    crate::db::pool::close_pool(&pool).await;
    if let Some(dir) = env::var_os("GEOCODE_IPAD_P0_OUTPUT") {
        check_geodata(
            &client,
            base,
            &cookies,
            &PathBuf::from(dir).join("geodata"),
            first,
        )
        .await;
    }
    assert!(storage::open(&root, Some(setup())).await.is_err());
}

fn multipart_files(
    request: reqwest::RequestBuilder,
    files: &[(&str, &str, &[u8])],
) -> reqwest::RequestBuilder {
    let mut body = vec![];
    for (field, name, bytes) in files {
        body.extend_from_slice(format!("--field-test\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes());
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(b"--field-test--\r\n");
    request
        .header(
            header::CONTENT_TYPE,
            "multipart/form-data; boundary=field-test",
        )
        .body(body)
}

async fn check_geodata(
    client: &Client,
    base: &str,
    cookies: &str,
    dir: &std::path::Path,
    first: bool,
) {
    let request = |method, path: &str| {
        client
            .request(method, format!("{base}{path}"))
            .header(header::COOKIE, cookies)
            .header(header::ORIGIN, base)
    };
    let get = |path: &str| request(Method::GET, path);
    let post = |path: &str| request(Method::POST, path);
    let graph = dir.join("routing/00000000-0000-4000-8000-000000000001");
    let manifest = fs::read(graph.join("generation.json")).unwrap();
    if first {
        let data = fs::read(dir.join("region.gcmap")).unwrap();
        let map = read_json(multipart_files(
            post("/device/maps"),
            &[("file", "region.gcmap", &data)],
        ))
        .await;
        let select = request(Method::PUT, "/device/maps/select")
            .header(header::CONTENT_TYPE, "application/json")
            .body(json!({"id":map["id"]}).to_string());
        read_json(select).await;
        let data = fs::read(graph.join("graph.sqlite")).unwrap();
        let imported = read_json(multipart_files(
            post("/device/roads"),
            &[
                ("graph", "graph.sqlite", &data),
                ("manifest", "generation.json", &manifest),
            ],
        ))
        .await;
        assert_eq!(imported["modes"], json!(["DRIVE", "WALK"]));
    }
    for (path, files) in [
        ("/device/maps", vec![("file", "region.gcmap", &b"bad"[..])]),
        (
            "/device/roads",
            vec![
                ("manifest", "generation.json", &manifest[..]),
                ("graph", "graph.sqlite", &b"bad"[..]),
            ],
        ),
    ] {
        assert_eq!(
            multipart_files(post(path), &files)
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST
        );
    }
    let state = read_json(get("/device/status")).await;
    let id = state["selected"].as_str().unwrap();
    let html = get("/map").send().await.unwrap().text().await.unwrap();
    assert!(html.contains(id) && html.contains("DRIVE") && html.contains("WALK"));
    assert_eq!(
        read_json(get("/app-init")).await["capabilities"]["local_routing"],
        true
    );
    let baseline: Value =
        serde_json::from_str(include_str!("../../tests/fixtures/ipad/baseline.json")).unwrap();
    for xyz in baseline["tiles"].as_object().unwrap().keys() {
        let response = get(&format!("/offline-tiles/{id}/{xyz}.png"))
            .send()
            .await
            .unwrap();
        assert_eq!(
            response.bytes().await.unwrap().as_ref(),
            fs::read(dir.join(format!("xyz/{xyz}.png"))).unwrap()
        );
    }
    let fallback = get(&format!("/offline-tiles/{id}/0/0/0.png"))
        .send()
        .await
        .unwrap();
    assert_eq!(
        fallback.bytes().await.unwrap(),
        get("/offline-tiles/grid/0/0/0.png")
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap()
    );
    let a = json!({"lat":35.0115,"lng":139.0015});
    let b = json!({"lat":35.007,"lng":139.003});
    let outside = json!({"lat":35.02,"lng":139.003});
    let compute = |mode: &str, from: &Value, to: &Value| {
        post("/osrm/routes/compute")
            .header(header::CONTENT_TYPE, "application/json")
            .body(
                json!({
                    "backgroundId":1,"origin":from,"destination":to,"travelMode":mode
                })
                .to_string(),
            )
    };
    for (mode, from, to, seconds) in [("DRIVE", &a, &b, 75.726), ("WALK", &b, &a, 420.700)] {
        let response = read_json(compute(mode, from, to)).await;
        let route = &response["route"];
        assert_eq!(route["distanceMeters"], 526);
        assert!((route["durationSeconds"].as_f64().unwrap() - seconds).abs() < 0.05);
        assert!(!route["encodedPolyline"].as_str().unwrap().is_empty());
    }
    assert!(read_json(compute("DRIVE", &b, &a)).await["route"].is_null());
    assert!(read_json(compute("WALK", &outside, &a)).await["route"].is_null());
    if !first {
        read_json(request(Method::DELETE, "/device/roads")).await;
        read_json(request(Method::DELETE, &format!("/device/maps/{id}"))).await;
        assert_eq!(
            compute("DRIVE", &a, &b).send().await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            read_json(get("/app-init")).await["capabilities"]["local_routing"],
            false
        );
        assert!(read_json(get("/device/status")).await["selected"].is_null());
        assert!(
            get("/map")
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap()
                .contains("/offline-tiles/grid/")
        );
    }
}

// Windowsの試験と別プロセスで起動し、ファイル以外の状態を共有しない。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "P0の実行結果を使用。scripts/verify-ipad-windows.ps1 で実行"]
async fn record_transfer() {
    let dir = PathBuf::from(env::var_os("GEOCODE_IPAD_P0_OUTPUT").unwrap()).join("survey");
    let bytes = fs::read(dir.join("windows.gcr")).unwrap();
    let temp = tempfile::tempdir().unwrap();
    let app = OfflineApp::start(temp.path().to_owned(), Some(setup()))
        .await
        .unwrap();
    let base = app.origin();
    let session = format!("{SESSION_COOKIE}={}", app.session());
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let login = client
        .post(format!("{base}/account/token"))
        .header(header::ORIGIN, base)
        .header(header::COOKIE, &session)
        .header(header::CONTENT_TYPE, "application/json")
        .body(
            json!({"username":setup().admin_username,"password":setup().admin_password})
                .to_string(),
        )
        .send()
        .await
        .unwrap();
    let cookies = format!("{session}; {}", auth_cookies(&login));
    let get = |path: &str| {
        client
            .get(format!("{base}{path}"))
            .header(header::COOKIE, &cookies)
    };
    let layers = read_json(get("/layer/read/all")).await;
    let all = layers
        .as_object()
        .unwrap()
        .values()
        .find(|l| l["is_master"] == true)
        .unwrap();
    let import = client
        .post(format!("{base}/file/portable/import"))
        .header(header::ORIGIN, base)
        .header(header::COOKIE, &cookies)
        .header("X-Import-Account", all["user_id"].as_str().unwrap())
        .header("Idempotency-Key", Uuid::new_v4().to_string());
    let result = read_json(multipart_files(import, &[("file", "windows.gcr", &bytes)])).await;
    assert_eq!(result["skipped"], json!([]));
    assert_eq!(
        read_json(get("/marker/read/all"))
            .await
            .as_object()
            .unwrap()
            .len(),
        3
    );
    let path = format!("/file/portable/export/{}", all["id"].as_str().unwrap());
    let response = get(&path).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["x-portable-skipped"], "0");
    let mut file = fs::File::create_new(dir.join("return.gcr")).unwrap();
    std::io::Write::write_all(&mut file, &response.bytes().await.unwrap()).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Windows Edge + Playwright。scripts/verify-ipad-windows.ps1 -Browser で実行"]
async fn browser() {
    let temp = tempfile::tempdir().unwrap();
    let app = OfflineApp::start(temp.path().to_owned(), Some(setup()))
        .await
        .unwrap();
    let output = env::var_os("GEOCODE_IPAD_P0_OUTPUT")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            env::current_dir()
                .unwrap()
                .join("target/ipad-checks")
                .join(Uuid::new_v4().to_string())
        })
        .join("browser");
    fs::create_dir_all(output.parent().unwrap()).unwrap();
    fs::create_dir(&output).unwrap();
    println!("ブラウザー試験の出力 {}", output.display());
    let status = Command::new("node")
        .arg("tests/browser/ipad-prototype.cjs")
        .env("GEOCODE_IPAD_ORIGIN", app.origin())
        .env("GEOCODE_IPAD_SESSION", app.session())
        .env("GEOCODE_IPAD_OUTPUT", output)
        .status()
        .unwrap();
    assert!(status.success());
}
