//! P0 の比較基準。HTTP は実際の Router 内で完結させ、利用者の DB・添付は開かない。
//! GEOCODE_IPAD_P0_OUTPUT 指定時のみ再現用の入力資料と集計を新規 survey/ に保存する。
#[allow(dead_code)]
mod common;

use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    http::{HeaderMap, Request, StatusCode, header},
};
use geocode_web_single::{build_tera_extension, config::CONFIG, db, router::build_router};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
};
use std::{env, fs, io::Cursor, path::Path};
use tower::ServiceExt;

const FIXTURE: &str = include_str!("fixtures/ipad/fixture.json");
const MULTIPART: &str = "multipart/form-data; boundary=p0-survey";

// 添付は実際に開ける合成画像と1ページの調査票。外部ファイルもフォントも不要。
fn materials() -> [(&'static str, &'static str, Vec<u8>); 2] {
    let mut png = Cursor::new(Vec::new());
    image::RgbImage::from_fn(64, 48, |x, y| image::Rgb([x as u8 * 4, y as u8 * 5, 140]))
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();

    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = vec![];
    let drawing = "0.1 0.3 0.5 rg 20 100 160 20 re f\n20 20 160 60 re S\n";
    for object in [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 140] /Resources << >> /Contents 4 0 R >>",
        &format!(
            "<< /Length {} >>\nstream\n{drawing}endstream",
            drawing.len()
        ),
    ] {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", offsets.len()));
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 5\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    [
        ("field.png", "image/png", png.into_inner()),
        ("sheet.pdf", "application/pdf", pdf.into_bytes()),
    ]
}

struct Api {
    router: Router,
    cookie: String,
}

impl Api {
    async fn open(path: &Path, first: bool) -> (Self, SqlitePool) {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(first)
            .journal_mode(SqliteJournalMode::Wal);
        let pool = SqlitePoolOptions::new()
            .max_connections(3)
            .connect_with(options)
            .await
            .unwrap();
        db::run_migrations(&pool).await.unwrap();
        db::check_and_insert_initial_data(&pool).await.unwrap();
        let mut api = Self {
            router: build_router(pool.clone(), build_tera_extension().unwrap(), None),
            cookie: String::new(),
        };
        let login =
            json!({"username": CONFIG.admin_user_name, "password": CONFIG.admin_user_password});
        let (headers, _) = api
            .send(
                Request::post("/account/token").header(header::CONTENT_TYPE, "application/json"),
                login.to_string(),
            )
            .await;
        api.cookie = headers
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|h| h.to_str().ok()?.split(';').next())
            .find(|c| c.starts_with("access_token="))
            .unwrap()
            .to_owned();
        assert_eq!(
            api.get("/account/auth").await["username"],
            CONFIG.admin_user_name
        );
        (api, pool)
    }

    async fn send(
        &self,
        mut request: axum::http::request::Builder,
        body: impl Into<Body>,
    ) -> (HeaderMap, Bytes) {
        if !self.cookie.is_empty() {
            request = request.header(header::COOKIE, &self.cookie);
        }
        let request = request
            .header(header::HOST, "localhost:3000")
            .header(header::ORIGIN, "http://localhost:3000")
            .body(body.into())
            .unwrap();
        let path = request.uri().clone();
        let (parts, body) = self
            .router
            .clone()
            .oneshot(request)
            .await
            .unwrap()
            .into_parts();
        let bytes = to_bytes(body, 8 * 1024 * 1024).await.unwrap();
        assert_eq!(
            parts.status,
            StatusCode::OK,
            "{path}: {}",
            String::from_utf8_lossy(&bytes)
        );
        (parts.headers, bytes)
    }

    async fn json(&self, request: axum::http::request::Builder, body: impl Into<Body>) -> Value {
        serde_json::from_slice(&self.send(request, body).await.1).unwrap()
    }

    async fn get(&self, path: &str) -> Value {
        self.json(Request::get(path), Body::empty()).await
    }

    async fn write(&self, request: axum::http::request::Builder, value: &Value) -> Value {
        self.json(
            request.header(header::CONTENT_TYPE, "application/json"),
            value.to_string(),
        )
        .await
    }

    async fn upload(&self, name: &str, mime: &str, bytes: &[u8]) -> String {
        let mut body = format!("--p0-survey\r\nContent-Disposition: form-data; name=\"upload_file\"; filename=\"{name}\"\r\nContent-Type: {mime}\r\n\r\n").into_bytes();
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\r\n--p0-survey--\r\n");
        let saved = self
            .json(
                Request::post("/images/upload").header(header::CONTENT_TYPE, MULTIPART),
                body,
            )
            .await;
        assert_eq!(saved["filename"], name);
        saved["uuid_filename"].as_str().unwrap().to_owned()
    }

    async fn answer(&self, base: &str, form: &Value, values: &Value) {
        let config = self.write(Request::put(base), form).await;
        assert_eq!(config["enabled"], false);
        let input = self.get(&format!("{base}/input")).await;
        let submission = json!({"config_token": input["config_token"], "values": values});
        let body = format!(
            "--p0-survey\r\nContent-Disposition: form-data; name=\"submission\"\r\nContent-Type: application/json\r\n\r\n{submission}\r\n--p0-survey--\r\n"
        );
        self.json(
            Request::post(format!("{base}/submissions")).header(header::CONTENT_TYPE, MULTIPART),
            body,
        )
        .await;
    }

    async fn html(&self, path: &str, agent: &str) -> String {
        let (headers, bytes) = self
            .send(
                Request::get(path).header(header::USER_AGENT, agent),
                Body::empty(),
            )
            .await;
        assert!(
            headers[header::CONTENT_TYPE]
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        String::from_utf8(bytes.to_vec()).unwrap()
    }
}

fn index(value: &Value) -> usize {
    value.as_u64().unwrap() as usize
}

// 固定資料の配列番号をこの実行で発行された ID に対応付ける。
async fn populate(api: &Api, data: &Value) -> Value {
    let mut ids = json!({"layer": [], "marker": [], "shape": []});
    for layer in data["layers"].as_array().unwrap() {
        let path = format!("/layer?name={}", layer.as_str().unwrap());
        let saved = api.json(Request::post(path), Body::empty()).await;
        ids["layer"]
            .as_array_mut()
            .unwrap()
            .push(saved["id"].clone());
    }
    for marker in data["markers"].as_array().unwrap() {
        let layer = ids["layer"][index(&marker["layer"])].as_str().unwrap();
        let path = format!(
            "/marker?layer_id={layer}&latitude={}&longitude={}",
            marker["latitude"], marker["longitude"]
        );
        let created = api.json(Request::post(path), Body::empty()).await;
        let id = created["id"].as_str().unwrap();
        let info = json!({"layer_id": layer, "name": marker["name"], "detail": marker["detail"]});
        api.write(Request::put(format!("/marker/update/{id}")), &info)
            .await;
        ids["marker"].as_array_mut().unwrap().push(json!(id));
    }
    for shape in data["shapes"].as_array().unwrap() {
        let info = json!({
            "layer_id": ids["layer"][index(&shape["layer"])],
            "name": shape["name"], "shape_type": shape["shape_type"], "geojson": shape["geojson"]
        });
        let saved = api.write(Request::post("/shape"), &info).await;
        ids["shape"]
            .as_array_mut()
            .unwrap()
            .push(saved["id"].clone());
    }
    for answer in data["answers"].as_array().unwrap() {
        let kind = answer["kind"].as_str().unwrap();
        let id = ids[kind][index(&answer["index"])].as_str().unwrap();
        api.answer(
            &format!("/{kind}/{id}/form"),
            &data["form"],
            &answer["values"],
        )
        .await;
    }
    ids
}

fn bootstrap(html: &str, key: &str) -> Value {
    let prefix = format!("{key}: ");
    let field = html
        .lines()
        .find_map(|line| line.trim().strip_prefix(&prefix))
        .unwrap();
    serde_json::from_str(field.trim_end_matches(',')).unwrap()
}

async fn verify(api: &Api, data: &Value, ids: &Value) -> Value {
    let layers = api.get("/layer/read/all").await;
    let markers = api.get("/marker/read/all").await;
    let shapes = api.get("/shapes").await;
    let answers = api
        .write(
            Request::post("/form-answers/search"),
            &json!({"mode":"history"}),
        )
        .await;
    let files = api.get("/images/eneble-images").await;
    assert_eq!(layers.as_object().unwrap().len(), 3); // 自動生成の master と調査用2レイヤ
    assert_eq!(markers.as_object().unwrap().len(), 3);
    assert_eq!(shapes.as_array().unwrap().len(), 2);
    assert_eq!(answers["total"], 2);
    assert_eq!(answers["target_count"], 2);
    assert_eq!(files.as_object().unwrap().len(), 2);
    for (i, name) in data["layers"].as_array().unwrap().iter().enumerate() {
        let layer = &layers[ids["layer"][i].as_str().unwrap()];
        assert_eq!(layer["layer_name"], *name);
        assert_eq!(layer["is_master"], false);
    }
    for (i, expected) in data["markers"].as_array().unwrap().iter().enumerate() {
        let marker = &markers[ids["marker"][i].as_str().unwrap()];
        assert_eq!(marker["marker_name"], expected["name"]);
        assert_eq!(marker["layer_id"], ids["layer"][index(&expected["layer"])]);
        assert_eq!(marker["latitude"], expected["latitude"]);
        assert_eq!(marker["longitude"], expected["longitude"]);
        assert!(
            marker["detail"]
                .as_str()
                .unwrap()
                .starts_with(expected["detail"].as_str().unwrap())
        );
    }
    for (i, expected) in data["shapes"].as_array().unwrap().iter().enumerate() {
        let shape = shapes
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == ids["shape"][i])
            .unwrap();
        assert_eq!(shape["name"], expected["name"]);
        assert_eq!(shape["layer_id"], ids["layer"][index(&expected["layer"])]);
        assert_eq!(shape["shape_type"], expected["shape_type"]);
        assert_eq!(
            shape["geojson"]["geometry"],
            expected["geojson"]["geometry"]
        );
    }
    for expected in data["answers"].as_array().unwrap() {
        let kind = expected["kind"].as_str().unwrap();
        let id = &ids[kind][index(&expected["index"])];
        let row = answers["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["target_type"] == kind && row["target_id"] == *id)
            .unwrap();
        assert_eq!(row["submitted_values"], expected["values"]);
        assert_eq!(
            row["form_snapshot"]["form_title"],
            data["form"]["form_title"]
        );
    }

    for (agent, manifest, page) in [
        ("Desktop", "manifest-tab.json", "map"),
        ("Mobile", "manifest.json", "map-mobile"),
    ] {
        let entry = api.html("/index", agent).await;
        assert!(entry.contains(&format!("/assets/{manifest}")));
        let html = api.html("/map?is_master=true", agent).await;
        assert!(html.contains(&format!("/assets/template-{page}.js")));
        assert_eq!(bootstrap(&html, "layers"), layers);
        assert_eq!(bootstrap(&html, "markers"), markers);
        assert_eq!(bootstrap(&html, "shapes"), shapes);
        let iframe = api
            .html("/map?is_master=true&data_source=parent", agent)
            .await;
        assert_eq!(bootstrap(&iframe, "dataSource"), "parent");
        assert_eq!(bootstrap(&iframe, "markers"), json!({}));
        assert_eq!(bootstrap(&iframe, "shapes"), json!([]));
    }

    let mut attachments = json!({});
    for (name, mime, original) in materials() {
        let file = files
            .as_object()
            .unwrap()
            .values()
            .find(|f| f["filename"] == name)
            .unwrap();
        let stored = file["uuid_filename"].as_str().unwrap();
        let path = format!("/static/images/{stored}");
        assert!(
            markers
                .as_object()
                .unwrap()
                .values()
                .any(|m| m["detail"].as_str().unwrap().contains(&path))
        );
        let (headers, bytes) = api.send(Request::get(&path), Body::empty()).await;
        assert_eq!(headers[header::CONTENT_TYPE], mime);
        if mime == "image/png" {
            assert_eq!(
                image::load_from_memory(&bytes).unwrap().to_rgb8(),
                image::load_from_memory(&original).unwrap().to_rgb8()
            );
        } else {
            assert_eq!(&bytes[..], original.as_slice());
        }
        attachments[name] =
            json!({"bytes": bytes.len(), "sha256": format!("{:x}", Sha256::digest(&bytes))});
    }
    json!({
        "survey_layers": layers.as_object().unwrap().len() - 1,
        "markers": markers.as_object().unwrap().len(), "shapes": shapes.as_array().unwrap().len(),
        "owner_answers": answers["total"], "attachments": attachments,
        "html": ["map", "map-mobile"], "data_sources": ["server", "parent"]
    })
}

async fn desktop_export(api: &Api) -> Bytes {
    let caps = &api.get("/app-init").await["capabilities"];
    assert_eq!(caps["offline"], false);
    assert_eq!(caps["portable_records"], true);
    assert!(
        api.html("/file/portable", "Desktop")
            .await
            .contains("記録の持ち運び")
    );
    let layers = api.get("/layer/read/all").await;
    let all = layers
        .as_object()
        .unwrap()
        .values()
        .find(|l| l["is_master"] == true)
        .unwrap();
    let path = format!("/file/portable/export/{}", all["id"].as_str().unwrap());
    let (headers, bytes) = api.send(Request::get(path), Body::empty()).await;
    assert_eq!(headers["x-portable-skipped"], "0");
    bytes
}

async fn verify_return(api: &Api, file: &Path) {
    let layers = api.get("/layer/read/all").await;
    let user = layers.as_object().unwrap().values().next().unwrap()["user_id"]
        .as_str()
        .unwrap();
    let mut body = b"--p0-survey\r\nContent-Disposition: form-data; name=\"file\"; filename=\"return.gcr\"\r\nContent-Type: application/octet-stream\r\n\r\n".to_vec();
    body.extend_from_slice(&fs::read(file).unwrap());
    body.extend_from_slice(b"\r\n--p0-survey--\r\n");
    let result = api
        .json(
            Request::post("/file/portable/import")
                .header(header::CONTENT_TYPE, MULTIPART)
                .header("X-Import-Account", user)
                .header("Idempotency-Key", uuid::Uuid::new_v4().to_string()),
            body,
        )
        .await;
    assert_eq!(result["skipped"], json!([]));
    let mut data = FIXTURE.to_owned();
    for f in api
        .get("/images/eneble-images")
        .await
        .as_object()
        .unwrap()
        .values()
    {
        data = data.replace(
            f["filename"].as_str().unwrap(),
            f["uuid_filename"].as_str().unwrap(),
        );
    }
    let data: Value = serde_json::from_str(&data).unwrap();
    let layers = api.get("/layer/read/all").await;
    let markers = api.get("/marker/read/all").await;
    let shapes = api.get("/shapes").await;
    let layer_ids: Vec<_> = data["layers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|name| {
            layers
                .as_object()
                .unwrap()
                .values()
                .find(|row| row["layer_name"] == *name)
                .unwrap()["id"]
                .clone()
        })
        .collect();
    let marker_ids: Vec<_> = data["markers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            markers
                .as_object()
                .unwrap()
                .values()
                .find(|row| row["marker_name"] == m["name"])
                .unwrap()["id"]
                .clone()
        })
        .collect();
    let shape_ids: Vec<_> = data["shapes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            shapes
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["name"] == s["name"])
                .unwrap()["id"]
                .clone()
        })
        .collect();
    let ids = json!({"layer":layer_ids, "marker":marker_ids, "shape":shape_ids});
    let checked = verify(api, &data, &ids).await;
    let baseline: Value =
        serde_json::from_str(include_str!("fixtures/ipad/baseline.json")).unwrap();
    assert_eq!(checked["attachments"], baseline["attachments"]);
}

#[tokio::test]
async fn windows_survey_survives_sqlite_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("survey.sqlite");
    let assets = dir.path().join("attachments");
    common::init_test_env();
    // このテストバイナリの唯一の試験で、DB接続やワーカースレッド起動より先に設定する。
    unsafe {
        env::set_var("IMAGE_FILES_PATH", &assets);
        env::set_var("UPLOAD_FILE_PATH", &assets);
        env::set_var("SECRET_KEY", uuid::Uuid::new_v4().to_string());
    }
    let (api, pool) = Api::open(&db_path, true).await;
    if let Some(roundtrip) = env::var_os("GEOCODE_IPAD_RETURN_FILE").filter(|s| !s.is_empty()) {
        verify_return(&api, Path::new(&roundtrip)).await;
        drop(api);
        common::shutdown_file_test_pool(pool).await;
        dir.close().unwrap();
        return;
    }
    let mut input = FIXTURE.to_owned();
    for (name, mime, bytes) in materials() {
        let stored = api.upload(name, mime, &bytes).await;
        input = input.replace(name, &stored);
    }
    let data: Value = serde_json::from_str(&input).unwrap();
    let ids = populate(&api, &data).await;
    let before = verify(&api, &data, &ids).await;
    drop(api);
    common::shutdown_file_test_pool(pool).await;

    let (api, pool) = Api::open(&db_path, false).await;
    let mut result = verify(&api, &data, &ids).await;
    assert_eq!(before, result);
    let records = desktop_export(&api).await;
    let baseline: Value =
        serde_json::from_str(include_str!("fixtures/ipad/baseline.json")).unwrap();
    assert_eq!(
        result["attachments"], baseline["attachments"],
        "P0 の添付が変化しました"
    );
    drop(api);
    common::shutdown_file_test_pool(pool).await;
    dir.close().unwrap();
    result["sqlite_reopened"] = json!(true);
    if let Some(root) = env::var_os("GEOCODE_IPAD_P0_OUTPUT") {
        assert!(
            !root.is_empty(),
            "GEOCODE_IPAD_P0_OUTPUT に保存先を指定してください"
        );
        fs::create_dir_all(&root).unwrap();
        let out = Path::new(&root).join("survey");
        fs::create_dir(&out).expect("survey は新規のディレクトリを使用してください");
        fs::write(out.join("fixture.json"), FIXTURE).unwrap();
        fs::write(out.join("windows.gcr"), records).unwrap();
        for (name, _, bytes) in materials() {
            fs::write(out.join(name), bytes).unwrap();
        }
        fs::write(
            out.join("result.json"),
            serde_json::to_vec_pretty(&result).unwrap(),
        )
        .unwrap();
    }
    println!("{result}");
}
