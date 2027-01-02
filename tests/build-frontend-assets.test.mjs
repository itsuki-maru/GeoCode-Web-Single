import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(workspace, 'target');
const wrapper = join(workspace, 'scripts', 'build-frontend-assets.ps1');
const powershell = process.env.PWSH_PATH || 'pwsh';
const available = !spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' }).error;

test("認証画面の CSS は PC・モバイル各2件を検査し、旧資材の混在や外部参照を拒否する", async t => {
  await mkdir(resolve(workspace, "target"), { recursive: true });
  const root = await mkdtemp(resolve(workspace, "target/auth-css-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const assets = resolve(root, "assets");
  await mkdir(assets);
  const script = resolve(workspace, "src_frontend/frontend/scripts/verify-auth-css.mjs");
  const check = () => spawnSync(process.execPath, [script, root], { encoding: "utf8" });
  const valid = '.login { font-family: "Open Sans", sans-serif; background: url(/assets/bg.svg) }';
  const views = ["LoginView", "SignupView", "LoginViewMobile", "SignupViewMobile"];
  for (const view of views) await writeFile(resolve(assets, view + "-hash.css"), valid);
  await writeFile(resolve(assets, "LoginViewAdmin-admin.css"), "/* 管理画面は対象外 */");
  assert.equal(check().status, 0);
  const invalid = [
    '@import"https://fonts.googleapis.com/css?family=Open+Sans";',
    "@IMPORT \n '//example.test/style.css';",
    '@import /**/url( \n "https://example.test/style.css" );',
    "@font-face { src: URL( '//example.test/font.woff2' ) }",
    "@font-face { src: url(http://example.test/font.woff) }",
  ];
  for (const [index, rule] of invalid.entries()) {
    const name = views[index % views.length] + "-hash.css";
    await writeFile(resolve(assets, name), valid + "\n" + rule);
    const result = check();
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(name) && result.stderr.includes("外部"), result.stderr);
    await writeFile(resolve(assets, name), valid);
  }
  const file = resolve(assets, "SignupViewMobile-hash.css");
  await writeFile(file, " \r\n");
  assert.match(check().stderr, /SignupViewMobile-hash\.css.*空/);
  await unlink(file);
  assert.match(check().stderr, /SignupViewMobile-.*0 件/);
  await writeFile(file, valid);
  await writeFile(resolve(assets, "SignupViewMobile-old.css"), valid);
  assert.match(check().stderr, /SignupViewMobile-.*2 件.*SignupViewMobile-old\.css/);
});

function fixture() {
  mkdirSync(target, { recursive: true });
  return mkdtempSync(join(target, 'frontend-build-test-'));
}
function cleanup(directory) {
  const actual = resolve(directory);
  assert.ok(actual.startsWith(resolve(target) + sep));
  rmSync(actual, { recursive: true, force: true });
}
function validate(output) {
  return spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-File', wrapper, '-OutputRoot', output, '-ValidateOnly'], {
    cwd: workspace, encoding: 'utf8', windowsHide: true,
  });
}
function marker(output, owner = workspace) {
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, '.geocode-frontend-output.json'), JSON.stringify({ kind: 'geocode-web-single-frontend-output', workspace: owner }));
}

test('クリーンビルドではPC版の型検査前に全構成の依存が揃う', { skip: !available }, () => {
  const base = fixture();
  try {
    mkdirSync(join(base, 'scripts'));
    copyFileSync(wrapper, join(base, 'scripts', 'build-frontend-assets.ps1'));
    const apps = ['frontend', 'frontend-mobile', 'frontend-admin', 'template-scripts'];
    for (const app of apps) mkdirSync(join(base, 'src_frontend', app), { recursive: true });
    // 隔離した空プロジェクトで npm 呼出しを記録し、最初の型検査で停止する。
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
      function npm {
        Write-Output "$(Split-Path -Leaf (Get-Location)) $args"
        if ($args[0] -eq 'run') { throw 'test-stop' }
        $global:LASTEXITCODE = 0
      }
      try { ./scripts/build-frontend-assets.ps1 -SkipCargoBuild }
      catch { if ($_.Exception.Message -ne 'test-stop') { throw } }
      exit 0
    `], { cwd: base, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
      ...apps.map(app => app + ' ci'), 'frontend run type-check',
    ]);
  } finally { cleanup(base); }
});

test('3Dビューア両形式のHTML・JS・CSSと一覧アイコンの欠落を検出する', { skip: !available }, () => {
  const base = fixture();
  try {
    marker(base);
    mkdirSync(join(base, 'templates'));
    mkdirSync(join(base, 'assets'));
    const entries = ['assets/3d_24.png'];
    for (const kind of ['glb', 'spz']) {
      const name = `${kind}-viewer.html`;
      const html = readFileSync(join(workspace, 'src/templates', name), 'utf8');
      entries.push(`templates/${name}`);
      for (const ext of ['js', 'css']) {
        const asset = `assets/template-${kind}-viewer.${ext}`;
        assert.ok(html.includes('/' + asset));
        entries.push(asset);
      }
    }
    // 1回のPowerShell起動で各ファイルの欠落と、すべて揃った場合を確認する。
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
      . ./scripts/build-frontend-assets.ps1 -OutputRoot $env:TEST_VIEWER_OUTPUT -ValidateOnly
      foreach ($name in $env:TEST_VIEWER_FILES.Split(';')) {
        try { Assert-ViewerAssets $env:TEST_VIEWER_OUTPUT }
        catch { Write-Output $_.Exception.Message }
        Set-Content -LiteralPath (Join-Path $env:TEST_VIEWER_OUTPUT $name) -Value '資材'
      }
      Assert-ViewerAssets $env:TEST_VIEWER_OUTPUT
    `], {
      cwd: workspace, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, TEST_VIEWER_OUTPUT: base, TEST_VIEWER_FILES: entries.join(';') },
    });
    assert.equal(result.status, 0, result.stderr);
    for (const entry of entries) assert.ok(result.stdout.includes(entry), result.stdout);
  } finally { cleanup(base); }
});

test('隔離出力の事前確認はディレクトリや設定を作成しない', { skip: !available }, () => {
  const base = fixture();
  try {
    const output = join(base, '未作成 output');
    const result = validate(output);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(output), false);
  } finally { cleanup(base); }
});

test('実行中アプリ用dist・共通ソース・target全体・workspace外を拒否する', { skip: !available }, () => {
  for (const output of [join(workspace, 'dist'), join(workspace, 'src_frontend'), target, resolve(workspace, '../not-a-build-output')]) {
    const result = validate(output);
    assert.notEqual(result.status, 0, output);
  }
});

test('所有記録のない既存データを上書きしない', { skip: !available }, () => {
  const base = fixture();
  try {
    const sentinel = join(base, 'catalog.sqlite');
    writeFileSync(sentinel, '既存データ');
    const result = validate(base);
    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(sentinel, 'utf8'), '既存データ');
    assert.equal(existsSync(join(base, '.geocode-frontend-output.json')), false);
  } finally { cleanup(base); }
});

test('所有記録はworkspaceと一致し、事前確認で既存成果物を消さない', { skip: !available }, () => {
  const base = fixture();
  try {
    const valid = join(base, 'valid');
    marker(valid);
    writeFileSync(join(valid, 'index.html'), '既存成果物');
    assert.equal(validate(valid).status, 0);
    assert.equal(readFileSync(join(valid, 'index.html'), 'utf8'), '既存成果物');
    const invalid = join(base, 'invalid');
    marker(invalid, resolve(workspace, '..'));
    assert.notEqual(validate(invalid).status, 0);
  } finally { cleanup(base); }
});

test('出力内のjunctionやsymlinkを辿らず、リンク先のデータを保持する', { skip: !available }, (context) => {
  const base = fixture();
  try {
    const output = join(base, 'output');
    marker(output);
    const protectedDirectory = join(base, 'protected');
    mkdirSync(protectedDirectory);
    writeFileSync(join(protectedDirectory, 'keep.txt'), '保持');
    try { symlinkSync(protectedDirectory, join(output, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { context.skip('この環境はリンク作成を許可していません'); return; }
      throw error;
    }
    assert.notEqual(validate(output).status, 0);
    assert.equal(readFileSync(join(protectedDirectory, 'keep.txt'), 'utf8'), '保持');
  } finally { cleanup(base); }
});
