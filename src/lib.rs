use axum::{
    Json,
    body::Body,
    http::{HeaderMap, Request, Response, StatusCode, header::CONTENT_TYPE},
    response::{Html, IntoResponse, Redirect},
};
use std::collections::HashMap;
use std::sync::Arc;
use tera::Tera;
use tokio::sync::Mutex as TokioMutex;

pub mod ai;
#[cfg(any(target_os = "ios", test))]
mod app;
#[cfg(target_os = "ios")]
pub use app::run;
pub mod auth;
pub mod config;
pub mod db;
pub mod error;
mod frontend_html;
pub mod geocoding;
pub mod google_maps;
pub mod handler;
pub mod image;
pub mod init;
#[cfg(not(target_os = "ios"))]
pub mod launch;
pub mod local_routing;
pub mod local_tiles;
pub mod middleware;
pub mod model;
pub mod offline_maps;
pub mod passkey;
pub mod portable_records;
pub mod router;
pub mod routing;
pub mod shape_validation;
#[cfg(not(target_os = "ios"))]
pub mod tile_manager;
pub mod tile_settings;
pub mod tile_upstream;
pub mod tilegen;
pub mod utils;

use config::CONFIG;
use error::AppError;
use model::{AppInit, MessageApi};

include!(concat!(env!("OUT_DIR"), "/embedded_assets.rs"));

// ルートへのアクセスは /index にリダイレクト
pub async fn root_handler() -> impl IntoResponse {
    Redirect::permanent("/index")
}

// ヘルスチェックAPI
pub async fn health_check_handler() -> Json<MessageApi> {
    Json(MessageApi {
        message: "Hello, I'm administrator.".to_string(),
    })
}

// アプリケーション初期設定情報の取得ハンドラ
pub async fn get_app_init_handler(request: Request<Body>) -> Json<AppInit> {
    let offline = config::on_device();
    Json(AppInit {
        app_title: CONFIG.app_title.clone(),
        max_upload_file_size_mb: CONFIG.upload_limits.file_mib(),
        allow_user_account_create: CONFIG.allow_user_create_account,
        allow_user_update_password: CONFIG.allow_user_update_password,
        allow_origins: CONFIG.allow_origins.clone(),
        passkey_enabled: !offline && passkey::rp_id().is_some(),
        passkey_origin: if offline {
            None
        } else {
            passkey::origin().map(str::to_owned)
        },
        capabilities: request
            .extensions()
            .get::<model::common::Capabilities>()
            .cloned(),
    })
}

// iPadのデスクトップ表示用User-Agentでも親画面と地図のレイアウトを揃える。
fn mobile_layout(headers: &HeaderMap) -> bool {
    config::on_device()
        || headers
            .get("user-agent")
            .and_then(|ua| ua.to_str().ok())
            .is_some_and(|ua| ua.contains("Mobile"))
}

// エントリーポイントの index.html をレスポンス
pub async fn index_handler(headers: HeaderMap) -> Result<Html<String>, AppError> {
    let render_html = if mobile_layout(&headers) {
        "index-mobile.html"
    } else {
        "index.html"
    };

    match Asset::get(render_html) {
        Some(content) => {
            let html_content = String::from_utf8(content.data.into_owned()).unwrap();
            Ok(Html(frontend_html::localize_manifest(&html_content)))
        },
        None => Err(AppError::NotFound),
    }
}

// ライセンス情報HTMLをレスポンス
pub async fn licenses_get_handler() -> Result<Html<String>, AppError> {
    match Asset::get("licenses.html") {
        Some(content) => {
            let html_content = String::from_utf8(content.data.into_owned()).unwrap();
            Ok(Html(html_content))
        },
        None => Err(AppError::NotFound),
    }
}

// 404 のハンドリング（ /index にリダイレクト）
pub async fn custom_not_found_handler(_: Request<Body>) -> impl IntoResponse {
    Redirect::permanent("/index")
}

// favicon.ico をレスポンス
pub async fn serve_favicon() -> Result<Response<Body>, AppError> {
    match Asset::get("assets/favicon.ico") {
        Some(content) => {
            let body = content.data.into_owned();
            let response = Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_TYPE, "image/x-icon")
                .body(body.into())
                .expect("Failed to construct response");
            Ok(response)
        },
        None => Err(AppError::NotFound),
    }
}

// Teraに対してテンプレートファイルを rust_embed から登録
pub fn build_tera_from_embed() -> anyhow::Result<Tera> {
    let mut tera = Tera::default();
    tera.register_filter("json_encode_for_html", json_encode_for_html_filter);
    for path in Templates::iter() {
        let path_str = path.as_ref();
        if !path_str.ends_with(".html") {
            continue;
        }
        if let Some(file) = Templates::get(path_str) {
            let content = std::str::from_utf8(file.data.as_ref())?;
            tera.add_raw_template(path_str, &frontend_html::localize_manifest(content))?;
        }
    }
    Ok(tera)
}

fn json_encode_for_html_filter(
    value: &serde_json::Value,
    _args: &HashMap<String, serde_json::Value>,
) -> tera::Result<serde_json::Value> {
    let json = serde_json::to_string(value).map_err(|error| tera::Error::msg(error.to_string()))?;
    let escaped = json
        .replace('&', "\\u0026")
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    Ok(serde_json::Value::String(escaped))
}
pub fn build_tera_extension() -> anyhow::Result<Arc<TokioMutex<Tera>>> {
    Ok(Arc::new(TokioMutex::new(build_tera_from_embed()?)))
}

#[cfg(test)]
mod template_filter_tests {
    use super::*;

    #[test]
    fn escapes_script_breakout_characters() {
        let value = serde_json::json!({"value": "</script>&\u{2028}"});
        let filtered = json_encode_for_html_filter(&value, &HashMap::new()).unwrap();
        let output = filtered.as_str().unwrap();
        assert!(!output.contains("</script>"));
        assert!(output.contains("\\u003c/script\\u003e"));
        assert!(output.contains("\\u0026"));
        assert!(output.contains("\\u2028"));
    }
}
