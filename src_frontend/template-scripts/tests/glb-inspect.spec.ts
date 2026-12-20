// @vitest-environment node
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { inspectGlb } from "../src/glb-viewer/inspect";
import { loadModel } from "../src/glb-viewer/model";
import { inspectGlbUpload } from "../src/media/model";

// 4頂点・6インデックスのモデル。BIN末尾2バイトは4バイト境界のパディング。
function model() {
  return {
    asset: { version: "2.0" },
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    buffers: [{ byteLength: 54 }],
    bufferViews: [
      { buffer: 0, byteLength: 48 },
      { buffer: 0, byteOffset: 48, byteLength: 6 },
    ],
    accessors: [
      { bufferView: 0, count: 4, type: "VEC3", componentType: 5126 },
      { bufferView: 1, count: 6, type: "SCALAR", componentType: 5121 },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  };
}

function glb(doc: object, binLength = 56) {
  const json = Buffer.from(JSON.stringify(doc));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const binStart = 20 + jsonLength;
  const bytes = Buffer.alloc(binStart + (binLength ? binLength + 8 : 0));
  bytes.write("glTF");
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(jsonLength, 12);
  bytes.write("JSON", 16);
  bytes.fill(0x20, 20, binStart);
  json.copy(bytes, 20);
  if (binLength) {
    bytes.writeUInt32LE(binLength, binStart);
    bytes.write("BIN", binStart + 4);
  }
  return bytes;
}

test("登録前はBIN全体を読み込まず、埋め込み画像の先頭を確認する", async () => {
  const bytes = glb({
    ...model(),
    images: [{ mimeType: "image/jpeg", bufferView: 0 }],
    textures: [{ source: 0 }],
  });
  const start = bytes.length - 56;
  const invalid = new File([bytes], "scan.glb");
  await assert.rejects(inspectGlbUpload(invalid), /JPEGまたはPNG/);
  bytes.write("ffd8ff", start, "hex");
  const file = new File([bytes], "Scan.GlB", { type: "application/octet-stream" });
  const slice = vi.spyOn(file, "slice");
  const full = vi.spyOn(file, "arrayBuffer");
  assert.deepEqual(await inspectGlbUpload(file), { triangles: 2, textures: 1 });
  assert.equal(full.mock.calls.length, 0);
  assert.deepEqual(slice.mock.calls, [
    [0, 20],
    [20, start],
    [start, start + 3],
  ]);
});

test("登録前の三角形数は既定シーン内の同一メッシュの配置数を反映し、循環参照は拒否する", async () => {
  const doc = {
    ...model(),
    scene: 1,
    scenes: [{ nodes: [1] }, { nodes: [0] }],
    nodes: [{ children: [1, 2] }, { mesh: 0 }, { mesh: 0 }, { mesh: 0 }],
  };
  const file = () => new File([glb(doc)], "scan.glb");
  assert.equal((await inspectGlbUpload(file())).triangles, 4);
  doc.nodes[0].children = [0];
  await assert.rejects(inspectGlbUpload(file()), /参照/);
});

test("登録用GLBで宣言長、BINの配置、外部参照、未対応の圧縮を検出する", async () => {
  const doc = model();
  const file = (bytes: Uint8Array) => new File([Uint8Array.from(bytes)], "scan.glb");
  await assert.rejects(inspectGlbUpload(file(glb(doc).subarray(0, -1))), /ファイルサイズ/);
  const wrongTag = glb(doc);
  wrongTag.write("DATA", wrongTag.length - 60);
  await assert.rejects(inspectGlbUpload(file(wrongTag)), /バイナリ/);
  for (const extra of [
    { animations: [{}] },
    { skins: [{}] },
    { extensionsUsed: ["EXT_mesh_gpu_instancing"] },
  ]) {
    await assert.rejects(
      inspectGlbUpload(file(glb({ ...doc, ...extra }))),
      /静止メッシュ|インスタンシング/,
    );
  }
  await assert.rejects(
    inspectGlbUpload(file(glb({ ...doc, images: [{ uri: "/image" }] }))),
    /外部/,
  );
  await assert.rejects(
    inspectGlbUpload(file(glb({ ...doc, extensionsUsed: ["KHR_draco_mesh_compression"] }))),
    /Draco/,
  );
  const embedded = glb(
    {
      ...doc,
      buffers: [
        {
          byteLength: 54,
          uri: "data:application/octet-stream;base64," + Buffer.alloc(54).toString("base64"),
        },
      ],
    },
    0,
  );
  assert.deepEqual(await inspectGlbUpload(file(embedded)), { triangles: 2, textures: 0 });
});

test("登録用GLBで元名・容量・JSON長を本体読み込み前に制限する", async () => {
  const data = glb(model());
  await inspectGlbUpload(new File([data], "室".repeat(96) + ".GLB"));
  for (const name of ["scan.spz", "scan.glb.zip", "室".repeat(97) + ".glb", "部\n屋.glb"])
    await assert.rejects(inspectGlbUpload(new File([data], name)), /拡張子|制御文字/);
  const large = new File([data], "scan.glb");
  Object.defineProperty(large, "size", { value: 100 * 1024 ** 2 + 1 });
  const slice = vi.spyOn(large, "slice");
  await assert.rejects(inspectGlbUpload(large), /100 MiB/);
  assert.equal(slice.mock.calls.length, 0);
  const jsonLength = 8 * 1024 ** 2 + 4;
  data.writeUInt32LE(20 + jsonLength, 8);
  data.writeUInt32LE(jsonLength, 12);
  const largeJson = new File([data], "scan.glb");
  Object.defineProperty(largeJson, "size", { value: 20 + jsonLength });
  await assert.rejects(inspectGlbUpload(largeJson), /8 MiB/);
});

test("インデックス、ストリップ、ファンを数え、点は除外する", () => {
  const doc = model();
  for (const mode of [5, 6, 0]) {
    const file = glb({
      ...doc,
      meshes: [
        { primitives: [doc.meshes[0].primitives[0], { attributes: { POSITION: 0 }, mode }] },
      ],
    });
    assert.equal(inspectGlb(file).triangles, mode === 0 ? 2 : 4);
  }
  const file = Buffer.concat([Buffer.alloc(5), glb(doc)]);
  assert.deepEqual(inspectGlb(file.subarray(5)), { triangles: 2, textures: 0 });
});

test("埋め込まれたバッファとテクスチャは別ファイルを要求しない", () => {
  const doc = {
    ...model(),
    buffers: [
      {
        byteLength: 54,
        uri: "data:application/octet-stream;base64," + Buffer.alloc(54).toString("base64"),
      },
    ],
    images: [{ uri: "data:image/png;base64,iVBORw0KGgo=" }],
    textures: [{ source: 0 }],
  };
  assert.deepEqual(inspectGlb(glb(doc, 0)), { triangles: 2, textures: 1 });
});

test("画像・バッファの外部URLや相対参照を拒否する", () => {
  for (const uri of ["https://example.com/photo.jpg", "mesh.bin", "file:///tmp/a", "blob:1", 123]) {
    const doc = model();
    assert.throws(() => inspectGlb(glb({ ...doc, images: [{ uri }] })), /外部ファイル/);
    assert.throws(
      () => inspectGlb(glb({ ...doc, buffers: [...doc.buffers, { byteLength: 8, uri }] })),
      /外部ファイル/,
    );
  }
});

test("埋め込み画像はJPEG・PNGに限定し、BINの画像形式と参照先を確認する", () => {
  const doc = model();
  for (const image of [
    { uri: "data:image/svg+xml;base64,PHN2Zy8+" },
    { uri: "data:image/png;base64,iVBORw0KGgo=", mimeType: "image/jpeg" },
    { bufferView: 3, mimeType: "image/jpeg" },
    { bufferView: 0, mimeType: "image/jpeg" },
    { bufferView: 0, mimeType: "image/webp" },
    { bufferView: 0, uri: "data:image/png;base64,iVBORw0KGgo=" },
    {},
  ])
    assert.throws(() => inspectGlb(glb({ ...doc, images: [image] })), /JPEGまたはPNG/);
  for (const [mimeType, magic] of [
    ["image/jpeg", "ffd8ff"],
    ["image/png", "89504e470d0a1a0a"],
  ] as const) {
    const file = glb({ ...doc, images: [{ mimeType, bufferView: 0 }] });
    file.write(magic, file.length - 56, "hex");
    assert.equal(inspectGlb(file).triangles, 2);
  }
  assert.throws(
    () =>
      inspectGlb(glb({ ...doc, buffers: [{ byteLength: 54, uri: "data:text/html;base64,AAAA" }] })),
    /バッファ/,
  );
});

test("GLBとglTFのバージョン、サイズ、JSONの破損を検出する", () => {
  const doc = model();
  assert.throws(() => inspectGlb(new Uint8Array(0)), /GLB形式/);
  assert.throws(() => inspectGlb(glb(doc).subarray(1)), /GLB形式/);
  assert.throws(() => inspectGlb(glb(doc).subarray(0, -1)), /ファイルサイズ/);
  for (const [offset, value, pattern] of [
    [4, 1, /バージョン/],
    [12, 0xffffffff, /データ長/],
    [16, 0, /モデル情報/],
    [20, 0, /JSON/],
  ] as const) {
    const file = glb(doc);
    file.writeUInt32LE(value, offset);
    assert.throws(() => inspectGlb(file), pattern);
  }
  doc.asset.version = "1.0";
  assert.throws(() => inspectGlb(glb(doc)), /glTF 2.0/);
});

test("BINの欠落、不整合、バッファ参照範囲の超過を検出する", () => {
  const doc = model();
  for (const size of [0, 52, 60]) assert.throws(() => inspectGlb(glb(doc, size)), /バイナリ/);
  doc.bufferViews[1].byteOffset = 49;
  assert.throws(() => inspectGlb(glb(doc)), /参照範囲/);
});

test("空のメッシュや巨大な属性配列を読み込まない", () => {
  const doc = model();
  assert.throws(() => inspectGlb(glb({ ...doc, meshes: [] })), /三角形/);
  doc.accessors[0].count = 100_000_000;
  assert.throws(() => inspectGlb(glb(doc)), /上限/);
});

test("GLTFLoaderで展開した共有画像を終了時とモデル検査失敗時に解放する", async () => {
  const close = vi.fn();
  class Bitmap {
    close = close;
  }
  vi.stubGlobal("ImageBitmap", Bitmap);
  vi.stubGlobal("createImageBitmap", async () => new Bitmap());
  vi.stubGlobal("self", globalThis);
  const doc = model();
  const data = (max: number) =>
    glb({
      ...doc,
      scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0 }, { mesh: 0 }],
      meshes: [{ primitives: [{ ...doc.meshes[0].primitives[0], material: 0 }] }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0 }],
      images: [{ uri: "data:image/png;base64,iVBORw0KGgo=" }],
      accessors: [{ ...doc.accessors[0], min: [0, 0, 0], max: [max, max, 0] }, doc.accessors[1]],
    }).buffer;
  try {
    const mesh = await loadModel(data(1), false);
    assert.equal(mesh.triangles, 4);
    mesh.dispose();
    mesh.dispose();
    assert.equal(close.mock.calls.length, 1);
    await assert.rejects(loadModel(data(0), false), /表示できるメッシュ/);
    assert.equal(close.mock.calls.length, 2);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("追加デコーダが必要な形式を明示し、フォールバックが使える場合は許可する", () => {
  for (const [extension, pattern] of [
    ["KHR_draco_mesh_compression", /Draco/],
    ["EXT_meshopt_compression", /Meshopt/],
    ["KHR_texture_basisu", /KTX2/],
  ] as const) {
    const doc = { ...model(), extensionsUsed: [extension] };
    assert.throws(() => inspectGlb(glb({ ...doc, extensionsRequired: [extension] })), pattern);
    if (extension === "KHR_draco_mesh_compression")
      assert.throws(() => inspectGlb(glb(doc)), pattern);
    else assert.equal(inspectGlb(glb(doc)).triangles, 2);
  }
});
