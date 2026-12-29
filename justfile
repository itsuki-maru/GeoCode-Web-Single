set shell := ["pwsh", "-NoProfile", "-Command"]

npm_command := if os() == "windows" { "npm.cmd" } else { "npm" }
binary_suffix := if os() == "windows" { ".exe" } else { "" }

# Rust と Tauri に同じ埋め込み資材を渡す。
export GEOCODE_FRONTEND_DIST := 'target/frontend-dist'
export TAURI_CONFIG := '{"build":{"frontendDist":"' + GEOCODE_FRONTEND_DIST + '"}}'
export CARGO_TARGET_DIR := env('CARGO_TARGET_DIR', 'target')

# 多数の結合テストが作るデバッグ情報と増分キャッシュを抑える。
export CARGO_PROFILE_TEST_DEBUG := env('CARGO_PROFILE_TEST_DEBUG', '0')
export CARGO_PROFILE_TEST_INCREMENTAL := env('CARGO_PROFILE_TEST_INCREMENTAL', 'false')

# 利用できるタスクを表示する
default:
    @just --list

# 指定したフロントエンドを整形してテストする
ui $project:
    {{npm_command}} --prefix "src_frontend/$env:project" run format
    {{npm_command}} --prefix "src_frontend/$env:project" run {{ if project == "template-scripts" { "test" } else { "test:run" } }}

# PC、管理、モバイル、テンプレートの順に整形してテストする
frontends: (ui "frontend") (ui "frontend-admin") (ui "frontend-mobile") (ui "template-scripts")

# フロントエンドの型を検査し、埋め込み資材を生成する
assets:
    ./scripts/build-frontend-assets.ps1 -SkipCargoBuild -OutputRoot $env:GEOCODE_FRONTEND_DIST

# Rust を整形し、SQLite 版のテストを順番に実行する
backend: assets
    cargo fmt
    cargo test --locked -j 2 --no-fail-fast -- --test-threads=1

# 埋め込み資材を含む単体実行ファイルをビルドする
build: assets
    cargo build --release --locked -j 2

# 整形・テスト・ビルドを実行する
verify: frontends backend build

# 検証に成功したら Tauri デスクトップアプリを起動する
dev: verify
    & (Join-Path $env:CARGO_TARGET_DIR 'release/geocode_web_single{{binary_suffix}}')
