//! Windowsで完成した道路網の世代を読み取り専用で使う。
use crate::{
    error::AppError,
    local_routing::{
        self, Coord,
        catalog::{self, GRAPH, Generation, MANIFEST},
    },
    routing::{ComputeInput, TravelMode},
    utils::{is_link, read_managed_json},
};
use anyhow::{Context, Result, ensure};
use axum::{Extension, Json};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
};
use tokio::sync::Semaphore;

pub(super) const MAX_GRAPH: u64 = 1024 * 1024 * 1024;
const POINTER: &str = "selected.json";

#[derive(Clone, Serialize)]
pub(super) struct RoadInfo {
    pub id: String,
    pub name: String,
    pub modes: Vec<TravelMode>,
    pub info: local_routing::GraphInfo,
}

#[derive(Clone)]
pub(super) struct Roads {
    root: PathBuf,
    current: Arc<RwLock<Option<RoadInfo>>>,
    searches: Arc<Semaphore>,
}

fn validate(root: &Path, id: &str) -> Result<RoadInfo> {
    let generation = catalog::generation(root, id)?;
    ensure!(
        generation.sequence > 0
            && !generation.name.trim().is_empty()
            && generation.name.len() <= 512
    );
    chrono::DateTime::parse_from_rfc3339(&generation.created_at)?;
    let graph = root.join(id).join(GRAPH);
    ensure!(graph.metadata()?.len() <= MAX_GRAPH);
    for suffix in ["-wal", "-journal", "-shm"] {
        ensure!(
            matches!(fs::symlink_metadata(root.join(id).join(format!("{GRAPH}{suffix}"))),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound)
        );
    }
    let db =
        rusqlite::Connection::open_with_flags(&graph, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch(
        "PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cell_size_check=ON;",
    )?;
    ensure!(db.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0))? == "ok");
    let scalar = |sql: &str| db.query_row(sql, [], |r| r.get::<_, u64>(0));
    ensure!(scalar("SELECT count(*) FROM sqlite_schema WHERE type IN ('view','trigger')")? == 0);
    ensure!(
        scalar(
            "SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('nodes','edges','turns','metadata') AND lower(sql) NOT LIKE 'create virtual%'"
        )? == 4
    );
    ensure!(scalar("SELECT length(CAST(info AS BLOB)) FROM metadata WHERE id=1")? <= 65536);
    let info = local_routing::inspect(&graph)?;
    let claimed: local_routing::GraphInfo = serde_json::from_value(generation.info)?;
    ensure!(serde_json::to_value(&info)? == serde_json::to_value(claimed)?);
    ensure!(
        info.source_sha256.len() == 64 && info.source_sha256.bytes().all(|b| b.is_ascii_hexdigit())
    );
    ensure!(scalar("SELECT count(*) FROM nodes")? == info.node_count);
    ensure!(scalar("SELECT count(*) FROM edges")? == info.edge_count);
    ensure!(scalar("SELECT count(*) FROM edge_rtree")? == info.edge_count);
    ensure!(
        scalar(
            "SELECT EXISTS (SELECT 1 FROM edges e LEFT JOIN nodes a ON e.a=a.id LEFT JOIN nodes b ON e.b=b.id WHERE a.id IS NULL OR b.id IS NULL OR e.meters<0)"
        )? == 0
    );
    let mut modes = Vec::new();
    if scalar("SELECT EXISTS(SELECT 1 FROM edges WHERE car_f IS NOT NULL OR car_b IS NOT NULL)")?
        > 0
    {
        modes.push(TravelMode::Drive);
    }
    if scalar("SELECT EXISTS(SELECT 1 FROM edges WHERE foot_f IS NOT NULL OR foot_b IS NOT NULL)")?
        > 0
    {
        modes.push(TravelMode::Walk);
    }
    ensure!(!modes.is_empty());
    Ok(RoadInfo {
        id: id.into(),
        name: generation.name,
        modes,
        info,
    })
}

impl Roads {
    pub fn open(app_root: &Path) -> Result<Self> {
        let root = catalog::store(app_root, true)?.context("道路網の保存先を開けません。")?;
        let current = read_managed_json::<String>(&root.join(POINTER))
            .ok()
            .and_then(|id| validate(&root, &id).ok());
        Ok(Self {
            root,
            current: Arc::new(RwLock::new(current)),
            searches: Arc::new(Semaphore::new(1)),
        })
    }
    pub fn active(&self) -> Option<RoadInfo> {
        self.current.read().ok().and_then(|guard| guard.clone())
    }
    fn select(&self, info: Option<RoadInfo>) -> Result<()> {
        let mut current = self
            .current
            .write()
            .map_err(|_| anyhow::anyhow!("道路網を変更できません。"))?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.root)?;
        let id = info.as_ref().map(|g| &g.id);
        temp.write_all(&serde_json::to_vec(&id)?)?;
        temp.as_file().sync_all()?;
        temp.persist(self.root.join(POINTER))?;
        *current = info;
        Ok(())
    }
    pub fn detach(&self) -> Result<()> {
        self.select(None)
    }
    pub fn install(&self, staged: tempfile::TempDir) -> Result<RoadInfo> {
        let generation: Generation = read_managed_json(&staged.path().join(MANIFEST))?;
        ensure!(catalog::canonical_id(&generation.id));
        let id = &generation.id;
        let incoming = staged.path().join(id);
        fs::create_dir(&incoming)?;
        for name in [GRAPH, MANIFEST] {
            fs::rename(staged.path().join(name), incoming.join(name))?;
        }
        let info = validate(staged.path(), id)?;
        let target = self.root.join(id);
        if let Ok(meta) = fs::symlink_metadata(&target) {
            ensure!(meta.is_dir() && !is_link(&meta));
            let old = validate(&self.root, id)?;
            ensure!(serde_json::to_value(&old)? == serde_json::to_value(&info)?);
            // 同じIDの別内容で公開済みの道路網を置き換えない。
            let digest = |file: PathBuf| -> Result<_> {
                use sha2::Digest;
                let mut sha = sha2::Sha256::new();
                std::io::copy(&mut fs::File::open(file)?, &mut sha)?;
                Ok(sha.finalize())
            };
            ensure!(digest(incoming.join(GRAPH))? == digest(target.join(GRAPH))?);
        } else {
            fs::rename(incoming, target)?;
        }
        self.select(Some(info.clone()))?;
        Ok(info)
    }
}

pub(super) async fn compute(
    Extension(files): Extension<super::device::Files>,
    Json(input): Json<ComputeInput>,
) -> Result<Json<serde_json::Value>, AppError> {
    input.validate_coordinates()?;
    let roads = files
        .roads
        .ok_or_else(|| AppError::Forbidden("道路網の保存先を開けません。".into()))?;
    let current = roads
        .active()
        .filter(|info| input.background_id == 1 && info.modes.contains(&input.travel_mode))
        .ok_or_else(|| {
            AppError::Forbidden("この移動手段に対応した道路網を取り込んでください。".into())
        })?;
    let permit = roads
        .searches
        .try_acquire_owned()
        .map_err(|_| AppError::TooManyRequests("別の経路を検索中です。".into()))?;
    let mode = match input.travel_mode {
        TravelMode::Drive => local_routing::TravelMode::Car,
        TravelMode::Walk => local_routing::TravelMode::Foot,
    };
    let start = Coord {
        lat: input.origin.lat,
        lon: input.origin.lng,
    };
    let end = Coord {
        lat: input.destination.lat,
        lon: input.destination.lng,
    };
    let result = local_routing::http::device_route(
        permit,
        roads.root.join(current.id).join(GRAPH),
        mode,
        start,
        end,
    )
    .await?;
    Ok(Json(serde_json::json!({"route":result})))
}
