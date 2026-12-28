#requires -Version 7.0
# 既存の配布物・利用者DBから隔離して、Windowsで移植前後の比較資料を作成する。
param(
    [switch]$BaselineOnly,
    [switch]$Browser
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $IsWindows) { throw 'この検証手順はWindows用です。' }
if ($BaselineOnly -and $Browser) { throw '画面試験には -BaselineOnly を外してください。' }

function Invoke-CheckedCommand([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program $Arguments failed ($LASTEXITCODE)" }
}

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$run = 'target/ipad-checks/' + [guid]::NewGuid().ToString('N')
$assets = Join-Path $root "$run/assets"
$environment = @{
    DATABASE_URL = "sqlite:./$run/build.sqlite"
    CREATEDATABASE_PATH = "./$run/build.sqlite"
    VITE_IP_ADDRESS = ''
    VITE_ASSET_PATH = '/assets/'
    GEOCODE_FRONTEND_DIST = $assets
    TAURI_CONFIG = (@{build = @{frontendDist = $assets}} | ConvertTo-Json -Compress)
    GEOCODE_IPAD_P0_OUTPUT = (Join-Path $root $run)
    GEOCODE_IPAD_FIXTURES = (Join-Path $root $run)
    GEOCODE_IPAD_RETURN_FILE = [NullString]::Value
    CARGO_TARGET_DIR = (Join-Path $root 'target/ipad-build')
    CARGO_PROFILE_DEV_DEBUG = '0'
    CARGO_PROFILE_TEST_DEBUG = '0'
    CARGO_INCREMENTAL = '0'
}
$saved = @{}
Push-Location $root
try {
    foreach ($key in $environment.Keys) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $environment[$key], 'Process')
    }
    New-Item -ItemType Directory -Path $run | Out-Null
    Write-Host "検証記録の保存先 $run"
    Invoke-CheckedCommand sqlx @('database', 'create')
    Invoke-CheckedCommand sqlx @('migrate', 'run')
    & ./scripts/build-frontend-assets.ps1 -SkipCargoBuild -OutputRoot $assets
    $cases = @('render_golden', 'standard_tile_render', 'carto_tile_render', 'local_tile_separation',
        'startup_seed', 'onetime_security', 'live_map_layers', 'marker_forms', 'form_transfer',
        'local_tiles_routes', 'tile_manager', 'background_tile_pages', 'local_manifest',
        'ipad_baseline', 'ipad_geodata')
    if (-not $BaselineOnly) {
        $cases += @('lib_handlers', 'media_assets', 'handler_sqlite')
    }
    $testArgs = @('test', '--locked', '-j', '2')
    foreach ($case in $cases) { $testArgs += @('--test', $case) }
    Invoke-CheckedCommand cargo ($testArgs + @('--', '--test-threads=1'))
    $exe = Join-Path $env:CARGO_TARGET_DIR 'debug/geocode_web_single.exe'
    $info = & $exe local-tiles build-info --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $info.execution.verified -or
        -not $info.standard_generation_verified -or -not $info.osm_generation_verified) {
        throw 'Windowsの地図生成3系列の認定結果を確認してください。'
    }
    $info | ConvertTo-Json -Depth 8 | Set-Content "$run/build-info.json" -Encoding utf8
    if (-not $BaselineOnly) {
        Invoke-CheckedCommand cargo @('test', '--locked', '-j', '2', '--lib', '--', 'app::', 'portable_records::', '--test-threads=1')
        # Windows → 端末用サーバー → 別のWindows用DB。各段階は別プロセスで実行する。
        Invoke-CheckedCommand cargo @('test', '--locked', '-j', '2', '--lib', 'app::tests::record_transfer', '--', '--ignored', '--exact')
        $env:GEOCODE_IPAD_RETURN_FILE = Join-Path $root "$run/survey/return.gcr"
        Invoke-CheckedCommand cargo @('test', '--locked', '-j', '2', '--test', 'ipad_baseline', '--', '--test-threads=1')
        [Environment]::SetEnvironmentVariable('GEOCODE_IPAD_RETURN_FILE', [NullString]::Value, 'Process')
        if ($Browser) {
            Invoke-CheckedCommand cargo @('test', '--locked', '-j', '2', '--lib', 'app::tests::browser', '--', '--ignored', '--exact', '--nocapture')
        }
    }
    $generation = Join-Path $run 'geodata/routing/00000000-0000-4000-8000-000000000001'
    $sampleFiles = @(
        'tests/fixtures/ipad/README.txt'
        (Join-Path $run 'geodata/region.gcmap')
        (Join-Path $generation 'generation.json')
        (Join-Path $generation 'graph.sqlite')
        (Join-Path $run 'survey/windows.gcr')
    )
    Compress-Archive -LiteralPath $sampleFiles -DestinationPath (Join-Path $run 'GeoCode-iPad-sample.zip')
    Write-Host "完了 $run"
} finally {
    foreach ($key in $saved.Keys) {
        [Environment]::SetEnvironmentVariable($key, ($saved[$key] ?? [NullString]::Value), 'Process')
    }
    Pop-Location
}
