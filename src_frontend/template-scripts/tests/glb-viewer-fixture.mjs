import assert from "node:assert/strict";
import { BoxGeometry } from "three";

// 外部ファイルを使わず、UV と色を確認できる JPEG または PNG を埋め込んだ直方体を作る。
export async function makeGlb(page, mimeType = "image/jpeg", external = false) {
  const texture = await page.evaluate((mime) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ff00dc";
    ctx.fillRect(0, 0, 32, 32);
    ctx.fillStyle = "#ffcd00";
    ctx.fillRect(0, 0, 10, 32);
    return canvas.toDataURL(mime).split(",")[1];
  }, mimeType);
  const { position, normal, uv } = new BoxGeometry(2, 1, 1).toNonIndexed().attributes;
  const parts = [position, normal, uv].map((attr) => Buffer.from(attr.array.buffer));
  parts.push(Buffer.from(texture, "base64"));
  const bin = Buffer.concat(parts);
  let offset = 0;
  const doc = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, material: 0 }] },
    ],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } }],
    textures: [{ source: 0 }],
    images: [external ? { uri: "/external.jpg" } : { bufferView: 3, mimeType }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: parts.map((part) => {
      const view = { buffer: 0, byteOffset: offset, byteLength: part.length };
      offset += part.length;
      return view;
    }),
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: position.count,
        type: "VEC3",
        min: [-1, -0.5, -0.5],
        max: [1, 0.5, 0.5],
      },
      { bufferView: 1, componentType: 5126, count: normal.count, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: uv.count, type: "VEC2" },
    ],
  };
  const words = (...values) => Buffer.from(new Uint32Array(values).buffer);
  const chunk = (type, data, fill) => {
    const pad = Buffer.alloc((4 - (data.length % 4)) % 4, fill);
    return Buffer.concat([words(data.length + pad.length), Buffer.from(type), data, pad]);
  };
  const json = chunk("JSON", Buffer.from(JSON.stringify(doc)), 0x20);
  const body = chunk("BIN\0", bin, 0);
  return Buffer.concat([Buffer.from("glTF"), words(2, 12 + json.length + body.length), json, body]);
}

// WebGL の描画バッファは保持されないため、合成後の画面から中央付近だけを採取する。
export async function pixels(page) {
  // 本番CSP下のWebKitではスクリーンショット時のインラインスタイル挿入を避ける。
  const center = await page.evaluate(() => window.glbCenter);
  if (center) return center;
  const { x, y, width, height } = await page.locator("#view").boundingBox();
  const side = Math.floor(Math.min(width, height) * 0.54);
  const png = await page.screenshot({
    clip: { x: x + (width - side) / 2, y: y + (height - side) / 2, width: side, height: side },
  });
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = "data:image/png;base64," + base64;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0, 64, 64);
    return Array.from(ctx.getImageData(0, 0, 64, 64).data);
  }, png.toString("base64"));
}

export async function checkTexture(page) {
  const data = await pixels(page);
  let magenta = 0;
  for (let i = 0; i < data.length; i += 4) {
    const rb = Math.min(data[i], data[i + 2]);
    if (rb > 90 && data[i + 1] < rb * 0.7) magenta++;
  }
  assert.ok(magenta > 100, `埋め込みテクスチャの表示を確認できませんでした（${magenta} 画素）`);
  return data;
}

export async function moveCamera(page, touch, useWebkit) {
  const { x, y, width, height } = await page.locator("#view").boundingBox();
  const cx = x + width / 2;
  const cy = y + height / 2;
  if (!touch) {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 150, cy + 40, { steps: 6 });
    await page.mouse.up();
  } else if (useWebkit) {
    // Playwright WebKit のタッチ操作はタップのみ。複数指は Chrome で確認する。
    await page.tap("#zoom-in");
  } else {
    const session = await page.context().newCDPSession(page);
    const gesture = (type, ...dx) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: dx.map((x) => ({ x: cx + x, y: cy })),
      });
    await gesture("touchStart", 0);
    await gesture("touchMove", 130);
    await gesture("touchEnd");
    await gesture("touchStart", -90, 90);
    await gesture("touchMove", -150, 150);
    await gesture("touchEnd");
    await session.detach();
  }
}
