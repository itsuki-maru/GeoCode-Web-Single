// npm run build の後に node tests/spz-viewer.browser.mjs [室内.spz 屋外.spz ...]
// 実データはブラウザ試験中だけメモリ上で配信する。画面記録には被写体が写る。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { checkViewerUi } from "./viewer-ui.mjs";
import { makeGlb } from "./glb-viewer-fixture.mjs";
import { makeSpz, makeSpzV4 } from "../prototypes/spz-viewer/tests/fixture.mjs";
import {
  buildPagesFixture,
  markers,
  repository,
} from "../prototypes/vector-basemap/pages-fixture.mjs";
import { createPrototypeServer } from "../prototypes/vector-basemap/serve.mjs";

const outputDirectory = resolve(repository, "target/spz-viewer/site");
const useWebkit = process.env.SPZ_WEBKIT === "1";
const evidenceDirectory = resolve(
  repository,
  "target/spz-viewer/evidence",
  useWebkit ? "webkit" : "chrome",
);
const template = await readFile(resolve(repository, "src/templates/spz-viewer.html"), "utf8");
const security = await readFile(resolve(repository, "src/middleware/security.rs"), "utf8");
const csp = /const PRODUCTION_SPZ_CONTENT_SECURITY_POLICY: &str = "([^"]+)"/.exec(security)?.[1];
assert.ok(csp, "ビューアの本番 CSP を取得できません");
const filename = "0193e3d2-f100-7203-b850-aa219080a1c2.spz";
const viewer = `/images/spz/${filename}`;
const asset = `/static/images/${filename}`;
const glbTemplate = await readFile(resolve(repository, "src/templates/glb-viewer.html"), "utf8");
const glbCsp = /const PRODUCTION_GLB_CONTENT_SECURITY_POLICY: &str = "([^"]+)"/.exec(security)?.[1];
assert.ok(glbCsp, "GLBの本番CSPを取得できません");
const glbName = filename.replace(".spz", ".glb");
const glbViewer = `/images/glb/${glbName}`;
const glbAsset = `/static/images/${glbName}`;
const inputPaths = process.argv.slice(2);
for (const path of inputPaths) assert.match(path, /\.spz$/i);

// 実際のエントリと Tera テンプレートを使う。認可と Tera の変数展開は Rust 試験で検証する。
await buildPagesFixture({ outputDirectory, evidenceDirectory });
const server = await createPrototypeServer({ root: outputDirectory });
let browser;

async function createPage(touch = false) {
  const page = await browser.newPage({
    viewport: touch ? { width: 820, height: 1180 } : { width: 1360, height: 840 },
    hasTouch: touch,
    isMobile: touch,
  });
  page.setDefaultTimeout(20_000);
  const errors = [];
  const requests = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (/Content Security Policy|SPZ_CSP_VIOLATION/i.test(msg.text())) errors.push(msg.text());
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      console.error("SPZ_CSP_VIOLATION", event.effectiveDirective, event.blockedURI);
    });
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== server.url) {
      errors.push(`外部への通信を検出 ${url.origin}`);
      return route.abort();
    }
    // WebKit は同一オリジンの Blob Worker も報告する。HTTP 通信だけを集計する。
    if (url.protocol === "blob:") return route.continue();
    requests.push(url.pathname + url.search);
    if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
    if (url.pathname === "/marker/read/all") return route.fulfill({ json: markers });
    if (url.pathname === "/shapes") return route.fulfill({ json: [] });
    return route.continue();
  });
  return { page, requests, errors };
}

async function checkMap(touch) {
  const { page, requests, errors } = await createPage(touch);
  const entry = touch ? "map-mobile" : "map";
  await page.goto(`${server.url}/${entry}.html`);
  await page.waitForFunction(() => Boolean(window.__pagesProbe?.controller()));
  await page.evaluate(() => window.__pagesProbe.controller().whenReady());
  await page.waitForLoadState("networkidle");
  assert.ok(requests.includes(`/assets/template-${entry}.js`));
  assert.deepEqual(
    requests.filter((path) =>
      /\/images\/(spz|glb)\/|\.(spz|glb)\b|template-(spz|glb|viewer|spark|three)\b/i.test(path),
    ),
    [],
    `${entry} の初期表示で3D資材を取得しています`,
  );
  assert.deepEqual(errors, []);
  await page.close();
}

// WebKit の Playwright は screenshot() でインライン CSS「body {}」を挿入する。
// 本番の CSP を保ったまま描画を調べるため、WebKit ではフレーム描画直後に中央を記録する。
async function recordWebkitFrames(page) {
  await page.addInitScript(() => {
    const request = window.requestAnimationFrame.bind(window);
    const copy = document.createElement("canvas");
    copy.width = copy.height = 220;
    const context = copy.getContext("2d");
    window.readCenter = () => copy.toDataURL().split(",")[1];
    window.requestAnimationFrame = (callback) =>
      request((time) => {
        callback(time);
        const canvas = document.querySelector("#viewport canvas");
        if (!canvas) return;
        const edge = (220 * canvas.width) / canvas.clientWidth;
        context.drawImage(
          canvas,
          (canvas.width - edge) / 2,
          (canvas.height - edge) / 2,
          edge,
          edge,
          0,
          0,
          220,
          220,
        );
      });
  });
}

async function readCenter(page, clip) {
  if (!useWebkit) return page.screenshot({ clip });
  return Buffer.from(await page.evaluate(() => window.readCenter()), "base64");
}

// WebGL の描画バッファは表示後に破棄される。中央の画面で惑星の水色を確認する。
// 任意の実データでは色を指定せず、初期背景一色のままでないことを確認する。
async function waitForDrawing(page, real) {
  const { x, y, width, height } = await page.locator("#viewport canvas").boundingBox();
  const clip = { x: x + width / 2 - 110, y: y + height / 2 - 110, width: 220, height: 220 };
  const deadline = performance.now() + 15_000;
  do {
    const png = await readCenter(page, clip);
    const visible = await page.evaluate(
      async ({ base64, real }) => {
        const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.drawImage(image, 0, 0, 100, 100);
        image.close();
        const pixels = ctx.getImageData(0, 0, 100, 100).data;
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const r = pixels[i],
            g = pixels[i + 1],
            b = pixels[i + 2];
          if (
            real
              ? Math.abs(r - pixels[0]) + Math.abs(g - pixels[1]) + Math.abs(b - pixels[2]) > 12
              : b > 80 && b > r * 2
          )
            count++;
        }
        return count > 500;
      },
      { base64: png.toString("base64"), real },
    );
    if (visible) return clip;
  } while (performance.now() < deadline);
  assert.fail("画面中央で SPZ の描画を確認できませんでした");
}

async function checkMarker(entry, format) {
  const touch = entry.includes("mobile");
  const shared = entry.startsWith("temporary-map");
  const { page, errors } = await createPage(touch);
  const spz = `[3D空間を開く（玄関）](${viewer})`;
  const glb = `[3D空間を開く（室内）](${glbViewer})`;
  const other = filename.replace("c2.spz", "c3.spz");
  const mixed = [
    "説明文",
    `[3D空間を開く（庭）](/images/spz/${other})`,
    spz,
    glb,
    "[資料](/guide.pdf)",
    "![写真](/static/images/fixture.png)",
    "?[動画](/static/images/fixture.mp4)",
  ].join("\n\n");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 40;
    canvas.getContext("2d").fillRect(0, 0, 40, 40);
    return canvas.toDataURL().split(",")[1];
  });
  await page.route("**/static/images/fixture.*", (route) =>
    route.fulfill({ contentType: "image/png", body: Buffer.from(png, "base64") }),
  );
  const details = { spz, glb, mixed };
  const record = { ...markers["fixture-marker"], detail: details[format] };
  const mapUrl = server.url + "/" + entry + ".html";
  const html = await readFile(resolve(outputDirectory, entry + ".html"), "utf8");
  await page.route(mapUrl, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: html.replace(JSON.stringify(markers), JSON.stringify({ [record.id]: record })),
    }),
  );
  await page.route("**/marker/read/all*", (route) =>
    route.fulfill({ json: { [record.id]: record } }),
  );
  await page.route("**/marker/*/form/body", (route) =>
    route.fulfill({
      json: { free_text: record.detail, managed_markdown: "", sync_required: false },
    }),
  );
  // 個別に応答を差し替えたリクエストも含め、取得した順序と回数を調べる。
  const models = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (/\.(spz|glb)$/i.test(url.pathname)) models.push(url.pathname + url.search);
  });
  let denied = false;
  if (shared) {
    const binary = await makeGlb(page);
    await page.route(server.url + viewer, (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        headers: { "Content-Security-Policy": csp },
        body: template.replace(/{{\s*filename\s*}}/g, filename),
      }),
    );
    await page.route(server.url + asset, (route) =>
      route.fulfill({ contentType: "application/octet-stream", body: makeSpz(3) }),
    );
    await page.route(server.url + glbViewer, (route) =>
      denied
        ? route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" })
        : route.fulfill({
            contentType: "text/html; charset=utf-8",
            headers: { "Content-Security-Policy": glbCsp },
            body: glbTemplate
              .replace(/{{\s*filename\s*}}/g, glbName)
              .replace(/{{\s*file_size\s*}}/g, String(binary.length)),
          }),
    );
    await page.route(server.url + glbAsset, (route) =>
      route.fulfill({ contentType: "model/gltf-binary", body: binary }),
    );
    await page.goto(mapUrl);
  } else {
    // Vue に渡す通知を iframe の実際の親ウィンドウで検査する。
    const host = server.url + "/map-parent";
    await page.route(host, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><meta name="viewport" content="width=device-width"><iframe style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>',
      }),
    );
    await page.goto(host);
    await page.evaluate((url) => {
      const map = document.querySelector("iframe");
      window.previews = [];
      window.addEventListener("message", ({ origin, source, data }) => {
        if (origin !== location.origin || source !== map.contentWindow) return;
        if (data?.type === "openSpzViewer" || data?.type === "openGlbViewer")
          window.previews.push(data);
        if (data?.type === "mapObjectUpdateResult") window.updated = data.success;
      });
      map.src = url;
    }, mapUrl);
    await page.waitForFunction(() => document.querySelector("iframe").contentWindow.__pagesMap);
  }
  const map = page.frame({ url: mapUrl });
  await map.waitForFunction(() => window.__pagesProbe?.controller());
  await map.evaluate(() => window.__pagesProbe.controller().whenReady());
  if (entry === "map-anather") {
    await map
      .getByRole("checkbox", { name: "Fixture objects", exact: true })
      .check({ force: true });
  }
  const marker = map
    .locator(".leaflet-marker-pane .leaflet-marker-icon:not(.marker-cluster)")
    .first();
  await marker.waitFor();
  const activate = async (el) => {
    if (!touch) return el.click();
    if (!shared || !useWebkit) return el.tap();
    // 一時共有のモバイル版は initial-scale=0.8。WebKit のタッチ座標は画面上の位置を使う。
    // 写真・動画を併記した長いポップアップでは対象がスクロール領域外にあることもある。
    await el.scrollIntoViewIfNeeded();
    const box = await el.boundingBox();
    const scale = await page.evaluate(() => visualViewport.scale);
    return page.touchscreen.tap((box.x + box.width / 2) * scale, (box.y + box.height / 2) * scale);
  };
  const popup = map.locator(".leaflet-popup-content");
  const links = popup.locator("a.markdown-spz-link, a.markdown-glb-link");
  const spzLinks = popup.locator("a.markdown-spz-link");
  const glbLink = popup.locator("a.markdown-glb-link");
  const messages = () => page.evaluate(() => window.previews || []);
  // 検索などの openPopup とプログラムによるクリックはどちらも起動しない。
  await map.evaluate(
    (keepOpen) => {
      const map = window.__pagesMap;
      map.eachLayer((layer) => {
        if (!(layer instanceof L.Marker) || !layer.getPopup()) return;
        layer.openPopup();
        layer.fire("click");
        if (keepOpen) layer.openPopup();
        else layer.closePopup();
      });
    },
    format !== "mixed" && (entry === "temporary-map" || entry === "map-anather"),
  );
  await map.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  assert.deepEqual(await messages(), []);
  assert.deepEqual(models, []);
  await activate(marker);
  await links.first().waitFor();
  if (shared) {
    const dialog = page.locator("dialog.spz-preview");
    const frame = page.frameLocator("dialog.spz-preview iframe");
    const checkClosePosition = async (button) => {
      assert.deepEqual(
        await button.evaluate((el) => {
          const { top, right } = el.getBoundingClientRect();
          return [top, innerWidth - right];
        }),
        [16, 16],
        "全画面プレビューの「閉じる」を上端・右端から各16pxに配置する",
      );
    };
    const view = async () => {
      // ポップアップ表示に伴う自動パンの終了を待ち、投影後の画面位置を比較する。
      await map.waitForFunction(() => !window.__pagesMap._panAnim?._inProgress);
      return map.evaluate(() => {
        const map = window.__pagesMap;
        const { x, y } = map.project(map.getCenter());
        return { x, y, zoom: map.getZoom() };
      });
    };
    const closeViewer = async (kind) => {
      const name = kind === "glb" ? glbName : filename;
      await frame
        .locator(`body[data-mode="view"][data-${kind}-filename="${name}"] canvas`)
        .first()
        .waitFor();
      assert.equal(await dialog.locator("iframe").count(), 1);
      await checkClosePosition(frame.locator("#close"));
      assert.equal(
        await frame.locator("#close").evaluate((el) => getComputedStyle(el).fontFamily),
        "sans-serif",
        "3Dビューアの「閉じる」にモーダル共通の書体を使う",
      );
      if (kind === "glb") {
        // ビューアの背面にある暗いダイアログの背景が透けないことを確認する。
        const background = await frame
          .locator("html")
          .evaluate((el) => getComputedStyle(el).backgroundColor);
        assert.equal(background, "rgb(255, 255, 255)");
      }
      assert.deepEqual(models, kind === "glb" ? [glbViewer, glbAsset] : [viewer, asset]);
      models.length = 0;
      const before = await view();
      if (touch) await activate(frame.locator("#close"));
      else await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      const after = await view();
      assert.equal(after.zoom, before.zoom);
      assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 0.5);
      assert.ok(await links.first().isVisible());
    };
    if (format === "mixed") {
      assert.equal(await links.count(), 3);
      assert.deepEqual(models, []);
      await popup.locator('a[href="/guide.pdf"][target="_blank"]').waitFor();
      await popup
        .locator('video[controls][src="/static/images/fixture.mp4"]')
        .waitFor({ state: "attached" });
      await activate(popup.locator("img.marker-preview-image"));
      const image = page.locator("dialog.temporary-image-preview");
      await image.locator("img").waitFor();
      await checkClosePosition(image.getByRole("button", { name: "閉じる" }));
      await activate(image.getByRole("button", { name: "閉じる" }));
      await image.waitFor({ state: "detached" });
      assert.deepEqual(models, []);
      await activate(glbLink);
      await closeViewer("glb");
      await activate(spzLinks.last());
      await closeViewer("spz");
    } else {
      await closeViewer(format);
    }
    if (entry === "temporary-map" && format === "glb") {
      // 再クリックで同じ GLB を開ける。公開解除後は HTML の段階で止まり地図に戻れる。
      await activate(marker);
      await closeViewer("glb");
      denied = true;
      await activate(glbLink);
      await dialog.getByRole("status").filter({ hasText: "開けません" }).waitFor();
      assert.deepEqual(models, [glbViewer]);
      assert.equal(await dialog.locator("iframe").count(), 0);
      await checkClosePosition(dialog.getByRole("button", { name: "閉じる" }));
      await activate(dialog.getByRole("button", { name: "閉じる" }));
      await dialog.waitFor({ state: "detached" });
      assert.ok(await glbLink.isVisible());
    }
    await activate(map.locator(".leaflet-popup-close-button"));
    await popup.waitFor({ state: "hidden" });
  } else {
    const expected = [];
    const expectPreview = async (kind, name = kind === "glb" ? glbName : filename) => {
      expected.push({ type: kind === "glb" ? "openGlbViewer" : "openSpzViewer", filename: name });
      await page.waitForFunction((count) => window.previews.length >= count, expected.length);
      assert.deepEqual(await messages(), expected);
    };
    await expectPreview(format);
    if (entry !== "map-anather") {
      const edit = async (detail) => {
        record.detail = detail;
        await page.evaluate((object) => {
          window.updated = undefined;
          document.querySelector("iframe").contentWindow.postMessage(
            {
              type: "mapObjectUpdate",
              requestId: "edit",
              payload: { objectType: "marker", object },
            },
            location.origin,
          );
        }, record);
        await page.waitForFunction(() => window.updated !== undefined);
        assert.equal(await page.evaluate(() => window.updated), true);
        await map.evaluate(() => window.__pagesMap.closePopup());
        // フェードアウト中の旧ポップアップを次のリンク数に含めない。
        await popup.first().waitFor({ state: "detached" });
        await activate(marker);
      };
      const next = format === "glb" ? "spz" : "glb";
      await edit(details[next]);
      await expectPreview(next);
      await edit(mixed);
      await glbLink.waitFor();
      assert.equal(await links.count(), 3);
      assert.deepEqual(await messages(), expected);
      await activate(glbLink);
      await expectPreview("glb");
      await activate(spzLinks.first());
      await expectPreview("spz", other);
      // 不一致の拡張子はビューアに渡さず、編集前の自動起動も残らない。
      await edit(`[GLB](/images/glb/${filename})`);
      await popup.getByText("GLB", { exact: true }).waitFor();
      assert.equal(await links.count(), 0);
      assert.deepEqual(await messages(), expected);
    }
    assert.deepEqual(models, []);
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log(`${entry}（${format}）マーカーとポップアップの起動条件を確認しました。`);
}

// 一覧のプレビューでは専用画面を同一オリジンの iframe で開く。
async function checkPreviewFrame() {
  const { page, errors } = await createPage();
  const list = server.url + "/file-list";
  await page.route(list, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.route(server.url + viewer, (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      headers: { "Content-Security-Policy": csp },
      body: template.replace(/{{\s*filename\s*}}/g, filename),
    }),
  );
  await page.route(server.url + asset, (route) =>
    route.fulfill({ contentType: "application/octet-stream", body: makeSpz(3) }),
  );
  await page.goto(list);
  await page.evaluate((src) => {
    const frame = document.createElement("iframe");
    frame.width = "800";
    frame.height = "600";
    window.addEventListener("message", (event) => {
      if (event.source === frame.contentWindow && event.origin === location.origin) {
        document.body.dataset.message = event.data.type + ":" + event.data.filename;
      }
    });
    frame.src = src;
    document.body.appendChild(frame);
  }, viewer);
  await page.waitForSelector(`body[data-message="spz-viewer-ready:${filename}"]`);
  const frame = page.frameLocator("iframe");
  await frame.locator('body[data-mode="view"] canvas').first().waitFor();
  await frame.locator("#close").click();
  await page.waitForSelector(`body[data-message="spz-viewer-close:${filename}"]`);
  assert.equal(await frame.locator("#viewport canvas").count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
}

async function checkViewer(name, data, { touch, corrupt, invalidName, real, interrupt } = {}) {
  const { page, requests, errors } = await createPage(touch);
  if (useWebkit) await recordWebkitFrames(page);
  const html = template.replace(/{{\s*filename\s*}}/g, invalidName ?? filename);
  assert.notEqual(html, template);
  let reads = 0;
  await page.route(server.url + viewer, (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      headers: { "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff" },
      body: html,
    }),
  );
  const pending = Promise.withResolvers();
  await page.route(server.url + asset, (route) => {
    reads++;
    if (interrupt && reads === 1) {
      pending.resolve(route);
      return;
    }
    return route.fulfill({
      contentType: "application/octet-stream",
      body: reads === 1 && corrupt ? Buffer.from("not an SPZ") : data,
    });
  });
  let start = performance.now();
  await page.goto(server.url + viewer);
  if (interrupt) {
    await page.waitForSelector('body[data-mode="loading"] #stage');
    const route = await pending.promise;
    await page.click("#close");
    await page.waitForSelector('body[data-mode="closed"] #retry');
    await route.abort();
    start = performance.now();
    await page.click("#retry");
  }
  if (invalidName || corrupt) {
    await page.waitForSelector('body[data-mode="error"] #error');
    assert.equal(reads, invalidName ? 0 : 1);
    if (corrupt) {
      start = performance.now();
      await page.click("#retry");
    }
  }
  if (!invalidName) {
    await page.waitForSelector('body[data-mode="view"] #viewport canvas');
    const clip = await waitForDrawing(page, real);
    const elapsed = Math.round(performance.now() - start);
    console.log(`${name}  ${data.length} bytes  描画確認まで ${elapsed} ms`);
    if (!useWebkit) await page.screenshot({ path: resolve(evidenceDirectory, name + ".png") });
    const before = await readCenter(page, clip);
    if (touch && !useWebkit) {
      const session = await page.context().newCDPSession(page);
      const gesture = (type, touchPoints) =>
        session.send("Input.dispatchTouchEvent", { type, touchPoints });
      await gesture("touchStart", [{ x: 410, y: 540 }]);
      await gesture("touchMove", [{ x: 490, y: 620 }]);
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
    } else if (touch) {
      await page.tap("#plus");
    } else {
      await page.click("#plus");
    }
    const deadline = performance.now() + 5000;
    while (before.equals(await readCenter(page, clip))) {
      assert.ok(performance.now() < deadline, "操作で視点が変化すること");
    }
    await page.click("#reset");
    await checkViewerUi(page, "SPZ");
    await page.click("#close");
    await page.waitForSelector('body[data-mode="closed"]', { state: "attached" });
    assert.equal(await page.locator("#viewport canvas").count(), 0);
    assert.equal(reads, corrupt || interrupt ? 2 : 1, "1回の表示につき SPZ を1回だけ取得すること");
  }
  assert.deepEqual(
    requests.filter((path) => !path.startsWith("/assets/") && path !== "/favicon.ico"),
    [],
  );
  assert.deepEqual(errors, []);
  await page.close();
}

try {
  browser = useWebkit
    ? await webkit.launch()
    : await chromium.launch({ channel: "chrome", args: ["--enable-unsafe-swiftshader"] });
  await checkMap(false);
  await checkMap(true);
  for (const [entry, format] of [
    ["map", "glb"],
    ["map-mobile", "spz"],
    ["map-anather", "spz"],
    ["map-anather", "glb"],
    ["temporary-map", "spz"],
    ["temporary-map", "glb"],
    ["temporary-map", "mixed"],
    ["temporary-map-mobile", "glb"],
    ["temporary-map-v2", "glb"],
    ["temporary-map-mobile-v2", "mixed"],
  ]) {
    await checkMarker(entry, format);
  }
  await checkPreviewFrame();
  await checkViewer("v2", makeSpz(2), { interrupt: true });
  await checkViewer("v3-tablet", makeSpz(3), { touch: true });
  await checkViewer("v4-retry", makeSpzV4(), { corrupt: true });
  await checkViewer("invalid", null, { invalidName: "https://example.invalid/model.spz" });
  for (const [i, path] of inputPaths.entries()) {
    await checkViewer(`local-${i + 1}`, await readFile(path), { real: true });
  }
  console.log("SPZ 専用画面と通常・共有地図の SPZ / GLB 起動試験に合格しました。");
} finally {
  await browser?.close();
  await server.close();
}
