//! 頂点・インデックスの実データと、シーンから参照される描画量を確認する。

use super::{AppError, Document, MAX_ACCESSOR_BYTES, invalid, too_large, unsupported};
use serde::{Deserialize, de::IgnoredAny};
use std::collections::BTreeMap;

const MAX_TRIANGLES: usize = 10_000_000;
const MAX_PRIMITIVES: usize = 32768;
const MAX_DEPTH: usize = 128;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Accessor {
    buffer_view: Option<usize>,
    #[serde(default)]
    byte_offset: usize,
    count: usize,
    component_type: u32,
    #[serde(rename = "type")]
    shape: String,
    #[serde(default)]
    normalized: bool,
    sparse: Option<IgnoredAny>,
    min: Option<Vec<f32>>,
    max: Option<Vec<f32>>,
}

#[derive(Deserialize)]
pub(super) struct Mesh {
    primitives: Vec<Primitive>,
}

#[derive(Deserialize)]
struct Primitive {
    attributes: BTreeMap<String, usize>,
    indices: Option<usize>,
    material: Option<usize>,
    mode: Option<u8>,
    targets: Option<IgnoredAny>,
    #[serde(default)]
    extensions: BTreeMap<String, IgnoredAny>,
}

#[derive(Deserialize)]
pub(super) struct Node {
    mesh: Option<usize>,
    #[serde(default)]
    children: Vec<usize>,
    skin: Option<usize>,
    #[serde(default)]
    extensions: BTreeMap<String, IgnoredAny>,
}

#[derive(Deserialize)]
pub(super) struct Scene {
    nodes: Vec<usize>,
}

impl Accessor {
    // 同じアクセサを多数のプリミティブが共有しても実データの走査は一度だけ。
    fn check(
        &self,
        doc: &Document,
        views: &[&[u8]],
        budget: &mut usize,
    ) -> Result<Option<usize>, AppError> {
        let width = match self.component_type {
            5120 | 5121 => 1,
            5122 | 5123 => 2,
            5125 | 5126 => 4,
            _ => return Err(invalid()),
        };
        let components = match self.shape.as_str() {
            "SCALAR" => 1,
            "VEC2" => 2,
            "VEC3" => 3,
            "VEC4" => 4,
            _ => return Err(unsupported()),
        };
        let size = width * components;
        if self.count == 0 || self.byte_offset % width != 0 {
            return Err(invalid());
        }
        // ビューアの初期視点の計算にも使われる範囲情報。
        for bound in [&self.min, &self.max].into_iter().flatten() {
            if bound.len() != components || bound.iter().any(|v| !v.is_finite()) {
                return Err(invalid());
            }
        }
        if let (Some(min), Some(max)) = (&self.min, &self.max) {
            if min.iter().zip(max).any(|(low, high)| low > high) {
                return Err(invalid());
            }
        }
        let bytes = self.count.checked_mul(size).ok_or_else(too_large)?;
        *budget = budget.checked_sub(bytes).ok_or_else(too_large)?;
        if self.sparse.is_some() {
            return Err(unsupported());
        }
        let index = self.buffer_view.ok_or_else(invalid)?;
        let view = doc.buffer_views.get(index).ok_or_else(invalid)?;
        let stride = view.byte_stride.unwrap_or(size);
        // GLTFLoader はインターリーブされた属性を行単位で読む。最終行の余白も必要。
        let offset = if stride == size {
            0
        } else {
            self.byte_offset % stride
        };
        if offset + size > stride || view.byte_offset % width != 0 {
            return Err(invalid());
        }
        let length = self.count.checked_mul(stride).ok_or_else(invalid)?;
        let data = views[index]
            .get(self.byte_offset - offset..)
            .and_then(|b| b.get(..length))
            .ok_or_else(invalid)?;
        if self.component_type == 5126 {
            if self.normalized
                || data.chunks_exact(stride).any(|element| {
                    element[offset..offset + size]
                        .chunks_exact(4)
                        .any(|c| !f32::from_le_bytes(c.try_into().unwrap()).is_finite())
                })
            {
                return Err(invalid());
            }
        }
        if components != 1 || self.normalized || view.byte_stride.is_some() {
            return Ok(None);
        }
        let max = match self.component_type {
            5121 => data.iter().copied().max().map(usize::from),
            5123 => data
                .chunks_exact(2)
                .map(|b| u16::from_le_bytes(b.try_into().unwrap()) as usize)
                .max(),
            5125 => data.chunks_exact(4).map(super::read_u32).max(),
            _ => None,
        };
        Ok(max)
    }
}

impl Primitive {
    fn triangles(
        &self,
        doc: &Document,
        maxima: &[Option<usize>],
        quantized: bool,
    ) -> Result<usize, AppError> {
        if self.targets.is_some() || self.extensions.contains_key("KHR_draco_mesh_compression") {
            return Err(unsupported());
        }
        if self.material.is_some_and(|i| i >= doc.materials.len()) {
            return Err(invalid());
        }
        let position = self
            .attributes
            .get("POSITION")
            .and_then(|&i| doc.accessors.get(i))
            .ok_or_else(invalid)?;
        if position.shape != "VEC3"
            || !(position.component_type == 5126
                || (quantized && matches!(position.component_type, 5120..=5123)))
        {
            return Err(invalid());
        }
        for (name, &index) in &self.attributes {
            let attr = doc.accessors.get(index).ok_or_else(invalid)?;
            if attr.count != position.count
                || attr.component_type == 5125
                || (name == "NORMAL" && attr.shape != "VEC3")
                || (name == "TANGENT" && attr.shape != "VEC4")
                || (name.starts_with("TEXCOORD_") && attr.shape != "VEC2")
                || (name.starts_with("COLOR_") && !matches!(attr.shape.as_str(), "VEC3" | "VEC4"))
            {
                return Err(invalid());
            }
        }
        let count = if let Some(index) = self.indices {
            let max = maxima.get(index).copied().flatten().ok_or_else(invalid)?;
            if max >= position.count {
                return Err(invalid());
            }
            doc.accessors[index].count
        } else {
            position.count
        };
        match self.mode.unwrap_or(4) {
            4 if count >= 3 && count % 3 == 0 => Ok(count / 3),
            5 | 6 if count >= 3 => Ok(count - 2),
            0..=3 => Err(unsupported()),
            _ => Err(invalid()),
        }
    }
}

#[derive(Clone, Copy, Default)]
struct DrawCount {
    primitives: usize,
    triangles: usize,
}

impl DrawCount {
    fn add(&mut self, count: Self) -> Result<(), AppError> {
        self.primitives += count.primitives;
        self.triangles += count.triangles;
        if self.primitives > MAX_PRIMITIVES || self.triangles > MAX_TRIANGLES {
            return Err(too_large());
        }
        Ok(())
    }
}

fn check_scenes(doc: &Document, meshes: &[DrawCount]) -> Result<(), AppError> {
    // ノードの親は高々1つ。全ての根から反復的にたどり、未到達の閉路も拒否する。
    let mut has_parent = vec![false; doc.nodes.len()];
    for node in &doc.nodes {
        if node.skin.is_some() || node.extensions.contains_key("EXT_mesh_gpu_instancing") {
            return Err(unsupported());
        }
        for &child in &node.children {
            let flag = has_parent.get_mut(child).ok_or_else(invalid)?;
            if *flag {
                return Err(invalid());
            }
            *flag = true;
        }
    }
    let mut roots = vec![DrawCount::default(); doc.nodes.len()];
    let mut visited = 0;
    for (root, &parent) in has_parent.iter().enumerate() {
        if parent {
            continue;
        }
        let mut stack = vec![(root, 1)];
        while let Some((index, depth)) = stack.pop() {
            if depth > MAX_DEPTH {
                return Err(too_large());
            }
            visited += 1;
            let node = &doc.nodes[index];
            if let Some(mesh) = node.mesh {
                roots[root].add(*meshes.get(mesh).ok_or_else(invalid)?)?;
            }
            stack.extend(node.children.iter().map(|&child| (child, depth + 1)));
        }
    }
    if visited != doc.nodes.len() || doc.scene >= doc.scenes.len() {
        return Err(invalid());
    }
    // GLTFLoader は既定のシーン以外も構築する。共有メッシュは配置した回数で数える。
    let mut total = DrawCount::default();
    for (i, scene) in doc.scenes.iter().enumerate() {
        let mut count = DrawCount::default();
        for &root in &scene.nodes {
            if has_parent.get(root) != Some(&false) {
                return Err(invalid());
            }
            count.add(roots[root])?;
        }
        if i == doc.scene && count.triangles == 0 {
            return Err(unsupported());
        }
        total.add(count)?;
    }
    Ok(())
}

pub(super) fn validate(doc: &Document, views: &[&[u8]]) -> Result<(), AppError> {
    let mut budget = MAX_ACCESSOR_BYTES;
    let maxima = doc
        .accessors
        .iter()
        .map(|a| a.check(doc, views, &mut budget))
        .collect::<Result<Vec<_>, _>>()?;
    let quantized = doc
        .extensions_used
        .iter()
        .any(|e| e == "KHR_mesh_quantization");
    let mut meshes = Vec::with_capacity(doc.meshes.len());
    let mut total = DrawCount::default();
    for mesh in &doc.meshes {
        if mesh.primitives.is_empty() {
            return Err(invalid());
        }
        let mut count = DrawCount::default();
        for primitive in &mesh.primitives {
            count.add(DrawCount {
                primitives: 1,
                triangles: primitive.triangles(doc, &maxima, quantized)?,
            })?;
        }
        total.add(count)?;
        meshes.push(count);
    }
    check_scenes(doc, &meshes)
}
