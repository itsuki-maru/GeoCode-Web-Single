const GLB = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const INVALID_IMAGE = "GLBの画像には埋め込みのJPEGまたはPNGを使用してください。";

interface GlbDocument {
  asset: { version: string };
  buffers: { byteLength: number; uri?: string }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number }[];
  images?: { uri?: string; mimeType?: string; bufferView?: number }[];
  textures?: unknown[];
  scene?: number;
  scenes?: { nodes: number[] }[];
  nodes?: { mesh?: number; children?: number[] }[];
  animations?: unknown[];
  skins?: unknown[];
  accessors: { count: number; type: string; componentType: number }[];
  meshes: {
    primitives: { attributes: { POSITION: number }; indices?: number; mode?: number }[];
  }[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
}

export function glbByteLength(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint = (at: number) => view.getUint32(at, true);
  if (bytes.length < 12 || uint(0) !== GLB) {
    throw new Error(
      "GLB形式を確認できません。Scaniverseのメッシュから書き出したGLBを選んでください。",
    );
  }
  if (uint(4) !== 2) throw new Error("GLBのバージョン2にのみ対応しています。");
  return uint(8);
}

function readChunks(bytes: Uint8Array) {
  if (glbByteLength(bytes) !== bytes.length)
    throw new Error("GLBのファイルサイズがヘッダーと一致しません。");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint = (at: number) => view.getUint32(at, true);

  let json: Uint8Array | undefined;
  let binary: Uint8Array | undefined;
  for (let at = 12; at < bytes.length;) {
    if (at + 8 > bytes.length) throw new Error("GLBのデータが途中で切れています。");
    const length = uint(at);
    const type = uint(at + 4);
    const end = at + 8 + length;
    if (length % 4 !== 0 || end > bytes.length) throw new Error("GLBのデータ長が不正です。");
    if (type === JSON_CHUNK) {
      if (at !== 12) throw new Error("GLBのJSONの配置が不正です。");
      json = bytes.subarray(at + 8, end);
    } else if (type === BIN_CHUNK) {
      if (binary || !length) throw new Error("GLBのバイナリデータが不正です。");
      binary = bytes.subarray(at + 8, end);
    }
    at = end;
  }
  if (!json) throw new Error("GLBにモデル情報がありません。");
  return { doc: parseDocument(json), binary };
}

function parseDocument(json: Uint8Array): GlbDocument {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json));
  } catch {
    throw new Error("GLBのモデル情報（JSON）を読み取れません。");
  }
}

interface BinaryChunk {
  length: number;
  checkImage: (offset: number, prefix: number[]) => void;
}

function checkResources(doc: GlbDocument, binary?: BinaryChunk) {
  // GLTFLoader は GLB 内の URI も解決する。画像・バッファともに端末外や別ファイルを参照させない。
  for (const list of [doc.buffers, doc.images ?? []]) {
    for (const resource of list) {
      if (!resource) throw new Error("GLBの画像またはバッファ情報が不正です。");
      const uri = resource.uri;
      if (uri !== undefined && (typeof uri !== "string" || !/^data:/i.test(uri))) {
        throw new Error(
          "外部ファイルを参照しています。画像と形状を埋め込んだGLBを選んでください。",
        );
      }
    }
  }
  for (const [index, buffer] of doc.buffers.entries()) {
    const length = buffer.byteLength;
    if (!Number.isSafeInteger(length) || length <= 0)
      throw new Error("GLBのバッファ長が不正です。");
    if (
      buffer.uri !== undefined &&
      !/^data:application\/(octet-stream|gltf-buffer);base64,./i.test(buffer.uri)
    ) {
      throw new Error("GLBの埋め込みバッファの形式が不正です。");
    }
    if (
      buffer.uri === undefined &&
      (index !== 0 || !binary || length > binary.length || binary.length - length > 3)
    ) {
      throw new Error("GLBのバイナリデータが不足しているか、サイズが一致しません。");
    }
  }
  for (const view of doc.bufferViews ?? []) {
    const start = view?.byteOffset ?? 0;
    const buffer = doc.buffers[view?.buffer];
    if (
      !buffer ||
      !Number.isSafeInteger(view.buffer) ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isSafeInteger(view.byteLength) ||
      view.byteLength <= 0 ||
      start + view.byteLength > buffer.byteLength
    ) {
      throw new Error("GLBのバッファ参照範囲が不正です。");
    }
  }
  for (const image of doc.images ?? []) {
    if (image.uri !== undefined) {
      const match = /^data:(image\/(?:jpeg|png));base64,./i.exec(image.uri);
      if (
        !match ||
        image.bufferView !== undefined ||
        (image.mimeType !== undefined && image.mimeType !== match[1]?.toLowerCase())
      )
        throw new Error(INVALID_IMAGE);
      continue;
    }
    if (image.bufferView === undefined || !Number.isSafeInteger(image.bufferView))
      throw new Error(INVALID_IMAGE);
    const view = doc.bufferViews?.[image.bufferView];
    if (!view || (image.mimeType !== "image/jpeg" && image.mimeType !== "image/png"))
      throw new Error(INVALID_IMAGE);

    // BIN に格納された画像はデコード前にシグネチャと指定形式の一致を確認する。
    if (binary && doc.buffers[view.buffer]?.uri === undefined) {
      const offset = view.byteOffset ?? 0;
      const prefix =
        image.mimeType === "image/jpeg"
          ? [0xff, 0xd8, 0xff]
          : [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10];
      if (view.byteLength < prefix.length) throw new Error(INVALID_IMAGE);
      binary.checkImage(offset, prefix);
    }
  }
}

// GLTFLoader はバッファを持たないアクセサでも宣言された長さの配列を確保する。
// ファイル容量とは別に、属性とインデックスの合計を512 MiBまでとする。
const components: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};
const componentBytes: Record<number, number> = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
};

// 同じメッシュの配置数を含め、ビューアが表示する既定シーンの三角形を数える。
function sceneTriangles(doc: GlbDocument, perMesh: number[]) {
  const roots = doc.scenes?.[doc.scene ?? 0]?.nodes;
  if (!Array.isArray(roots) || !Array.isArray(doc.nodes))
    throw new Error("GLBに表示できるシーンがありません。");
  const nodes = doc.nodes;
  const seen = new Set<number>();
  let total = 0;
  function visit(index: number, depth: number) {
    const node = nodes[index];
    if (!Number.isSafeInteger(index) || !node || seen.has(index))
      throw new Error("GLBのシーンの参照が不正です。");
    if (depth > 128) throw new Error("GLBの階層は128段までです。");
    seen.add(index);
    if (node.mesh !== undefined) {
      const count = perMesh[node.mesh];
      if (!Number.isSafeInteger(node.mesh) || count === undefined)
        throw new Error("GLBのメッシュ参照が不正です。");
      total += count;
    }
    if (node.children !== undefined) {
      if (!Array.isArray(node.children)) throw new Error("GLBの階層情報が不正です。");
      for (const child of node.children) visit(child, depth + 1);
    }
  }
  for (const root of roots) visit(root, 1);
  return total;
}

function countTriangles(doc: GlbDocument, upload: boolean) {
  let total = 0;
  for (const attr of doc.accessors) {
    const size = (components[attr?.type] ?? 0) * (componentBytes[attr?.componentType] ?? 0);
    if (!size || !Number.isSafeInteger(attr.count) || attr.count <= 0) {
      throw new Error("GLBの頂点やインデックスの情報が不正です。");
    }
    total += attr.count * size;
    if (total > 512 * 1024 ** 2)
      throw new Error("頂点などのデータ量が上限（512 MiB）を超えています。");
  }

  const perMesh = doc.meshes.map((mesh) => {
    let triangles = 0;
    if (!Array.isArray(mesh?.primitives)) throw new Error("GLBのメッシュ情報が不正です。");
    for (const part of mesh.primitives) {
      const position = doc.accessors[part?.attributes?.POSITION];
      const elements = part?.indices === undefined ? position : doc.accessors[part.indices];
      if (!position || !elements) throw new Error("GLBの頂点またはインデックスが見つかりません。");
      const mode = part.mode ?? 4;
      if (mode === 4) triangles += Math.floor(elements.count / 3);
      if (mode === 5 || mode === 6) triangles += Math.max(0, elements.count - 2);
    }
    return triangles;
  });
  const definitions = perMesh.reduce((total, count) => total + count, 0);
  const triangles = upload ? sceneTriangles(doc, perMesh) : definitions;
  if (upload && Math.max(definitions, triangles) > 10_000_000)
    throw new Error("GLBの三角形数は1,000万以下にしてください。");
  if (!triangles) throw new Error("表示できる三角形がありません。メッシュのGLBを選んでください。");
  return triangles;
}

function inspectDocument(doc: GlbDocument, binary?: BinaryChunk, upload = false) {
  if (doc?.asset?.version !== "2.0") throw new Error("glTF 2.0形式のGLBを選んでください。");
  if (
    ![
      doc.buffers,
      doc.accessors,
      doc.meshes,
      doc.bufferViews ?? [],
      doc.images ?? [],
      doc.textures ?? [],
      doc.extensionsUsed ?? [],
      doc.extensionsRequired ?? [],
    ].every(Array.isArray)
  ) {
    throw new Error("GLBのモデル情報が不足しているか、形式が不正です。");
  }

  const required = doc.extensionsRequired ?? [];
  if (upload) {
    if (doc.animations?.length || doc.skins?.length)
      throw new Error("アニメーションやスキンを含まない静止メッシュのGLBを選んでください。");
    if ([...required, ...(doc.extensionsUsed ?? [])].includes("EXT_mesh_gpu_instancing"))
      throw new Error("GPUインスタンシングを使用したGLBの登録には未対応です。");
  }
  // Three.js は Draco が extensionsUsed にあるだけでもデコーダを要求する。
  if ([...required, ...(doc.extensionsUsed ?? [])].includes("KHR_draco_mesh_compression")) {
    throw new Error("Draco圧縮には未対応です。圧縮せずに書き出したGLBを選んでください。");
  }
  if (
    required.includes("EXT_meshopt_compression") ||
    required.includes("KHR_meshopt_compression")
  ) {
    throw new Error("Meshopt圧縮には未対応です。圧縮せずに書き出したGLBを選んでください。");
  }
  if (required.includes("KHR_texture_basisu")) {
    throw new Error("KTX2圧縮には未対応です。画像がJPEGまたはPNGのGLBを選んでください。");
  }
  checkResources(doc, binary);
  return { triangles: countTriangles(doc, upload), textures: doc.textures?.length ?? 0 };
}

/** ビューアでは取得済みのバイト列を検査し、ジオメトリ・画像のデコードは GLTFLoader に委ねる。 */
export function inspectGlb(bytes: Uint8Array) {
  const { doc, binary } = readChunks(bytes);
  return inspectDocument(
    doc,
    binary && {
      length: binary.length,
      checkImage(offset, prefix) {
        if (!prefix.every((b, i) => binary[offset + i] === b)) throw new Error(INVALID_IMAGE);
      },
    },
  );
}

/** 登録時は巨大なBINをメモリに載せず、JSONと埋め込み画像の先頭だけを読む。 */
export async function inspectGlbFile(file: File) {
  const header = await file.slice(0, 20).arrayBuffer();
  if (glbByteLength(new Uint8Array(header)) !== file.size)
    throw new Error("GLBのファイルサイズがヘッダーと一致しません。");
  const view = new DataView(header);
  if (view.byteLength < 20 || view.getUint32(16, true) !== JSON_CHUNK)
    throw new Error("GLBにモデル情報がありません。");
  const length = view.getUint32(12, true);
  const end = 20 + length;
  if (!length || length % 4 || end > file.size) throw new Error("GLBのデータ長が不正です。");
  if (length > 8 * 1024 ** 2) throw new Error("GLBのモデル情報（JSON）は8 MiB以下にしてください。");

  const metadata = await file.slice(20, end + 8).arrayBuffer();
  const doc = parseDocument(new Uint8Array(metadata, 0, length));
  if ((doc?.images?.length ?? 0) > 256 || (doc?.textures?.length ?? 0) > 256)
    throw new Error("GLBの画像とテクスチャはそれぞれ256件以下にしてください。");
  if (doc?.meshes?.length > 4096 || (doc?.nodes?.length ?? 0) > 16384)
    throw new Error("GLBのメッシュは4,096件、ノードは16,384件以下にしてください。");
  if (end === file.size) return inspectDocument(doc, undefined, true);

  const bin = new DataView(metadata, length);
  const start = end + 8;
  const size = file.size - start;
  if (
    size <= 0 ||
    size % 4 ||
    bin.getUint32(4, true) !== BIN_CHUNK ||
    bin.getUint32(0, true) !== size
  )
    throw new Error("GLBのバイナリデータが不正です。");
  const images: { offset: number; prefix: number[] }[] = [];
  const info = inspectDocument(
    doc,
    {
      length: size,
      checkImage: (offset, prefix) => images.push({ offset, prefix }),
    },
    true,
  );
  await Promise.all(
    images.map(async ({ offset, prefix }) => {
      const at = start + offset;
      const bytes = new Uint8Array(await file.slice(at, at + prefix.length).arrayBuffer());
      if (!prefix.every((b, i) => bytes[i] === b)) throw new Error(INVALID_IMAGE);
    }),
  );
  return info;
}
