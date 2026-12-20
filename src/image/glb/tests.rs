use super::*;
use ::image::{DynamicImage, ImageFormat};
use serde_json::{Value, json};
use std::io::Cursor;

// 頂点は XYZ と 4 バイトの余白。インデックスは u8 × 3 で、BIN 末尾に 1 バイトの余白が付く。
fn triangle() -> (Value, Vec<u8>) {
    let mut bin: Vec<_> = [0f32, 0., 0., 0., 0.5, 0., 0., 0., 0., 0.75, 0., 0.]
        .into_iter()
        .flat_map(f32::to_le_bytes)
        .collect();
    bin.extend([0, 1, 2]);
    let doc = json!({
        "asset": {"version":"2.0"},
        "scene":0, "scenes":[{"nodes":[0]}], "nodes":[{"mesh":0}],
        "meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1}]}],
        "buffers":[{"byteLength":bin.len()}],
        "bufferViews":[
            {"buffer":0,"byteLength":48,"byteStride":16},
            {"buffer":0,"byteOffset":48,"byteLength":3}
        ],
        "accessors":[
            {"bufferView":0,"componentType":5126,"type":"VEC3","count":3,"min":[0,0,0],"max":[0.5,0.75,0]},
            {"bufferView":1,"componentType":5121,"type":"SCALAR","count":3}
        ]
    });
    (doc, bin)
}

fn glb(doc: &Value, bin: &[u8]) -> Vec<u8> {
    let mut out = b"glTF\x02\0\0\0\0\0\0\0".to_vec();
    for (tag, bytes, pad) in [
        (b"JSON", serde_json::to_vec(doc).unwrap(), b' '),
        (b"BIN\0", bin.to_vec(), 0),
    ] {
        if !bytes.is_empty() {
            let size = bytes.len().next_multiple_of(4);
            out.extend((size as u32).to_le_bytes());
            out.extend_from_slice(tag);
            out.extend_from_slice(&bytes);
            out.resize(out.len() + size - bytes.len(), pad);
        }
    }
    let size = out.len() as u32;
    out[8..12].copy_from_slice(&size.to_le_bytes());
    out
}

fn image_uri(format: ImageFormat, width: u32, height: u32) -> String {
    let mut bytes = Cursor::new(Vec::new());
    DynamicImage::new_rgb8(width, height)
        .write_to(&mut bytes, format)
        .unwrap();
    format!(
        "data:{};base64,{}",
        format.to_mime_type(),
        STANDARD.encode(bytes.into_inner())
    )
}

#[track_caller]
fn assert_invalid(bytes: &[u8], case: &str) {
    let result = validate_bytes(bytes);
    assert!(
        matches!(result, Err(AppError::BadRequest | AppError::Validation(_))),
        "{case}: {result:?}"
    );
}

#[track_caller]
fn assert_too_large(doc: &Value, bin: &[u8]) {
    let result = validate_bytes(&glb(doc, bin));
    assert!(
        matches!(result, Err(AppError::PayloadTooLarge(_))),
        "{result:?}"
    );
}

#[test]
fn accepts_indexed_bin_and_nonindexed_data_uri() {
    let (mut doc, bin) = triangle();
    validate_bytes(&glb(&doc, &bin)).unwrap();
    doc["meshes"][0]["primitives"][0]
        .as_object_mut()
        .unwrap()
        .remove("indices");
    doc["accessors"].as_array_mut().unwrap().pop();
    doc["bufferViews"].as_array_mut().unwrap().pop();
    let uri = format!(
        "data:application/octet-stream;base64,{}",
        STANDARD.encode(&bin[..48])
    );
    doc["buffers"][0] = json!({"byteLength":48,"uri":uri});
    validate_bytes(&glb(&doc, &[])).unwrap();
    doc["buffers"][0]["byteLength"] = json!(49);
    assert_invalid(&glb(&doc, &[]), "Base64復号後の長さ不一致");
    doc["buffers"][0]["uri"] = json!("data:application/octet-stream;base64,%%%");
    assert_invalid(&glb(&doc, &[]), "不正なBase64");
}

#[test]
fn rejects_corrupt_headers_chunks_and_truncation() {
    let (doc, bin) = triangle();
    let bytes = glb(&doc, &bin);
    let chunk = bytes.len() - bin.len().next_multiple_of(4) - 8;
    for end in [0, 11, 19, chunk, chunk + 7, bytes.len() - 1] {
        assert_invalid(&bytes[..end], "ファイルの途中で終了");
    }
    for offset in [0, 4, 8, 12, 16, 20, chunk, chunk + 4, bytes.len() - 1] {
        let mut bad = bytes.clone();
        bad[offset] ^= 1;
        assert_invalid(&bad, &format!("オフセット {offset}"));
    }
    assert_invalid(&glb(&doc, &[]), "BINなし");
    assert_invalid(&glb(&doc, &bin[..48]), "BINの長さ不足");
}

#[test]
fn validates_ranges_stride_and_node_graph() {
    let (doc, bin) = triangle();
    for (path, replacement) in [
        ("/asset/version", json!("1.0")),
        ("/scene", json!(1)),
        ("/scenes/0/nodes/0", json!(1)),
        ("/nodes/0/mesh", json!(1)),
        (
            "/nodes/0",
            json!({"mesh":0,"extensions":{"EXT_mesh_gpu_instancing":{}}}),
        ),
        ("/nodes", json!([{"mesh":0,"children":[1]}])),
        (
            "/nodes",
            json!([{"children":[1]},{"mesh":0,"children":[0]}]),
        ),
        ("/meshes/0/primitives/0/attributes/POSITION", json!(2)),
        ("/meshes/0/primitives/0/indices", json!(2)),
        ("/meshes/0/primitives/0/attributes", json!({})),
        (
            "/meshes/0/primitives/0",
            json!({"attributes":{"POSITION":0},"material":0}),
        ),
        ("/accessors/0/bufferView", json!(2)),
        ("/accessors/0/count", json!(4)),
        ("/accessors/0/min", json!([0, 0])),
        ("/accessors/0/max", json!([-1, 1, 0])),
        ("/bufferViews/0/buffer", json!(1)),
        ("/bufferViews/0/byteLength", json!(44)),
        ("/bufferViews/0/byteStride", json!(8)),
        ("/bufferViews/0/byteStride", json!(14)),
        ("/bufferViews/0/byteStride", json!(20)),
        ("/bufferViews/1/byteOffset", json!(49)),
    ] {
        let mut bad = doc.clone();
        *bad.pointer_mut(path).unwrap() = replacement.clone();
        assert_invalid(&glb(&bad, &bin), &format!("{path} = {replacement}"));
    }
    for component in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        let mut bad = bin.clone();
        bad[36..40].copy_from_slice(&component.to_le_bytes());
        assert_invalid(&glb(&doc, &bad), "有限値ではない頂点座標");
    }
    let mut bad = bin;
    bad[50] = 3;
    assert_invalid(&glb(&doc, &bad), "頂点範囲外のインデックス");
}

#[test]
fn accepts_embedded_jpeg_png_and_rejects_invalid_image_references() {
    let (mut doc, bin) = triangle();
    doc["textures"] = json!([{"source":0}]);
    for format in [ImageFormat::Jpeg, ImageFormat::Png] {
        doc["images"] = json!([{"uri":image_uri(format,2,2)}]);
        validate_bytes(&glb(&doc, &bin)).unwrap();
    }
    doc["textures"][0]["source"] = json!(1);
    assert_invalid(&glb(&doc, &bin), "参照先の画像なし");
    doc["textures"][0] = json!({"source":0,"sampler":0});
    assert_invalid(&glb(&doc, &bin), "参照先のサンプラーなし");
    doc["textures"][0] = json!({"source":0});
    doc["materials"] = json!([{"pbrMetallicRoughness":{"baseColorTexture":{"index":1}}}]);
    assert_invalid(&glb(&doc, &bin), "参照先のテクスチャなし");
    doc.as_object_mut().unwrap().remove("materials");
    for image in [
        json!({"uri":"data:image/svg+xml;base64,PHN2Zy8+"}),
        json!({"uri":"data:image/png;base64,iVBORw0KGgo="}),
        json!({"uri":image_uri(ImageFormat::Png,2,2),"mimeType":"image/jpeg"}),
        json!({"bufferView":2,"mimeType":"image/jpeg"}),
        json!({"bufferView":0,"mimeType":"image/png"}),
    ] {
        doc["images"][0] = image;
        assert_invalid(&glb(&doc, &bin), "不正な埋め込み画像");
    }
}

#[test]
fn rejects_external_resources_and_unsupported_decoders() {
    let (doc, bin) = triangle();
    for uri in [
        "https://example.org/x",
        "texture.jpg",
        "blob:1",
        "file:///a",
        "data:text/html;base64,AAAA",
    ] {
        let mut bad = doc.clone();
        bad["images"] = json!([{"uri":uri}]);
        assert_invalid(&glb(&bad, &bin), uri);
        let mut bad = doc.clone();
        bad["buffers"][0]["uri"] = json!(uri);
        assert_invalid(&glb(&bad, &[]), uri);
    }
    for extension in [
        "KHR_draco_mesh_compression",
        "EXT_meshopt_compression",
        "KHR_meshopt_compression",
        "KHR_texture_basisu",
    ] {
        let mut bad = doc.clone();
        bad["extensionsUsed"] = json!([extension]);
        if extension != "KHR_draco_mesh_compression" {
            validate_bytes(&glb(&bad, &bin)).unwrap();
            bad["extensionsRequired"] = json!([extension]);
        }
        assert_invalid(&glb(&bad, &bin), extension);
    }
}

#[test]
fn limits_json_geometry_and_scene_size() {
    let (doc, bin) = triangle();
    let mut oversized = doc.clone();
    oversized["accessors"][0]["count"] = json!(MAX_ACCESSOR_BYTES / 12 + 1);
    assert_too_large(&oversized, &bin);
    for (key, limit) in [("meshes", MAX_MESHES), ("nodes", MAX_NODES)] {
        let mut oversized = doc.clone();
        oversized[key] = Value::Array(vec![doc[key][0].clone(); limit + 1]);
        assert_too_large(&oversized, &bin);
    }
    let mut oversized = doc;
    oversized["extras"] = Value::String("x".repeat(MAX_JSON_BYTES));
    assert_too_large(&oversized, &bin);
}

#[test]
fn limits_texture_dimensions_and_total_pixels() {
    let (mut doc, bin) = triangle();
    doc["images"] = json!([{"uri":image_uri(ImageFormat::Png, MAX_IMAGE_SIDE+1, 1)}]);
    assert_too_large(&doc, &bin);
    let image = json!({"uri":image_uri(ImageFormat::Png,1024,1024)});
    doc["images"] = Value::Array(vec![image; (MAX_PIXELS / (1024 * 1024)) as usize + 1]);
    assert_too_large(&doc, &bin);
}

#[test]
fn counts_shared_geometry_once_per_placement() {
    let (mut doc, mut bin) = triangle();
    bin.truncate(48);
    bin.extend([0u8, 1, 2].repeat(1000));
    doc["buffers"][0]["byteLength"] = json!(bin.len());
    doc["bufferViews"][1]["byteLength"] = json!(3000);
    doc["accessors"][1]["count"] = json!(3000);
    doc["nodes"] = Value::Array(vec![json!({"mesh":0}); 10_001]);
    doc["scenes"][0]["nodes"] = json!((0..10_000).collect::<Vec<_>>());
    validate_bytes(&glb(&doc, &bin)).unwrap();
    doc["scenes"][0]["nodes"]
        .as_array_mut()
        .unwrap()
        .push(json!(10_000));
    assert_too_large(&doc, &bin);
}
