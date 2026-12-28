//! 固定ヘッダー（形式版・2つのJSONの長さ）、JSON v3、対応表、無圧縮の添付、
//! 以上全体のSHA-256。入力由来のアーカイブ名をファイルシステムへ展開しない。
use super::*;
use crate::{image::marker_icon::MAX_MARKER_ICON_FILE_SIZE_BYTES, model::transfer::TRANSFER_LIMIT};
use std::{
    collections::HashSet,
    io::{Read, Seek, Write},
};

const MAGIC: &[u8; 8] = b"GCWREC\0\x01";
const HEADER: u64 = 16;
const DIGEST: u64 = 32;
const INDEX_LIMIT: usize = 2 * MIB;

fn corrupt() -> AppError {
    invalid("持ち運び用ファイルが破損しているか、対応していない形式です。")
}

fn validate(package: &Package, limit: usize) -> Result<u64, AppError> {
    let entries = &package.index.files;
    if entries.len() > MAX_FILES {
        return Err(too_large());
    }
    let layers: HashSet<_> = package
        .records
        .layers
        .iter()
        .map(|layer| &layer.key)
        .collect();
    let mut used = HashSet::new();
    let mut names = HashSet::new();
    let mut total = 0u64;
    for entry in entries {
        extension(&entry.name)?;
        if !names.insert(&entry.name)
            || entry.size == 0
            || entry.filename.is_empty()
            || entry.filename.chars().count() > 100
            || entry.filename.chars().any(char::is_control)
            || entry.filename.contains(['/', '\\', ':'])
            || matches!(entry.filename.as_str(), "." | "..")
        {
            return Err(invalid("添付の名前またはサイズが不正です。"));
        }
        if entry.icon() {
            if !entry.name.ends_with(".png")
                || entry.size > MAX_MARKER_ICON_FILE_SIZE_BYTES as u64
                || entry
                    .layers
                    .iter()
                    .any(|l| !layers.contains(l) || !used.insert(l))
            {
                return Err(invalid("レイヤとアイコンの対応が不正です。"));
            }
        } else if entry.size > limit as u64 {
            return Err(AppError::PayloadTooLarge(
                "添付が端末のアップロード上限を超えています。".into(),
            ));
        }
        total = total.checked_add(entry.size).ok_or_else(too_large)?;
        if total > FILE_LIMIT as u64 {
            return Err(too_large());
        }
    }
    for entry in &package.index.skipped {
        if entry.record.len() > 128 || entry.record.chars().any(char::is_control) {
            return Err(corrupt());
        }
    }
    validation::validate(&package.records)?;
    Ok(total)
}

fn digest(file: &mut File, len: u64) -> Result<[u8; 32], AppError> {
    file.rewind().map_err(io_error)?;
    let mut hash = Sha256::new();
    let mut reader = file.take(len);
    let mut buffer = vec![0; 128 * 1024];
    while reader.limit() != 0 {
        let count = reader.read(&mut buffer).map_err(io_error)?;
        if count == 0 {
            return Err(corrupt());
        }
        hash.update(&buffer[..count]);
    }
    Ok(hash.finalize().into())
}

pub(super) fn write(package: Package, sources: Vec<PathBuf>) -> Result<File, AppError> {
    let size = validate(&package, FILE_LIMIT)?;
    let records =
        serde_json::to_vec(&package.records).map_err(|_| AppError::InternalServerError)?;
    let index = serde_json::to_vec(&package.index).map_err(|_| AppError::InternalServerError)?;
    let len = HEADER + (records.len() + index.len()) as u64 + size;
    if records.len() > TRANSFER_LIMIT
        || index.len() > INDEX_LIMIT
        || len + DIGEST > FILE_LIMIT as u64
    {
        return Err(too_large());
    }
    let mut file = tempfile::tempfile().map_err(io_error)?;
    file.write_all(MAGIC).map_err(io_error)?;
    for bytes in [&records, &index] {
        file.write_all(&(bytes.len() as u32).to_le_bytes())
            .map_err(io_error)?;
    }
    file.write_all(&records).map_err(io_error)?;
    file.write_all(&index).map_err(io_error)?;
    for (path, entry) in sources.into_iter().zip(&package.index.files) {
        let mut src = File::open(path).map_err(io_error)?.take(entry.size + 1);
        if std::io::copy(&mut src, &mut file).map_err(io_error)? != entry.size {
            return Err(invalid(
                "書き出し中に添付が変更されました。再度お試しください。",
            ));
        }
    }
    let checksum = digest(&mut file, len)?;
    file.write_all(&checksum).map_err(io_error)?;
    file.rewind().map_err(io_error)?;
    Ok(file)
}

pub(super) fn read(mut file: File, limit: usize) -> Result<(Package, File), AppError> {
    let len = file.metadata().map_err(io_error)?.len();
    if len > FILE_LIMIT as u64 {
        return Err(too_large());
    }
    if len < HEADER + DIGEST {
        return Err(corrupt());
    }
    let actual = digest(&mut file, len - DIGEST)?;
    let mut expected = [0u8; 32];
    file.read_exact(&mut expected).map_err(|_| corrupt())?;
    if actual != expected {
        return Err(corrupt());
    }
    file.rewind().map_err(io_error)?;
    let mut magic = [0; 8];
    file.read_exact(&mut magic).map_err(|_| corrupt())?;
    if &magic != MAGIC {
        return Err(corrupt());
    }
    let mut next_size = || -> Result<usize, AppError> {
        let mut raw = [0; 4];
        file.read_exact(&mut raw).map_err(|_| corrupt())?;
        Ok(u32::from_le_bytes(raw) as usize)
    };
    let records_len = next_size()?;
    let index_len = next_size()?;
    let overhead = HEADER + DIGEST + records_len as u64 + index_len as u64;
    if records_len > TRANSFER_LIMIT || index_len > INDEX_LIMIT || overhead > len {
        return Err(corrupt());
    }
    let mut bytes = vec![0; records_len];
    file.read_exact(&mut bytes).map_err(|_| corrupt())?;
    let records = serde_json::from_slice(&bytes).map_err(|_| corrupt())?;
    bytes.resize(index_len, 0);
    file.read_exact(&mut bytes).map_err(|_| corrupt())?;
    let index = serde_json::from_slice(&bytes).map_err(|_| corrupt())?;
    let package = Package { records, index };
    if validate(&package, limit)? + overhead != len {
        return Err(corrupt());
    }
    Ok((package, file))
}
