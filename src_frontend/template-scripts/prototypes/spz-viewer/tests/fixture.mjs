import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";

// 傾いた環と小さな衛星で、回転・上下・前後の重なりを確認できる合成シーン。
function makeScene(version) {
  const points = [];
  function add(x, y, z, rgb, light) {
    const v = 0.92 * y - 0.39 * z;
    points.push({
      xyz: [0.94 * x - 0.34 * v, 0.34 * x + 0.94 * v, 0.39 * y + 0.92 * z],
      rgb: rgb.map((channel) => channel * light),
    });
  }

  // フィボナッチ格子で球面にほぼ等間隔に配置する。
  function sphere(n, radius, cx, cy, cz, color) {
    for (let i = 0; i < n; i++) {
      const y = 1 - (2 * i + 1) / n;
      const r = Math.sqrt(1 - y * y);
      const a = Math.PI * (3 - Math.sqrt(5)) * i;
      const x = r * Math.cos(a);
      const z = r * Math.sin(a);
      const light = 0.32 + 0.68 * Math.max(0, -0.55 * x + 0.63 * y + 0.54 * z);
      add(cx + radius * x, cy + radius * y, cz + radius * z, color(y), light);
    }
  }
  sphere(12000, 0.83, 0, 0, 0, (y) => {
    const band = Math.sin(16 * y + Math.sin(9 * y));
    return [60 + 30 * band, 188 + 40 * band, 235 + 15 * band];
  });
  sphere(560, 0.18, 0.88, 0.86, -0.24, () => [255, 130, 106]);
  // 遠景がある場合に被写体の近くから表示が始まるか確認する。
  if (version === 3) sphere(1200, 200, 0, 0, 0, () => [60, 40, 40]);
  for (let j = 0; j < 15; j++) {
    if (j === 9 || j === 10) continue;
    const radius = 1.08 + 0.033 * j;
    for (let i = 0; i < 320; i++) {
      const a = (2 * Math.PI * i) / 320;
      const color = j < 9 ? [255, 198, 100] : [255, 233, 191];
      add(radius * Math.cos(a), 0, radius * Math.sin(a), color, 0.86 - 0.14 * Math.cos(a));
    }
  }

  // SH 0次。属性ごとに位置・不透明度・色・対数スケール・回転を格納する。
  const n = points.length;
  const header = Buffer.alloc(version === 4 ? 32 : 16);
  header.write("NGSP");
  header.writeUInt32LE(version, 4);
  header.writeUInt32LE(n, 8);
  header[13] = 12; // 位置の小数部のビット数
  const positions = Buffer.alloc(9 * n);
  const alphas = Buffer.alloc(n, 245);
  const colors = Buffer.alloc(3 * n);
  const scales = Buffer.alloc(3 * n, Math.round(16 * (Math.log(0.021) + 10)));
  // 単位回転。v3以降の smallest-three では最大成分 w のインデックスを上位2ビットに置く。
  const rotations =
    version === 2 ? Buffer.alloc(3 * n, 128) : Buffer.alloc(4 * n, Buffer.from([0, 0, 0, 0xc0]));
  points.forEach(({ xyz, rgb }, i) => {
    for (let axis = 0; axis < 3; axis++) {
      const k = 3 * i + axis;
      positions.writeIntLE(Math.round(xyz[axis] * 4096), 3 * k, 3);
      colors[k] = Math.round(127.5 + ((rgb[axis] - 127.5) * 0.15) / 0.282095);
    }
  });
  return { header, streams: [positions, alphas, colors, scales, rotations] };
}

export function makeSpz(version = 2) {
  const { header, streams } = makeScene(version);
  return zlib.gzipSync(Buffer.concat([header, ...streams]));
}

export function makeSpzV4() {
  const { header, streams } = makeScene(4);
  header[15] = streams.length;
  header.writeUInt32LE(header.length, 16);
  const toc = Buffer.alloc(16 * streams.length);
  const frames = streams.map((stream, i) => {
    const frame = zlib.zstdCompressSync(stream);
    toc.writeBigUInt64LE(BigInt(frame.length), 16 * i);
    toc.writeBigUInt64LE(BigInt(stream.length), 16 * i + 8);
    return frame;
  });
  return Buffer.concat([header, toc, ...frames]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error("使用方法: node tests/fixture.mjs 出力先.spz");
  writeFileSync(process.argv[2], makeSpz(), { flag: "wx" });
}
