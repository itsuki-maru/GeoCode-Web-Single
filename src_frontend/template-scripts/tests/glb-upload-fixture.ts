// PC・モバイルの登録画面で実際のGLB検査を通すための三角形モデル。
export function glbFile(type = "", name = "室内.GlB") {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: positions.byteLength }],
    bufferViews: [{ buffer: 0, byteLength: positions.byteLength }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        type: "VEC3",
        count: 3,
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
    ],
  });
  const padded = json.padEnd(Math.ceil(json.length / 4) * 4, " ");
  const length = 20 + padded.length + 8 + positions.byteLength;
  const header = new Uint32Array([0x46546c67, 2, length, padded.length, 0x4e4f534a]);
  const bin = new Uint32Array([positions.byteLength, 0x004e4942]);
  return new File([header, padded, bin, positions], name, { type });
}
