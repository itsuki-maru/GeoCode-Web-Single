// 端末内サーバーから起動する。Edgeのタッチ表示と実際のVue・地図・ファイル操作を確認する。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("../../src_frontend/template-scripts/node_modules/playwright");

const origin = process.env.GEOCODE_IPAD_ORIGIN;
const session = process.env.GEOCODE_IPAD_SESSION;
const output = process.env.GEOCODE_IPAD_OUTPUT;
const fixture = process.env.GEOCODE_IPAD_FIXTURES || process.env.GEOCODE_IPAD_P0_OUTPUT;
delete process.env.GEOCODE_IPAD_SESSION; // Edge の子プロセスには渡さない
const viewport = { width: 1024, height: 768 };
const survey = { name: "現地点検地点", detail: "現地で登録した記録" };
const report = {
  browser: "Edge", viewport, stage: "setup", passed: false,
  gridResponses: 0, gridFailures: 0, pageErrors: 0, httpErrors: 0, cspFailures: 0, initCalls: 0,
  blockedRequests: 0, blockedByOrigin: {}, screenshots: [],
};

function block(url, type) {
  // 外部 URL のパス・クエリや、リクエストヘッダーは記録しない。
  report.blockedRequests++;
  const key = type + " " + url.origin;
  report.blockedByOrigin[key] = (report.blockedByOrigin[key] || 0) + 1;
}

async function screenshot(page, file) {
  await page.screenshot({ path: path.join(output, file), animations: "disabled" });
  report.screenshots.push(file);
}

// 初回設定のHTMLをそのまま使い、WindowsではTauriのコマンド応答だけを模擬する。
async function checkSetup(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  try {
    const url = origin + "/__setup-test";
    const body = fs.readFileSync(path.join(__dirname, "../../setup/ipad.html"), "utf8")
      .replaceAll("{{nonce}}", "trial");
    await page.route(url, (route) => route.fulfill({
      body, contentType: "text/html; charset=utf-8",
      headers: { "Content-Security-Policy": "default-src 'none'; script-src 'nonce-trial'; style-src 'nonce-trial'; form-action 'none'" },
    }));
    await page.addInitScript(() => {
      window.calls = 0;
      window.__TAURI_INTERNALS__ = {
        async invoke(command, { credentials, recovery, open }) {
          if (command !== "ipad_start") throw Error("command");
          window.calls++;
          if (window.calls === 1 && credentials === null) return "needsSetup";
          if (window.calls === 2 && credentials?.username === "fielduser"
            && credentials.password === "LocalTrial-1248") throw "確認用の起動エラー";
          if (window.calls === 3 && credentials === null) return "configured";
          if (window.calls === 4 && recovery?.code === "sample-code" && recovery.password === "New-Trial-4821") {
            return { recoveryCode: "new-sample-code" };
          }
          if (window.calls === 5 && open) return "opening";
          throw Error("credentials");
        },
      };
    });
    await page.goto(url);
    await page.locator("#setup").waitFor();
    await screenshot(page, "setup.png");
    await page.locator("#username").fill("fielduser");
    await page.locator("#password").fill("LocalTrial-1248");
    await page.locator("#confirm").fill("mismatch");
    await page.locator("#create").tap();
    assert.match(await page.locator("#error").innerText(), /一致しません/);
    assert.equal(await page.evaluate(() => window.calls), 1);
    await page.locator("#confirm").fill("LocalTrial-1248");
    await page.locator("#create").tap();
    await page.locator("#retry").waitFor();
    assert.equal(await page.locator("#error").innerText(), "確認用の起動エラー");
    for (const field of ["#password", "#confirm"]) {
      assert.ok((await page.locator(field).inputValue()) === "");
    }
    await page.locator("#retry").tap();
    await page.locator("#recover").tap();
    await page.locator("#recovery-input").fill("sample-code");
    await page.locator("#new-password").fill("New-Trial-4821");
    await page.locator("#new-confirm").fill("New-Trial-4821");
    await page.locator("#reset-submit").tap();
    await page.locator("#issued").waitFor();
    assert.equal(await page.locator("#recovery-code").innerText(), "new-sample-code");
    assert.ok(await page.locator("#continue").isDisabled());
    await page.locator("#saved-code").check();
    await page.locator("#continue").tap();
    await page.locator("#status").filter({ hasText: "ログイン画面を開いています" }).waitFor();
    report.setupJsMock = true;
  } finally {
    await page.close();
  }
}

async function checkDevice(page) {
  report.stage = "device";
  await page.locator("#toolbar-open-elm").tap();
  assert.equal(await page.locator('[title="共有マップ一覧"]').count(), 0);
  await page.locator("a[href='/device']").tap();
  await page.waitForURL(origin + "/device");
  const region = path.join(fixture, "geodata");
  const roads = path.join(region, "routing", "00000000-0000-4000-8000-000000000001");
  const done = (text) => page.locator("#status").filter({ hasText: text }).waitFor();
  report.stage = "install-region";
  await page.locator("#region input").setInputFiles(path.join(region, "region.gcmap"));
  await page.locator("#region button").tap();
  await done("地図を追加しました");
  await page.getByRole("button", { name: "この背景を使用" }).tap();
  await done("更新しました");
  report.stage = "install-roads";
  await page.locator("#roads input[name=graph]").setInputFiles(path.join(roads, "graph.sqlite"));
  await page.locator("#roads input[name=manifest]").setInputFiles(path.join(roads, "generation.json"));
  await page.locator("#roads button").tap();
  await done("道路網を切り替えました");
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await screenshot(page, "device.png");
  for (const width of [768, 375]) {
    await page.setViewportSize({ width, height: 1024 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.setViewportSize(viewport);
  report.stage = "export-records";
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#save").tap()]);
  const file = path.join(output, "records.gcr");
  await download.saveAs(file);
  assert.ok(fs.statSync(file).size > 0);
  report.stage = "restore-records";
  await page.locator("#records input").setInputFiles(file);
  await page.locator("#records button").tap();
  await done("取り込みました");
  // 応答後に画面を閉じて再送した場合も、追加は1回だけ。
  report.stage = "retry-records";
  await page.reload();
  await page.locator("#records input").setInputFiles(file);
  await page.locator("#records button").tap();
  await done("取り込みました");
  const state = await page.evaluate(async () => ({
    status: await (await fetch("/device/status")).json(),
    records: Object.values(await (await fetch("/marker/read/all")).json()),
  }));
  assert.equal(state.records.filter(m => m.marker_name === survey.name).length, 2);
  assert.equal(state.status.maps.length, 1);
  assert.equal(state.status.maps[0].id, state.status.selected);
  assert.deepEqual(state.status.roads.modes, ["DRIVE", "WALK"]);
  report.stage = "region";
  await page.getByRole("link", { name: "地図へ戻る" }).tap();
  const frame = page.frameLocator("#map-iframe");
  const tile = frame.locator('img.leaflet-tile-loaded[src*="/offline-tiles/' + state.status.selected + '/"]').first();
  await tile.waitFor();
  const info = await tile.evaluate(() => {
    const settings = window.__GEOCODE_MAP_BOOTSTRAP__;
    return { id: settings.offlineMapId, modes: settings.osrmModes, zoom: settings.initialView.zoom };
  });
  assert.equal(info.id, state.status.selected);
  assert.equal(info.zoom, 15);
  assert.deepEqual(info.modes, ["DRIVE", "WALK"]);
  assert.equal(report.initCalls, 3);
  await page.locator("#splash-screen").waitFor({ state: "hidden" });
  await screenshot(page, "region.png");
  report.region = true;
  report.portable = true;
  report.retryWithoutDuplicate = true;
}

async function waitForMap(page) {
  const frame = page.frameLocator("#map-iframe");
  const map = frame.locator("body.map-mobile-controls #map.leaflet-container");
  await map.waitFor();
  await page.locator("#splash-screen, .overlay-progress-bar:visible").first().waitFor({ state: "hidden" });
  const state = await map.evaluate(() => {
    const { page, dataSource } = window.__GEOCODE_MAP_BOOTSTRAP__;
    return { page, dataSource, url: location.origin + location.pathname };
  });
  assert.equal(state.url, origin + "/map");
  assert.equal(state.page, "map-mobile");
  assert.equal(state.dataSource, "parent");
  const tile = map.locator('img.leaflet-tile-loaded[src*="/offline-tiles/grid/"]').first();
  await tile.waitFor();
  assert.ok(await tile.evaluate((img) => img.complete && img.naturalWidth > 0));
  return { frame, map };
}

async function run() {
  assert.ok(origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin));
  assert.equal(new URL(origin).origin, origin);
  assert.ok(session && output && path.isAbsolute(output) && fs.statSync(output).isDirectory());
  const browser = await chromium.launch({
    channel: "msedge", headless: true,
    args: ["--disable-background-networking", "--disable-component-update", "--disable-sync", "--no-first-run"],
  });
  try {
    const context = await browser.newContext({
      viewport, hasTouch: true, isMobile: true, locale: "ja-JP", serviceWorkers: "block",
      userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    });
    await context.addCookies([
      { url: origin + "/", name: "app_session", value: session, httpOnly: true, sameSite: "Strict" },
    ]);
    await context.route("**/*", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      block(url, request.resourceType());
      return route.abort("blockedbyclient");
    });
    await context.routeWebSocket("**/*", (socket) => {
      block(new URL(socket.url()), "websocket");
      return socket.close();
    });
    await checkSetup(context);
    const page = await context.newPage();
    page.on("requestfailed", (request) => {
      if (request.failure()?.errorText === "csp") report.cspFailures++;
    });
    page.setDefaultTimeout(15_000);
    page.on("pageerror", () => report.pageErrors++);
    page.on("response", (response) => {
      const url = new URL(response.url());
      const anonymous = report.stage === "login" && response.status() === 401
        && ["/account/auth", "/account/refresh"].includes(url.pathname);
      if (url.origin === origin && response.status() >= 400 && !anonymous) {
        report.httpErrors++;
        report.lastHttpFailure = [response.status(), url.pathname.split("/")[1]];
      }
      if (url.origin === origin && url.pathname === "/app-init") report.initCalls++;
      if (url.origin !== origin || !url.pathname.startsWith("/offline-tiles/grid/")) return;
      if (response.ok() && response.headers()["content-type"]?.startsWith("image/png")) {
        report.gridResponses++;
      } else {
        report.gridFailures++;
      }
    });

    report.stage = "login";
    const entry = await page.goto(origin + "/index");
    assert.equal(entry.status(), 200);
    await page.locator("#username").waitFor();
    await page.locator("#splash-screen").waitFor({ state: "hidden" });
    await screenshot(page, "login.png");
    await page.locator("#username").fill("fielduser");
    await page.locator("#password").fill("LocalTrial-1248");
    const [login] = await Promise.all([
      page.waitForResponse((res) => res.url() === origin + "/account/token" && res.request().method() === "POST"),
      page.locator('.login button[type="submit"]').tap(),
    ]);
    assert.equal(login.status(), 200);
    report.stage = "initial-map";
    const { frame, map } = await waitForMap(page);
    assert.equal(await frame.locator(".leaflet-marker-pane .leaflet-marker-icon").count(), 0);
    assert.ok(report.gridResponses > 0);
    await screenshot(page, "map.png");

    // このテスト専用のブラウザーで位置情報を拒否し、手動入力へ進めることを確認する。
    report.stage = "location-denied";
    await context.grantPermissions([], { origin });
    assert.equal(await map.evaluate(async () =>
      (await navigator.permissions.query({ name: "geolocation" })).state), "denied");
    await frame.getByRole("button", { name: "現在位置", exact: true }).tap();
    await frame.locator("#mode-description").filter({ hasText: "現在位置を取得できません" }).waitFor();
    report.locationDenied = true;

    // 実際の入力モードで地図をタップし、一覧から開いた編集画面で保存する。
    report.stage = "create";
    await frame.locator('label[for="inputMode"]').tap();
    await frame.locator("#inputMode:checked").waitFor({ state: "attached" });
    const bounds = await map.boundingBox();
    const position = { x: Math.floor(bounds.width / 2), y: Math.floor(bounds.height / 2) };
    const [created] = await Promise.all([
      page.waitForResponse((res) => res.url().startsWith(origin + "/marker?") && res.request().method() === "POST"),
      map.tap({ position }),
    ]);
    assert.ok(created.ok(), "marker POST failed");
    const { id } = await created.json();
    assert.ok(id, "marker ID missing");
    const coords = new URL(created.url()).searchParams;
    const latitude = Number(coords.get("latitude")), longitude = Number(coords.get("longitude"));
    assert.ok(coords.has("latitude") && coords.has("longitude") &&
      Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180, "invalid marker coordinates");
    const pin = frame.locator(".leaflet-marker-pane .leaflet-marker-icon");
    await pin.waitFor();
    const box = await pin.boundingBox();
    report.pinOffset = {
      x: box.x + box.width / 2 - bounds.x - position.x,
      y: box.y + box.height - bounds.y - position.y,
    };
    report.stage = "edit";
    await page.locator("#function-open-elm").tap();
    await page.locator("#overlay-function .object-row .object-name-content").tap();
    report.stage = "form";
    await page.locator("#object-name-marker").fill(survey.name);
    await page.locator("textarea#detail").fill(survey.detail);
    report.stage = "save";
    const [saved] = await Promise.all([
      page.waitForResponse((res) => res.url() === origin + "/marker/update/" + id && res.request().method() === "PUT"),
      page.getByRole("button", { name: "変更を保存", exact: true }).tap(),
    ]);
    assert.ok(saved.ok(), "marker PUT failed");
    report.stage = "confirmation";
    await page.getByText("更新しました。", { exact: true }).waitFor();
    await page.locator(".btn-close button:visible").filter({ hasText: "閉じる" }).tap();

    report.stage = "vue-refresh";
    await page.locator('#overlay-function button[title="リロード"]').tap();
    await page.locator("#overlay-function .object-row").filter({ hasText: survey.name }).waitFor();
    await page.locator("#function-close-elm").tap();
    await frame.locator(".leaflet-marker-pane .leaflet-marker-icon").waitFor();

    // /mapview は Vue 内の URL。アプリの起動経路 /index から画面と iframe を作り直す。
    report.stage = "reopen";
    const initialResponses = report.gridResponses;
    await page.goto(origin + "/index");
    const reopened = await waitForMap(page);
    assert.ok(report.gridResponses > initialResponses);
    const icons = reopened.frame.locator(".leaflet-marker-pane .leaflet-marker-icon");
    await icons.waitFor();
    assert.equal(await icons.count(), 1);
    await icons.tap();
    const popup = reopened.frame.locator(".leaflet-popup .geocode-content-popup");
    await popup.waitFor();
    assert.equal(await popup.getAttribute("data-content-key"), "marker:" + id);
    assert.equal(await popup.locator(".popup-content-title").innerText(), survey.name);
    assert.equal((await popup.locator(".popup-content-body").innerText()).trim(), survey.detail);
    await screenshot(page, "marker.png");

    report.stage = "verify";
    const records = await page.evaluate(async () => {
      const response = await fetch("/marker/read/all", { cache: "no-store", redirect: "error" });
      return response.json();
    });
    assert.equal(Object.keys(records).length, 1);
    assert.equal(records[id].marker_name, survey.name);
    assert.equal(records[id].latitude, latitude);
    assert.equal(records[id].longitude, longitude);
    assert.ok(Math.abs(report.pinOffset.x) < 4 && Math.abs(report.pinOffset.y) < 4, "pin offset from tap");
    assert.equal(await popup.locator('a[href^="http"]').count(), 0);
    assert.equal(report.initCalls, 2);
    if (fixture) await checkDevice(page);
    assert.equal(report.gridFailures, 0);
    assert.equal(report.blockedRequests, 0);
    assert.equal(report.cspFailures, 0);
    assert.equal(report.httpErrors, 0);
    assert.equal(report.pageErrors, 0);
    report.markersAfterReopen = Object.keys(records).length;
    report.stage = "complete";
    report.passed = true;
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  // 異常時に呼び出し記録・リクエストヘッダーや入力内容を保存しない。
  const message = String(error.message).split(/\r?\n/)[0];
  report.reason = message.replaceAll(session || "app_session", "[session]")
    .replaceAll("LocalTrial-1248", "[password]").slice(0, 200);
  report.passed = false;
  process.exitCode = 1;
}).finally(() => {
  const json = JSON.stringify(report, null, 2);
  console.log(json);
  if (output && path.isAbsolute(output)) {
    fs.writeFileSync(path.join(output, "result.json"), json, { flag: "wx" });
  }
});
