#!/bin/bash
# macOS 標準の Bash 3.2 でも実行可能。署名鍵・Apple Account の情報は保存しない。
set -euo pipefail
fail() { printf 'P1: %s\n' "$*" >&2; exit 1; }
mode=${1:-help}
case "$mode" in
  prepare|init|check|check-sim|open) ;;
  *) printf '%s\n' 'bash scripts/ipad-p1-mac.sh prepare <Bundle-ID> | init | check | check-sim | open'
     [[ "$mode" == help ]] && exit 0
     exit 2 ;;
esac
[[ "$(uname -s)" == Darwin ]] || fail 'Mac のターミナルで実行してください。'
cd "$(dirname "$0")/.."
root=$(pwd -P)
cd "$root"
p1="$root/target/ipad-p1"
assets="$p1/frontend"
config="$p1/ios-p1.json"
settings="$p1/build-env.sh"
[[ "$root" != *[?#%]* ]] || fail 'SQLx 用にパスに ? # % のない場所へ展開してください。'
for file in tauri.ios.conf.json Info.ios.plist src/app/shell.rs setup/ipad.html setup/device.html Cargo.lock icons/icon.png; do
  [[ -s "$file" ]] || fail "移植ソースが不足しています。$file"
done
[[ ! -L target && ! -L "$p1" ]] || fail 'target または ipad-p1 がリンクです。専用の作業コピーを使用してください。'
unset SDKROOT TAURI_CONFIG SQLX_OFFLINE CODE_SIGNING_ALLOWED
export RUSTUP_TOOLCHAIN=1.99.1
if [[ "$mode" == prepare ]]; then
  id=${2:-}
  [[ "$id" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || fail 'prepare の後に自分用の Bundle ID を指定してください。'
  for cmd in xcodebuild xcrun node npm cargo rustup sqlx pwsh pod; do
    command -v "$cmd" >/dev/null || fail "$cmd が見つかりません。手順書のツール導入を確認してください。"
  done
  xcodebuild -version
  xcrun --sdk iphoneos --show-sdk-path
  rustc --version
  cargo tauri --version
  sqlx --version
  node --version
  [[ "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]] || fail 'Node.js 24 を PATH の先頭にしてください。'
  mkdir -p "$p1"
  [[ ! -L "$config" && ! -L "$settings" ]] || fail '設定ファイルにリンクは使用できません。'
  if [[ -f "$config" ]]; then
    previous=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).identifier' "$config")
    [[ "$previous" == "$id" ]] || fail "前回の Bundle ID は $previous です。別IDの試験には別の作業コピーを使用してください。"
  fi
  work=$(mktemp -d "$p1/build.XXXXXXXX")
  export CREATEDATABASE_PATH="$work/build.sqlite"
  export DATABASE_URL="sqlite://$CREATEDATABASE_PATH"
  export VITE_IP_ADDRESS="" VITE_ASSET_PATH="/assets/"
  sqlx database create
  sqlx migrate run
  pwsh -NoProfile -File ./scripts/build-frontend-assets.ps1 -SkipCargoBuild -InstallDependencies -OutputRoot "$assets"
  for file in index-mobile.html templates/map-mobile.html assets/template-map-mobile.js; do
    [[ -s "$assets/$file" ]] || fail "埋め込み資材を確認してください。$file"
  done
  node -e 'process.stdout.write(JSON.stringify({identifier:process.argv[1],build:{frontendDist:process.argv[2]}}))' "$id" "$assets" > "$work/config.json"
  {
    printf 'export RUSTUP_TOOLCHAIN=%q\n' "$RUSTUP_TOOLCHAIN"
    printf 'export CREATEDATABASE_PATH=%q\n' "$CREATEDATABASE_PATH"
    printf 'export DATABASE_URL=%q\n' "$DATABASE_URL"
    printf 'export GEOCODE_FRONTEND_DIST=%q\n' "$assets"
    printf 'export VITE_IP_ADDRESS="" VITE_ASSET_PATH="/assets/"\n'
    printf 'unset SQLX_OFFLINE\n'
  } > "$work/env.sh"
  cp "$work/config.json" "$config"
  cp "$work/env.sh" "$settings"
  printf 'P1 の準備完了。設定は %s、ビルド用DBは %s です。\n' "$config" "$CREATEDATABASE_PATH"
  exit 0
fi

[[ -s "$config" && -s "$settings" && ! -L "$settings" && ! -L "$config" ]] || fail '先に prepare を実行してください。'
# Xcode の Rust ビルドフェーズでも、環境が引き継がれない場合は同じファイルを読み込める。
. "$settings"
[[ "$assets" == "$GEOCODE_FRONTEND_DIST" && -s "$CREATEDATABASE_PATH" && -s "$assets/index-mobile.html" ]] || fail 'この場所で prepare を再実行してください。'
case "$mode" in
  init)
    [[ ! -e gen/apple ]] || fail 'gen/apple は既にあります。再生成せず check または open に進んでください。'
    cargo tauri ios init --config "$config"
    ;;
  check|check-sim)
    sdk=iphoneos
    triple=aarch64-apple-ios
    if [[ "$mode" == check-sim ]]; then
      sdk=iphonesimulator
      triple=aarch64-apple-ios-sim
      if [[ "$(uname -m)" == x86_64 ]]; then triple=x86_64-apple-ios; fi
    fi
    SDKROOT=$(xcrun --sdk "$sdk" --show-sdk-path)
    TAURI_CONFIG=$(cat "$config")
    export SDKROOT TAURI_CONFIG
    cargo check --locked --lib --target "$triple"
    ;;
  open)
    [[ -d gen/apple ]] || fail '先に init を実行してください。'
    if cargo tauri ios run --help >/dev/null 2>&1; then
      cargo tauri ios run --open --release --config "$config"
    else
      cargo tauri ios dev --open --release --no-dev-server --no-dev-server-wait --config "$config"
    fi
    ;;
esac
