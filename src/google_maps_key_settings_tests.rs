use super::initialize_settings;
use base64::{Engine, engine::general_purpose::STANDARD};
use geocode_web_single::config::runtime::value as setting;
use geocode_web_single::init::read_env_json_readonly;
use serde_json::json;
use std::{env, fs, process::Command};

#[test]
fn startup_applies_google_maps_key_precedence() {
    const CHILD: &str = "GEOCODE_GOOGLE_MAPS_KEY_TEST_CASE";
    const GOOGLE: &str = "GOOGLE_MAPS_ENCRYPTION_KEY";
    let external_key = STANDARD.encode([1u8; 32]);
    let Ok(case) = env::var(CHILD) else {
        for case in ["environment", "json", "shared"] {
            let mut command = Command::new(env::current_exe().unwrap());
            command
                .args([
                    "--exact",
                    "google_maps_key_settings_tests::startup_applies_google_maps_key_precedence",
                    "--test-threads=1",
                    "--nocapture",
                ])
                .env(CHILD, case)
                .env_remove(GOOGLE);
            if case == "environment" {
                command.env(GOOGLE, &external_key);
            }
            assert!(command.status().unwrap().success(), "{case}");
        }
        return;
    };

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("geocode-web-single.env.json");
    let json_key = STANDARD.encode([2u8; 32]);
    let shared_key = STANDARD.encode([3u8; 32]);
    let mut config = json!({
        "app_title": "Google Maps test", "access_token_exp_minutes": "30",
        "refresh_token_exp_minutes": "1440", "secret_key": "test-only-secret",
        "admin_username": "admin", "admin_passwotd": "test-only-password",
        "failed_account_lock": "5", "next_challenge_minutes": "5",
        "challenge_limit_time_failed_count": "3", "tile_settings_encryption_key": shared_key
    });
    if case != "shared" {
        config["google_maps_encryption_key"] = json!(json_key);
    }
    fs::write(&path, config.to_string()).unwrap();
    let settings = read_env_json_readonly(&path).unwrap();
    // 起動時に読み込んだ値と、元の環境変数を区別して確認する。
    initialize_settings(&settings, "127.0.0.1:3000").unwrap();
    assert_eq!(env::var(GOOGLE).is_ok(), case == "environment");
    let expected = match case.as_str() {
        "environment" => Some(external_key),
        "json" => Some(json_key),
        "shared" => None,
        _ => panic!("unknown test case"),
    };
    assert_eq!(setting(GOOGLE).ok(), expected);
    assert_eq!(setting("TILE_SETTINGS_ENCRYPTION_KEY").unwrap(), shared_key);
}
