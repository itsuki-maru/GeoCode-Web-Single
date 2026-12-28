use crate::config::CONFIG;
use crate::error::AppError;
use crate::model::ReturningId;
use crate::utils::validate_username;
use chrono::{TimeDelta, Utc};
use sqlx::query_as;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions};
use sqlx::{Error, Row};
use std::path::Path;
use std::str::FromStr;
use std::time::Duration;
use tempfile::NamedTempFile;
use tracing::info;
use uuid::Uuid;

struct Migration {
    version: i64,
    name: &'static str,
    statements: &'static [&'static str],
}

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "create_initial_schema",
        statements: &[
            r#"
            CREATE TABLE IF NOT EXISTS user_model (
                id TEXT PRIMARY KEY NOT NULL,
                username CHARACTER VARYING(256) NOT NULL UNIQUE,
                password CHARACTER VARYING(256) NOT NULL,
                create_at TEXT NOT NULL,
                is_superuser BOOLEAN NOT NULL,
                failed_count INTEGER NOT NULL,
                next_challenge_time TEXT NOT NULL,
                is_locked BOOLEAN NOT NULL,
                is_private BOOLEAN NOT NULL,
                is_basic_authed BOOLEAN DEFAULT FALSE NOT NULL,
                is_basic_authed_at TEXT NOT NULL,
                totp_secret CHARACTER VARYING(256) NOT NULL,
                totp_temp_secret CHARACTER VARYING(256) NOT NULL
            );
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS image_model (
                id TEXT PRIMARY KEY NOT NULL,
                user_id TEXT NOT NULL,
                filename TEXT NOT NULL,
                uuid_filename TEXT NOT NULL,
                create_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES user_model(id) ON DELETE CASCADE
            );
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS layer_model (
                id TEXT PRIMARY KEY NOT NULL,
                user_id TEXT NOT NULL,
                layer_name TEXT NOT NULL,
                is_master BOOLEAN DEFAULT FALSE NOT NULL,
                create_at TEXT NOT NULL,
                update_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES user_model(id) ON DELETE CASCADE
            );
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS marker_info_model (
                id TEXT PRIMARY KEY NOT NULL,
                user_id TEXT NOT NULL,
                layer_id TEXT NOT NULL,
                marker_name TEXT NOT NULL,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                detail CHARACTER VARYING NOT NULL,
                create_at TEXT NOT NULL,
                update_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES user_model (id) ON DELETE CASCADE,
                FOREIGN KEY (layer_id) REFERENCES layer_model (id)
                    ON DELETE CASCADE ON UPDATE CASCADE
            );
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS tileserver_model (
                id INTEGER PRIMARY KEY NOT NULL,
                layer_name CHARACTER VARYING(255) NOT NULL,
                label CHARACTER VARYING(255) NOT NULL,
                url CHARACTER VARYING(255) NOT NULL,
                attribution CHARACTER VARYING(255) NOT NULL,
                include_foreign_tiles BOOLEAN DEFAULT FALSE NOT NULL,
                min_zoom INTEGER,
                max_zoom INTEGER,
                create_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS temporary_urls (
                id TEXT PRIMARY KEY NOT NULL,
                user_id TEXT NOT NULL,
                url TEXT NOT NULL,
                expiration TEXT NOT NULL,
                layers TEXT NOT NULL,
                markers TEXT NOT NULL,
                shapes TEXT NOT NULL DEFAULT '{}',
                create_at TEXT NOT NULL,
                password_hash CHARACTER VARYING(256)
            );
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS application_settings (
                id TEXT PRIMARY KEY NOT NULL,
                setting_key VARCHAR(255) NOT NULL UNIQUE,
                setting_value VARCHAR(255) NOT NULL,
                description TEXT,
                create_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS shape_model (
                id TEXT PRIMARY KEY NOT NULL,
                user_id TEXT NOT NULL,
                name TEXT,
                shape_type CHARACTER VARYING (32) NOT NULL,
                geojson TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                layer_id TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES user_model (id) ON DELETE CASCADE,
                FOREIGN KEY (layer_id) REFERENCES layer_model (id)
                    ON DELETE CASCADE ON UPDATE CASCADE
            );
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_shape_model_user_layer
            ON shape_model(user_id, layer_id);
            "#,
        ],
    },
    Migration {
        version: 2,
        name: "add_btree_indexes",
        statements: &[
            r#"
            CREATE INDEX IF NOT EXISTS idx_marker_info_user_layer
            ON marker_info_model(user_id, layer_id);
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_marker_info_layer_id
            ON marker_info_model(layer_id);
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_layer_model_user_master
            ON layer_model(user_id, is_master);
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_image_model_user_id_desc
            ON image_model(user_id, id DESC);
            "#,
            r#"
            CREATE UNIQUE INDEX IF NOT EXISTS idx_image_model_uuid_filename
            ON image_model(uuid_filename);
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_temporary_urls_user_create_desc
            ON temporary_urls(user_id, create_at DESC);
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_shape_model_layer_id
            ON shape_model(layer_id);
            "#,
        ],
    },
    Migration {
        version: 3,
        name: "create_external_site_urls",
        statements: &[r#"
            CREATE TABLE IF NOT EXISTS external_site_urls (
                user_id TEXT PRIMARY KEY NOT NULL,
                url TEXT NOT NULL,
                create_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES user_model(id) ON DELETE CASCADE
            );
            "#],
    },
    Migration {
        version: 4,
        name: "add_marker_icon_id_to_layer_model",
        statements: &[
            r#"
            CREATE TABLE IF NOT EXISTS marker_icon_model (
                id TEXT PRIMARY KEY NOT NULL,
                user_id TEXT NOT NULL,
                filename CHARACTER VARYING(100) NOT NULL,
                uuid_filename CHARACTER VARYING(100) NOT NULL UNIQUE,
                create_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES user_model(id) ON DELETE CASCADE
            );
            "#,
            r#"
            ALTER TABLE layer_model
            ADD COLUMN marker_icon_id TEXT NULL
            REFERENCES marker_icon_model(id) ON DELETE SET NULL;
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_marker_icon_model_user_id_desc
            ON marker_icon_model(user_id, create_at DESC);
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_layer_model_marker_icon_id
            ON layer_model (marker_icon_id);
            "#,
        ],
    },
    Migration {
        version: 5,
        name: "add_auth_session_security",
        statements: &[
            r#"
            ALTER TABLE user_model
            ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 0;
            "#,
            r#"
            ALTER TABLE user_model
            ADD COLUMN totp_challenge_id TEXT;
            "#,
            r#"
            ALTER TABLE user_model
            ADD COLUMN totp_challenge_expires_at TEXT;
            "#,
            r#"
            ALTER TABLE user_model
            ADD COLUMN totp_challenge_attempts INTEGER NOT NULL DEFAULT 0;
            "#,
            r#"
            CREATE UNIQUE INDEX IF NOT EXISTS user_model_totp_challenge_id_idx
            ON user_model(totp_challenge_id)
            WHERE totp_challenge_id IS NOT NULL;
            "#,
        ],
    },
    Migration {
        version: 6,
        name: "create_marker_form_models",
        statements: &[
            r#"
            CREATE TABLE IF NOT EXISTS marker_form_config_model (
                marker_id TEXT PRIMARY KEY NOT NULL,
                public_id TEXT NOT NULL UNIQUE,
                enabled BOOLEAN DEFAULT FALSE NOT NULL,
                form_title CHARACTER VARYING(100) NOT NULL,
                form_description CHARACTER VARYING(1000) NOT NULL,
                form_schema TEXT NOT NULL,
                password_hash CHARACTER VARYING(256),
                create_at TEXT NOT NULL,
                update_at TEXT NOT NULL,
                FOREIGN KEY (marker_id) REFERENCES marker_info_model(id) ON DELETE CASCADE
            );
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS marker_form_submission_model (
                id TEXT PRIMARY KEY NOT NULL,
                marker_id TEXT NOT NULL,
                submitted_values TEXT NOT NULL,
                rendered_markdown TEXT NOT NULL,
                create_at TEXT NOT NULL,
                FOREIGN KEY (marker_id) REFERENCES marker_info_model(id) ON DELETE CASCADE
            );
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_marker_form_submission_marker_create
            ON marker_form_submission_model(marker_id, create_at DESC);
            "#,
        ],
    },
    Migration {
        version: 7,
        name: "harden_marker_forms",
        statements: &[
            r#"
            CREATE TABLE IF NOT EXISTS marker_form_rate_limit_model (
                marker_id TEXT PRIMARY KEY NOT NULL,
                window_started_at INTEGER NOT NULL,
                attempt_count INTEGER NOT NULL CHECK (attempt_count >= 0),
                FOREIGN KEY (marker_id) REFERENCES marker_form_config_model (marker_id)
                    ON DELETE CASCADE
            );
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS marker_form_image_model (
                image_id TEXT PRIMARY KEY NOT NULL,
                owner_id TEXT NOT NULL,
                stored_bytes INTEGER NOT NULL CHECK (stored_bytes >= 0),
                create_at TEXT NOT NULL,
                FOREIGN KEY (image_id) REFERENCES image_model(id) ON DELETE CASCADE,
                FOREIGN KEY (owner_id) REFERENCES user_model(id) ON DELETE CASCADE
            );
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_marker_form_image_owner
            ON marker_form_image_model(owner_id);
            "#,
        ],
    },
    Migration {
        version: 8,
        name: "create_shape_form_models",
        statements: &[
            r#"
            CREATE TABLE IF NOT EXISTS shape_form_config_model (
                shape_id TEXT PRIMARY KEY NOT NULL,
                public_id TEXT NOT NULL UNIQUE,
                enabled BOOLEAN DEFAULT FALSE NOT NULL,
                form_title CHARACTER VARYING(100) NOT NULL,
                form_description CHARACTER VARYING(1000) NOT NULL,
                form_schema TEXT NOT NULL,
                password_hash CHARACTER VARYING(256),
                create_at TEXT NOT NULL,
                update_at TEXT NOT NULL,
                FOREIGN KEY (shape_id) REFERENCES shape_model(id) ON DELETE CASCADE
            );
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS shape_form_submission_model (
                id TEXT PRIMARY KEY NOT NULL,
                shape_id TEXT NOT NULL,
                submitted_values TEXT NOT NULL,
                rendered_markdown TEXT NOT NULL,
                create_at TEXT NOT NULL,
                FOREIGN KEY (shape_id) REFERENCES shape_model(id) ON DELETE CASCADE
            );
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_shape_form_submission_shape_create
            ON shape_form_submission_model(shape_id, create_at DESC);
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS shape_form_rate_limit_model (
                shape_id TEXT PRIMARY KEY NOT NULL,
                window_started_at INTEGER NOT NULL,
                attempt_count INTEGER NOT NULL CHECK (attempt_count >= 0),
                FOREIGN KEY (shape_id) REFERENCES shape_form_config_model (shape_id)
                    ON DELETE CASCADE
            );
            "#,
        ],
    },
    Migration {
        version: 9,
        name: "create_live_location_models",
        statements: &[
            r#"
            ALTER TABLE user_model
            ADD COLUMN can_share_live_location BOOLEAN NOT NULL DEFAULT FALSE;
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS live_location_session (
                user_id TEXT PRIMARY KEY NOT NULL,
                session_id TEXT NOT NULL UNIQUE,
                latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
                longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
                accuracy_m REAL CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
                heading_deg REAL CHECK (heading_deg IS NULL OR heading_deg BETWEEN 0 AND 360),
                speed_mps REAL CHECK (speed_mps IS NULL OR speed_mps >= 0),
                sequence_no INTEGER NOT NULL DEFAULT 0 CHECK (sequence_no >= 0),
                observed_at TEXT NOT NULL,
                received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES user_model(id) ON DELETE CASCADE
            );
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_live_location_received_at
            ON live_location_session(received_at);
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS live_map (
                id TEXT PRIMARY KEY NOT NULL,
                public_id TEXT NOT NULL,
                name CHARACTER VARYING(100) NOT NULL,
                created_by TEXT NOT NULL,
                password_hash CHARACTER VARYING(256),
                access_version INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                expires_at TEXT NOT NULL,
                revoked_at TEXT,
                FOREIGN KEY (created_by) REFERENCES user_model(id) ON DELETE CASCADE
            );
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_live_map_active
            ON live_map(expires_at) WHERE revoked_at IS NULL;
            "#,
            r#"
            CREATE UNIQUE INDEX IF NOT EXISTS idx_live_map_public_id
            ON live_map(public_id);
            "#,
            r#"
            CREATE UNIQUE INDEX IF NOT EXISTS idx_live_map_single_unrevoked
            ON live_map ((1))
            WHERE revoked_at IS NULL;
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS live_map_member (
                id TEXT PRIMARY KEY NOT NULL,
                map_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                display_name CHARACTER VARYING(100) NOT NULL,
                marker_color CHARACTER VARYING(7) NOT NULL DEFAULT '#1a73e8',
                sort_order INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (map_id) REFERENCES live_map(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES user_model(id) ON DELETE CASCADE,
                UNIQUE(map_id, user_id)
            );
            "#,
            r#"
            CREATE INDEX IF NOT EXISTS idx_live_map_member_map
            ON live_map_member(map_id);
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS live_map_password_rate_limit (
                map_id TEXT NOT NULL,
                client_key CHARACTER VARYING(64) NOT NULL,
                window_started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
                PRIMARY KEY (map_id, client_key),
                FOREIGN KEY (map_id) REFERENCES live_map(id) ON DELETE CASCADE
            );
            "#,
        ],
    },
    Migration {
        version: 10,
        name: "create_live_location_history",
        statements: &[include_str!(
            "../../migrations/20260909120000_create_live_location_history.sql"
        )],
    },
    Migration {
        version: 11,
        name: "create_tile_overlays",
        statements: &[include_str!(
            "../../migrations/20260911120000_create_tile_overlays.sql"
        )],
    },
    Migration {
        version: 12,
        name: "add_include_tile_overlays_to_temporary_urls",
        statements: &[
            r#"
            ALTER TABLE temporary_urls
            ADD COLUMN include_tile_overlays BOOLEAN NOT NULL DEFAULT 0;
            "#,
            r#"
            UPDATE temporary_urls
            SET
                include_tile_overlays = 1;
            "#,
        ],
    },
    Migration {
        version: 13,
        name: "add_use_tile_overlays_to_live_map",
        statements: &[include_str!(
            "../../migrations/20260912120000_add_use_tile_overlays_to_live_map.sql"
        )],
    },
    Migration {
        version: 14,
        name: "add_live_map_layers",
        statements: &[include_str!(
            "../../migrations/20260913000000_add_live_map_layers.sql"
        )],
    },
    Migration {
        version: 15,
        name: "camera_sharing",
        statements: &[include_str!(
            "../../migrations/20260929000000_camera_sharing.sql"
        )],
    },
    Migration {
        version: 16,
        name: "common_forms",
        statements: &[include_str!(
            "../../migrations/20261020120000_common_forms.sql"
        )],
    },
    Migration {
        version: 17,
        name: "form_answer_search",
        statements: &[include_str!(
            "../../migrations/20261020150000_form_answer_search.sql"
        )],
    },
    Migration {
        version: 18,
        name: "layer_common_forms",
        statements: &[include_str!(
            "../../migrations/20261021120000_layer_common_forms.sql"
        )],
    },
    Migration {
        version: 19,
        name: "layer_input_policy",
        statements: &[include_str!(
            "../../migrations/20261022000000_layer_input_policy.sql"
        )],
    },
    Migration {
        version: 20,
        name: "answer_editing",
        statements: &[include_str!(
            "../../migrations/20261023000000_answer_editing.sql"
        )],
    },
    Migration {
        version: 21,
        name: "json_import_receipts",
        statements: &[include_str!(
            "../../migrations/20261023120000_json_import_receipts.sql"
        )],
    },
    Migration {
        version: 22,
        name: "answer_map_saved_conditions",
        statements: &[include_str!(
            "../../migrations/20261025120000_answer_map_saved_conditions.sql"
        )],
    },
    Migration {
        version: 23,
        name: "add_map_snapshot_to_temporary_urls",
        statements: &[include_str!(
            "../../migrations/20261105120000_add_map_snapshot_to_temporary_urls.sql"
        )],
    },
    Migration {
        version: 24,
        name: "add_background_tile_kind",
        statements: &[
            r#"ALTER TABLE tileserver_model
    ADD COLUMN kind TEXT NOT NULL DEFAULT 'raster'
    CHECK (kind IN ('raster', 'vector') AND (id <> 1 OR kind = 'raster'));"#,
            r#"ALTER TABLE tileserver_model
    ADD COLUMN style_url TEXT
    CHECK (
        (kind = 'raster' AND style_url IS NULL)
        OR (kind = 'vector' AND style_url IS NOT NULL
            AND length(trim(style_url)) > 0 AND length(CAST(style_url AS BLOB)) <= 4096)
    );"#,
        ],
    },
    Migration {
        version: 25,
        name: "add_tile_server_settings",
        statements: &[include_str!(
            "../../migrations/20261111100000_add_tile_server_settings.sql"
        )],
    },
    Migration {
        version: 26,
        name: "add_ai_settings",
        statements: &[include_str!(
            "../../migrations/20261116120000_add_ai_settings.sql"
        )],
    },
    Migration {
        version: 27,
        name: "ai_operations",
        statements: &[include_str!(
            "../../migrations/20261117120000_ai_operations.sql"
        )],
    },
    Migration {
        version: 28,
        name: "add_google_maps",
        statements: &[include_str!(
            "../../migrations/20261118090000_add_google_maps.sql"
        )],
    },
    Migration {
        version: 29,
        name: "add_background_map_availability",
        statements: &[include_str!(
            "../../migrations/20261118100000_add_background_map_availability.sql"
        )],
    },
    Migration {
        version: 30,
        name: "add_google_routes_settings",
        statements: &[include_str!(
            "../../migrations/20261122120000_add_google_routes_settings.sql"
        )],
    },
    Migration {
        version: 31,
        name: "add_osrm_settings",
        statements: &[include_str!(
            "../../migrations/20261123090000_add_osrm_settings.sql"
        )],
    },
    Migration {
        version: 32,
        name: "add_osrm_base_urls",
        statements: &[include_str!(
            "../../migrations/20261124090000_add_osrm_base_urls.sql"
        )],
    },
    Migration {
        version: 33,
        name: "add_temporary_url_label",
        statements: &[include_str!(
            "../../migrations/20261210090000_add_temporary_url_label.sql"
        )],
    },
    Migration {
        version: 34,
        name: "add_live_map_member_groups",
        statements: &[include_str!(
            "../../migrations/20261211090000_add_live_map_member_groups.sql"
        )],
    },
    Migration {
        version: 35,
        name: "add_passkey_auth",
        statements: &[include_str!(
            "../../migrations/20261214090000_add_passkey_auth.sql"
        )],
    },
];

/// 初回設定で用意した一時DBに限り、各環境の初期データを入れて公開できる状態にする。
/// 既存DBの更新・設定ファイルの保存・公開先の選択は呼び出し側で行う。
pub(crate) async fn prepare_new_database(
    staging: &NamedTempFile,
    seed: impl AsyncFnOnce(&SqlitePool) -> Result<(), Error>,
) -> Result<(), Error> {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(staging.path())
                .create_if_missing(false)
                .foreign_keys(true)
                .journal_mode(SqliteJournalMode::Delete)
                .busy_timeout(Duration::from_secs(5)),
        )
        .await?;
    let prepared = async {
        run_migrations(&pool).await?;
        seed(&pool).await?;
        validate_existing_schema(&pool).await
    }
    .await;
    close_pool(&pool).await;
    prepared?;
    staging.as_file().sync_all()?;
    Ok(())
}

pub(crate) async fn close_pool(pool: &SqlitePool) {
    loop {
        pool.close().await;
        if pool.size() == 0 {
            break;
        }
    }
}

/// 設定済みの本体DBを開き、既知の旧版のみ通常のマイグレーションで更新する。
pub async fn setup_database_pool() -> Result<SqlitePool, Error> {
    open_application_database(Path::new(&CONFIG.database_path), &CONFIG.database_url, true).await
}

pub async fn setup_database_pool_with_settings(
    settings: &crate::model::ApplicationInitSetup,
) -> Result<SqlitePool, Error> {
    open_application_database(&settings.sqlite_database_path, &settings.database_url, true).await
}

/// 保守コマンドでは通常起動と同じファイルを照合し、更新済みのDBだけを開く。
pub async fn open_maintenance_database(
    settings: &crate::model::ApplicationInitSetup,
) -> Result<SqlitePool, Error> {
    open_application_database(
        &settings.sqlite_database_path,
        &settings.database_url,
        false,
    )
    .await
}

async fn open_application_database(
    path: &Path,
    url: &str,
    allow_upgrade: bool,
) -> Result<SqlitePool, Error> {
    if !path.is_file() {
        return Err(Error::Protocol(format!(
            "本体DBが見つかりません。ドライブを接続するか「データの保存先」で選び直してください。 {}",
            path.display()
        )));
    }
    let options = sqlx::sqlite::SqliteConnectOptions::from_str(url)?.create_if_missing(false);
    if !options.get_filename().is_absolute()
        || options.get_filename().canonicalize()? != path.canonicalize()?
    {
        return Err(Error::Protocol("設定JSONの本体DBと接続URLが別のファイルを指しています。「データの保存先」で選び直してください。".into()));
    }
    let pool = SqlitePool::connect_with(options).await?;
    if let Err(error) = validate_schema_versions(&pool, allow_upgrade).await {
        pool.close().await;
        return Err(Error::Protocol(format!(
            "このバージョンのGeoCode-Webで利用できる本体DBを指定してください。 {}　{error}",
            path.display()
        )));
    }
    if allow_upgrade {
        run_migrations(&pool).await?;
        info!("The SQLite database migration...Ok");
    }
    Ok(pool)
}

// ユーザーとマスターレイヤを作成する共通関数
pub async fn create_user_with_master_layer(
    pool: &SqlitePool,
    username: &str,
    hashed_password: &str,
    is_superuser: bool,
) -> Result<ReturningId, AppError> {
    validate_username(username)?;

    let now = Utc::now().naive_utc();
    let yesterday = match TimeDelta::try_days(1) {
        Some(one_day_delta) => now - one_day_delta,
        None => {
            tracing::error!("TimeDelta creation error.");
            return Err(AppError::InternalServerError);
        },
    };

    let mut tx = pool.begin().await.map_err(|e| {
        tracing::error!(error = %e, "failed to begin transaction");
        AppError::InternalServerError
    })?;

    let new_user_id = Uuid::now_v7().to_string();
    let brank_text = "".to_string();
    let returning_user_id = query_as!(
        ReturningId,
        r#"
        INSERT INTO user_model (
            id,
            username,
            password,
            create_at,
            is_superuser,
            failed_count,
            next_challenge_time,
            is_locked,
            is_private,
            is_basic_authed,
            is_basic_authed_at,
            totp_secret,
            totp_temp_secret
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING id
        "#,
        new_user_id,
        username,
        hashed_password,
        now,
        is_superuser,
        0,
        yesterday,
        false,
        true,
        false,
        yesterday,
        brank_text,
        brank_text,
    )
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "failed to user create");
        AppError::Sqlx(e)
    })?;

    let new_layer_id = Uuid::now_v7().to_string();
    let now = Utc::now().naive_utc();
    let master_layer_name = "master".to_string();

    let _returning_layer_id = query_as!(
        ReturningId,
        r#"
        INSERT INTO layer_model (
            id,
            user_id,
            layer_name,
            is_master,
            create_at,
            update_at
        ) VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        "#,
        new_layer_id,
        new_user_id,
        master_layer_name,
        true,
        now,
        now,
    )
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "failed to layer create");
        AppError::Sqlx(e)
    })?;

    tx.commit().await.map_err(|e| {
        tracing::error!(error = %e, "failed to commit transaction");
        AppError::Sqlx(e)
    })?;

    Ok(returning_user_id)
}

/// CLIでは初期化・migrationをせず、既存本体DBがこの版のschemaかを検査する。
pub async fn validate_existing_schema(pool: &SqlitePool) -> Result<(), Error> {
    validate_schema_versions(pool, false).await.map(|_| ())
}

/// 既知のマイグレーション履歴だけを受け付け、未適用の変更の有無を返す。
pub(crate) async fn validate_schema_versions(
    pool: &SqlitePool,
    allow_upgrade: bool,
) -> Result<bool, Error> {
    let rows: Vec<(i64, String)> = sqlx::query_as(
        r#"
            SELECT
                version,
                name
            FROM schema_migrations
            ORDER BY version
            "#,
    )
    .fetch_all(pool)
    .await?;
    if !known_schema_versions(&rows, allow_upgrade) {
        return Err(Error::Protocol(
            "本体DBのschemaがこのアプリの適用済み構成と一致しません。通常起動で更新を確認してください。".into(),
        ));
    }
    Ok(rows.len() < MIGRATIONS.len())
}

fn known_schema_versions(rows: &[(i64, String)], allow_upgrade: bool) -> bool {
    !rows.is_empty()
        && rows.len() <= MIGRATIONS.len()
        && (allow_upgrade || rows.len() == MIGRATIONS.len())
        && MIGRATIONS
            .iter()
            .zip(rows)
            .all(|(expected, actual)| expected.version == actual.0 && expected.name == actual.1)
}

/// 差し替えと移設の読み取り接続でも、通常CLIと同じマイグレーション履歴を検査する。
pub(crate) fn validate_existing_schema_sync(
    connection: &rusqlite::Connection,
) -> Result<(), String> {
    if existing_schema_needs_upgrade(connection)? {
        return Err("本体DBが旧版です。本体アプリを一度起動してDBを更新してください。".into());
    }
    Ok(())
}

/// 本体アプリで更新できる既知の旧版DBを、読み取りだけで識別する。
pub(crate) fn existing_schema_needs_upgrade(
    connection: &rusqlite::Connection,
) -> Result<bool, String> {
    let mut query = connection
        .prepare("SELECT version, name FROM schema_migrations ORDER BY version")
        .map_err(|error| error.to_string())?;
    let rows = query
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    if !known_schema_versions(&rows, true) {
        return Err(
            "本体DBのスキーマがこのバージョンと一致しません。通常起動で更新を確認してください。"
                .into(),
        );
    }
    Ok(rows.len() != MIGRATIONS.len())
}

// データベースのマイグレーション
pub async fn run_migrations(pool: &SqlitePool) -> Result<(), Error> {
    // 同時起動でも既適用版の読取前に書込権を確保し、ロック昇格時のBUSYを避ける。
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        );
        "#,
    )
    .execute(&mut *tx)
    .await?;

    let applied_rows = sqlx::query(
        r#"
        SELECT
            version
        FROM schema_migrations
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;
    let applied_versions = applied_rows
        .iter()
        .map(|row| row.get::<i64, _>("version"))
        .collect::<std::collections::HashSet<_>>();

    for migration in MIGRATIONS {
        if applied_versions.contains(&migration.version) {
            continue;
        }

        for &statement in migration.statements {
            // SQLx用マイグレーションを先に適用したDBと、既存DBの再実行を両立する。
            let completion_marker = match migration.version {
                28 => Some("google_maps_settings"),
                29 => Some("remember_background_map_id"),
                30 => Some("google_routes_settings"),
                31 => Some("osrm_settings"),
                34 => Some("unassign_deleted_live_map_group"),
                35 => Some("auth_attempt_expiry"),
                _ => None,
            };
            if let Some(name) = completion_marker {
                let exists: bool = sqlx::query_scalar(
                    r#"
                    SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE name = $1)
                    "#,
                )
                .bind(name)
                .fetch_one(&mut *tx)
                .await?;
                if exists {
                    continue;
                }
            }
            if migration.version == 32 {
                let exists: bool = sqlx::query_scalar(
                    r#"
                    SELECT EXISTS (
                        SELECT 1 FROM pragma_table_info('osrm_settings') WHERE name = 'walk_base_url'
                    )
                    "#,
                )
                .fetch_one(&mut *tx)
                .await?;
                if exists {
                    continue;
                }
            }
            if matches!(migration.version, 23 | 33) {
                let column = if migration.version == 23 {
                    "map_snapshot"
                } else {
                    "label"
                };
                let exists: i64 = sqlx::query_scalar(
                    r#"
                    SELECT
                        COUNT(*)
                    FROM pragma_table_info('temporary_urls')
                    WHERE name = $1
                    "#,
                )
                .bind(column)
                .fetch_one(&mut *tx)
                .await?;
                if exists > 0 {
                    continue;
                }
            }
            if migration.version == 24 {
                let column = if statement.contains("ADD COLUMN kind ") {
                    "kind"
                } else {
                    "style_url"
                };
                let exists: i64 = sqlx::query_scalar(
                    r#"
                    SELECT
                        COUNT(*)
                    FROM pragma_table_info('tileserver_model')
                    WHERE name = $1
                    "#,
                )
                .bind(column)
                .fetch_one(&mut *tx)
                .await?;
                if exists > 0 {
                    continue;
                }
            }
            sqlx::query(statement).execute(&mut *tx).await?;
        }

        sqlx::query(
            r#"
            INSERT INTO schema_migrations (
                version,
                name,
                applied_at
            ) VALUES ($1, $2, $3)
            "#,
        )
        .bind(migration.version)
        .bind(migration.name)
        .bind(Utc::now().naive_utc())
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    Ok(())
}
