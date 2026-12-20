// 開始画面の点群風の地形。ファイルの読み込み前には WebGL コンテキストを作らない。
export function drawTerrain(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const scale = Math.min(devicePixelRatio, 2);
  canvas.width = w * scale;
  canvas.height = h * scale;
  ctx.scale(scale, scale);
  let seed = 77;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const hill = (x: number) => Math.exp(-(x * x));
  const narrow = w / h < 0.9;
  const columns = Math.floor(w / (narrow ? 3.1 : 4.1));
  const rows = Math.floor(Math.min(h * 0.23, 200));
  const palette = ctx.createLinearGradient(0, 0, w, 0);
  palette.addColorStop(0, "#6076f9");
  palette.addColorStop(0.23, "#51bcff");
  palette.addColorStop(0.55, "#2789d6");
  palette.addColorStop(0.81, "#41e4cf");
  palette.addColorStop(1, "#44bfea");
  ctx.fillStyle = palette;
  for (let row = 0; row < rows; row++) {
    const z = row / rows;
    const depth = 0.58 + z * 0.65;
    const limit = Math.ceil((columns * 0.5) / depth);
    for (let col = -limit; col <= limit; col++) {
      const u = col / columns;
      const x = u * depth + 0.5;
      const peak =
        0.36 * hill((x - 0.09 - 0.06 * Math.sin(14 * z)) * 5.7) * hill((z - 0.42) * 5.6) +
        0.44 * hill((x - 0.86 + 0.07 * Math.cos(12 * z)) * 6.7) * hill((z - 0.34) * 5.3) +
        0.27 * hill((x - 0.97) * 4.4) * hill((z - 0.69) * 6.3);
      const ripples =
        Math.sin(11 * z + 17 * u) * 0.039 +
        Math.cos(19 * z - 12 * u) * 0.023 +
        Math.sin(75 * u + Math.cos(23 * z) * 3) * 0.011 +
        Math.cos(37 * z + 49 * u) * 0.017;
      const crest =
        peak * (1 + 0.08 * Math.sin(51 * u + 13 * z) + 0.035 * Math.cos(124 * u - 40 * z));
      const y = 0.71 + 0.31 * z ** 1.6 - (crest + ripples) * (narrow ? 0.53 : 1);
      const fade = Math.min(1, z * 5, (1 - z) * 3, (1 - y) * 6);
      const size = (narrow ? 1 : 1.3) * depth * (0.55 + random());
      const intensity = (0.23 + peak * 1.4 + 0.1 * Math.sin(z * 42 + u * 11)) * (0.26 + random());
      ctx.globalAlpha = Math.max(0, Math.min(1, fade * intensity));
      const scatter = random() < 0.065 ? 45 : 1.6;
      ctx.fillRect(
        x * w + (random() - 0.5) * scatter,
        y * h + (random() - 0.5) * scatter,
        size,
        size,
      );
    }
  }
}
