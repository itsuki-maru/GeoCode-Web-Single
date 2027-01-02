// Windowsでコンソールを非表示にする設定処理
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use geocode_web_single::config::runtime::{
    initialize as initialize_settings, initialize_desktop as initialize_desktop_settings,
};
#[cfg(windows)]
use geocode_web_single::utils;
use geocode_web_single::{
    build_tera_from_embed,
    config::CONFIG,
    db::{check_and_insert_initial_data, pool::setup_database_pool_with_settings},
    init::{SetupForm, get_application_user_setup_path, read_env_json},
    model::ApplicationInitSetup,
    passkey, router,
    routing::LocalRoutingListener,
    tile_settings::TileSettings,
};
use std::env;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::Mutex as TokioMutex;
use tokio::time::timeout;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

use tauri::Manager;

#[cfg(test)]
mod camera_settings_tests;

#[test]
fn upload_limit_from_json_reaches_app_init() {
    const CHILD: &str = "GEOCODE_UPLOAD_LIMIT_TEST_CHILD";
    // 起動設定と CONFIG の初期化は子プロセスだけで行う。
    if env::var_os(CHILD).is_none() {
        let status = std::process::Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "upload_limit_from_json_reaches_app_init",
                "--test-threads=1",
            ])
            .env(CHILD, "1")
            .env("MAX_UPLOAD_FILE_SIZE_MB", "900")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("geocode-web-single.env.json");
    let settings = serde_json::json!({
        "app_title": "アップロード設定テスト", "access_token_exp_minutes": "30",
        "refresh_token_exp_minutes": "1440", "secret_key": "test-only-secret",
        "admin_username": "admin", "admin_passwotd": "test-only-password",
        "failed_account_lock": "5", "next_challenge_minutes": "5",
        "challenge_limit_time_failed_count": "3", "max_upload_file_size_mb": "300"
    });
    std::fs::write(&path, settings.to_string()).unwrap();
    let env = geocode_web_single::init::read_env_json_readonly(&path).unwrap();
    initialize_settings(&env, SERVER_ADDR).unwrap();
    assert_eq!(env::var("MAX_UPLOAD_FILE_SIZE_MB").unwrap(), "900");
    assert!(initialize_settings(&env, SERVER_ADDR).is_err());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let init = runtime.block_on(geocode_web_single::get_app_init_handler(
        axum::http::Request::new(axum::body::Body::empty()),
    ));
    assert_eq!(init.0.max_upload_file_size_mb, 300);
    assert_eq!(CONFIG.upload_limits.request_mib(), 306);
    assert!(
        CONFIG
            .allow_origins
            .ends_with(&format!(",http://{SERVER_ADDR}"))
    );
    assert_eq!(
        CONFIG.local_tiles.dataset_path,
        std::path::Path::new(&env.tile_dataset_path)
    );
}

const SERVER_ADDR: &str = "127.0.0.1:3000";
const WINDOW_URL: &str = "http://localhost:3000/index";

/// target="_blank" の外部リンクをデフォルトブラウザで開くための初期化スクリプト。
/// on_navigation は新規ウィンドウ要求をインターセプトできないため、
/// クリックイベントを捕捉して Tauri コマンド経由でブラウザを起動する。
const OPEN_EXTERNAL_SCRIPT: &str = r#"
    document.addEventListener('click', function(e) {
        const a = e.target.closest('a');
        if (!a || !a.href) return;
        if (a.hasAttribute('download')) return;
        try {
            const { protocol, hostname, pathname } = new URL(a.href);
            if (protocol !== 'http:' && protocol !== 'https:') return;
            const isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1';
            if (!isLocalhost || pathname === '/licanses') {
                e.preventDefault();
                window.__TAURI_INTERNALS__.invoke('open_url', { url: a.href });
            }
        } catch (_) {}
    }, true);
"#;

// axum シャットダウン信号を保持する Tauri 管理状態
struct ShutdownState(Arc<Mutex<Option<tokio::sync::oneshot::Sender<()>>>>);

#[derive(Default)]
struct DesktopTileShutdown {
    runtime: Mutex<Option<Arc<geocode_web_single::local_tiles::LocalTiles>>>,
    phase: std::sync::atomic::AtomicU8,
}

// 詳細ログを有効にしても認証器の応答や検証中の状態を出力しない。
fn application_log(metadata: &tracing::Metadata<'_>) -> bool {
    !metadata.target().starts_with("webauthn_rs")
}

// ログの初期化（複数回呼ばれても安全）
static LOG_INIT: std::sync::Once = std::sync::Once::new();
fn init_tracing(filter: &str) {
    LOG_INIT.call_once(|| {
        tracing_subscriber::registry()
            .with(tracing_subscriber::filter::filter_fn(application_log))
            .with(
                tracing_subscriber::EnvFilter::try_new(filter)
                    .unwrap_or_else(|_| "Middleware Debug".into()),
            )
            .with(tracing_subscriber::fmt::layer())
            .try_init()
            .ok();
    });
}

/// CLIの診断は標準エラーへ出し、標準出力のJSONと分離する。
fn init_cli_tracing() {
    tracing_subscriber::registry()
        .with(tracing_subscriber::filter::filter_fn(application_log))
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "warn".into()),
        )
        .with(
            tracing_subscriber::fmt::layer()
                .with_writer(std::io::stderr)
                .with_ansi(false),
        )
        .try_init()
        .ok();
}

/// 外部URLをデフォルトブラウザで開く Tauri コマンド。
#[tauri::command]
fn open_url(url: String) {
    let _ = open::that(url);
}

/// セットアップフォーム送信時に呼ばれる Tauri コマンド
/// 設定を保存し、 axum を起動してからメインウィンドウを表示する
#[tauri::command]
async fn complete_setup(
    app: tauri::AppHandle,
    shutdown_state: tauri::State<'_, ShutdownState>,
    form: SetupForm,
) -> Result<(), String> {
    let setup_dir = get_application_user_setup_path();

    // フォームデータから設定を構築・JSON保存
    geocode_web_single::tile_manager::setup::initialize_desktop(
        &setup_dir.join("geocode-web-single.env.json"),
        form,
    )
    .await?;
    let env = read_env_json(&setup_dir).map_err(|error| error.to_string())?;
    passkey::check_config(&env)?;

    initialize_desktop_settings(&env, SERVER_ADDR, WINDOW_URL)?;
    // JSON設定を反映してから、待受開始前にCSPを生成する。
    geocode_web_single::middleware::security::content_security_policy();

    // ログ設定（設定JSONの指定を反映）
    init_tracing(&env.rust_log);
    tracing::info!("==================== Server Startup (after setup) ====================");

    // DB接続・初期データ投入
    let pool = setup_database_pool_with_settings(&env)
        .await
        .map_err(|e| format!("DB error: {}", e))?;
    check_and_insert_initial_data(&pool)
        .await
        .map_err(|e| format!("Seed error: {}", e))?;

    // Tera テンプレート
    let tera = build_tera_from_embed().map_err(|e| e.to_string())?;
    let tera = Arc::new(TokioMutex::new(tera));

    // Redisキャッシュ接続を作成（未設定または接続失敗時はキャッシュなしで継続）
    let tile_cache = setup_tile_cache().await;

    // axum ルーター
    let _camera_cleanup = geocode_web_single::handler::live_camera::start_cleanup(pool.clone());
    let (listener, app_router, local_tiles) =
        prepare_http_server(pool, tera, tile_cache, &env, SERVER_ADDR).await?;
    *app.state::<DesktopTileShutdown>().runtime.lock().unwrap() = Some(local_tiles.clone());

    // シャットダウンチャネルを生成し、 State に格納
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    {
        let mut guard = shutdown_state.0.lock().unwrap();
        *guard = Some(shutdown_tx);
    }

    // メインウィンドウを作成（CONFIG は起動設定の確定後にはじめてアクセスする）
    tauri::WebviewWindowBuilder::new(
        &app,
        "main",
        tauri::WebviewUrl::External(WINDOW_URL.parse().unwrap()),
    )
    .title(&CONFIG.app_title)
    .inner_size(1920.0, 1080.0)
    .maximized(true)
    .zoom_hotkeys_enabled(true)
    .initialization_script(OPEN_EXTERNAL_SCRIPT)
    .build()
    .map_err(|e| e.to_string())?;

    // セットアップウィンドウを閉じる
    if let Some(w) = app.get_webview_window("setup") {
        let _ = w.close();
    }

    // axum をバックグラウンドで起動（invoke はここで返る）
    tokio::spawn(async move {
        let _camera_cleanup = _camera_cleanup;
        axum::serve(
            listener,
            app_router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            shutdown_rx.await.ok();
            local_tiles.shutdown().await;
            tracing::info!("==================== Server Shutdown ====================");
        })
        .await
        .unwrap();
    });

    Ok(())
}

/// `-s` オプションで起動したときに使用するサーバー単体モード。
/// Tauri なしで axum を起動し、Ctrl+C でグレースフルシャットダウンする。
fn run_server_mode(bind_addr: String) {
    // Windows リリースビルドでは windows_subsytem_"windows" のためコンソールを手動で確保する
    #[cfg(windows)]
    utils::ensure_console();

    println!("Server mode: binding to http://{}", bind_addr);

    let rt = tokio::runtime::Runtime::new().expect("Failed to create tokio runtime");
    rt.block_on(async move {
        let setup_dir = get_application_user_setup_path();
        let env = match read_env_json(&setup_dir) {
            Ok(env) => env,
            Err(error) => {
                eprintln!(
                    "Error: {}。\
                     設定ファイルがない場合は、先に通常起動 (Tauri GUI) でセットアップを完了してください。",
                    error
                );
                std::process::exit(1);
            },
        };

        if let Err(reason) = passkey::check_config(&env) {
            eprintln!("パスキー設定エラー: {reason}");
            std::process::exit(1);
        }
        if let Err(reason) = initialize_settings(&env, &bind_addr) {
            eprintln!("{reason}");
            std::process::exit(1);
        }
        // JSON設定を反映してから、待受開始前にCSPを生成する。
        geocode_web_single::middleware::security::content_security_policy();

        init_tracing(&env.rust_log);
        tracing::info!("==================== Server Mode Startup ====================");

        let pool = match setup_database_pool_with_settings(&env).await {
            Ok(p) => p,
            Err(e) => {
                tracing::error!("Failed to create DB pool: {}", e);
                std::process::exit(1);
            },
        };
        check_and_insert_initial_data(&pool).await.unwrap();

        let tera = Arc::new(TokioMutex::new(build_tera_from_embed().unwrap()));

        // Redisキャッシュ接続を作成（未設定または接続失敗時はキャッシュなしで継続）
        let tile_cache = setup_tile_cache().await;

        let _camera_cleanup = geocode_web_single::handler::live_camera::start_cleanup(pool.clone());
        let server = prepare_http_server(pool, tera, tile_cache, &env, &bind_addr).await;
        let (listener, app_router, local_tiles) = match server {
            Ok(server) => server,
            Err(error) => {
                tracing::error!(%error, "サーバーを起動できません。");
                std::process::exit(1);
            },
        };
        tracing::info!("Press Ctrl+C to stop the server.");

        axum::serve(listener, app_router.into_make_service_with_connect_info::<std::net::SocketAddr>())
            .with_graceful_shutdown(async move {
                tokio::signal::ctrl_c()
                    .await
                    .expect("Failed to listen for Ctrl+C");
                local_tiles.shutdown().await;
                tracing::info!("==================== Server Shutdown ====================");
            })
            .await
            .unwrap();
    });
}

fn desktop_context() -> tauri::Context<tauri::Wry> {
    // 画面は Axum と app-setup から配信するため、Tauri に dist を再度埋め込まない。
    use tauri::utils::assets::EmbeddedAssets;
    tauri::generate_context!(
        assets = EmbeddedAssets::new(Default::default(), &[], Default::default())
    )
}

#[test]
fn desktop_context_has_no_embedded_frontend() {
    assert!(desktop_context().assets().iter().next().is_none());
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match geocode_web_single::launch::parse(&args) {
        Ok(geocode_web_single::launch::LaunchMode::Desktop) => {},
        Ok(geocode_web_single::launch::LaunchMode::Server(address)) => {
            run_server_mode(address);
            return;
        },
        Ok(geocode_web_single::launch::LaunchMode::PasskeyMaintenance(origin)) => {
            #[cfg(windows)]
            let _ = utils::ensure_cli_console();
            if let Err(reason) = run_passkey_cli(origin) {
                eprintln!("{reason}");
                exit_cli(1);
            }
            exit_cli(0);
        },
        Ok(geocode_web_single::launch::LaunchMode::LocalTiles(arguments)) => {
            exit_cli(run_local_tiles_cli(&arguments));
        },
        Ok(geocode_web_single::launch::LaunchMode::TileManager(config)) => {
            if let Err(message) = geocode_web_single::tile_manager::desktop::run(config) {
                eprintln!("ローカル地図管理画面を起動できません: {message}");
                exit_cli(1);
            }
            return;
        },
        Ok(geocode_web_single::launch::LaunchMode::TileWorker(request)) => {
            init_cli_tracing();
            exit_cli(geocode_web_single::tile_manager::run_worker(&request));
        },
        Ok(geocode_web_single::launch::LaunchMode::Help) => {
            #[cfg(windows)]
            let _ = utils::ensure_cli_console();
            println!(
                "GeoCode-Web-Single\n引数なし: デスクトップ\n-s [IP:PORT]: サーバー\n--check-passkey-config: パスキー設定の確認\n--expire-passkey-challenges ORIGIN: 指定したOriginで保留中のパスキー認証を失効\nlocal-tiles gui [--config ABSOLUTE_JSON_PATH]: ローカル地図の管理画面（サーバー非起動）\nlocal-tiles --help: ローカル地図の管理CLI"
            );
            exit_cli(0);
        },
        Err(message) => {
            #[cfg(windows)]
            let _ = utils::ensure_cli_console();
            eprintln!("{message}");
            exit_cli(2);
        },
    }

    // ShutdownState を Arc で共有（on_window_event からも参照する）
    let shutdown_inner = Arc::new(Mutex::new(None::<tokio::sync::oneshot::Sender<()>>));
    let shutdown_for_event = Arc::clone(&shutdown_inner);

    tauri::Builder::default()
        .manage(ShutdownState(shutdown_inner))
        .manage(DesktopTileShutdown::default())
        // セットアップ画面用カスタムプロトコル（axum 未起動でも配信可能）
        .register_uri_scheme_protocol("app-setup", |_app, _req| {
            let html = include_str!("../setup/index.html");
            tauri::http::Response::builder()
                .header("Content-Type", "text/html; charset=utf-8")
                .body(html.as_bytes().to_vec())
                .unwrap()
        })
        .setup(move |app| {
            let setup_dir = get_application_user_setup_path();
            let env_json_path = setup_dir.join("geocode-web-single.env.json");

            if !env_json_path.exists() {
                // 初回起動: セットアップウィンドウを表示
                tauri::WebviewWindowBuilder::new(
                    app,
                    "setup",
                    tauri::WebviewUrl::CustomProtocol("app-setup://index".parse().unwrap()),
                )
                .title("初回セットアップ")
                .inner_size(800.0, 800.0)
                .resizable(false)
                .center()
                .build()?;
            } else {
                // 通常起動: 設定を読み込んで axum を起動
                let env = read_env_json(&setup_dir)
                    .map_err(|e| tauri::Error::Anyhow(anyhow::anyhow!(e.to_string())))?;

                passkey::check_config(&env).map_err(|reason| {
                    tauri::Error::Anyhow(anyhow::anyhow!("パスキー設定エラー: {reason}"))
                })?;
                initialize_desktop_settings(&env, SERVER_ADDR, WINDOW_URL)
                    .map_err(std::io::Error::other)?;
                // JSON設定を反映してから、待受開始前にCSPを生成する。
                geocode_web_single::middleware::security::content_security_policy();

                // ログ設定
                init_tracing(&env.rust_log);
                tracing::info!("==================== Server Startup ====================");

                // axum 起動完了通知チャネル
                let (ready_tx, ready_rx) = std::sync::mpsc::channel::<()>();

                // シャットダウンチャネルを生成し State に格納
                let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
                {
                    let state = app.state::<ShutdownState>();
                    let mut guard = state.0.lock().unwrap();
                    *guard = Some(shutdown_tx);
                }

                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let pool = match setup_database_pool_with_settings(&env).await {
                        Ok(pool) => pool,
                        Err(e) => {
                            tracing::error!("Failed to create pool: {}", e);
                            return;
                        },
                    };
                    check_and_insert_initial_data(&pool).await.unwrap();

                    let tera = build_tera_from_embed().unwrap();
                    let tera = Arc::new(TokioMutex::new(tera));

                    // Redisキャッシュ接続を作成（未設定または接続失敗時はキャッシュなしで継続）
                    let tile_cache = setup_tile_cache().await;

                    let _camera_cleanup =
                        geocode_web_single::handler::live_camera::start_cleanup(pool.clone());
                    let server =
                        prepare_http_server(pool, tera, tile_cache, &env, SERVER_ADDR).await;
                    let (listener, app_router, local_tiles) = match server {
                        Ok(server) => server,
                        Err(error) => {
                            tracing::error!(%error, "サーバーを起動できません。");
                            return;
                        },
                    };

                    *app_handle
                        .state::<DesktopTileShutdown>()
                        .runtime
                        .lock()
                        .unwrap() = Some(local_tiles.clone());

                    // Tauriウィンドウ作成前にサーバ準備完了を通知
                    let _ = ready_tx.send(());

                    axum::serve(
                        listener,
                        app_router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                    )
                    .with_graceful_shutdown(async move {
                        shutdown_rx.await.ok();
                        local_tiles.shutdown().await;
                        tracing::info!("==================== Server Shutdown ====================");
                    })
                    .await
                    .unwrap();
                });

                // axumが起動するまで最大30秒待機
                ready_rx
                    .recv_timeout(std::time::Duration::from_secs(30))
                    .expect("axum server failed to start within 30 seconds");

                // メインウィンドウを作成
                tauri::WebviewWindowBuilder::new(
                    app,
                    "main",
                    tauri::WebviewUrl::External(WINDOW_URL.parse().unwrap()),
                )
                .title(&CONFIG.app_title)
                .inner_size(1920.0, 1080.0)
                .maximized(true)
                .zoom_hotkeys_enabled(true)
                .initialization_script(OPEN_EXTERNAL_SCRIPT)
                .build()?;
            }

            Ok(())
        })
        .on_window_event(move |window, event| {
            // メインウィンドウが破棄されたら axum にシャットダウン信号を送信
            if window.label() == "main" {
                if let tauri::WindowEvent::Destroyed = event {
                    if let Ok(mut guard) = shutdown_for_event.lock() {
                        if let Some(tx) = guard.take() {
                            let _ = tx.send(());
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![complete_setup, open_url])
        .build(desktop_context())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                use std::sync::atomic::Ordering;
                let state = app.state::<DesktopTileShutdown>();
                match state.phase.load(Ordering::Acquire) {
                    2 => {},
                    1 => api.prevent_exit(),
                    _ => {
                        let local_tiles = state.runtime.lock().unwrap().clone();
                        if let Some(local_tiles) = local_tiles {
                            api.prevent_exit();
                            state.phase.store(1, Ordering::Release);
                            let app = app.clone();
                            tauri::async_runtime::spawn(async move {
                                local_tiles.shutdown().await;
                                app.state::<DesktopTileShutdown>()
                                    .phase
                                    .store(2, Ordering::Release);
                                app.exit(0);
                            });
                        }
                    },
                }
            }
        });
}

fn exit_cli(code: i32) -> ! {
    use std::io::Write;
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().flush();
    std::process::exit(code)
}

// 設定の事前確認ではDBを開かず、失効時も新規作成やマイグレーションを行わない。
fn run_passkey_cli(origin: Option<String>) -> Result<(), String> {
    let path = dirs::home_dir()
        .ok_or("ホームディレクトリを取得できません")?
        .join(".geocode-web-single/geocode-web-single.env.json");
    let settings = geocode_web_single::init::read_env_json_readonly(&path)
        .map_err(|_| "設定JSONを読み込めませんでした")?;
    let enabled = passkey::check_config(&settings)?;
    let Some(origin) = origin else {
        println!("パスキー設定を確認しました（enabled={enabled}）");
        return Ok(());
    };
    let runtime = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    runtime.block_on(async {
        let pool = geocode_web_single::db::pool::open_maintenance_database(&settings)
            .await
            .map_err(|_| "設定JSONの本体DBと接続URL、通常起動による更新状況を確認してください")?;
        let result = passkey::expire_challenges(&pool, &origin).await;
        pool.close().await;
        println!("失効したパスキーチャレンジは{}件です", result?);
        Ok(())
    })
}

fn run_local_tiles_cli(arguments: &[String]) -> i32 {
    use geocode_web_single::local_tiles::cli::{self, CliError, Command};
    #[cfg(windows)]
    if let Err(message) = utils::ensure_cli_console() {
        eprintln!("{message}");
        return 1;
    }
    let json = arguments.iter().any(|value| value == "--json");
    init_cli_tracing();
    let invocation = match cli::parse(arguments) {
        Ok(value) => value,
        Err(error) => return cli::report_error(&error, json),
    };
    if matches!(&invocation.command, Command::Help) {
        println!("{}", cli::help_text());
        return 0;
    }
    if matches!(&invocation.command, Command::BuildInfo) {
        return cli::print_build_info(invocation.json);
    }
    if matches!(&invocation.command, Command::ElevationInspect { .. }) {
        let runtime = match tokio::runtime::Runtime::new() {
            Ok(runtime) => runtime,
            Err(error) => {
                return cli::report_error(&CliError::new(1, error.to_string()), json);
            },
        };
        return runtime.block_on(cli::print_elevation_inspection(&invocation));
    }
    let settings_path = match invocation.config_path.clone() {
        Some(path) => path,
        None => match dirs::home_dir() {
            Some(home) => home.join(".geocode-web-single/geocode-web-single.env.json"),
            None => {
                return cli::report_error(
                    &CliError {
                        exit_code: 1,
                        message: "ホームディレクトリを取得できません。".into(),
                    },
                    json,
                );
            },
        },
    };
    let settings = match geocode_web_single::init::read_env_json_readonly(&settings_path) {
        Ok(settings) => settings,
        Err(error) => {
            return cli::report_error(
                &CliError {
                    exit_code: 1,
                    message: format!("{error}。既存の設定JSONを--configで指定してください。"),
                },
                json,
            );
        },
    };
    let config =
        match geocode_web_single::local_tiles::config::LocalTileConfig::from_setup(&settings) {
            Ok(value) => value,
            Err(message) => {
                return cli::report_error(
                    &CliError {
                        exit_code: 2,
                        message,
                    },
                    json,
                );
            },
        };
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(value) => value,
        Err(error) => {
            return cli::report_error(
                &CliError {
                    exit_code: 1,
                    message: error.to_string(),
                },
                json,
            );
        },
    };
    runtime.block_on(async move {
        let pool = if invocation.requires_database() {
            match open_existing_cli_database(&settings.database_url, invocation.is_writer()).await {
                Ok(value) => Some(value),
                Err(message) => {
                    return cli::report_error(
                        &CliError {
                            exit_code: 1,
                            message,
                        },
                        json,
                    );
                },
            }
        } else {
            None
        };
        let code = cli::run(invocation, config, pool.clone()).await;
        if let Some(pool) = pool {
            // SQLxの終了と返却が競合して残った接続も回収する。
            loop {
                pool.close().await;
                if pool.size() == 0 {
                    break;
                }
            }
        }
        code
    })
}

async fn open_existing_cli_database(
    database_url: &str,
    writable: bool,
) -> Result<sqlx::SqlitePool, String> {
    use sqlx::{
        ConnectOptions,
        sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    };
    use std::str::FromStr;
    let options =
        SqliteConnectOptions::from_str(database_url).map_err(|error| error.to_string())?;
    let memory = options
        .clone()
        .filename("geocode-cli-mode-probe")
        .to_url_lossy()
        .query_pairs()
        .any(|(key, value)| key == "mode" && value == "memory");
    if memory || !options.get_filename().is_file() {
        return Err(
            "CLIにはセットアップ済みの本体DBファイルが必要です。新規DBやmigrationは作成しません。"
                .into(),
        );
    }
    let builder = SqlitePoolOptions::new().max_connections(4);
    #[cfg(unix)]
    let builder = geocode_web_single::db::usage::protect(builder, options.get_filename())?;
    let pool = builder
        .connect_with(
            options
                .read_only(!writable)
                .create_if_missing(false)
                .busy_timeout(Duration::from_secs(5)),
        )
        .await
        .map_err(|error| error.to_string())?;
    if let Err(error) = geocode_web_single::db::pool::validate_existing_schema(&pool).await {
        loop {
            pool.close().await;
            if pool.size() == 0 {
                break;
            }
        }
        return Err(error.to_string());
    }
    Ok(pool)
}

/// 本体の待受を確保し、タイル設定とローカル経路配信をルーターに反映する。
async fn prepare_http_server(
    pool: sqlx::SqlitePool,
    tera: Arc<TokioMutex<tera::Tera>>,
    tile_cache: Option<redis::aio::ConnectionManager>,
    env: &ApplicationInitSetup,
    bind_addr: &str,
) -> Result<
    (
        TcpListener,
        axum::Router,
        Arc<geocode_web_single::local_tiles::LocalTiles>,
    ),
    String,
> {
    let config = geocode_web_single::local_tiles::config::LocalTileConfig::from_setup(env)?;
    let routing_http = env.local_routing_http.clone().unwrap_or_default();
    let local_routes = routing_http.routes(&config.dataset_path)?;
    let listener = TcpListener::bind(bind_addr)
        .await
        .map_err(|error| format!("待受アドレス {bind_addr} を確保できません: {error}"))?;
    let local_addr = listener
        .local_addr()
        .map_err(|error| format!("待受アドレスを取得できません: {error}"))?;
    let local_tiles = geocode_web_single::local_tiles::LocalTiles::new(config, pool.clone());
    if let Err(error) = local_tiles.initialize().await {
        tracing::warn!(reason=%error.message, "ローカル地図を初期化できません。本体の他機能は継続します。");
    }
    let settings = Arc::new(TileSettings::from_env());
    settings.refresh(&pool).await.map_err(|_| {
        "タイルサーバ設定を読み込めません。DBの更新と暗号鍵を確認してください。".to_owned()
    })?;
    let refresh_settings = settings.clone();
    let refresh_pool = pool.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(5));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        interval.tick().await;
        loop {
            interval.tick().await;
            if refresh_pool.is_closed() {
                break;
            }
            if refresh_settings.refresh(&refresh_pool).await.is_err() {
                tracing::warn!("タイルサーバ設定を更新できません。直近の有効な設定を使います。");
            }
        }
    });
    passkey::start_cleanup(pool.clone());
    let mut app_router = router::build_router_with_local_services(
        pool,
        tera,
        tile_cache,
        settings,
        local_tiles.clone(),
        local_routes,
    );
    if routing_http.enabled {
        app_router = app_router.layer(axum::Extension(LocalRoutingListener(local_addr)));
    }
    tracing::info!("========== Listening on http://{} ==========", local_addr);
    Ok((listener, app_router, local_tiles))
}

async fn setup_tile_cache() -> Option<redis::aio::ConnectionManager> {
    // タイルキャッシュは任意機能。Redis が未設定または利用できない場合も、
    // タイルプロキシは継続し、キャッシュの読み書きだけをスキップする。
    let redis_url = match CONFIG.redis_url.as_deref() {
        Some(redis_url) if CONFIG.tile_cache_ttl_seconds > 0 => redis_url,
        Some(_) => {
            tracing::info!("Redis tile cache is disabled because TILE_CACHE_TTL_SECONDS is 0.");
            return None;
        },
        None => {
            tracing::info!("Redis is not configured; tiles will be served without cache.");
            return None;
        },
    };

    // URL の不正はキャッシュ設定の問題として扱い、アプリケーション起動自体は失敗させない。
    let client = match redis::Client::open(redis_url) {
        Ok(client) => client,
        Err(error) => {
            tracing::warn!(error = %error, "Redis tile cache URL is invalid; tiles will be served without cache.");
            return None;
        },
    };

    // Docker Compose 以外の構成では Redis が存在しない場合もあるため、
    // 接続待ちは短く打ち切り、上流プロキシ経由のタイル配信を継続する。
    let connect_timeout = Duration::from_secs(CONFIG.redis_connect_timeout_seconds);
    match timeout(connect_timeout, client.get_connection_manager()).await {
        Ok(Ok(connection_manager)) => {
            tracing::info!("Redis tile cache is enabled.");
            Some(connection_manager)
        },
        Ok(Err(error)) => {
            tracing::warn!(error = %error, "Redis is unavailable; tiles will be served without cache.");
            None
        },
        Err(_) => {
            tracing::warn!(
                timeout_seconds = CONFIG.redis_connect_timeout_seconds,
                "Redis connection timed out; tiles will be served without cache."
            );
            None
        },
    }
}

#[cfg(test)]
mod ai_key_settings_tests;

#[cfg(test)]
mod osrm_key_settings_tests;

#[cfg(test)]
mod google_maps_key_settings_tests;
