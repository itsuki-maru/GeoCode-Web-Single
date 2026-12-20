// 同梱モデルもファイル選択時と同じ経路で GLTFLoader に渡す。生成処理はビルド時のみ。
import {
  BoxGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Scene,
  TorusGeometry,
} from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";

function coffeeShop() {
  const scene = new Scene();
  const box = new BoxGeometry();
  const round = new CylinderGeometry(1, 1, 1, 24);
  const leaf = new DodecahedronGeometry();
  const materials = new Map();
  const ink = 0x243444,
    teal = 0x15585b,
    metal = 0x306b6e,
    wood = 0x94512f,
    oak = 0xd99855;
  const glass = 0x36556a,
    paper = 0xfff0cc,
    wall = 0xffdfa8,
    orange = 0xe6552c;
  const greens = [0x4e8958, 0x85ad48, 0x427f57, 0x97bb52];
  function place(shape, color, x, y, z, w, h, d, parent = scene) {
    if (!materials.has(color))
      materials.set(color, new MeshStandardMaterial({ color, roughness: 0.86 }));
    const mesh = new Mesh(shape, materials.get(color));
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    parent.add(mesh);
    return mesh;
  }
  function block(...args) {
    return place(box, ...args);
  }
  function disk(color, x, y, z, r, h) {
    return place(round, color, x, y, z, r, h, r);
  }

  // 石畳と漆喰の壁
  block(0x606674, 0, -0.19, 0, 5.99, 0.2, 4.99);
  for (let i = 0; i < 12; i++)
    for (let j = 0; j < 10; j++) {
      if (i >= 2 && i <= 8 && j >= 2 && j <= 6) continue;
      block(
        [0xddd3c4, 0xd1c8b8, 0xe4d8c2][(i * 7 + j * j) % 3],
        i * 0.5 - 2.75,
        -0.055,
        j * 0.5 - 2.25,
        0.492,
        0.11,
        0.492,
      );
    }
  block(wall, -0.2, 1.36, -0.42, 3.8, 2.72, 2.9);
  block(teal, -0.2, 0.14, -0.42, 3.88, 0.28, 2.98);
  for (const x of [-2.1, 1.7])
    for (const z of [-1.87, 1.03]) block(teal, x, 1.36, z, 0.12, 2.72, 0.12);
  // 切妻屋根、板金の継ぎ目、煙突
  const gable = new CylinderGeometry(1, 1, 1, 3, 1, false, Math.PI / 2);
  place(gable, wall, -0.2, 2.94, -0.42, 0.66, 3.8, 1.68).rotation.z = Math.PI / 2;
  for (const s of [-1, 1]) {
    const pitch = s * 0.51;
    const z = -0.42 + s * 0.84;
    block(teal, -0.2, 3.14, z, 4.35, 0.13, 1.96).rotation.x = pitch;
    for (let i = -8; i <= 8; i++)
      block(metal, -0.2 + i * 0.265, 3.21, z + s * 0.034, 0.029, 0.06, 1.96).rotation.x = pitch;
    for (const x of [-2.39, 1.99])
      block(0x124547, x, 3.135, z, 0.065, 0.2, 2.01).rotation.x = pitch;
    block(ink, -0.2, 2.61, -0.42 + s * 1.705, 4.45, 0.09, 0.11);
  }
  block(metal, -0.2, 3.65, -0.42, 4.43, 0.11, 0.14);
  block(0xb2583c, -1.48, 3.36, -0.84, 0.42, 0.94, 0.43);
  for (const y of [3.16, 3.37, 3.58, 3.79]) block(0xf3986c, -1.48, y, -0.84, 0.43, 0.033, 0.44);
  block(ink, -1.48, 3.89, -0.84, 0.53, 0.15, 0.54);
  // 正面の木製ドアとショーウィンドウ
  function windowFrame(x, y, w, h, n, parent = scene) {
    const pane = (c, dx, dy, dz, a, b, d) => block(c, x + dx, y + dy, 1.07 + dz, a, b, d, parent);
    pane(wood, 0, 0, 0, w, h, 0.11);
    pane(glass, 0, 0, 0.065, w - 0.12, h - 0.13, 0.04);
    pane(ink, 0, h * 0.32, 0.09, w - 0.07, 0.066, 0.04);
    for (let i = 1; i < n; i++) pane(oak, w * (i / n - 0.5), 0, 0.09, 0.043, h - 0.1, 0.05);
    pane(oak, 0, -h * 0.5, 0.035, w + 0.09, 0.075, 0.23);
  }
  windowFrame(-1.34, 1, 0.93, 1.95, 2);
  block(wood, -1.34, 0.37, 1.18, 0.91, 0.56, 0.068);
  for (const x of [-1.53, -1.15]) block(oak, x, 0.37, 1.22, 0.31, 0.39, 0.033);
  block(0xffc05d, -1, 0.88, 1.24, 0.042, 0.26, 0.055);
  block(0xa69482, -1.34, 0.067, 1.31, 1.15, 0.133, 0.55);
  windowFrame(0.39, 1.16, 2.07, 1.43, 4);
  for (let i = 0; i < 11; i++) block(wood, -0.56 + 0.19 * i, 0.24, 1.1, 0.16, 0.36, 0.1);
  const side = new Group();
  side.rotation.y = Math.PI / 2;
  side.position.set(0.67, 0, -0.43);
  scene.add(side);
  windowFrame(0, 1.42, 1.85, 1.31, 3, side);
  for (let i = 0; i < 4; i++)
    place(
      round,
      i % 2 ? paper : teal,
      1.72 + i * 0.025,
      2.68,
      -0.42,
      0.32 - 0.049 * i,
      0.048,
      0.32 - 0.049 * i,
    ).rotation.z = Math.PI / 2;
  block(wood, 1.82, 2.68, -0.42, 0.05, 0.37, 0.026);
  block(wood, 1.82, 2.68, -0.42, 0.05, 0.026, 0.37);

  // ファサードの立体文字。外部フォントは不要。
  block(teal, -0.2, 2.3, 1.1, 3.71, 0.56, 0.23);
  const letters = {
    C: [
      [1, 0, 0, 0],
      [0, 0, 0, 2],
      [0, 2, 1, 2],
    ],
    O: [
      [1, 0, 0, 0],
      [0, 0, 0, 2],
      [0, 2, 1, 2],
      [1, 0, 1, 2],
    ],
    F: [
      [0, 0, 0, 2],
      [0, 2, 1, 2],
      [0, 1, 0.8, 1],
    ],
  };
  letters.E = [...letters.F, [0, 0, 1, 0]];
  [..."COFFEE"].forEach((char, i) => {
    for (const [x, y, u, v] of letters[char])
      block(
        paper,
        -1.02 + i * 0.3 + (x + u) * 0.07,
        2.14 + (y + v) * 0.065,
        1.24,
        Math.abs(u - x) * 0.14 + 0.045,
        Math.abs(v - y) * 0.13 + 0.046,
        0.057,
      );
  });
  for (let i = 0; i < 15; i++) {
    const x = -1.95 + i * 0.25,
      c = i % 2 ? paper : orange;
    block(c, x, 1.93, 1.389, 0.25, 0.067, 0.69).rotation.x = 0.34;
    block(c, x, 1.745, 1.701, 0.25, 0.15, 0.059);
    place(round, c, x, 1.69, 1.7, 0.125, 0.059, 0.107).rotation.x = Math.PI / 2;
  }
  // 植栽、鉢、花箱
  function bush(x, y, z, r) {
    for (let i = 0; i < 6; i++) {
      const a = i * 2.4;
      place(
        leaf,
        greens[i % 4],
        x + Math.cos(a) * r * 0.53,
        y + i * r * 0.14,
        z + Math.sin(a) * r * 0.46,
        r * 0.69,
        r * 0.68,
        r * 0.75,
      ).rotation.y = a;
    }
  }
  function pot(x, z, r) {
    disk(0xc25b37, x, r * 0.69, z, r, r * 1.38);
    disk(0xef8754, x, r * 1.29, z, r * 1.13, r * 0.34);
    bush(x, r * 2, z, r * 1.17);
  }
  pot(-0.54, 1.44, 0.185);
  pot(1.56, 1.43, 0.235);
  pot(2.26, -1.77, 0.3);
  block(wood, 1.97, 0.6, -0.43, 0.38, 0.3, 1.95);
  for (let i = 0; i < 7; i++) {
    const z = -1.23 + i * 0.266;
    bush(1.99, 0.83, z, 0.191);
    place(leaf, i % 2 ? 0xffcf4a : orange, 2.127, 1.01, z, 0.102, 0.12, 0.11);
  }
  for (const [x, z, h] of [
    [-2.44, 1.39, 2.25],
    [2.42, -1.14, 2.03],
  ]) {
    disk(0x645646, x, 0.11, z, 0.38, 0.22);
    disk(wood, x, h / 2, z, 0.089, h);
    for (const s of [-1, 1]) {
      disk(wood, x + s * 0.134, h * 0.778, z, 0.061, h * 0.48).rotation.z = -s * 0.42;
      bush(x + s * 0.241, h, z, 0.479);
    }
    bush(x, h + 0.54, z, 0.448);
    bush(x, 0.341, z, 0.345);
  }
  // テラス席と黒板
  function table(x, z, r, h, c) {
    disk(ink, x, h / 2, z, 0.041, h);
    disk(ink, x, 0.04, z, 0.153, 0.062);
    disk(c, x, h, z, r, 0.065);
  }
  table(0.4, 1.93, 0.373, 0.637, oak);
  for (const x of [-0.17, 0.97]) {
    table(x, 2.03, 0.201, 0.364, teal);
    const sign = x < 0.4 ? -1 : 1;
    block(teal, x + sign * 0.157, 0.569, 2.03, 0.065, 0.382, 0.341);
  }
  disk(paper, 0.4, 0.68, 1.93, 0.136, 0.019);
  disk(0xffffff, 0.4, 0.75, 1.93, 0.081, 0.121);
  disk(wood, 0.4, 0.813, 1.93, 0.065, 0.007);
  place(new TorusGeometry(0.05, 0.014, 6, 12), paper, 0.48, 0.75, 1.93, 1, 1, 1);
  for (const s of [-1, 1])
    block(oak, 2.27, 0.45, 1.23 + s * 0.134, 0.59, 0.94, 0.074).rotation.x = -s * 0.28;
  block(ink, 2.27, 0.5, 1.4, 0.484, 0.66, 0.066).rotation.x = -0.28;
  for (let i = 0; i < 4; i++)
    block(paper, 2.27, 0.68 - i * 0.105, 1.396 + i * 0.031, i % 2 ? 0.24 : 0.34, 0.023, 0.023);
  return scene;
}

export async function makeSample() {
  // Three.js のエクスポーターがブラウザ用の FileReader に渡す Blob を Node で読む。
  globalThis.FileReader = class {
    async readAsArrayBuffer(blob) {
      this.result = await blob.arrayBuffer();
      this.onloadend();
    }
  };
  const data = await new GLTFExporter().parseAsync(coffeeShop(), { binary: true, trs: true });
  return Buffer.from(data);
}
