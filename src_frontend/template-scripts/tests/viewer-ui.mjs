import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const icon = await readFile(new URL("../../frontend/public/icon-192x192.png", import.meta.url));

export async function checkViewerUi(page, format) {
  assert.equal(await page.title(), `3D空間（${format}）| GeoCode-Web`);
  assert.equal(
    await page.locator("header, #app-icon, #fullscreen, #guide, #help, #manual").count(),
    0,
  );
  assert.equal(
    await page.locator("#info, #badge, #details").count(),
    0,
    "ファイル情報を表示しない",
  );
  const favicon = await page.locator('link[rel="icon"]').getAttribute("href");
  assert.ok(
    favicon === "data:image/png;base64," + icon.toString("base64"),
    "タブにアプリのアイコンを使う",
  );

  const close = page.getByRole("button", { name: "閉じる", exact: true });
  assert.ok(await close.isVisible());
  const { canvas, button, axes, tools, width, height } = await close.evaluate((el) => {
    const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect().toJSON();
    return {
      canvas: rect("#viewport canvas"),
      button: el.getBoundingClientRect().toJSON(),
      axes: rect("#axes"),
      tools: rect("#tools"),
      width: innerWidth,
      height: innerHeight,
    };
  });
  assert.deepEqual([canvas.left, canvas.top, canvas.right, canvas.bottom], [0, 0, width, height]);
  assert.ok(
    button.top >= 0 && button.top <= 24 && button.right <= width && button.right >= width - 24,
  );
  if (format === "GLB") assert.ok(axes.top >= button.bottom, "座標軸は閉じるボタンの下に表示する");
  assert.ok(tools.left >= 0 && tools.right <= width && tools.bottom <= height);
}
