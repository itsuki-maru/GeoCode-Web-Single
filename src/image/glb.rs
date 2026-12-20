//! GLB 2.0 の静止メッシュを検査する。BIN は元のバイト列を参照し、外部リソースは取得しない。
//! https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html

use crate::error::AppError;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, de::IgnoredAny};
use std::{borrow::Cow, path::Path};

mod geometry;
#[cfg(test)]
mod tests;
mod texture;

const MAX_JSON_BYTES: usize = 8 * 1024 * 1024;
const MAX_ACCESSOR_BYTES: usize = 512 * 1024 * 1024;
const MAX_MESHES: usize = 4096;
const MAX_NODES: usize = 16384;
const MAX_IMAGE_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 64 * 1024 * 1024;

fn invalid() -> AppError {
    AppError::Validation("GLBのデータが破損しているか、参照先が正しくありません。".into())
}

fn unsupported() -> AppError {
    AppError::Validation(
        "三角形メッシュとJPEG・PNG画像を埋め込んだGLB 2.0を選んでください。".into(),
    )
}

fn too_large() -> AppError {
    AppError::PayloadTooLarge("GLBのモデル情報、メッシュまたは画像が上限を超えています。".into())
}

// 空オブジェクトを大量に並べたJSONでも、各要素を確保する前に個数を制限する。
// IgnoredAny はサイズが0なので、配列の要素数に応じたメモリ確保は発生しない。
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct TableSizes {
    meshes: Vec<IgnoredAny>,
    nodes: Vec<IgnoredAny>,
    materials: Vec<IgnoredAny>,
    images: Vec<IgnoredAny>,
    textures: Vec<IgnoredAny>,
    animations: Vec<IgnoredAny>,
    skins: Vec<IgnoredAny>,
}

fn check_tables(json: &[u8]) -> Result<(), AppError> {
    let sizes: TableSizes = serde_json::from_slice(json).map_err(|_| invalid())?;
    if sizes.meshes.len() > MAX_MESHES
        || sizes.nodes.len() > MAX_NODES
        || sizes.materials.len() > 16384
        || sizes.images.len() > 256
        || sizes.textures.len() > 256
    {
        return Err(too_large());
    }
    if !sizes.animations.is_empty() || !sizes.skins.is_empty() {
        return Err(unsupported());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    asset: Asset,
    #[serde(default)]
    extensions_required: Vec<String>,
    #[serde(default)]
    extensions_used: Vec<String>,
    buffers: Vec<Buffer>,
    buffer_views: Vec<BufferView>,
    accessors: Vec<geometry::Accessor>,
    meshes: Vec<geometry::Mesh>,
    nodes: Vec<geometry::Node>,
    scenes: Vec<geometry::Scene>,
    #[serde(default)]
    scene: usize,
    #[serde(default)]
    images: Vec<texture::Image>,
    #[serde(default)]
    textures: Vec<texture::Texture>,
    #[serde(default)]
    materials: Vec<texture::Material>,
    #[serde(default)]
    samplers: Vec<IgnoredAny>,
}

#[derive(Deserialize)]
struct Asset {
    version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Buffer {
    byte_length: usize,
    uri: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BufferView {
    buffer: usize,
    #[serde(default)]
    byte_offset: usize,
    byte_length: usize,
    byte_stride: Option<usize>,
}

fn read_u32(bytes: &[u8]) -> usize {
    u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize
}

fn chunk<'a>(input: &mut &'a [u8], tag: &[u8; 4]) -> Result<&'a [u8], AppError> {
    let (header, rest) = input.split_at_checked(8).ok_or_else(invalid)?;
    let size = read_u32(header);
    if &header[4..] != tag || size == 0 || size % 4 != 0 {
        return Err(invalid());
    }
    let (data, remaining) = rest.split_at_checked(size).ok_or_else(invalid)?;
    *input = remaining;
    Ok(data)
}

fn data_uri(uri: &str, allowed: &[&str]) -> Result<(String, Vec<u8>), AppError> {
    if !uri
        .get(..5)
        .is_some_and(|s| s.eq_ignore_ascii_case("data:"))
    {
        return Err(AppError::Validation(
            "外部ファイルを参照しています。画像と形状を埋め込んだGLBを選んでください。".into(),
        ));
    }
    let (header, data) = uri[5..].split_once(',').ok_or_else(invalid)?;
    let (mime, encoding) = header.split_once(';').ok_or_else(invalid)?;
    let mime = mime.to_ascii_lowercase();
    if !encoding.eq_ignore_ascii_case("base64") || !allowed.contains(&mime.as_str()) {
        return Err(unsupported());
    }
    Ok((mime, STANDARD.decode(data).map_err(|_| invalid())?))
}

impl Document {
    fn check_profile(&self) -> Result<(), AppError> {
        if self.asset.version != "2.0" {
            return Err(unsupported());
        }
        for ext in self.extensions_required.iter().chain(&self.extensions_used) {
            if ext == "KHR_draco_mesh_compression" {
                return Err(AppError::Validation(
                    "Draco圧縮のGLBには未対応です。".into(),
                ));
            }
            if ext == "EXT_mesh_gpu_instancing" {
                return Err(unsupported());
            }
        }
        for ext in &self.extensions_required {
            match ext.as_str() {
                "EXT_meshopt_compression" | "KHR_meshopt_compression" => {
                    return Err(AppError::Validation(
                        "Meshopt圧縮が必須のGLBには未対応です。".into(),
                    ));
                },
                "KHR_texture_basisu" => {
                    return Err(AppError::Validation(
                        "KTX2圧縮が必須のGLBには未対応です。".into(),
                    ));
                },
                _ => {},
            }
        }
        Ok(())
    }

    fn buffers<'a>(&self, mut bin: Option<&'a [u8]>) -> Result<Vec<Cow<'a, [u8]>>, AppError> {
        let mut buffers = Vec::with_capacity(self.buffers.len());
        for (index, buffer) in self.buffers.iter().enumerate() {
            let len = buffer.byte_length;
            if len == 0 {
                return Err(invalid());
            }
            let bytes = match &buffer.uri {
                Some(uri) => {
                    let (_, data) = data_uri(
                        uri,
                        &["application/octet-stream", "application/gltf-buffer"],
                    )?;
                    if data.len() != len {
                        return Err(invalid());
                    }
                    Cow::Owned(data)
                },
                None if index == 0 => {
                    let (data, padding) = bin
                        .take()
                        .and_then(|b| b.split_at_checked(len))
                        .ok_or_else(invalid)?;
                    if padding.len() > 3 || padding.iter().any(|&v| v != 0) {
                        return Err(invalid());
                    }
                    Cow::Borrowed(data)
                },
                _ => return Err(invalid()),
            };
            buffers.push(bytes);
        }
        if bin.is_some() {
            return Err(invalid());
        }
        Ok(buffers)
    }

    fn views<'a>(&self, buffers: &'a [Cow<'_, [u8]>]) -> Result<Vec<&'a [u8]>, AppError> {
        let mut views = Vec::with_capacity(self.buffer_views.len());
        // 同じ範囲を指す複数のビューも、ローダーがコピーする容量に含める。
        let mut remaining = MAX_ACCESSOR_BYTES;
        for view in &self.buffer_views {
            if view.byte_length == 0
                || view
                    .byte_stride
                    .is_some_and(|s| !(4..=252).contains(&s) || s % 4 != 0)
            {
                return Err(invalid());
            }
            let data = buffers
                .get(view.buffer)
                .and_then(|b| b.get(view.byte_offset..))
                .and_then(|b| b.get(..view.byte_length))
                .ok_or_else(invalid)?;
            remaining = remaining.checked_sub(data.len()).ok_or_else(too_large)?;
            views.push(data);
        }
        Ok(views)
    }
}

fn validate_bytes(bytes: &[u8]) -> Result<(), AppError> {
    let (header, mut rest) = bytes.split_at_checked(12).ok_or_else(invalid)?;
    if &header[..4] != b"glTF" || read_u32(&header[8..]) != bytes.len() {
        return Err(invalid());
    }
    if read_u32(&header[4..]) != 2 {
        return Err(unsupported());
    }
    let json = chunk(&mut rest, b"JSON")?;
    if json.len() > MAX_JSON_BYTES {
        return Err(too_large());
    }
    let bin = if rest.is_empty() {
        None
    } else {
        Some(chunk(&mut rest, b"BIN\0")?)
    };
    if !rest.is_empty() {
        return Err(invalid());
    }
    std::str::from_utf8(json).map_err(|_| invalid())?;
    check_tables(json)?;
    let doc: Document = serde_json::from_slice(json).map_err(|_| invalid())?;
    doc.check_profile()?;
    let buffers = doc.buffers(bin)?;
    let views = doc.views(&buffers)?;
    geometry::validate(&doc, &views)?;
    texture::validate(&doc, &views)
}

// 呼び出し側で100 MiB以下に制限した一時ファイルを、検査枠を確保してから読み込む。
pub(crate) fn validate_glb(path: &Path) -> Result<(), AppError> {
    let bytes = std::fs::read(path).map_err(|error| {
        tracing::error!(%error, "failed to read staged GLB");
        AppError::InternalServerError
    })?;
    validate_bytes(&bytes)
}
