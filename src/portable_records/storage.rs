//! 検査済みのファイルを同一ボリュームの新しい名前へハードリンクで公開する。
//! 作業フォルダーが回収台帳を兼ね、未確定時は同じファイルのリンクだけを取り除く。
use super::*;
use crate::{
    handler::images::{validate_saved_document, validation_permit},
    image::{glb::validate_glb, marker_icon::MARKER_ICON_SIZE, spz::validate_spz},
};
use fs2::FileExt;
use image::{ImageFormat, ImageReader};
use std::{
    fs,
    io::{BufReader, Read},
};
use tempfile::TempDir;

const PREFIX: &str = ".geocode-records-";
pub(super) const LOCK_FILE: &str = ".geocode-records.lock";

pub(super) struct StorageLock {
    _file: File,
    prefix: Option<String>,
}

// Windows ではDBと添付フォルダーを別々に変更できる。フォルダーを共有する
// 別DBや、同じパスへ差し替えた別DBの確定済み添付を回収しない。
// 実際のmainファイルの識別子と、最初のマイグレーション日時を組み合わせる。
async fn database_prefix(conn: &mut sqlx::SqliteConnection) -> Result<Option<String>, AppError> {
    let row: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT file, (SELECT applied_at FROM schema_migrations ORDER BY version LIMIT 1)
         FROM pragma_database_list WHERE name = 'main'",
    )
    .fetch_optional(conn)
    .await?;
    let Some((path, Some(created))) = row else {
        return Ok(None);
    };
    let path = FsPath::new(&path);
    if !path.is_absolute()
        || created.is_empty()
        || !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && !linked(&m))
    {
        return Ok(None);
    }
    let Some((volume, index)) = File::open(path).ok().and_then(|file| identity(&file).ok()) else {
        return Ok(None);
    };
    if volume == 0 || index == 0 {
        return Ok(None);
    }
    let digest = Sha256::new()
        .chain_update(volume.to_le_bytes())
        .chain_update(index.to_le_bytes())
        .chain_update(created.as_bytes())
        .finalize();
    Ok(Some(format!("{PREFIX}{digest:x}-")))
}

pub(super) async fn lock(pool: &SqlitePool, root: &FsPath) -> Result<StorageLock, AppError> {
    fs::create_dir_all(root).map_err(io_error)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join(LOCK_FILE))
        .map_err(io_error)?;
    lock.try_lock_exclusive().map_err(|_| {
        AppError::TooManyRequests("記録の取り込み中です。時間をおいて再試行してください。".into())
    })?;
    let mut conn = pool.acquire().await?;
    let prefix = database_prefix(&mut conn).await?;
    Ok(StorageLock {
        _file: lock,
        prefix,
    })
}

fn linked(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        } // FILE_ATTRIBUTE_REPARSE_POINT
    }
    metadata.is_symlink()
}

fn child_dir(parent: &FsPath, name: &str, create: bool) -> Result<PathBuf, AppError> {
    let path = parent.join(name);
    if create
        && let Err(error) = fs::create_dir(&path)
        && error.kind() != std::io::ErrorKind::AlreadyExists
    {
        return Err(io_error(error));
    }
    match path.symlink_metadata() {
        Ok(meta) if meta.is_dir() && !linked(&meta) => Ok(path),
        Err(error) if !create && error.kind() == std::io::ErrorKind::NotFound => Ok(path),
        _ => Err(invalid("添付保存先に安全にアクセスできません。")),
    }
}

fn destination(root: &FsPath, kind: &str, name: &str, create: bool) -> Result<PathBuf, AppError> {
    extension(name)?;
    let folder = match kind {
        "i" if name.ends_with(".png") => child_dir(root, "marker-icons", create)?,
        "m" => child_dir(root, &name[..5], create)?,
        "t" => child_dir(&child_dir(root, &name[..5], create)?, "thumb", create)?,
        _ => return Err(invalid("添付ファイルの種類が不正です。")),
    };
    Ok(folder.join(name))
}

pub(super) fn source(
    root: &FsPath,
    name: &str,
    icon: bool,
) -> Result<Option<(PathBuf, u64)>, AppError> {
    let path = destination(root, if icon { "i" } else { "m" }, name, false)?;
    match path.symlink_metadata() {
        Ok(meta) if meta.is_file() && !linked(&meta) => Ok(Some((path, meta.len()))),
        Ok(_) => Err(invalid("通常の添付ファイルのみ書き出せます。")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io_error(error)),
    }
}

pub(super) struct Stage {
    pub names: HashMap<String, String>,
    root: PathBuf,
    dir: TempDir,
    published: Vec<PathBuf>,
    lock: StorageLock,
}

impl Stage {
    pub async fn check_database(&self, conn: &mut sqlx::SqliteConnection) -> Result<(), AppError> {
        if self.lock.prefix != database_prefix(conn).await? {
            return Err(invalid("取り込み中にデータベースが変更されました。"));
        }
        Ok(())
    }

    pub fn publish(&mut self) -> Result<(), AppError> {
        for entry in fs::read_dir(self.dir.path()).map_err(io_error)? {
            let entry = entry.map_err(io_error)?;
            let metadata = entry.path().symlink_metadata().map_err(io_error)?;
            if !metadata.is_file() || linked(&metadata) {
                return Err(AppError::InternalServerError);
            }
            let label = entry
                .file_name()
                .into_string()
                .map_err(|_| AppError::BadRequest)?;
            let (kind, name) = label.split_once('-').ok_or(AppError::BadRequest)?;
            let target = destination(&self.root, kind, name, true)?;
            fs::hard_link(entry.path(), &target).map_err(|error| {
                tracing::error!(%error, "portable media publication failed");
                invalid(
                    "添付を確定できません。ハードリンク対応の保存先と空き容量を確認してください。",
                )
            })?;
            self.published.push(target);
        }
        Ok(())
    }

    pub fn pending(&mut self) {
        self.dir.disable_cleanup(true);
        self.published.clear();
    }

    pub fn finish(&mut self) {
        self.dir.disable_cleanup(false);
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        for file in &self.published {
            if fs::remove_file(file).is_err() {
                // 次回はSQLiteの確定内容を照合して再試行する。
                self.dir.disable_cleanup(true);
            }
        }
    }
}

pub(super) fn prepare(
    root: &FsPath,
    entries: &[Entry],
    input: &mut File,
    lock: StorageLock,
) -> Result<Stage, AppError> {
    let dir = tempfile::Builder::new()
        .prefix(lock.prefix.as_deref().unwrap_or(PREFIX))
        .rand_bytes(16)
        .tempdir_in(root)
        .map_err(io_error)?;
    let mut names = HashMap::new();
    for entry in entries {
        let ext = extension(&entry.name)?;
        let kind = if entry.icon() { "i" } else { "m" };
        let name = format!("{}.{}", Uuid::new_v4(), ext);
        let path = dir.path().join(format!("{kind}-{name}"));
        let mut file = File::create_new(&path).map_err(io_error)?;
        let count =
            std::io::copy(&mut (&mut *input).take(entry.size), &mut file).map_err(io_error)?;
        if count != entry.size {
            return Err(invalid("添付ファイルの長さが一致しません。"));
        }
        file.sync_all().map_err(io_error)?;
        drop(file);
        let _permit = validation_permit(&ext)?;
        match ext {
            FileAllowExtension::Glb => validate_glb(&path)?,
            FileAllowExtension::Spz => validate_spz(&path)?,
            FileAllowExtension::Pdf | FileAllowExtension::Mp4 | FileAllowExtension::MP4 => {
                validate_saved_document(&path, &ext)?
            },
            _ => {
                let format =
                    ImageFormat::from_extension(ext.to_string()).ok_or(AppError::BadRequest)?;
                let mut reader = ImageReader::with_format(
                    BufReader::new(File::open(&path).map_err(io_error)?),
                    format,
                );
                let mut limits = image::Limits::default();
                let dimension = if entry.icon() {
                    MARKER_ICON_SIZE
                } else {
                    12_000
                };
                limits.max_image_width = Some(dimension);
                limits.max_image_height = Some(dimension);
                limits.max_alloc = Some(256 * 1024 * 1024);
                reader.limits(limits);
                let image = reader
                    .decode()
                    .map_err(|_| invalid("添付画像を読み込めません。"))?;
                if entry.icon() {
                    if image.width() != MARKER_ICON_SIZE || image.height() != MARKER_ICON_SIZE {
                        return Err(invalid("アイコンの寸法が不正です。"));
                    }
                } else {
                    image
                        .thumbnail(450, 450)
                        .save_with_format(dir.path().join(format!("t-{name}")), format)
                        .map_err(|_| invalid("添付画像の縮小版を作成できません。"))?;
                }
            },
        }
        names.insert(entry.name.clone(), name);
    }
    Ok(Stage {
        root: root.into(),
        dir,
        published: vec![],
        names,
        lock,
    })
}

#[cfg(unix)]
fn identity(file: &File) -> Result<(u64, u64), AppError> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata().map_err(io_error)?;
    Ok((meta.dev(), meta.ino()))
}

#[cfg(windows)]
fn identity(file: &File) -> Result<(u64, u64), AppError> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle},
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // ハンドルは呼び出し中fileが保持し、出力構造体もその間有効。
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| AppError::InternalServerError)?;
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    if index == 0 {
        return Err(AppError::InternalServerError);
    }
    Ok((u64::from(info.dwVolumeSerialNumber), index))
}

pub(super) async fn recover(
    pool: &SqlitePool,
    root: &FsPath,
    lock: &StorageLock,
) -> Result<(), AppError> {
    // メモリDB、識別子の取れない媒体、旧版の未識別の作業フォルダーは削除しない。
    let Some(prefix) = lock.prefix.as_deref() else {
        return Ok(());
    };
    for entry in fs::read_dir(root).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let label = entry.file_name();
        if !label
            .to_str()
            .and_then(|s| s.strip_prefix(prefix))
            .is_some_and(|id| id.len() == 16 && id.bytes().all(|b| b.is_ascii_alphanumeric()))
        {
            continue;
        }
        let dir = entry.path();
        let meta = dir.symlink_metadata().map_err(io_error)?;
        if !meta.is_dir() || linked(&meta) {
            continue;
        }
        // 直前の要求切断でSQLiteのCOMMITがまだ実行中なら、その確定を待つ。
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        if database_prefix(&mut tx).await?.as_deref() != Some(prefix) {
            tx.rollback().await?;
            return Ok(());
        }
        for file in fs::read_dir(&dir).map_err(io_error)? {
            let path = file.map_err(io_error)?.path();
            let meta = path.symlink_metadata().map_err(io_error)?;
            if !meta.is_file() || linked(&meta) {
                return Err(AppError::InternalServerError);
            }
            let (kind, name) = path
                .file_name()
                .and_then(|s| s.to_str())
                .and_then(|s| s.split_once('-'))
                .ok_or(AppError::InternalServerError)?;
            let target = destination(root, kind, name, false)?;
            if target.try_exists().map_err(io_error)? {
                let registered: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM image_model WHERE uuid_filename=$1 UNION ALL SELECT 1 FROM marker_icon_model WHERE uuid_filename=$1)"
                ).bind(name).fetch_one(&mut *tx).await?;
                if !registered
                    && !linked(&target.symlink_metadata().map_err(io_error)?)
                    && identity(&File::open(&path).map_err(io_error)?)?
                        == identity(&File::open(&target).map_err(io_error)?)?
                {
                    fs::remove_file(target).map_err(io_error)?;
                }
            }
            fs::remove_file(path).map_err(io_error)?;
        }
        fs::remove_dir(dir).map_err(io_error)?;
        tx.commit().await?;
    }
    Ok(())
}
