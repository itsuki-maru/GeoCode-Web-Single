//! 本体DBの確定が初期設定の完了を示す。ポートの記録は起動の必須条件にしない。
use crate::{
    db::{pool, seed},
    init::{SetupForm, validate_setup_form},
    utils::is_link,
};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};
use std::{
    fs,
    io::{ErrorKind, Write},
    net::Ipv4Addr,
    path::Path,
};
use tokio::net::TcpListener;

const DATABASE: &str = "geocode-web.sqlite";
const PORT: &str = "last-port";

pub(super) async fn listen(root: &Path) -> Result<TcpListener, String> {
    let hint = root.join(PORT);
    if let Ok(Some(meta)) = metadata(&hint)
        && meta.is_file()
        && meta.len() <= 5
        && let Ok(raw) = fs::read_to_string(hint)
        && let Ok(port) = raw.parse::<u16>()
        && port >= 1024
        && let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await
    {
        return Ok(listener);
    }
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(message)
}

pub(super) fn remember_port(root: &Path, port: u16) -> anyhow::Result<()> {
    let path = root.join(PORT);
    anyhow::ensure!(
        metadata(&path)
            .map_err(anyhow::Error::msg)?
            .is_none_or(|meta| meta.is_file())
    );
    let mut tmp = tempfile::NamedTempFile::new_in(root)?;
    write!(tmp, "{port}")?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn metadata(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if is_link(&meta) => Err("端末内の保存先にはリンクを使用できません。".into()),
        Ok(meta) => Ok(Some(meta)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(message(error)),
    }
}

pub(super) fn is_configured(root: &Path) -> Result<bool, String> {
    if !root.is_absolute() || metadata(root)?.is_some_and(|meta| !meta.is_dir()) {
        return Err("端末内の保存先にはフォルダーの絶対パスを指定してください。".into());
    }
    let database = metadata(&root.join(DATABASE))?;
    if database.as_ref().is_some_and(|meta| !meta.is_file()) {
        return Err("本体DBが通常ファイルではありません。".into());
    }
    if database.is_none()
        && (metadata(&root.join(PORT))?.is_some()
            || metadata(&root.join("backups"))?.is_some()
            || (metadata(&root.join("images"))?.is_some()
                && fs::read_dir(root.join("images"))
                    .map_err(message)?
                    .next()
                    .is_some()))
    {
        return Err("既存のデータがありますが本体DBがありません。初期化を中止しました。".into());
    }
    // 本体を失った古いWALなどを新規DBと混在させない。
    for suffix in ["-wal", "-shm", "-journal"] {
        if let Some(meta) = metadata(&root.join(format!("{DATABASE}{suffix}")))?
            && (database.is_none() || !meta.is_file())
        {
            return Err("本体DBと付随ファイルの状態を確認してください。".into());
        }
    }
    Ok(database.is_some())
}

pub(super) async fn initialize(root: &Path, form: SetupForm) -> Result<String, String> {
    if is_configured(root)? {
        return Err("既存の本体DBを初期設定で上書きできません。".into());
    }
    validate_setup_form(&form)?;
    fs::create_dir_all(root).map_err(message)?;
    let staging = tempfile::NamedTempFile::new_in(root).map_err(message)?;
    let code = uuid::Uuid::new_v4();
    // 復旧情報も同じ一時DBで作成し、管理者だけが保存された状態を残さない。
    pool::prepare_new_database(&staging, async |pool| {
        seed::insert_offline_initial_data(pool, &form).await?;
        super::recovery::enroll(pool, &code).await
    })
    .await
    .map_err(message)?;
    fs::create_dir_all(root.join("images")).map_err(message)?;
    staging
        .persist_noclobber(root.join(DATABASE))
        .map_err(|error| message(error.error))?
        .sync_all()
        .map_err(message)?;
    Ok(code.to_string())
}

pub(super) async fn open(root: &Path, setup: Option<SetupForm>) -> Result<SqlitePool, String> {
    let database = root.join(DATABASE);
    let images = root.join("images");
    if metadata(&images)?.is_some_and(|meta| !meta.is_dir()) {
        return Err("添付の保存先がフォルダーではありません。".into());
    }
    if let Some(form) = setup {
        initialize(root, form).await?;
    } else if !is_configured(root)? {
        return Err("端末内の初回設定が必要です。".into());
    }

    // 初期化済みのDBには再度seedしない。別製品・未知のバージョンを更新しない。
    let pool = SqlitePool::connect_with(
        SqliteConnectOptions::new()
            .filename(database)
            .create_if_missing(false)
            .foreign_keys(true),
    )
    .await
    .map_err(message)?;
    let checked = async {
        let needs_upgrade = pool::validate_schema_versions(&pool, true)
            .await
            .map_err(message)?;
        let status: String = sqlx::query_scalar("PRAGMA quick_check(1)")
            .fetch_one(&pool)
            .await
            .map_err(message)?;
        let initialized: bool = sqlx::query_scalar(
            r#"
            SELECT EXISTS (
                SELECT 1 FROM user_model u JOIN layer_model l ON l.user_id = u.id
                WHERE u.is_superuser AND l.is_master
            ) AND EXISTS (
                SELECT 1 FROM tileserver_model WHERE id = 1 AND url = ? AND enabled
            )
            "#,
        )
        .bind(seed::OFFLINE_GRID_URL)
        .fetch_one(&pool)
        .await
        .map_err(message)?;
        if status != "ok" || !initialized {
            return Err("端末内の本体DBの整合性を確認できません。".to_string());
        }
        if needs_upgrade {
            snapshot(root, &pool).await.map_err(|_| {
                "更新前のDBと添付を退避できません。空き容量と保存先を確認してください。".to_string()
            })?;
            // 既存の共通処理で全マイグレーションを単一トランザクションで確定する。
            pool::run_migrations(&pool).await.map_err(message)?;
            pool::validate_existing_schema(&pool)
                .await
                .map_err(message)?;
        }
        fs::create_dir_all(&images).map_err(message)
    }
    .await;
    if let Err(error) = checked {
        pool::close_pool(&pool).await;
        return Err(error);
    }
    Ok(pool)
}

// 起動時の待受開始前にSQLite自身にWALを含むスナップショットを作らせる。
// DBと画像が両方そろったディレクトリだけを復旧用に残す。
async fn snapshot(root: &Path, pool: &SqlitePool) -> anyhow::Result<()> {
    let backups = root.join("backups");
    if let Some(meta) = metadata(&backups).map_err(anyhow::Error::msg)? {
        anyhow::ensure!(meta.is_dir());
    } else {
        fs::create_dir(&backups)?;
    }
    let staging = tempfile::Builder::new()
        .prefix(".work-")
        .tempdir_in(&backups)?;
    let out = staging.path().join(DATABASE);
    sqlx::query("VACUUM INTO ?")
        .bind(out.to_str().ok_or_else(|| anyhow::anyhow!("DB path"))?)
        .execute(pool)
        .await?;
    let images = root.join("images");
    tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        fs::File::options().write(true).open(out)?.sync_all()?;
        if images.try_exists()? {
            copy_attachments(&images, &staging.path().join("images"))?;
        }
        fs::rename(
            staging.path(),
            backups.join(uuid::Uuid::new_v4().to_string()),
        )?;
        Ok(())
    })
    .await?
}

fn copy_attachments(from: &Path, to: &Path) -> anyhow::Result<()> {
    fs::create_dir(to)?;
    for item in fs::read_dir(from)? {
        let item = item?;
        let meta = fs::symlink_metadata(item.path())?;
        anyhow::ensure!(!is_link(&meta));
        let dest = to.join(item.file_name());
        if meta.is_dir() {
            copy_attachments(&item.path(), &dest)?;
        } else {
            anyhow::ensure!(meta.is_file());
            let mut output = fs::File::create_new(dest)?;
            let count = std::io::copy(&mut fs::File::open(item.path())?, &mut output)?;
            anyhow::ensure!(meta.len() == count);
            output.sync_all()?;
        }
    }
    Ok(())
}
