//! 事前生成した地域地図を、Windowsの管理DBから独立したファイルで持ち運ぶ。
mod package;
pub(crate) use package::export;

use crate::{tilegen::tile::TileId, utils::is_link};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};

/// 1パックの上限。HTTP受信時にも同じ値で制限する。
pub const MAX_PACKAGE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct MapInfo {
    pub id: String,
    pub name: String,
    pub bbox: [f64; 4],
    pub min_zoom: u8,
    pub max_zoom: u8,
    pub attribution: String,
    pub tile_count: u64,
    pub png_bytes: u64,
}

#[derive(Clone)]
pub struct MapStore {
    dir: PathBuf,
    index: Arc<Mutex<Connection>>,
}

// SQLiteが開く本体・付随ファイルの両方を検査する。転送用のDBは1ファイルで完結する。
fn database_path(path: &Path, index: bool) -> Result<bool> {
    let mut exists = false;
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut file = path.as_os_str().to_owned();
        file.push(suffix);
        match fs::symlink_metadata(file) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err.into()),
            Ok(meta) => {
                ensure!(
                    meta.is_file() && !is_link(&meta),
                    "地図DBの保存先にリンクや特殊ファイルは使えません。"
                );
                if suffix.is_empty() {
                    exists = true;
                } else {
                    ensure!(index && exists, "地図DBの付随ファイルが残っています。");
                }
            },
        }
    }
    Ok(exists)
}

impl MapStore {
    pub fn open(root: &Path) -> Result<Self> {
        ensure!(root.is_absolute(), "アプリの保存先が不正です。");
        fs::create_dir_all(root)?;
        ensure!(
            !is_link(&fs::symlink_metadata(root)?),
            "アプリの保存先にリンクは使えません。"
        );
        let dir = root.join("offline-maps");
        fs::create_dir_all(&dir)?;
        ensure!(
            !is_link(&fs::symlink_metadata(&dir)?),
            "地図の保存先にリンクは使えません。"
        );
        let dir = dir.canonicalize()?;
        let path = dir.join("index.sqlite");
        database_path(&path, true)?;
        let index = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        index.execute_batch(
            "PRAGMA trusted_schema=OFF;
             CREATE TABLE IF NOT EXISTS packs (
                id TEXT PRIMARY KEY NOT NULL, info TEXT NOT NULL,
                active INTEGER UNIQUE CHECK (active = 1)
            );",
        )?;
        let store = Self {
            dir,
            index: Arc::new(Mutex::new(index)),
        };
        // 起動時だけ選択中の完成品を再検証する。壊れた地域も一覧から削除できるように残す。
        if let Some(map) = store.active()?
            && !package::validate(&store.path(&map.id)?).is_ok_and(|info| info == map)
        {
            store.select(None)?;
        }
        Ok(store)
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>> {
        let guard = self
            .index
            .lock()
            .map_err(|_| anyhow::anyhow!("地図の管理DBを利用できません。"))?;
        ensure!(
            !is_link(&fs::symlink_metadata(&self.dir)?)
                && database_path(&self.dir.join("index.sqlite"), true)?,
            "地図の管理DBがありません。"
        );
        Ok(guard)
    }

    fn path(&self, id: &str) -> Result<PathBuf> {
        ensure!(
            crate::local_tiles::service::valid_id(id),
            "地域地図のIDが不正です。"
        );
        Ok(self.dir.join(format!("{id}.gcmap")))
    }

    pub fn list(&self) -> Result<Vec<MapInfo>> {
        let db = self.lock()?;
        let mut query = db.prepare("SELECT info FROM packs ORDER BY rowid")?;
        let rows = query.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
    }

    pub fn active(&self) -> Result<Option<MapInfo>> {
        let db = self.lock()?;
        let info: Option<String> = db
            .query_row("SELECT info FROM packs WHERE active = 1", [], |row| {
                row.get(0)
            })
            .optional()?;
        let Some(info) = info else { return Ok(None) };
        let map: MapInfo = serde_json::from_str(&info)?;
        // 欠損時はグリッドへ戻す。再導入・削除ができるよう登録自体は保持する。
        if !database_path(&self.path(&map.id)?, false)? {
            return Ok(None);
        }
        Ok(Some(map))
    }

    pub fn select(&self, id: Option<&str>) -> Result<()> {
        // 旧地図の配信を止めないよう全件検査は書き込みトランザクションの外で行う。
        if let Some(id) = id {
            let info = package::validate(&self.path(id)?)?;
            ensure!(info.id == id, "登録済み地図の検査値が一致しません。");
        }
        let mut db = self.lock()?;
        let tx = db.transaction()?;
        tx.execute("UPDATE packs SET active = NULL WHERE active = 1", [])?;
        if let Some(id) = id {
            ensure!(
                tx.execute("UPDATE packs SET active = 1 WHERE id = ?", [id])? == 1,
                "地図が未登録です。"
            );
        }
        tx.commit()?;
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        let path = self.path(id)?;
        let db = self.lock()?;
        database_path(&path, false)?;
        ensure!(
            db.execute("DELETE FROM packs WHERE id = ?", [id])? == 1,
            "地図が未登録です。"
        );
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn tile(&self, id: &str, z: u8, x: u32, y: u32) -> Result<Option<Vec<u8>>> {
        let tile = TileId::new(z, x, y)?;
        let path = self.path(id)?;
        let registered = self
            .lock()?
            .prepare("SELECT 1 FROM packs WHERE id = ?")?
            .exists([id])?;
        if !registered {
            return Ok(None);
        }
        package::tile(&path, tile)
    }

    /// sourceはアプリが受け取った一時ファイル。保管名には外部のファイル名を使わない。
    pub fn install(&self, source: &Path) -> Result<MapInfo> {
        ensure!(
            !is_link(&fs::symlink_metadata(&self.dir)?),
            "地図の保存先にリンクは使えません。"
        );
        let staged = package::stage(source, &self.dir)?;
        let info = package::validate(staged.path()).context("地域地図を検証できません。")?;
        let path = self.path(&info.id)?;
        let db = self.lock()?;
        if database_path(&path, false)? {
            // 公開直後、管理DBへの反映前に終了した場合も、正しい完成品だけを再利用する。
            ensure!(
                package::validate(&path)? == info,
                "同じIDの保存済み地図が破損しています。"
            );
        } else {
            staged.persist_noclobber(path)?.sync_all()?;
        }
        db.execute(
            "INSERT INTO packs(id,info) VALUES (?,?) ON CONFLICT(id) DO NOTHING",
            (&info.id, serde_json::to_string(&info)?),
        )?;
        Ok(info)
    }
}
