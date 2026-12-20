import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { test } from "node:test";
import { chromium, webkit } from "playwright";
import { createViewerServer } from "../serve.mjs";
import { makeSpz, makeSpzV4 } from "./fixture.mjs";

const output = "dist/checks";
const fileUrl = new URL("../dist/index.html", import.meta.url).href;
const file = { name: "検証用.SPZ", mimeType: "application/octet-stream", buffer: makeSpz() };

async function expectViewer(page) {
  await page.waitForFunction(
    () => document.body.dataset.mode === "view" || !document.querySelector("#error").hidden,
  );
  const error = await page.locator("#error").textContent();
  assert.equal(error, "");
  await page.waitForFunction(() => {
    const canvas = document.querySelector("#viewport canvas");
    return canvas && canvas.width > 0;
  });
}

// 描画領域中央のスクリーンショットにサンプルの水色が現れるまで待つ。
// WebGLの描画バッファはフレームごとに破棄されるため画面側の画素を調べる。
async function planetPixels(page) {
  const { width, height } = page.viewportSize();
  const data = await page.screenshot({
    clip: { x: width / 2 - 110, y: height / 2 - 90, width: 220, height: 220 },
  });
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = "data:image/png;base64," + base64;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 100;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0, 100, 100);
    const bytes = context.getImageData(0, 0, 100, 100).data;
    let count = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      if (bytes[i + 2] > 80 && bytes[i + 2] > bytes[i] * 2) count++;
    }
    return count;
  }, data.toString("base64"));
}

async function verifyRender(page, name) {
  await expectViewer(page);
  const until = Date.now() + 12000;
  let pixels = 0;
  do {
    pixels = await planetPixels(page);
    if (pixels > 500) break;
  } while (Date.now() < until);
  await page.screenshot({ path: `${output}/${name}.png` });
  assert.ok(pixels > 500, `描画を確認できませんでした (${pixels} pixels)`);
}

test("スタンドアロン HTML と LAN 用配信で SPZ を閲覧する", async (t) => {
  await mkdir(output, { recursive: true });
  const server = createViewerServer().listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/`;
  assert.equal((await fetch(url + "package.json")).status, 404);
  assert.equal((await fetch(url, { method: "POST" })).status, 405);

  const useWebkit = process.env.SPZ_WEBKIT === "1";
  const browser = useWebkit
    ? await webkit.launch()
    : await chromium.launch({
        channel: "chrome",
        headless: true,
        args: ["--enable-unsafe-swiftshader"],
      });
  t.after(() => browser.close());
  for (const touch of [false, true]) {
    const name = (useWebkit ? "webkit-" : "") + (touch ? "tablet" : "desktop");
    const viewport = touch ? { width: 820, height: 1180 } : { width: 1360, height: 840 };
    const page = await browser.newPage({ viewport, isMobile: touch, hasTouch: touch });
    const errors = [];
    const requests = [];
    page.on("pageerror", (error) => {
      console.warn(error.message);
      errors.push(error.message);
    });
    page.on("console", (message) => {
      if (["warning", "error"].includes(message.type())) console.log(message.text().slice(0, 500));
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("request", (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    page.setDefaultTimeout(15000);
    await page.goto(touch ? url : fileUrl);
    await page.screenshot({ path: `${output}/${name}-home.png` });
    await page.click("#guide");
    assert.equal(await page.locator("#manual").isVisible(), true);
    await page.click("#dismiss");
    await page.setInputFiles("#file", { ...file, name: "wrong.ply" });
    await page.waitForSelector("#error");
    assert.match(await page.locator("#error").textContent(), /拡張子/);
    await page.setInputFiles("#file", { ...file, buffer: Buffer.from("not an spz") });
    await page.waitForFunction(() =>
      document.querySelector("#error").textContent.includes("SPZ形式"),
    );
    await page.setInputFiles("#file", file);
    await verifyRender(page, name);
    assert.equal(await page.locator("#filename").textContent(), file.name);
    assert.match(await page.locator("#details").textContent(), /16,720/);
    const before = await page.screenshot();
    if (!touch || useWebkit) {
      await page.mouse.move(620, 400);
      await page.mouse.down();
      await page.mouse.move(750, 480, { steps: 6 });
      await page.mouse.up();
    } else {
      const cdp = await page.context().newCDPSession(page);
      const gesture = (type, touchPoints) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
      await gesture("touchStart", [{ x: 410, y: 540 }]);
      await gesture("touchMove", [{ x: 470, y: 630 }]);
      await gesture("touchEnd", []);
      await gesture("touchStart", [
        { x: 300, y: 540 },
        { x: 530, y: 540 },
      ]);
      await gesture("touchMove", [
        { x: 200, y: 540 },
        { x: 630, y: 540 },
      ]);
      await gesture("touchEnd", []);
    }
    await page.waitForTimeout(300);
    assert.ok(!before.equals(await page.screenshot()), "視点が変化すること");
    await page.click("#inside");
    await page.click("#reset");
    await page.mouse.dblclick(viewport.width / 2 + 40, viewport.height / 2);
    await page.click("#plus");
    await page.click("#minus");
    await page.click("#flip");
    await page.click("#background");
    await page.click("#rotate");
    assert.equal(await page.getAttribute("#rotate", "aria-pressed"), "true");
    const dropped = makeSpz(3).toString("base64");
    await page.evaluate((data) => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "遠景.spz"),
      );
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer }));
    }, dropped);
    await verifyRender(page, name + "-v3");
    assert.match(await page.locator("#details").textContent(), /SPZ v3/);
    assert.equal(await page.getAttribute("#rotate", "aria-pressed"), "false");
    assert.equal(await page.locator("#viewport canvas").count(), 1);
    await page.click("#close");
    assert.equal(await page.locator("#viewport canvas").count(), 0);
    await page.setInputFiles("#file", { ...file, buffer: makeSpzV4() });
    await verifyRender(page, name + "-v4");
    assert.match(await page.locator("#details").textContent(), /SPZ v4/);
    await page.click("#close");
    await page.click("#sample");
    await verifyRender(page, name + "-sample");
    await page.click("#close");
    await page.evaluate(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, options) {
        return type === "webgl2" ? null : getContext.call(this, type, options);
      };
    });
    await page.click("#sample");
    await page.waitForSelector("#error");
    assert.match(await page.locator("#error").textContent(), /WebGL 2/);
    await page.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, touch ? [url] : []);
  }
});
