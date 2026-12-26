// npm run test:glb -- [手元のファイル.glb ...]
// 実データはテスト用の応答にだけ使う。Chromeの画面記録には被写体が写る。
import assert from "node:assert/strict";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright";
import { checkViewerUi } from "./viewer-ui.mjs";
import { checkTexture, makeGlb, moveCamera, pixels } from "./glb-viewer-fixture.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const dist = resolve(repository, "src_frontend/template-scripts/dist");
const assets = new Set(await readdir(dist));
const template = await readFile(resolve(repository, "src/templates/glb-viewer.html"), "utf8");
const security = await readFile(resolve(repository, "src/middleware/security.rs"), "utf8");
const csp = /const PRODUCTION_GLB_CONTENT_SECURITY_POLICY: &str = "([^"]+)"/.exec(security)?.[1];
assert.ok(csp, "GLBの本番CSPを取得できません");
const useWebkit = process.env.GLB_WEBKIT === "1";
const evidence = resolve(repository, "target/glb-viewer/evidence/chrome");
if (!useWebkit) await mkdir(evidence, { recursive: true });
const origin = "http://127.0.0.1:4189";
const filename = "0193e3d2-f100-7203-b850-aa219080a1c2.glb";
const viewer = origin + "/images/glb/" + filename;
const binary = origin + "/static/images/" + filename;
const host = origin + "/parent";
const paths = process.argv.slice(2);
for (const path of paths) assert.match(path, /\.glb$/i);

const browser = useWebkit
  ? await webkit.launch()
  : await chromium.launch({ channel: "chrome", args: ["--enable-unsafe-swiftshader"] });

// WebKitのscreenshotはインラインCSSを挿入する。本番CSPを保つためWebGL描画直後に画素を採取する。
function recordCenter() {
  const copy = document.createElement("canvas");
  copy.width = copy.height = 64;
  const context = copy.getContext("2d");
  const request = window.requestAnimationFrame.bind(window);
  window.glbCenter = [];
  window.requestAnimationFrame = (callback) =>
    request((now) => {
      callback(now);
      const canvas = document.querySelector("#viewport canvas");
      if (!canvas?.width || !canvas.height) return;
      const { width, height } = canvas;
      const side = Math.min(width, height) * 0.54;
      context.clearRect(0, 0, 64, 64);
      context.drawImage(canvas, (width - side) / 2, (height - side) / 2, side, side, 0, 0, 64, 64);
      const data = context.getImageData(0, 0, 64, 64).data;
      if (data.some((v, i) => i % 4 === 3 && v > 0)) window.glbCenter = Array.from(data);
    });
}

// 地図やAPIに依存せず、本体のテンプレートとビルド済み資材をHTTP応答として返す。
// 指定されたGLBを含め、ブラウザからの全HTTP通信をPlaywright内で完結させる。
async function session({ touch = false, savedName = filename, noWebgl = false } = {}) {
  const page = await browser.newPage({
    viewport: touch ? { width: 834, height: 1194 } : { width: 1360, height: 840 },
    hasTouch: touch,
    isMobile: touch,
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  const html = template.replace(/{{\s*filename\s*}}/g, savedName);
  assert.notEqual(html, template);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (/Content Security Policy|GLB_CSP_VIOLATION/i.test(msg.text())) errors.push(msg.text());
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) =>
      console.error("GLB_CSP_VIOLATION", e.effectiveDirective, e.blockedURI),
    );
  });
  if (useWebkit) await page.addInitScript(recordCenter);
  if (noWebgl)
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        return type === "webgl2" ? null : original.call(this, type, ...args);
      };
    });

  const state = {
    page,
    reads: 0,
    body: null,
    finish: async (expected) => {
      await page.close();
      assert.equal(state.reads, expected, "GLB本体の取得回数");
      assert.deepEqual(errors, []);
    },
  };
  await page.route(/^https?:/, (route) => {
    const req = route.request();
    const url = req.url();
    if (url === viewer)
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: html.replace(
          /{{\s*file_size\s*}}/g,
          String(state.fileSize ?? state.body?.byteLength ?? 12),
        ),
        headers: { "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff" },
      });
    if (url === binary && req.method() === "GET") {
      state.reads++;
      if (typeof state.body === "function") return state.body(route);
      return route.fulfill({ contentType: "model/gltf-binary", body: state.body });
    }
    if (url === host)
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" });
    if (url === origin + "/favicon.ico") return route.fulfill({ status: 204 });
    const name = url.slice((origin + "/assets/").length);
    if (url.startsWith(origin + "/assets/") && assets.has(name) && !/spark|spz-viewer/i.test(name))
      return route.fulfill({ path: resolve(dist, name) });
    errors.push("想定外の通信 " + url);
    return route.abort();
  });
  return state;
}

async function checkMesh(name, touch, path) {
  const test = await session({ touch });
  const { page } = test;
  // テクスチャの寸法と総画素数を、追加の読み込みやデコードをせずに記録する。
  await page.addInitScript(() => {
    window.glbImages = [];
    const create = window.createImageBitmap?.bind(window);
    if (create)
      window.createImageBitmap = async (...args) => {
        const image = await create(...args);
        window.glbImages.push([image.width, image.height]);
        return image;
      };
    document.addEventListener(
      "load",
      (e) => {
        if (e.target instanceof HTMLImageElement)
          window.glbImages.push([e.target.naturalWidth, e.target.naturalHeight]);
      },
      true,
    );
  });
  if (path && !useWebkit) await page.addInitScript(recordCenter);
  test.body = path ? await readFile(path) : await makeGlb(page, touch ? "image/png" : "image/jpeg");
  const start = performance.now();
  await page.goto(viewer);
  await page.locator('body[data-mode="view"] #viewport canvas').waitFor();
  assert.equal(await page.locator("input[type=file],#sample").count(), 0);
  if (useWebkit || path) await page.waitForFunction(() => window.glbCenter.length > 0);
  const images = await page.evaluate(() => window.glbImages);
  const before = path ? await pixels(page) : await checkTexture(page);
  if (path)
    assert.ok(
      before.some((v, i) => i % 4 === 3 && v > 240),
      "実データが描画されていること",
    );
  console.log(
    name,
    test.body.length,
    "bytes",
    images.map(([w, h]) => w + "×" + h).join(", "),
    images.reduce((total, [w, h]) => total + w * h, 0),
    "px",
    Math.round(performance.now() - start),
    "ms",
  );
  if (!useWebkit) await page.screenshot({ path: resolve(evidence, name + ".png") });
  if (!path) {
    await moveCamera(page, touch, useWebkit);
    const deadline = performance.now() + 5000;
    while ((await pixels(page)).filter((v, i) => Math.abs(v - before[i]) > 15).length < 150)
      assert.ok(performance.now() < deadline, "操作で視点が変化すること");
    await page.click("#reset");
    await checkViewerUi(page, "GLB");
    for (const id of ["rotate", "grid", "theme", "wireframe"]) {
      const button = page.locator("#" + id);
      const pressed = await button.getAttribute("aria-pressed");
      await button.click();
      assert.notEqual(await button.getAttribute("aria-pressed"), pressed);
      await button.click();
    }
    if (touch) {
      await page.setViewportSize({ width: 1194, height: 834 });
      await page.waitForFunction(
        () => document.getElementById("view").width > document.getElementById("view").height,
      );
      await checkTexture(page);
    }
  }
  await page.click("#close");
  await page.locator('body[data-mode="closed"] #retry').waitFor();
  assert.equal(await page.locator("#viewport canvas").count(), 0);
  await test.finish(1);
}

async function checkFailure(name, options, setBody, recover = false) {
  const test = await session(options);
  const { page } = test;
  test.body = await setBody(page);
  const valid = recover ? await makeGlb(page) : undefined;
  test.fileSize = valid?.length;
  await page.goto(viewer);
  await page.locator('body[data-mode="error"] #error').waitFor();
  assert.ok((await page.textContent("#error")).trim(), name);
  assert.equal(await page.locator("#viewport canvas").count(), 0);
  if (valid) {
    test.body = valid;
    await page.click("#retry");
    await page.locator('body[data-mode="view"] canvas').waitFor();
    if (useWebkit) await page.waitForFunction(() => window.glbCenter.length > 0);
    await checkTexture(page);
  }
  await page.click("#close");
  await page.locator('body[data-mode="closed"] #retry').waitFor();
  await test.finish(options.savedName || options.noWebgl ? 0 : recover ? 2 : 1);
}

async function checkInterrupt() {
  const test = await session();
  const { page } = test;
  const valid = await makeGlb(page);
  test.fileSize = valid.length;
  let pending;
  test.body = (route) => {
    pending = route;
  };
  await page.goto(host);
  const started = page.waitForRequest(binary);
  await page.evaluate((url) => {
    const frame = document.createElement("iframe");
    frame.width = "900";
    frame.height = "650";
    window.addEventListener("message", (event) => {
      if (event.origin === location.origin && event.source === frame.contentWindow)
        document.body.dataset.message = event.data.type + ":" + event.data.filename;
    });
    frame.src = url;
    document.body.append(frame);
  }, viewer);
  await started;
  const frame = page.frameLocator("iframe");
  await page.waitForSelector(`body[data-message="glb-viewer-ready:${filename}"]`);
  await frame.locator('body[data-mode="loading"] #close').click();
  await page.waitForSelector(`body[data-message="glb-viewer-close:${filename}"]`);
  await pending.abort();
  test.body = valid;
  await frame.locator("#retry").click();
  await frame.locator('body[data-mode="view"] canvas').waitFor();
  await frame.locator("#close").press("Escape");
  await frame.locator('body[data-mode="closed"] #retry').waitFor();
  assert.equal(await frame.locator("#viewport canvas").count(), 0);
  await test.finish(2);
}

// 解析中に閉じたセッションが、再試行後の表示を上書きしないことを確認する。
async function checkLateDecode() {
  const test = await session();
  const { page } = test;
  await page.addInitScript(() => {
    const create = window.createImageBitmap.bind(window);
    window.createImageBitmap = async (...args) => {
      window.createImageBitmap = create;
      const bitmap = await create(...args);
      window.firstBitmap = bitmap;
      await new Promise((resolve) => {
        window.resumeImage = resolve;
      });
      return bitmap;
    };
  });
  test.body = await makeGlb(page);
  await page.goto(viewer);
  await page.waitForFunction(() => window.firstBitmap?.width > 0);
  await page.click("#close");
  await page.click("#retry");
  await page.locator('body[data-mode="view"] canvas').waitFor();
  await page.evaluate(() => window.resumeImage());
  await page.waitForFunction(() => window.firstBitmap.width === 0);
  assert.equal(await page.locator("#viewport canvas").count(), 1);
  await checkTexture(page);
  await test.finish(2);
}

try {
  await checkMesh("jpeg-pc", false);
  await checkMesh("png-ipad", true);
  await checkFailure("404", {}, () => (route) => route.fulfill({ status: 404 }));
  await checkFailure("破損", {}, () => Buffer.from("invalid GLB"), true);
  await checkFailure("外部参照", {}, (page) => makeGlb(page, "image/jpeg", true));
  await checkFailure(
    "不正な保存名",
    { savedName: "https://example.invalid/other.glb" },
    () => null,
  );
  await checkFailure("WebGL 2非対応", { noWebgl: true }, (page) => makeGlb(page));
  await checkInterrupt();
  // 一部のWebKitは画像要素を使うため createImageBitmap の遅延はChromeで検査する。
  if (!useWebkit) await checkLateDecode();
  for (const [i, path] of paths.entries()) await checkMesh("local-" + (i + 1), false, path);
  console.log("GLB専用画面のブラウザ試験に合格しました。");
} finally {
  await browser.close();
}
