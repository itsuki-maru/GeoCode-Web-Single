//! gcmap v1。Windowsの管理DBや生成ジョブは含めず、1描画世代のXYZを格納する。
use super::{MAX_PACKAGE_BYTES, MapInfo};
use crate::{
    local_tiles::{
        jobs::PrecomputeRequest,
        runtime::{MAX_PNG_BYTES, read_png, valid_png},
        service::valid_id,
    },
    tilegen::{
        cancel::CancellationToken,
        tile::{GeoBbox, TileId, TilePlan},
    },
    utils::is_link,
};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::Path,
};
use tempfile::NamedTempFile;

const APPLICATION_ID: i64 = 0x47434d50; // GCMP
const VERSION: i64 = 1;
const MAX_TILES: u64 = 100_000;
const META: &str =
    "CREATE TABLE metadata (id INTEGER PRIMARY KEY CHECK(id=1), manifest TEXT NOT NULL)";
const TILES: &str = "CREATE TABLE tiles (z INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, png BLOB NOT NULL, PRIMARY KEY(z,x,y)) WITHOUT ROWID";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    dataset_id: String,
    render_id: String,
    map: MapInfo,
}

// URLの世代と重複判定はSQLiteの物理配置や作成時刻に依存させない。
impl Manifest {
    fn plan(&self) -> Result<TilePlan> {
        let info = &self.map;
        ensure!(
            valid_id(&self.dataset_id) && valid_id(&self.render_id),
            "世代IDが不正です。"
        );
        for (value, limit) in [(&info.name, 120), (&info.attribution, 255)] {
            ensure!(
                !value.trim().is_empty()
                    && value.chars().count() <= limit
                    && !value.contains(['<', '>'])
                    && !value.chars().any(char::is_control),
                "地図名または出典が不正です。"
            );
        }
        let [west, south, east, north] = info.bbox;
        let plan = TilePlan::new(
            GeoBbox::new(west, south, east, north)?,
            info.min_zoom,
            info.max_zoom,
        )?;
        ensure!(
            plan.count() <= MAX_TILES,
            "地図1件の上限は{MAX_TILES}枚です。"
        );
        Ok(plan)
    }

    fn checksum(&self, mut digest: Sha256) -> Result<String> {
        let m = &self.map;
        digest.update(serde_json::to_vec(&(
            VERSION,
            &self.dataset_id,
            &self.render_id,
            &m.name,
            &m.attribution,
            m.bbox,
            m.min_zoom,
            m.max_zoom,
            m.tile_count,
            m.png_bytes,
        ))?);
        Ok(format!("{:x}", digest.finalize()))
    }
}

fn hash_tile(digest: &mut Sha256, tile: TileId, png: &[u8]) {
    digest.update([tile.z]);
    digest.update(tile.x.to_be_bytes());
    digest.update(tile.y.to_be_bytes());
    digest.update((png.len() as u64).to_be_bytes());
    digest.update(png);
}

/// キャッシュに存在しないPNGを生成しない。途中失敗・取消では完成品を公開しない。
pub(crate) fn export(
    cache: &Path,
    request: &PrecomputeRequest,
    name: String,
    attribution: String,
    output: &Path,
    cancel: &CancellationToken,
) -> Result<MapInfo> {
    cancel.check()?;
    ensure!(!output.try_exists()?, "既存の出力先は上書きしません。");
    let mut manifest = Manifest {
        dataset_id: request.dataset_id.clone(),
        render_id: request
            .render_id
            .clone()
            .context("描画世代が未指定です。")?,
        map: MapInfo {
            name,
            attribution,
            id: String::new(),
            bbox: request.bbox,
            min_zoom: request.min_zoom,
            max_zoom: request.max_zoom,
            tile_count: 0,
            png_bytes: 0,
        },
    };
    let plan = manifest.plan()?;
    ensure!(
        plan.count() <= request.max_tiles.unwrap_or(MAX_TILES),
        "指定した枚数上限を超えています。"
    );
    let base = cache.join(&manifest.dataset_id).join(&manifest.render_id);
    let staging = NamedTempFile::new_in(output.parent().context("出力先が不正です。")?)?;
    let mut db = Connection::open(staging.path())?;
    db.pragma_update(None, "application_id", APPLICATION_ID)?;
    db.pragma_update(None, "user_version", VERSION)?;
    db.pragma_update(None, "max_page_count", MAX_PACKAGE_BYTES / 4096)?;
    let tx = db.transaction()?;
    tx.execute(META, [])?;
    tx.execute(TILES, [])?;
    let mut hash = Sha256::new();
    {
        let mut insert = tx.prepare("INSERT INTO tiles VALUES (?,?,?,?)")?;
        for tile in plan.iter() {
            cancel.check()?;
            let file = base.join(format!("{tile}.png"));
            let png = read_png(&file)
                .map_err(|err| anyhow::anyhow!("{tile}: {}", err.message))?
                .with_context(|| format!("未生成または破損したタイルです。{tile}"))?;
            hash_tile(&mut hash, tile, &png);
            manifest.map.png_bytes += png.len() as u64;
            ensure!(
                manifest.map.png_bytes <= MAX_PACKAGE_BYTES,
                "地域地図の容量上限を超えました。"
            );
            insert.execute((tile.z, tile.x, tile.y, png))?;
        }
    }
    manifest.map.tile_count = plan.count();
    manifest.map.id = manifest.checksum(hash)?;
    tx.execute(
        "INSERT INTO metadata VALUES (1, ?)",
        [serde_json::to_string(&manifest)?],
    )?;
    tx.commit()?;
    drop(db);
    staging.as_file().sync_all()?;
    ensure!(
        staging.as_file().metadata()?.len() <= MAX_PACKAGE_BYTES,
        "地域地図の容量上限を超えました。"
    );
    cancel.check()?;
    staging.persist_noclobber(output)?;
    Ok(manifest.map)
}

fn file_size(path: &Path) -> Result<u64> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        meta.is_file() && !is_link(&meta) && (1..=MAX_PACKAGE_BYTES).contains(&meta.len()),
        "地図ファイルの種類または容量が不正です。"
    );
    Ok(meta.len())
}

pub(super) fn stage(source: &Path, dir: &Path) -> Result<NamedTempFile> {
    let size = file_size(source)?;
    ensure!(
        fs2::available_space(dir)? >= size,
        "地域地図用の空き容量が不足しています。"
    );
    let mut staged = NamedTempFile::new_in(dir)?;
    let copied = io::copy(
        &mut File::open(source)?.take(size + 1),
        staged.as_file_mut(),
    )?;
    ensure!(
        copied == size,
        "地図の読み込み中にファイルが変更されました。"
    );
    staged.as_file().sync_all()?;
    Ok(staged)
}

pub(super) fn reader(path: &Path) -> Result<Connection> {
    ensure!(
        super::database_path(path, false)?,
        "保存済み地図が見つかりません。"
    );
    let size = file_size(path)?;
    let mut header = [0u8; 100];
    File::open(path)?.read_exact(&mut header)?;
    ensure!(
        &header[..16] == b"SQLite format 3\0"
            && header[18..20] == [1, 1]
            && header[60..64] == (VERSION as u32).to_be_bytes()
            && header[68..72] == (APPLICATION_ID as u32).to_be_bytes(),
        "対応する地域地図の形式ではありません。"
    );
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    // この接続は呼出し直後の単独所有。外部SQLiteの大きなレコード・SQL・別DB接続を制限する。
    unsafe {
        use rusqlite::ffi::*;
        sqlite3_limit(
            db.handle(),
            SQLITE_LIMIT_LENGTH,
            MAX_PNG_BYTES as i32 + 4096,
        );
        sqlite3_limit(db.handle(), SQLITE_LIMIT_SQL_LENGTH, 16 * 1024);
        sqlite3_limit(db.handle(), SQLITE_LIMIT_ATTACHED, 0);
    }
    db.execute_batch(
        "PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cell_size_check=ON;",
    )?;
    let valid: bool = db.query_row(
        "SELECT (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size) = ?
             AND count(*) = 2 AND sum(sql = ?) = 1 AND sum(sql = ?) = 1 FROM sqlite_schema",
        (size, META, TILES), |row| row.get(0)
    )?;
    ensure!(valid, "地域地図のスキーマが不正です。");
    Ok(db)
}

pub(super) fn validate(path: &Path) -> Result<MapInfo> {
    let db = reader(path)?;
    let status: String = db.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
    ensure!(status == "ok", "地域地図DBが破損しています。");
    let meta: String = db.query_row(
        "SELECT manifest FROM metadata WHERE id = 1 AND length(CAST(manifest AS BLOB)) <= 8192",
        [],
        |row| row.get(0),
    )?;
    let manifest: Manifest = serde_json::from_str(&meta)?;
    let plan = manifest.plan()?;
    ensure!(
        plan.count() == manifest.map.tile_count,
        "タイル予定枚数が一致しません。"
    );
    let mut query = db.prepare("SELECT z,x,y,png FROM tiles ORDER BY z,x,y")?;
    let mut rows = query.query([])?;
    let mut digest = Sha256::new();
    let mut bytes = 0u64;
    for tile in plan.iter() {
        let row = rows
            .next()?
            .context("地域地図に不足しているタイルがあります。")?;
        let xyz: (u8, u32, u32) = (row.get(0)?, row.get(1)?, row.get(2)?);
        ensure!(
            (tile.z, tile.x, tile.y) == xyz,
            "地域地図の座標が不一致です。{tile}"
        );
        let png = row.get_ref(3)?.as_blob()?;
        ensure!(valid_png(png), "地域地図のPNGが不正です。{tile}");
        hash_tile(&mut digest, tile, png);
        bytes += png.len() as u64;
    }
    ensure!(
        rows.next()?.is_none() && bytes == manifest.map.png_bytes,
        "地域地図の枚数または容量が不一致です。"
    );
    ensure!(
        manifest.checksum(digest)? == manifest.map.id,
        "地域地図の検査値が一致しません。"
    );
    Ok(manifest.map)
}

pub(super) fn tile(path: &Path, tile: TileId) -> Result<Option<Vec<u8>>> {
    let db = reader(path)?;
    let png = db
        .query_row(
            "SELECT png FROM tiles WHERE z=? AND x=? AND y=?",
            (tile.z, tile.x, tile.y),
            |row| row.get::<_, Vec<u8>>(0),
        )
        .optional()?;
    if let Some(bytes) = &png {
        ensure!(valid_png(bytes), "地域地図のPNGが不正です。");
    }
    Ok(png)
}
