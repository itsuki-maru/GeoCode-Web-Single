//! Unix の保存先切替用の協調ロック。SQLite のファイル自体を再度 open/close しない。
//! 本体とカタログの通常起動時に 0600 の空のロックファイルを一度だけ作り、
//! DB を使用するプールは共有、切替は排他で保持する。照会や旧版 DB でまだ
//! ロックファイルがない場合は、書き込まずに親ディレクトリを共有ロックする。
use fs2::FileExt;
use sqlx::sqlite::SqlitePoolOptions;
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::ErrorKind,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Pin {
    path: PathBuf,
    device: u64,
    inode: u64,
    links: u64,
}

impl Pin {
    pub(crate) fn capture(path: &Path) -> Result<Self, String> {
        let meta = fs::symlink_metadata(path)
            .map_err(|e| format!("保存先を確認できません。 {}　{e}", path.display()))?;
        if !(meta.is_dir() || (meta.is_file() && meta.nlink() == 1)) {
            return Err(format!(
                "保存先にはリンクではない通常のファイルまたはフォルダーを選んでください。 {}",
                path.display()
            ));
        }
        Ok(Self {
            path: path.into(),
            device: meta.dev(),
            inode: meta.ino(),
            // サブディレクトリの追加は、ディレクトリ自体の置換ではない。
            links: if meta.is_dir() { 0 } else { meta.nlink() },
        })
    }

    pub(crate) fn verify(&self) -> Result<(), String> {
        if &Self::capture(&self.path)? != self {
            return Err(format!(
                "確認中に保存先が置換されました。選び直してください。 {}",
                self.path.display()
            ));
        }
        Ok(())
    }
}

struct Usage {
    pins: Vec<Pin>,
    locks: Vec<File>,
}

impl Usage {
    // 順序は設定ロック → DB の親 → DB ごとのロック → カタログ所有者 → SQLite。
    // 別の設定から逆順に同じ DB を選んでも待機しない。
    fn acquire<'a>(
        paths: impl IntoIterator<Item = &'a Path>,
        exclusive: bool,
        create: bool,
    ) -> Result<Self, String> {
        let mut guard = Self {
            pins: Vec::new(),
            locks: Vec::new(),
        };
        let mut parents = BTreeSet::new();
        let mut sidecars = BTreeSet::new();
        for path in paths {
            if crate::init::looks_like_windows_path(path) {
                return Err(
                    "Windows形式のDBパスです。「データの保存先」で選び直してください。".into(),
                );
            }
            let pin = Pin::capture(path)?;
            let resolved = path.canonicalize().map_err(|e| e.to_string())?;
            parents.insert(resolved.parent().ok_or("DBの親がありません。")?.to_owned());
            sidecars.insert(resolved.with_added_extension("usage.lock"));
            guard.pins.push(pin);
        }
        let mut directories = Vec::new();
        for path in parents {
            directories.push(guard.lock(&path, exclusive)?);
        }
        for path in sidecars {
            if create {
                match OpenOptions::new()
                    .write(true)
                    .mode(0o600)
                    .create_new(true)
                    .open(&path)
                {
                    Ok(_) => (),
                    Err(e) if e.kind() == ErrorKind::AlreadyExists => (),
                    Err(e) => {
                        return Err(format!(
                            "DBの利用ロックを作成できません。 {}　{e}",
                            path.display()
                        ));
                    },
                }
            }
            match fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_file() && meta.len() == 0 && meta.nlink() == 1 => {
                    let lock = guard.lock(&path, exclusive)?;
                    guard.locks.push(lock);
                },
                Err(e) if e.kind() == ErrorKind::NotFound && !create => (),
                _ => return Err(format!("DBの利用ロックが不正です。 {}", path.display())),
            }
        }
        // 読取専用の接続はロックファイル取得後、親のロックを解放できる。
        // 切替はファイルの有無にかかわらず親も保持し、初回の作成と競合させない。
        if exclusive || guard.locks.is_empty() {
            guard.locks.extend(directories);
        }
        guard.verify()?;
        Ok(guard)
    }

    fn lock(&mut self, path: &Path, exclusive: bool) -> Result<File, String> {
        let pin = Pin::capture(path)?;
        let file = File::open(path)
            .map_err(|e| format!("DBの利用ロックを開けません。 {}　{e}", path.display()))?;
        if exclusive {
            FileExt::try_lock_exclusive(&file)
        } else {
            FileExt::try_lock_shared(&file)
        }
        .map_err(|_| {
            format!(
                "保存先を使用中です。アプリ・サーバー・生成処理を終了してください。 {}",
                path.display()
            )
        })?;
        let meta = file.metadata().map_err(|e| e.to_string())?;
        if meta.dev() != pin.device || meta.ino() != pin.inode {
            return Err(format!(
                "DBの利用ロックが置換されました。 {}",
                path.display()
            ));
        }
        self.pins.push(pin);
        Ok(file)
    }

    fn verify(&self) -> Result<(), String> {
        self.pins.iter().try_for_each(Pin::verify)
    }
}

pub(crate) struct Switch(Usage);

impl Switch {
    pub(crate) fn acquire<'a>(paths: impl IntoIterator<Item = &'a Path>) -> Result<Self, String> {
        Usage::acquire(paths, true, false).map(Self)
    }

    pub(crate) fn verify(&self) -> Result<(), String> {
        self.0.verify()
    }
}

/// 本体 DB への照会および CLI。既存のファイルだけを利用する。
pub fn protect(builder: SqlitePoolOptions, path: &Path) -> Result<SqlitePoolOptions, String> {
    protect_pool(builder, path, false)
}

pub(crate) fn protect_pool(
    builder: SqlitePoolOptions,
    path: &Path,
    create: bool,
) -> Result<SqlitePoolOptions, String> {
    let usage = Usage::acquire([path], false, create)?;
    // プールの接続追加時にも照合し、最後のプール参照が破棄されるまでロックを保つ。
    Ok(builder.after_connect(move |_, _| {
        let result = usage.verify().map_err(sqlx::Error::Protocol);
        Box::pin(async move { result })
    }))
}
