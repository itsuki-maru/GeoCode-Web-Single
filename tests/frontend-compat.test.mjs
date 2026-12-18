import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, basename, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
  inventory,
  normalize,
  workspace,
} from "../scripts/check-frontend-compat.mjs";

async function temporaryRoot(t) {
  const root = await mkdtemp(join(tmpdir(), "frontend-compat-"));
  t.after(async () => {
    // この試験で作成した一時ディレクトリだけを削除する。
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(basename(root).startsWith("frontend-compat-"));
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function put(root, path, content) {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

async function createFrontend(root, version) {
  for (const project of [
    "frontend",
    "frontend-admin",
    "frontend-mobile",
    "template-scripts",
  ]) {
    const prefix = `src_frontend/${project}`;
    await put(root, `${prefix}/package.json`, JSON.stringify({ version }));
    await put(
      root,
      `${prefix}/package-lock.json`,
      JSON.stringify({
        version,
        lockfileVersion: 3,
        packages: { "": { version } },
      }),
    );
  }
  await put(
    root,
    "src_frontend/frontend/public/licenses.html",
    `GeoCode-Web Version ${version}`,
  );
  await put(root, "src/templates/map-mobile.html", "共通テンプレート\n");
}

function invoke(...args) {
  return spawnSync(
    process.execPath,
    ["scripts/check-frontend-compat.mjs", ...args],
    {
      cwd: workspace,
      encoding: "utf8",
    },
  );
}

test("改行と製品版番号だけを正規化し依存関係の差を検出する", () => {
  const path = "src_frontend/frontend/package-lock.json";
  const lock = (version, dependency) =>
    Buffer.from(
      JSON.stringify({
        version,
        lockfileVersion: 3,
        packages: {
          "": { version },
          "node_modules/example": { version: dependency },
        },
      }),
    );
  assert.deepEqual(
    normalize(path, lock("1.14.0", "2.0.0")),
    normalize(path, lock("1.40.0", "2.0.0")),
  );
  assert.notDeepEqual(
    normalize(path, lock("1.14.0", "2.0.0")),
    normalize(path, lock("1.40.0", "2.1.0")),
  );
  assert.deepEqual(
    normalize("src/templates/map.html", Buffer.from("a\r\nb\r\n")),
    Buffer.from("a\nb\n"),
  );
  const binary = Buffer.from([0, 13, 10, 255]);
  assert.deepEqual(
    normalize("src_frontend/frontend/public/image.png", binary),
    binary,
  );
});

test("ライセンスの版表示以外を無視せず不足した表示も拒否する", () => {
  const path = "src_frontend/frontend/public/licenses.html";
  const first = normalize(
    path,
    Buffer.from("GeoCode-Web Version 1.14.0\nDependency 1.14.0"),
  );
  const next = normalize(
    path,
    Buffer.from("GeoCode-Web Version 1.40.0\nDependency 1.14.0"),
  );
  assert.deepEqual(first, next);
  assert.notDeepEqual(
    first,
    normalize(
      path,
      Buffer.from("GeoCode-Web Version 1.40.0\nDependency 1.40.0"),
    ),
  );
  assert.throws(() => normalize(path, Buffer.from("no version")), /一意/);
});

test("全フロント領域と設定例を調べ生成物や実環境設定を比較しない", async (t) => {
  const root = await temporaryRoot(t);
  const paths = [
    "src_frontend/scripts/build.ps1",
    "src_frontend/main/MEMO.txt",
    "src_frontend/SPECIFICATION.md",
    "src_frontend/frontend/.env.example",
    "src/templates/map.html",
    "src_frontend/frontend/.env.local",
    "src_frontend/frontend/node_modules/module/index.js",
    "src_frontend/main/dist/old-local-tiles.js",
  ];
  for (const path of paths) await put(root, path, path);
  const files = await inventory(root);
  assert.deepEqual(
    [...files.keys()],
    paths.slice(0, 5).sort((a, b) => a.localeCompare(b, "en")),
  );
});

test("SQLite版の製品バージョンを移植元なしで検査できる", () => {
  const result = invoke();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /SQLite版フロントの製品バージョン: OK/);
});

test("単体検査は画面変更を許容し、ライセンス・ロックファイルの製品番号の不一致を検出する", async (t) => {
  const target = await temporaryRoot(t);
  await createFrontend(target, "1.2.3");
  const check = () => invoke("--target-root", target);
  await put(target, "src_frontend/frontend/src/App.vue", "変更した画面");
  await put(target, "src/templates/map-mobile.html", "変更したテンプレート");
  const result = check();
  assert.equal(result.status, 0, result.stderr);

  const license = "src_frontend/frontend/public/licenses.html";
  await put(target, license, "GeoCode-Web Version 1.2.30");
  const wrongLicense = check();
  assert.equal(wrongLicense.status, 1);
  assert.match(wrongLicense.stderr, /ライセンス/);

  await put(target, license, "GeoCode-Web Version 1.2.3");
  await put(
    target,
    "src_frontend/frontend-admin/package.json",
    JSON.stringify({ version: "1.2.4" }),
  );
  const wrongPackage = check();
  assert.equal(wrongPackage.status, 1);
  assert.match(wrongPackage.stderr, /不整合: src_frontend\/frontend-admin/);
});

test("移植時は保存した両版を直接比較し、製品番号と改行が違っても一致する", async (t) => {
  const root = await temporaryRoot(t);
  const source = join(root, "移植 元");
  const target = join(root, "SQLite");
  await createFrontend(source, "1.40.0");
  await createFrontend(target, "1.14.0");
  await put(source, "src/templates/map-mobile.html", "共通テンプレート\r\n");
  const check = () => invoke("--source-root", source, "--target-root", target);
  const result = check();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /フロント互換性: OK/);

  // 両版で同じ変更を保存したら、ほかのファイルを更新せず再比較できる。
  for (const dir of [source, target]) {
    await put(dir, "src_frontend/frontend/src/App.vue", "新しい画面");
    await put(dir, "src/templates/map-mobile.html", "新しいテンプレート");
  }
  const updated = check();
  assert.equal(updated.status, 0, updated.stderr);
});

test("移植時は同期対象外を含む内容差・欠落・余剰をまとめて報告し、両版を書き換えない", async (t) => {
  const root = await temporaryRoot(t);
  const source = join(root, "source");
  const target = join(root, "target");
  await createFrontend(source, "1.40.0");
  await createFrontend(target, "1.14.0");
  await put(source, "src_frontend/scripts/build.ps1", "移植元のスクリプト");
  await put(
    target,
    "src_frontend/frontend/LocalTiles.vue",
    "コピー先だけの画面",
  );
  await put(target, "src/templates/map-mobile.html", "変更前");
  const before = [await inventory(source), await inventory(target)];
  const result = invoke("--source-root", source, "--target-root", target);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /欠落: src_frontend\/scripts\/build\.ps1/);
  assert.match(result.stderr, /余剰: src_frontend\/frontend\/LocalTiles\.vue/);
  assert.match(result.stderr, /内容差: src\/templates\/map-mobile\.html/);
  assert.deepEqual([await inventory(source), await inventory(target)], before);
});

test("移植元の指定が不正な場合は単体検査の成功で代用しない", async (t) => {
  const root = await temporaryRoot(t);
  for (const args of [
    ["--source-root"],
    ["--source-root", ""],
    ["--source-root", join(root, "missing")],
    ["--source-root", workspace],
  ]) {
    const result = invoke(...args);
    assert.equal(result.status, 1, result.stdout);
    assert.doesNotMatch(result.stdout, /OK/);
  }
});
