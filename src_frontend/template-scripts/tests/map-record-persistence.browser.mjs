// node tests/map-record-persistence.browser.mjs --playwright-path=/path/to/playwright/index.mjs
// 実際の IndexedDB を使う。外部サーバー・認証情報は使用しない。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const playwrightPath = process.argv.find((arg) => arg.startsWith("--playwright-path="))?.slice(18);
const { chromium } = await import(
  playwrightPath ? pathToFileURL(resolve(playwrightPath)).href : "playwright"
);
const source = await readFile(
  new URL("../src/map/common/map-record-persistence.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const browser = await chromium.launch({ headless: true, channel: "chrome" });
try {
  const context = await browser.newContext();
  await context.route("https://map.test/**", (route) =>
    route.request().url().endsWith(".js")
      ? route.fulfill({ contentType: "application/javascript", body: outputText })
      : route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><title>Map cache</title>",
        }),
  );
  async function newTab() {
    const tab = await context.newPage();
    await tab.goto("https://map.test/");
    await tab.evaluate(async () => {
      const { MapRecordPersistence } = await import("/cache.js");
      window.db = new MapRecordPersistence("/api");
      window.start = async (accountId) => {
        window.session = await db.session(accountId);
      };
      window.ticket = () => db.begin(session);
      window.save = async (markers, shapes, master = false) =>
        db.save(
          await ticket(),
          master ? "master" : "L",
          master,
          ["L", "master"],
          markers,
          shapes,
          42,
        );
      window.read = async (master = false, layers = ["master", "L"]) =>
        db.read(await ticket(), master ? "master" : "L", master, layers);
      window.marker = (id, layer_id = "L", update_at = "2026-12-01T01:00:00") => ({
        id,
        layer_id,
        marker_name: id,
        latitude: 35,
        longitude: 139,
        detail: "",
        update_at,
      });
      window.shape = (id, user_id = "A") => ({
        id,
        user_id,
        layer_id: "L",
        shape_type: "circle",
        name: id,
        geojson: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [139, 35] },
          properties: { radius: 3 },
        },
        created_at: "2026-12-01T01:00:00",
        updated_at: "2026-12-01T01:00:00",
      });
    });
    return tab;
  }
  const first = await newTab(),
    other = await newTab();
  await first.evaluate(() => start("A"));
  assert.equal(await first.evaluate(() => read()), null);
  assert.equal(await first.evaluate(() => save([], [])), true);
  assert.deepEqual(await first.evaluate(() => read()), { markers: [], shapes: [], fetchedAt: 42 });

  // 512行の読書き境界をまたぎ、別タブ・別インスタンスで復元する。
  assert.equal(
    await first.evaluate(() =>
      save(
        Array.from({ length: 1100 }, (_, i) => marker(String(i))),
        [shape("a")],
        true,
      ),
    ),
    true,
  );
  await other.evaluate(() => start("A"));
  assert.deepEqual(
    await other.evaluate(async () => {
      const value = await read(true);
      return [
        value.markers.length,
        value.markers.slice(8, 11).map((row) => row.id),
        value.shapes[0].id,
        value.fetchedAt,
      ];
    }),
    [1100, ["8", "9", "10"], "a", 42],
  );
  assert.equal(await other.evaluate(() => read(true, ["master", "L", "new"])), null);
  assert.equal(await other.evaluate(() => save([marker("one", "foreign")], [])), false);
  assert.equal(await other.evaluate(() => save([], [shape("owned-by-B", "B")])), false);

  // ID重複による途中のIDBトランザクション失敗後も、前の完全版を読める。
  assert.equal(await other.evaluate(() => save([marker("dup"), marker("dup")], [])), false);
  assert.equal(await first.evaluate(async () => (await read(true)).markers.length), 1100);

  await first.evaluate(async () => {
    window.oldTicket = await ticket();
  });
  await other.evaluate(() => db.patch(session, "marker", "2", null));
  assert.equal(
    await first.evaluate(() => db.save(oldTicket, "L", false, ["L"], [marker("2")], [], 60)),
    false,
  );
  const epochs = await first.evaluate(async () => {
    // 外部の削除を知る直前に自タブが別の1件を保存しても、メモリの失効は隠れない。
    await db.patch(session, "marker", "6", marker("6", "L", "2026-12-01T02:00:00"));
    const afterForeignDelete = (await ticket()).memoryEpoch;
    await db.patch(session, "marker", "7", marker("7", "L", "2026-12-01T02:00:00"));
    return [oldTicket.memoryEpoch, afterForeignDelete, (await ticket()).memoryEpoch];
  });
  assert.ok(epochs[1] > epochs[0]);
  assert.equal(epochs[2], epochs[1]);
  const selectionEpoch = await first.evaluate(async () => (await ticket()).memoryEpoch);
  await other.evaluate(async () => {
    const saved = await read(true);
    await db.save(
      await ticket(),
      "master",
      true,
      ["L", "master"],
      saved.markers,
      saved.shapes,
      42,
      false,
    );
  });
  assert.equal(await first.evaluate(async () => (await ticket()).memoryEpoch), selectionEpoch);
  assert.equal(
    await first.evaluate(async () => (await read(true)).markers.some((r) => r.id === "2")),
    false,
  );
  await other.evaluate(() =>
    db.patch(session, "marker", "8", marker("8", "L", "2026-12-01T01:00:00.000002")),
  );
  await other.evaluate(() =>
    db.patch(session, "marker", "8", marker("8", "master", "2026-12-01T01:00:00.000001")),
  );
  assert.equal(
    await first.evaluate(async () => (await read(true)).markers.find((r) => r.id === "8").layer_id),
    "L",
  );
  assert.equal(await first.evaluate(() => save([marker("m")], [shape("s")])), true);
  await first.evaluate(() => db.patch(session, "marker", "m", marker("m", "master")));
  await first.evaluate(() => db.patch(session, "shape", "s", null));
  assert.deepEqual(await first.evaluate(() => read()), { markers: [], shapes: [], fetchedAt: 42 });
  await first.evaluate(() => db.invalidate(session));
  assert.equal(await first.evaluate(() => read()), null);
  // 一括更新済みの時点でIDBの削除に失敗しても、別タブが古い完全版を復元しない。
  await first.evaluate(() => save([marker("before-import")], []));
  await first.evaluate(async () => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = () => {
      throw new DOMException("unavailable", "InvalidStateError");
    };
    try {
      await db.invalidate(session);
    } finally {
      IDBDatabase.prototype.transaction = original;
    }
  });
  assert.equal(await other.evaluate(() => read()), null);
  assert.equal(
    await other.evaluate(async () => db.save(await ticket(), "L", false, ["L"], [], [], 42, false)),
    false,
  );
  assert.equal(await other.evaluate(() => save([marker("after-import")], [])), true);
  assert.deepEqual(await first.evaluate(async () => (await read()).markers.map((r) => r.id)), [
    "after-import",
  ]);

  // Aのセッション消失後にBを確認したタブはAのスナップショットを使用しない。
  await first.evaluate(() => save([marker("A-only")], [shape("A-only")]));
  await first.evaluate(async () => {
    window.oldTicket = await ticket();
  });
  await other.evaluate(() => start("B"));
  assert.equal(await other.evaluate(() => read()), null);
  assert.equal(await other.evaluate(() => save([marker("B-only")], [shape("B-only", "B")])), true);
  assert.equal(await first.evaluate(() => db.begin(session)), null);
  assert.equal(await first.evaluate(() => db.read(oldTicket, "L", false, ["L"])), null);
  assert.equal(
    await first.evaluate(() => db.save(oldTicket, "L", false, ["L"], [marker("late-A")], [], 68)),
    false,
  );
  assert.equal(
    await first.evaluate(() => db.patch(session, "marker", "late-A", marker("late-A"))),
    false,
  );
  assert.equal(await first.evaluate(() => db.session("A")), null);
  await first.evaluate(() => db.revoke("A"));
  assert.deepEqual(await other.evaluate(async () => (await read()).markers.map((r) => r.id)), [
    "B-only",
  ]);
  // 他タブのログアウト通知に応じた detach は本体を書き換えない。
  await first.evaluate(async () => {
    db.detach();
    await start("B");
  });
  assert.deepEqual(await first.evaluate(async () => (await read()).markers.map((r) => r.id)), [
    "B-only",
  ]);

  // 明示ログアウトで抹消される。同じアカウントでの再ログインにも旧チケットは使えない。
  await other.evaluate(async () => {
    window.oldTicket = await ticket();
    await db.revoke("B");
    await start("B");
  });
  assert.equal(await other.evaluate(() => read()), null);
  assert.equal(
    await other.evaluate(() => db.patch(oldTicket, "marker", "B-old", marker("B-old"))),
    false,
  );
  console.log(
    "Verified IndexedDB snapshots, mutations, interrupted writes, ownership changes and stale tabs.",
  );
} finally {
  await browser.close();
}
