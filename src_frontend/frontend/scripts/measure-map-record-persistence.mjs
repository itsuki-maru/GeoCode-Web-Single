// 実際の PC／モバイル編集画面と Leaflet iframe を同一 origin で動かす。
// --transport=intercept はすべてのブラウザ要求にプロセス内で応答する。
// その場合の gzip サイズは実際の JSON から計算し、地物 API だけに圧縮後のサイズに応じた待ち時間を置く。
// 実行例（リポジトリ直下。Google Chrome、Playwright、フロントエンド各依存を使用）
// node src_frontend/frontend/scripts/measure-map-record-persistence.mjs --transport=intercept --samples=3 --playwright-path=src_frontend/template-scripts/prototypes/vector-basemap/node_modules/playwright/index.mjs
// --fixtures で仙台20地区セットの場所を変更できる。成果物は target/map-record-persistence-browser/ に出力する。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync, gunzipSync } from "node:zlib";
import { build } from "vite";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => arg.replace(/^--/, "").split("=")),
);
const output = resolve(root, "target/map-record-persistence-browser");
const fixtures = resolve(
  root,
  args.fixtures ?? "GeoCode-Web-TestData/test/analysis-import/sendai-v1.36.2-20districts",
);
const modes = (args.modes ?? "pc,mobile").split(",");
const scopes = (args.scopes ?? "district,master").split(",");
const samples = Number(args.samples ?? 3);
const intercept = args.transport === "intercept";
assert(modes.every((mode) => ["pc", "mobile"].includes(mode)));
assert(scopes.every((scope) => ["district", "master"].includes(scope)));
assert(Number.isInteger(samples) && samples >= 1 && samples <= 10);
const { chromium } = await import(
  args["playwright-path"] ? pathToFileURL(resolve(args["playwright-path"])).href : "playwright"
);
const project = (mode) =>
  resolve(root, "src_frontend", mode === "pc" ? "frontend" : "frontend-mobile");
const templateProject = resolve(root, "src_frontend/template-scripts");
await mkdir(output, { recursive: true });

// 製品コードにはタイマーや診断用の公開メソッドを追加しない。
const timingPlugin = {
  name: "map-snapshot-measurement",
  enforce: "pre",
  transform(source, path) {
    if (!path.endsWith("/map-record-persistence.ts")) return;
    return (
      source +
      `
      for (const name of ["save", "read"]) {
        const original = MapRecordPersistence.prototype[name];
        MapRecordPersistence.prototype[name] = async function (...args) {
          const start = performance.now();
          const result = await original.apply(this, args);
          (window.__diskTimings ??= []).push({name, start, end: performance.now(), ok: Boolean(result)});
          return result;
        };
      }`
    );
  },
};
for (const mode of args["reuse-build"] ? [] : modes) {
  await build({
    root: project(mode),
    configFile: resolve(project(mode), "vite.config.ts"),
    base: "/",
    logLevel: "error",
    define: {
      "import.meta.env.VITE_IP_ADDRESS": "window.location.origin",
      "import.meta.env.VITE_ASSET_PATH": JSON.stringify("/assets/"),
    },
    build: { outDir: resolve(output, mode), emptyOutDir: true },
    plugins: [timingPlugin],
  });
}
if (!args["reuse-build"])
  await build({
    root: templateProject,
    configFile: resolve(templateProject, "vite.config.ts"),
    logLevel: "error",
    build: { outDir: resolve(output, "templates"), emptyOutDir: true },
  });

const uuid = (index) => "00000000-0000-4000-8000-" + index.toString(16).padStart(12, "0");
const accountA = uuid(1),
  accountB = uuid(2),
  masterA = uuid(3),
  masterB = uuid(4);
const layer = (id, user_id, layer_name, is_master) => ({ id, user_id, layer_name, is_master });
const layersA = { [masterA]: layer(masterA, accountA, "master", true) };
const layersB = { [masterB]: layer(masterB, accountB, "master", true) };
const shapesA = [];
const files = (await readdir(fixtures)).filter((name) => name.endsWith("_v3.json")).sort();
for (const [index, file] of files.entries()) {
  const input = JSON.parse(await readFile(resolve(fixtures, file), "utf8"));
  const id = uuid(100 + index);
  layersA[id] = layer(id, accountA, input.layers[0].layer_name, false);
  assert.equal(input.markers.length, 0);
  for (const record of input.shapes) {
    shapesA.push({
      id: uuid(1000 + shapesA.length),
      user_id: accountA,
      layer_id: id,
      shape_type: record.shape_type,
      name: record.name,
      geojson: record.geojson,
      created_at: record.created_at.replace(/Z$/, ""),
      updated_at: record.updated_at.replace(/Z$/, ""),
    });
  }
}
assert.equal(shapesA.length, 38084);
const district = uuid(100);
const shapesB = [
  { ...shapesA[0], user_id: accountB, id: uuid(1000000), name: "B-only", layer_id: masterB },
];
const groups = {
  district: shapesA.filter((s) => s.layer_id === district),
  master: shapesA,
  B: shapesB,
};
const data = Object.fromEntries(
  Object.entries(groups).map(([id, shapes]) => {
    const raw = Buffer.from(JSON.stringify(shapes));
    return [
      id,
      {
        gzip: gzipSync(raw),
        bytes: raw.length,
        count: shapes.length,
        digest: createHash("sha256")
          .update(
            shapes
              .map((s) => s.id)
              .sort()
              .join("\n"),
          )
          .digest("hex"),
      },
    ];
  }),
);
const templates = Object.fromEntries(
  await Promise.all(
    modes.map(async (mode) => [
      mode,
      await readFile(
        resolve(root, "src/templates", mode === "mobile" ? "map-mobile.html" : "map.html"),
        "utf8",
      ),
    ]),
  ),
);
const blankTile = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQqkAAAAASUVORK5CYII=",
  "base64",
);
const mimes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};
const emptyMarkers = gzipSync(Buffer.from("{}"));
let identity = "A";
let actions = [];
const handleRequest = async (req, res) => {
  try {
    const mode = /Mobile/.test(req.headers["user-agent"] ?? "") ? "mobile" : "pc";
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname;
    const json = (value, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(value));
    };
    const isB = identity === "B";
    const layers = isB ? layersB : layersA,
      account = isB ? accountB : accountA;
    if (path === "/app-init") return json({ app_title: "GeoCode-Web", allow_origins: origin });
    if (path === "/account/auth") {
      actions.push("auth");
      return identity === "expired" ? json({ error: "token_expired" }, 401) : json({ id: account });
    }
    if (path === "/account/refresh") {
      actions.push("refresh");
      return json({ error: "refresh_token_expired" }, 401);
    }
    if (path === "/account/token" && req.method === "POST") {
      identity = "B";
      return json({ user: "B", totp_required: false });
    }
    if (path === "/layer/masterid") return json({ id: isB ? masterB : masterA });
    if (path === "/layer/read/all") {
      actions.push("layers");
      return json(layers);
    }
    if (path === "/account/info") return json({ is_private: false });
    if (path === "/external-site-url") return json({ url: origin });
    if (path === "/marker/read/all" || path === "/shapes") {
      assert.notEqual(identity, "expired");
      const group = isB
        ? "B"
        : url.searchParams.get("is_master") === "true"
          ? "master"
          : "district";
      if (group === "district")
        assert.equal(url.searchParams.get(path === "/shapes" ? "layer_id" : "layer"), district);
      const body = path === "/shapes" ? data[group].gzip : emptyMarkers;
      actions.push(path);
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
        "Cache-Control": "no-store",
        "Content-Length": body.length,
      });
      return res.end(body);
    }
    if (path === "/map") {
      assert.equal(url.searchParams.get("data_source"), "parent");
      const bootstrap = {
        dataSource: "parent",
        page: mode === "mobile" ? "map-mobile" : "map",
        selectedLayer: url.searchParams.get("layer"),
        isMaster: url.searchParams.get("is_master") === "true",
        markerId: "",
        initialView: { latitude: 38.26, longitude: 140.87, zoom: 13 },
        tileServers: {
          1: {
            id: 1,
            label: "blank",
            layer_name: "blank",
            url: "/blank/{z}/{x}/{y}.png",
            attribution: "",
            include_foreign_tiles: true,
            min_zoom: 0,
            max_zoom: 19,
          },
        },
        osrmModes: [],
        tileOverlays: [],
        tileVisibilityAccountId: account,
        layers,
        markers: {},
        shapes: [],
      };
      res.writeHead(200, { "Content-Type": mimes[".html"] });
      return res.end(
        templates[mode]
          .replace(
            /window\.__GEOCODE_MAP_BOOTSTRAP__ = \{[\s\S]*?\n        \};/,
            "window.__GEOCODE_MAP_BOOTSTRAP__ = " + JSON.stringify(bootstrap) + ";",
          )
          .replace(/\{\{ geocoderCsis.*?\}\}/g, "false"),
      );
    }
    if (path.startsWith("/blank/")) {
      res.writeHead(200, { "Content-Type": "image/png" });
      return res.end(blankTile);
    }
    if (path === "/tile-proxy-revision.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" });
      return res.end("");
    }
    if (path === "/seed") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end("<!doctype html><title>Seed</title>");
    }
    if (
      path === "/" ||
      path === "/mapview" ||
      path.startsWith("/assets/") ||
      path === "/favicon.ico"
    ) {
      const file = path === "/" || path === "/mapview" ? "index.html" : basename(path);
      for (const dir of [
        resolve(output, mode, "assets"),
        resolve(output, mode),
        resolve(output, "templates"),
        resolve(project("pc"), "dist"),
        resolve(project("pc"), "public"),
      ]) {
        let content;
        try {
          content = await readFile(resolve(dir, file));
        } catch (error) {
          if (error.code === "ENOENT") continue;
          throw error;
        }
        if (file === "index.html")
          content = Buffer.from(content.toString().replace(/<link rel="manifest"[^>]+>/g, ""));
        res.writeHead(200, {
          "Content-Type": mimes[extname(file)] ?? "application/octet-stream",
          "Cache-Control": "no-store",
        });
        return res.end(content);
      }
      return json({ error: "asset missing", file }, 404);
    }
    return json({});
  } catch (error) {
    console.error(req.url, error.message);
    res.writeHead(500);
    res.end();
  }
};
const server = intercept ? null : createServer(handleRequest);
if (server) await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const origin = intercept
  ? "https://map-cache-benchmark.invalid"
  : "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({ channel: "chrome", headless: true });
const timeout = 90000;
const samplesOut = [],
  accountChecks = [];
const downloadMbps = Number(args.mbps ?? 20);
const observer = () => {
  window.__applied = [];
  window.__diskTimings = [];
  window.addEventListener("message", ({ data }) => {
    if (data?.type === "mapObjectsInitialize") {
      window.__snapshot = data.snapshot;
      window.parent.__accountAudit?.push({
        markers: Object.keys(data.snapshot.markers),
        shapes: data.snapshot.shapes.map((shape) => [shape.user_id, shape.id]),
      });
    }
    if (data?.type === "mapObjectsInitializeResult" && data.success)
      window.__applied.push(performance.now());
  });
};
async function makePage(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(25000);
  page.setDefaultNavigationTimeout(25000);
  page.on("pageerror", (e) => console.error("browser:", e.message));
  page.on("requestfailed", (r) => {
    if (args.debug) console.error("failed:", r.url(), r.failure()?.errorText);
  });
  page.on("response", (r) => {
    if (args.debug && (/account|LoginView/.test(r.url()) || r.status() >= 400))
      console.log(r.status(), r.url());
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  if (!intercept)
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 40,
      downloadThroughput: (downloadMbps * 1e6) / 8,
      uploadThroughput: (downloadMbps * 1e6) / 8,
    });
  return page;
}

async function checkPcToolbar(page, width) {
  const layout = await page.locator(".header-btn-zone").evaluate((toolbar) => {
    const left = toolbar.querySelector(".left-btn-header-zone");
    const right = toolbar.querySelector(".right-btn-header-zone");
    const rightButton = right.querySelector("button");
    const rightButtonX = rightButton.getBoundingClientRect().left;
    const groups = [left, right].map((group) => {
      const bounds = group.getBoundingClientRect();
      const controls = [...group.querySelectorAll("button,input,select")].filter(
        (el) => el.getClientRects().length,
      );
      const rects = controls.map((el) => el.getBoundingClientRect());
      const [first, second] = controls.filter((el) => el.tagName === "BUTTON");
      const button = first.getBoundingClientRect();
      const gap = second.getBoundingClientRect().left - button.right;
      group.scrollLeft = group.scrollWidth;
      const last = controls.at(-1).getBoundingClientRect();
      const result = {
        buttonWidth: button.width,
        gap,
        singleRow: rects.every(
          (r, i) => r.top === rects[0].top && (i === 0 || r.left >= rects[i - 1].right),
        ),
        scrolled: group.scrollLeft > 0,
        canScroll: ["auto", "scroll"].includes(getComputedStyle(group).overflowX),
        lastReachable: last.left >= bounds.left - 1 && last.right <= bounds.right + 1,
        rightStayed: rightButton.getBoundingClientRect().left === rightButtonX,
      };
      group.scrollLeft = 0;
      return result;
    });
    const a = left.getBoundingClientRect();
    const b = right.getBoundingClientRect();
    return {
      groups,
      sideBySide:
        a.left >= 0 && a.right <= b.left + 1 && b.right <= innerWidth &&
        Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top),
    };
  });
  assert.ok(layout.sideBySide, `${width}px幅での左右の操作列の配置`);
  for (const [index, group] of layout.groups.entries()) {
    assert.equal(group.buttonWidth, index === 0 ? 53 : 40);
    assert.equal(group.gap, 15);
    assert.ok(group.singleRow && group.lastReachable, `${width}px幅での操作列${index + 1}の末尾`);
    if (group.scrolled) assert.ok(group.canScroll);
  }
  const [left, right] = layout.groups;
  if (width <= 1024) assert.ok(left.scrolled, `${width}px幅での左列のスクロール`);
  assert.ok(left.rightStayed, "左列をスクロールするときは右側の操作位置を維持する");
  assert.equal(right.scrolled, width === 390, `${width}px幅での右列のスクロール`);
}

async function checkPcMapLayout(page, tableOpen) {
  const layout = await page.locator(".map-fetch-time").evaluate((label) => {
    const footer = label.getBoundingClientRect();
    const area = document.querySelector(".map-and-info-zone").getBoundingClientRect();
    const frame = document.querySelector("#map-iframe").getBoundingClientRect();
    const table = document.querySelector(".table-area")?.getBoundingClientRect();
    const fillsHeight = (rect) =>
      rect.height > 0 &&
      Math.abs(rect.top - area.top) <= 1 &&
      Math.abs(rect.bottom - area.bottom) <= 1;
    return {
      frameFits: fillsHeight(frame) && frame.bottom <= footer.top,
      tableFits: table ? fillsHeight(table) : null,
      footerFits:
        Math.abs(footer.left - frame.left) <= 1 &&
        footer.bottom <= innerHeight &&
        innerHeight - footer.bottom <= 16,
    };
  });
  const { width, height } = page.viewportSize();
  assert.ok(layout.frameFits, `${width}×${height} 地図が最終取得欄の手前まで広がる`);
  assert.equal(layout.tableFits, tableOpen ? true : null, `${width}×${height} 一覧の表示と高さ`);
  assert.ok(layout.footerFits, `${width}×${height} 最終取得欄が画面左下に収まる`);
}

async function measure(page, step, group) {
  actions = [];
  await page.evaluate(() => {
    window.__diskTimings = [];
    window.__applied = [];
    performance.clearResourceTimings();
  });
  let start = 0;
  if (step === "toolbar") {
    const reload = page.locator('button[title^="リロード"]').first();
    if (!(await reload.isVisible())) await page.locator("#function-open-elm").click();
    await reload.waitFor();
    start = await page.evaluate(() => performance.now());
    await reload.click();
  } else if (step === "browser-reload") {
    await page.reload({ waitUntil: "commit" });
  } else {
    await page.goto(origin + "/mapview", { waitUntil: "commit" });
  }
  try {
    await page.waitForFunction(() => window.__applied?.length > 0, null, { timeout });
  } catch (e) {
    console.error(
      "startup failure",
      actions,
      page.url(),
      (await page.locator("body").innerText()).slice(0, 400),
    );
    throw e;
  }
  // スプラッシュや進捗表示がまだ操作を覆っている期間を含める。
  const ready = await page.evaluate(async () => {
    while (
      document.querySelector("#splash-screen") ||
      [...document.querySelectorAll(".progress-overlay,.overlay-progress-bar")].some(
        (el) => el.getClientRects().length > 0,
      )
    ) {
      await new Promise(requestAnimationFrame);
    }
    return performance.now();
  });
  if (!args.smoke) {
    const op = step === "warm" ? "read" : "save";
    try {
      await page.waitForFunction(
        (name) => window.__diskTimings.some((entry) => entry.name === name && entry.ok),
        op,
        { timeout: 15000 },
      );
    } catch (error) {
      console.error(
        "disk",
        step,
        group,
        actions,
        await page.evaluate(async () => ({
          disk: window.__diskTimings,
          location: location.href,
          pageText: document.body.innerText.slice(0, 400),
          db: await indexedDB.databases(),
          agent: navigator.userAgent,
          entry: performance.getEntriesByType("navigation")[0].type,
        })),
      );
      throw error;
    }
  }
  const result = await page.evaluate(async () => {
    const p = performance
      .getEntriesByType("resource")
      .filter((entry) => ["/marker/read/all", "/shapes"].includes(new URL(entry.name).pathname));
    const frame = [...document.querySelectorAll("iframe")].find((iframe) =>
      iframe.src.includes("data_source=parent"),
    );
    const snapshot = frame.contentWindow.__snapshot;
    const digest = async (items) => {
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(
          items
            .map((r) => r.id)
            .sort()
            .join("\n"),
        ),
      );
      return [...new Uint8Array(hash)].map((n) => n.toString(16).padStart(2, "0")).join("");
    };
    const store = document
      .querySelector("#app")
      .__vue_app__.config.globalProperties.$pinia._s.get("shapes");
    return {
      requests: p.map((r) => ({
        path: new URL(r.name).pathname,
        encoded: r.encodedBodySize,
        decoded: r.decodedBodySize,
        transfer: r.transferSize,
      })),
      shapes: snapshot.shapes.length,
      markerCount: Object.keys(snapshot.markers).length,
      iframeDigest: await digest(snapshot.shapes),
      parentDigest: await digest(store.getScopeRecords()),
      appliedMs: window.__applied.at(-1),
      disk: window.__diskTimings
        .filter((r) => r.ok)
        .map((r) => ({ name: r.name, ms: Math.round(r.end - r.start) })),
    };
  });
  assert.equal(result.iframeDigest, data[group].digest);
  assert.equal(result.parentDigest, data[group].digest);
  assert.equal(result.shapes, data[group].count);
  assert.equal(result.markerCount, 0);
  const expected = step === "warm" ? [] : ["/marker/read/all", "/shapes"];
  assert.deepEqual(actions.filter((a) => a.startsWith("/")).sort(), expected);
  assert.deepEqual(result.requests.map((r) => r.path).sort(), expected);
  if (step !== "warm") {
    if (!intercept)
      assert.equal(
        result.requests.find((r) => r.path === "/shapes").encoded,
        data[group].gzip.length,
      );
    assert.equal(result.requests.find((r) => r.path === "/shapes").decoded, data[group].bytes);
  }
  assert(actions.includes("auth"));
  if (step !== "toolbar") assert(actions.includes("layers"));
  return {
    step,
    counts: result.requests.length,
    gzipBodyBytes: result.requests.reduce(
      (n, r) => n + (r.path === "/shapes" ? data[group].gzip.length : emptyMarkers.length),
      0,
    ),
    transferBytes: intercept ? null : result.requests.reduce((n, r) => n + r.transfer, 0),
    decodedBytes: result.requests.reduce((n, r) => n + r.decoded, 0),
    shapes: result.shapes,
    readyMs: Math.round(ready - start),
    iframeAppliedMs: Math.round(result.appliedMs - start),
    disk: result.disk,
  };
}
try {
  for (const mode of modes)
    for (const scope of scopes)
      for (let i = 0; i < samples; i++) {
        identity = "A";
        const mobile = mode === "mobile";
        const context = await browser.newContext({
          viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
          isMobile: mobile,
          hasTouch: mobile,
          serviceWorkers: "block",
          ...(mobile
            ? {
                userAgent:
                  "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36",
              }
            : {}),
        });
        await context.addInitScript(observer);
        if (intercept) {
          await context.route("**/*", async (route) => {
            const req = route.request();
            if (new URL(req.url()).hostname === "fonts.googleapis.com")
              return route.fulfill({ contentType: "text/css", body: "" });
            if (new URL(req.url()).origin !== origin) return route.abort();
            let status = 200,
              headers = {},
              payload = "";
            await handleRequest(
              { url: req.url(), method: req.method(), headers: req.headers() },
              {
                writeHead(code, values) {
                  status = code;
                  headers = values ?? {};
                },
                end(value = "") {
                  payload = value;
                },
              },
            );
            if (headers["Content-Encoding"] === "gzip") {
              await new Promise((done) =>
                setTimeout(done, 40 + (payload.length * 8) / (downloadMbps * 1000)),
              );
              payload = gunzipSync(payload);
              delete headers["Content-Encoding"];
              delete headers["Content-Length"];
            }
            await route.fulfill({ status, headers, body: payload });
          });
        } else
          await context.route(/^https:\/\//, (route) =>
            new URL(route.request().url()).hostname === "fonts.googleapis.com"
              ? route.fulfill({ contentType: "text/css", body: "" })
              : route.abort(),
          );
        try {
          let page = await makePage(context);
          await page.goto(origin + "/seed");
          await page.evaluate(
            (id) => localStorage.setItem("geocode-web:last-active-layer-id", id),
            scope === "master" ? masterA : district,
          );
          const observations = [];
          observations.push(await measure(page, "cold", scope));
          if (!args.smoke) {
            await page.close();
            page = await makePage(context);
            observations.push(await measure(page, "warm", scope));
            if (i === 0 && scope === scopes[0]) {
              if (mobile) {
                await page.locator("#function-open-elm").click();
                await page.locator("#overlay-function:visible:not(.v-enter-active)").waitFor();
                assert.equal(await page.locator(".map-fetch-time").count(), 0);
              }
              await page.locator('button[title^="リロード"]:visible').waitFor();
              await page.screenshot({
                path: resolve(output, mode + "-toolbar.png"),
                animations: "disabled",
              });
              if (!mobile) {
                const toggle = page.locator(".map-object-table-toggle");
                await page.setViewportSize({ width: 1920, height: 1080 });
                await checkPcMapLayout(page, true);
                await toggle.click();
                await checkPcMapLayout(page, false);
                await page.setViewportSize({ width: 1024, height: 1366 });
                await checkPcMapLayout(page, false);
                await toggle.click();
                await checkPcMapLayout(page, true);
                for (const width of [390, 1024, 1400, 1401, 1280]) {
                  await page.setViewportSize({ width, height: 800 });
                  await checkPcToolbar(page, width);
                  await checkPcMapLayout(page, true);
                  await page.screenshot({
                    path: resolve(output, `pc-${width}-toolbar.png`),
                    animations: "disabled",
                  });
                }
              }
            }
            observations.push(await measure(page, "toolbar", scope));
            observations.push(await measure(page, "browser-reload", scope));
          }
          console.log(JSON.stringify({ mode, scope, sample: i + 1, observations }));
          samplesOut.push({ mode, scope, sample: i + 1, observations });
          await writeFile(
            resolve(output, "partial.json"),
            JSON.stringify({ samples: samplesOut, accountChecks }, null, 2),
          );
          if (i === 0 && scope === scopes[0] && !args.smoke && !args["skip-account"]) {
            identity = "expired";
            actions = [];
            await page.close();
            page = await makePage(context);
            await page.addInitScript(() => {
              if (window === window.top) window.__accountAudit = [];
            });
            await page.goto(origin + "/mapview", { waitUntil: "commit" });
            await page.waitForURL("**/account/login", { waitUntil: "commit" });
            await page.locator("input[type=password]").waitFor();
            assert(actions.includes("refresh"));
            assert(!actions.some((a) => a.startsWith("/")));
            assert.equal(await page.locator('iframe[src*="data_source=parent"]').count(), 0);
            assert.deepEqual(await page.evaluate(() => window.__accountAudit), []);
            await page.locator("form input[type=text]").first().fill("accountB");
            await page.locator("form input[type=password]").first().fill("test-password");
            await page.locator("form button[type=submit]").first().click();
            await page.waitForFunction(() => window.__applied.length > 0, null, { timeout });
            const applied = await page.evaluate(() =>
              [...document.querySelectorAll("iframe")]
                .find((el) => el.src.includes("data_source=parent"))
                .contentWindow.__snapshot.shapes.map((s) => [s.user_id, s.id]),
            );
            assert.deepEqual(applied, [[accountB, shapesB[0].id]]);
            const audit = await page.evaluate(() => window.__accountAudit);
            assert(audit.length > 0);
            for (const snapshot of audit)
              assert.deepEqual(snapshot, { markers: [], shapes: [[accountB, shapesB[0].id]] });
            assert.deepEqual(actions.filter((a) => a.startsWith("/")).sort(), [
              "/marker/read/all",
              "/shapes",
            ]);
            accountChecks.push({
              mode,
              refreshRejected: true,
              oldMapShown: false,
              accountBOnly: true,
            });
          }
        } finally {
          await context.close();
        }
      }
  await writeFile(
    resolve(output, intercept ? "intercept-results.json" : "results.json"),
    JSON.stringify(
      {
        browser: browser.version(),
        network: {
          transport: intercept ? "intercept" : "http",
          latencyMs: 40,
          downloadMbps,
          gzip: true,
        },
        dataset: { district: files[0], layers: files.length, shapes: shapesA.length },
        samples: samplesOut,
        accountChecks,
      },
      null,
      2,
    ) + "\n",
  );
} finally {
  await browser.close();
  server?.close();
}
