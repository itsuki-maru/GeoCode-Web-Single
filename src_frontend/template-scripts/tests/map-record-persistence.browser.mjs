// npm run test:browser（既存のChromeを使う場合は -- --playwright-path=/path/to/playwright/index.mjs）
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
const measure = process.argv.includes("--coverage");
async function browserModule(file) {
  const source = new URL("../src/map/common/" + file, import.meta.url);
  const compiled = ts.transpileModule(await readFile(source, "utf8"), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
      sourceMap: measure, inlineSources: measure,
    },
  });
  const sourceMap = measure ? JSON.parse(compiled.sourceMapText) : null;
  if (sourceMap) sourceMap.sources = [source.href];
  return { code: compiled.outputText, sourceMap, source };
}
const browser = await chromium.launch(playwrightPath ? { channel: "chrome" } : {});
try {
  const context = await browser.newContext();
  const modules = new Map([
    ["https://map.test/cache.js", await browserModule("map-record-persistence.ts")],
    ["https://map.test/map-cache-duration", await browserModule("map-cache-duration.ts")],
  ]);
  const coverage = measure
    ? (await import("./support/browser-coverage.mjs")).browserCoverage(modules)
    : null;
  await context.addInitScript(() => {
    Date.now = () => 1000;
  });
  await context.route("https://map.test/**", (route) => {
    const module = modules.get(route.request().url());
    return module
      ? route.fulfill({ contentType: "application/javascript", body: module.code })
      : route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><title>Map cache</title>",
        });
  });
  async function newTab(apiBase = "/api") {
    const tab = await context.newPage();
    if (coverage) await tab.coverage.startJSCoverage({ resetOnNavigation: false });
    await tab.goto("https://map.test/");
    await tab.evaluate(async (apiBase) => {
      const { MapRecordPersistence } = await import("/cache.js");
      window.db = new MapRecordPersistence(apiBase);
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
    }, apiBase);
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
  assert.equal(
    await first.evaluate(async () => {
      const staleShell = new (await import("/cache.js")).MapRecordPersistence("/api");
      return staleShell.session("A", false);
    }),
    null,
  );
  assert.equal(await other.evaluate(async () => (await read()).markers[0].id), "B-only");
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

  // 複数レイヤの同時取得をマージし、空・未取得・masterを区別する。
  const multi = await newTab();
  await multi.evaluate(async () => {
    await start("A");
    window.layerIds = ["master", "one", "two", "empty", "missing"];
    window.readLayer = async (id) => db.read(await ticket(), id, id === "master", layerIds);
    window.saveLayer = (t, id, markers, shapes, time, fromServer = true) =>
      db.save(t, id, id === "master", layerIds, markers, shapes, time, fromServer);
  });
  assert.deepEqual(
    await multi.evaluate(async () => {
      const t = await ticket();
      const writes = await Promise.all([
        saveLayer(t, "one", [marker("a", "one")], [], 10),
        saveLayer(t, "two", [], [{ ...shape("s"), layer_id: "two" }], 20),
        saveLayer(t, "empty", [], [], 30),
      ]);
      return [
        writes,
        (await readLayer("one")).markers[0].id,
        (await readLayer("two")).shapes[0].id,
        await readLayer("empty"),
        await readLayer("missing"),
        await readLayer("master"),
        await saveLayer(t, "one", [], [], 1),
      ];
    }),
    [[true, true, true], "a", "s", { markers: [], shapes: [], fetchedAt: 30 }, null, null, false],
  );

  // 他レイヤを保存しても未変更の読み取りは有効。同じレイヤの更新や編集は越えない。
  assert.deepEqual(
    await multi.evaluate(async () => {
      const t = await ticket();
      await saveLayer(t, "one", [marker("a", "one")], [], 35);
      const two = await db.read(t, "two", false, layerIds);
      const changed = await db.read(t, "one", false, layerIds);
      await db.patch(session, "marker", "a", marker("a", "one"));
      return [two.fetchedAt, changed, await db.read(t, "two", false, layerIds)];
    }),
    [20, null, null],
  );

  // master→個別表示では全件を維持する。個別再取得で、他レイヤの時刻を更新しない。
  assert.deepEqual(
    await multi.evaluate(async () => {
      await saveLayer(await ticket(), "master", [marker("a", "one"), marker("b", "two")], [], 40);
      const one = await readLayer("one");
      await saveLayer(await ticket(), "one", one.markers, one.shapes, 40, false);
      const reopened = new (await import("/cache.js")).MapRecordPersistence("/api");
      const account = await reopened.session("A");
      const master = await reopened.read(await reopened.begin(account), "master", true, layerIds);
      const two = await reopened.read(await reopened.begin(account), "two", false, layerIds);
      await saveLayer(await ticket(), "one", [marker("a", "one")], [], 50);
      const moved = await db.patch(
        session,
        "marker",
        "a",
        marker("a", "two", "2026-12-02T10:00:00"),
      );
      return [
        master.markers.map((r) => r.id),
        two.markers.map((r) => r.id),
        moved,
        await readLayer("one"),
        (await readLayer("two")).markers.map((r) => r.id).sort(),
        (await readLayer("two")).fetchedAt,
        await readLayer("master"),
      ];
    }),
    [["a", "b"], ["b"], true, { markers: [], shapes: [], fetchedAt: 50 }, ["a", "b"], 40, null],
  );

  // 同じ個別取得で複数の移動を見つけても、一つのIDを以前のレイヤに残さない。
  assert.deepEqual(
    await multi.evaluate(async () => {
      const saved = await saveLayer(
        await ticket(),
        "one",
        [marker("a", "one"), marker("b", "one")],
        [],
        60,
      );
      const previous = await readLayer("two");
      const beforeInvalidation = await ticket();
      await db.invalidate(session);
      const late = await saveLayer(beforeInvalidation, "missing", [], [], 70);
      return [saved, previous, late, await readLayer("one"), await readLayer("two")];
    }),
    [true, { markers: [], shapes: [], fetchedAt: 40 }, false, null, null],
  );

  // Aで消えたIDを、Bの古いGETや編集通知で作り直さない。Bの別IDの新規編集は保存する。
  await multi.evaluate(async () => {
    const t = await ticket();
    await Promise.all([
      saveLayer(t, "one", [marker("gone", "one")], [], 80),
      saveLayer(t, "two", [], [], 80),
    ]);
  });
  const delayed = await newTab();
  await delayed.evaluate(async () => {
    await start("A");
    window.before = await ticket();
    await db.read(before, "two", false, ["one", "two"]);
  });
  await multi.evaluate(async () => saveLayer(await ticket(), "one", [], [], 90));
  assert.deepEqual(
    await delayed.evaluate(async () => [
      await db.save(before, "two", false, ["one", "two"], [marker("gone", "two")], [], 85),
      await db.patch(session, "marker", "new", marker("new", "two")),
      await db.patch(session, "marker", "gone", marker("gone", "two")),
      await db.read(await ticket(), "two", false, ["one", "two"]),
    ]),
    [false, true, false, null],
  );

  // 個別再取得は既存の地物本体を読み直さず、索引のバッチ境界を越えて取得順を保つ。
  assert.deepEqual(
    await multi.evaluate(async () => {
      const rows = Array.from({ length: 1100 }, (_, i) => marker(String(i), "one"));
      const t = await ticket();
      await Promise.all([saveLayer(t, "one", rows, [], 91), saveLayer(t, "two", [], [], 91)]);
      const original = IDBObjectStore.prototype.get;
      let recordReads = 0;
      IDBObjectStore.prototype.get = function (key) {
        if (this.name === "marker" || this.name === "shape") recordReads++;
        return original.call(this, key);
      };
      try {
        const saved = await saveLayer(await ticket(), "one", rows.slice(1).reverse(), [], 92);
        const value = await readLayer("one");
        return [
          saved,
          recordReads,
          value.markers.length,
          value.markers[0].id,
          value.markers.at(-1).id,
        ];
      } finally {
        IDBObjectStore.prototype.get = original;
      }
    }),
    [true, 0, 1099, "1099", "1"],
  );

  // 制御行の書込みだけが失敗した世代と、別タブで後から確定した世代を区別する。
  assert.equal(
    await multi.evaluate(async () => {
      const t = await ticket();
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === "control") {
          this.transaction.abort();
          throw new DOMException("failed at commit", "QuotaExceededError");
        }
        return original.apply(this, args);
      };
      try {
        return await saveLayer(t, "one", [marker("failed", "one")], [], 93);
      } finally {
        IDBObjectStore.prototype.put = original;
      }
    }),
    false,
  );
  assert.equal(
    await delayed.evaluate(async () =>
      db.save(await ticket(), "one", false, ["one", "two"], [], [], 94),
    ),
    true,
  );
  assert.equal(
    await multi.evaluate(async () => db.patch(session, "marker", "late", marker("late", "one"))),
    false,
  );
  assert.equal(await multi.evaluate(() => readLayer("one")), null);

  // 実際のv1 DBを作成。既存の全件・個別・破損した保存分をv2で開く。
  for (const fixture of ["master", "layer", "invalid"]) {
    await multi.evaluate(async (fixture) => {
      const endpoint = new URL("/legacy-" + fixture, location.origin).href;
      const old = await new Promise((resolve, reject) => {
        const open = indexedDB.open("geocode-web:map-records:" + endpoint, 1);
        open.onupgradeneeded = () => {
          open.result.createObjectStore("control");
          open.result.createObjectStore("removed");
          for (const kind of ["marker", "shape"])
            open.result.createObjectStore(kind, { keyPath: "id" });
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      const all = fixture === "master";
      await new Promise((resolve, reject) => {
        const tx = old.transaction(["control", "marker"], "readwrite");
        tx.objectStore("marker").put({ id: "old", order: 0, record: marker("old", "one") });
        tx.objectStore("control").put(
          {
            accountId: "A",
            generation: "legacy-owner",
            revision: 2,
            dataRevision: "legacy-data",
            snapshot: {
              format: 1,
              layerId: all ? "master" : "one",
              isMaster: all,
              ownedLayerIds: all ? ["one", "empty", "master"] : ["one"],
              markerCount: fixture === "invalid" ? 2 : 1,
              shapeCount: 0,
              fetchedAt: 17,
              serial: "old",
              markerOrder: 1,
              shapeOrder: 0,
            },
          },
          "state",
        );
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      window.legacyDb = old;
      window.requestedVersion = null;
      old.onversionchange = (event) => {
        window.requestedVersion = event.newVersion;
      };
    }, fixture);

    const reader = await newTab("/legacy-" + fixture);
    if (fixture === "layer") {
      // v1接続を保持したまま別タブでv2を要求し、ブロック中も呼び出し元に制御が戻ることを確認する。
      await reader.evaluate(() => {
        void start("A");
      });
      await reader.waitForFunction(() => window.session !== undefined, undefined, { timeout: 5_000 });
      assert.equal(await multi.evaluate(() => window.requestedVersion), 2);
      assert.equal(await reader.evaluate(() => window.session), null, "v1接続の保持中は復元を見送る");
    }
    await multi.evaluate(() => window.legacyDb.close());
    const restored = await reader.evaluate(async () => {
      // ブロックされた場合も同じインスタンスで再試行し、旧タブが保存した内容を読み直す。
      await start("A");
      const load = async (id) =>
        db.read(await ticket(), id, id === "master", ["one", "empty", "master"]);
      const one = await load("one");
      return [
        one?.markers[0]?.id ?? null,
        one?.fetchedAt ?? null,
        (await load("master"))?.markers.length ?? null,
        (await load("empty"))?.markers.length ?? null,
      ];
    });
    assert.deepEqual(
      restored,
      fixture === "master"
        ? ["old", 17, 1, 0]
        : fixture === "layer"
          ? ["old", 17, null, null]
          : [null, null, null, null],
      "v1データの復元: " + fixture,
    );
    if (fixture === "layer") {
      // 再試行したタブを開いたまま次の更新を要求し、放棄した接続も残っていないことを確認する。
      await multi.evaluate(() =>
        new Promise((resolve, reject) => {
          const cleanup = indexedDB.deleteDatabase(window.legacyDb.name);
          cleanup.onblocked = () => reject(new Error("再試行後も古い接続がDBの削除をブロックした"));
          cleanup.onerror = () => reject(cleanup.error);
          cleanup.onsuccess = () => resolve();
        }),
      );
    }
    if (coverage) await coverage.collect(reader);
    await reader.close();
  }
  // master 由来の空レイヤも元の時刻で期限切れになる。個別の再取得は他レイヤを延命しない。
  const ttl = await newTab();
  await ttl.evaluate(() => start("ttl"));
  const ttlResult = await ttl.evaluate(async () => {
    const { setMapCacheHours } = await import("/map-cache-duration");
    let now = 1000;
    Date.now = () => now;
    const layers = ["master", "one", "two"];
    const readScope = async (id) => db.read(await ticket(), id, id === "master", layers);
    await db.save(await ticket(), "master", true, layers, [marker("a", "one")], [], now);
    now += 6 * 3600000 - 1;
    const before = await readScope("two");
    await db.patch(session, "marker", "a", marker("a", "one"));
    now++;
    const expired = [await readScope("one"), await readScope("two"), await readScope("master")];
    await db.save(await ticket(), "one", false, layers, [], [], now);
    const refreshed = await readScope("one");
    const other = await readScope("two");
    setMapCacheHours("/api", "ttl", 0);
    const disabled = await readScope("one");
    const written = await db.save(await ticket(), "two", false, layers, [], [], now);
    return { before, expired, refreshed, other, disabled, written };
  });
  assert.deepEqual(ttlResult, {
    before: { markers: [], shapes: [], fetchedAt: 1000 },
    expired: [null, null, null],
    refreshed: { markers: [], shapes: [], fetchedAt: 1000 + 6 * 3600000 },
    other: null,
    disabled: null,
    written: false,
  });

  // 保存と編集の両方で、行の書き込み開始後にキャッシュが無効になった場合を検証する。
  for (const operation of ["save", "patch"]) {
    const account = "interrupted-" + operation;
    assert.equal(
      await first.evaluate(async (account) => {
        await start(account);
        return save([marker("original")], [shape("original-shape", account)]);
      }, account),
      true,
    );
    await other.evaluate((account) => start(account), account);
    const before = await other.evaluate(() => read());
    assert.equal(before.markers[0].id, "original");
    assert.equal(before.shapes[0].id, "original-shape");

    const result = await first.evaluate(async (operation) => {
      const { setMapCacheHours } = await import("/map-cache-duration");
      const put = IDBObjectStore.prototype.put;
      let transactionOutcome;
      IDBObjectStore.prototype.put = function (...args) {
        const request = put.apply(this, args);
        if (this.name === "marker" && args[0].id === "original") {
          // 本物のputを発行した直後、同じトランザクションのコミット前に設定を変更する。
          setMapCacheHours("/api", session.accountId, 0);
          transactionOutcome = new Promise((resolve) => {
            this.transaction.addEventListener("abort", () => resolve("abort"), { once: true });
            this.transaction.addEventListener("complete", () => resolve("complete"), { once: true });
          });
        }
        return request;
      };
      try {
        const changed = { ...marker("original"), detail: "interrupted edit" };
        const written =
          operation === "save"
            ? await save([changed], [shape("replacement", session.accountId)])
            : await db.patch(session, "marker", changed.id, changed);
        return { written, outcome: await transactionOutcome };
      } finally {
        IDBObjectStore.prototype.put = put;
      }
    }, operation);
    assert.deepEqual(result, { written: false, outcome: "abort" }, operation);
    assert.equal(await other.evaluate(() => read()), null, operation + " 無効中の読み取り");
    const reopened = await other.evaluate(async () => {
      const { setMapCacheHours } = await import("/map-cache-duration");
      setMapCacheHours("/api", session.accountId, 6);
      return read();
    });
    // 保存の中断では前の完全版を保持する。サーバー確定済みの編集を反映できなければ原本を失効させる。
    assert.deepEqual(reopened, operation === "save" ? before : null, operation + " 再有効化後の原本");
  }
  if (coverage) {
    for (const page of context.pages()) await coverage.collect(page);
    await coverage.write();
  }
  console.log("Verified IndexedDB persistence, upgrade recovery and interrupted writes.");
} finally {
  await browser.close();
}
