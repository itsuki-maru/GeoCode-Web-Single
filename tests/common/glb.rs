use serde_json::Value;
use std::io::Cursor;

// 頂点・UV・インデックス・PNG テクスチャを 1 個の BIN チャンクに格納する。
pub fn triangle_glb(edit: impl FnOnce(&mut Value)) -> Vec<u8> {
    let mut bin: Vec<u8> = [
        0f32, 0., 0., 1., 0., 0., 0., 1., 0., // POSITION
        0., 0., 1., 0., 0., 1., // TEXCOORD_0
    ]
    .into_iter()
    .flat_map(f32::to_le_bytes)
    .collect();
    bin.extend([0, 0, 1, 0, 2, 0, 0, 0]); // u16 × 3 と 2 バイトのパディング
    let mut image = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(2, 2)
        .write_to(&mut image, image::ImageFormat::Png)
        .unwrap();
    let image = image.into_inner();
    bin.extend_from_slice(&image);
    let mut doc = serde_json::json!({
        "asset": {"version":"2.0"},
        "scene": 0, "scenes": [{"nodes":[0]}], "nodes": [{"mesh":0}],
        "meshes": [{"primitives":[{"attributes":{"POSITION":0,"TEXCOORD_0":1},"indices":2,"material":0}]}],
        "materials": [{"pbrMetallicRoughness":{"baseColorTexture":{"index":0}}}],
        "textures": [{"source":0}],
        "images": [{"mimeType":"image/png","bufferView":3}],
        "buffers": [{"byteLength":bin.len()}],
        "bufferViews": [
            {"buffer":0,"byteLength":36},
            {"buffer":0,"byteOffset":36,"byteLength":24},
            {"buffer":0,"byteOffset":60,"byteLength":6},
            {"buffer":0,"byteOffset":68,"byteLength":image.len()}
        ],
        "accessors": [
            {"bufferView":0,"componentType":5126,"type":"VEC3","count":3,"min":[0,0,0],"max":[1,1,0]},
            {"bufferView":1,"componentType":5126,"type":"VEC2","count":3},
            {"bufferView":2,"componentType":5123,"type":"SCALAR","count":3}
        ]
    });
    edit(&mut doc);
    let mut json = serde_json::to_vec(&doc).unwrap();
    json.resize(json.len().next_multiple_of(4), b' ');
    bin.resize(bin.len().next_multiple_of(4), 0);
    let mut data = b"glTF".to_vec();
    data.extend(2u32.to_le_bytes());
    data.extend(((28 + json.len() + bin.len()) as u32).to_le_bytes());
    for (tag, chunk) in [(b"JSON", json), (b"BIN\0", bin)] {
        data.extend((chunk.len() as u32).to_le_bytes());
        data.extend_from_slice(tag);
        data.extend(chunk);
    }
    data
}
