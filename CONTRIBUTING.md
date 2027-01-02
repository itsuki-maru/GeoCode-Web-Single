# GeoCode-Web-Single への貢献ガイド

GeoCode-Web-Single への提案を歓迎します。大きな変更に入る前に、まず Issue を作成するか、既存 Issue で方針をすり合わせてください。

このリポジトリはソースコードを公開しており、誰でも閲覧・クローンできます。一方で、Pull Request による参加はメンテナーが許可したユーザー、Collaborator、または Organization member に限定します。未許可ユーザーからの提案は Issue で受け付け、必要に応じてメンテナーが作業ブランチへ反映します。

> 特に、 macOS/Linux のクロスプラットフォーム対応、などは大歓迎です。

## 範囲

- 対象は Tauri アプリと、その内部で動く Rust/Axum + Vue 3 構成です
- 仕様の基準は `SPECIFICATION.md` です
- PostgreSQL との差分吸収はバックエンド側で行う方針です

## 開発環境構築

推奨環境:

- Rust 1.99.1（ローカル地図の認定構成。更新時は画素・取り込み回帰と認定記録を確認）
- Node.js 24.x（LTS）
- npm
- PowerShell 7 以上
- `sqlx-cli` 0.9.1 (`cargo install sqlx-cli --version 0.9.1 --locked --no-default-features --features sqlite`)
- `tauri-cli` (`cargo install tauri-cli --locked --version "^2"`)

### Rust の選択と認定結果の確認

[固定ファイル](rust-toolchain.toml)は rustup 経由でリポジトリ内から実行したときに有効です。初回のダウンロードができない環境では、事前に `rustup toolchain install 1.99.1 --profile minimal` を実行してください。開発用に `rustup component add rustfmt --toolchain 1.99.1` も実行します。

- ルートで `rustup show active-toolchain` と `rustc -Vv` を実行します。想定外の版なら、[rustup の上書き設定](https://rust-lang.github.io/rustup/overrides.html)（`cargo +…`、`RUSTUP_TOOLCHAIN`、`rustup override list`）と、Cargo・rustc の参照先を確認します。リポジトリ外から `--manifest-path` だけを指定する場合は、作業ディレクトリが異なる点にも注意してください。
- ビルドしたファイルを直接指定します。Windows の PowerShell では `.\target\release\geocode_web_single.exe local-tiles build-info --json | ConvertFrom-Json`、Ubuntu は `./target/release/geocode_web_single local-tiles build-info --json` です。Windows の配布用 exe は PowerShell 7.6.9 の `>` で空ファイルになる場合があります。JSON を保存するときは `| ConvertFrom-Json` の代わりに `| Set-Content -Encoding utf8 build-info.json` を使ってください。`CARGO_TARGET_DIR` を設定した場合は出力先に合わせてください。
- `execution.compiler` は `rustc 1.99.1 (58cf8f9c3 2026-10-13)`、`execution.target` は Windows の `x86_64-pc-windows-msvc` または Ubuntu の `x86_64-unknown-linux-gnu` です。`execution.verified`、`execution.standard.verified`、`execution.osm.verified`、`standard_generation_verified`、`osm_generation_verified` がすべて `true` であることを確認します。
- 認定済みなら3系列の `reason` はいずれも `null` です。不一致なら各系列の `reason` を確認します。コンパイラの警告には認定値と使用値が表示されます。シェルで確認した版と異なる場合は [Cargo の `RUSTC` と `build.rustc`](https://doc.rust-lang.org/cargo/reference/environment-variables.html) を確認し、原因を解消してから再ビルドします。既存バイナリの認定結果はツールチェーンの切り替えだけでは変わりません。

Rust 更新時は、両 OS で候補版の出力先を分け、固定画像・取り込み・SDK・世代管理の回帰を検証し、互換性の判断を対象別に記録します。固定ファイル、CI・リリース、Dockerfile、[実行構成の認定記録](res/tile-render-execution.json)、関連試験と開発手順の版を合わせます。

### 開発用 DB とフロントエンド

`.env.example` を `.env` にコピーして、開発・SQLx検証用DBのパスを調整してください。通常利用のDBはアプリ起動時に自動更新するため、以下の `sqlx` コマンドの対象にしないでください。配布アプリは `.env` を読み込まず、通常の実行時設定は設定JSONを使います。AIの配備鍵はJSONの `ai_encryption_key` へ自動生成・保存し、従来の環境変数 `AI_ENCRYPTION_KEY` がある場合は優先します。接続例外許可の `AI_ALLOWED_ORIGINS` は引き続き起動プロセスの環境変数から読み取ります。導入方法は [AIアシスタント](docs/AI_ASSISTANT.md#管理者による導入) を参照してください。

```powershell
Copy-Item .env.example .env
sqlx database create
sqlx migrate run
npm ci --prefix src_frontend/frontend
npm ci --prefix src_frontend/frontend-mobile
npm ci --prefix src_frontend/frontend-admin
npm ci --prefix src_frontend/template-scripts
./scripts/build-frontend-assets.ps1 -SkipCargoBuild -OutputRoot target/frontend-dist
$env:GEOCODE_FRONTEND_DIST = (Resolve-Path target/frontend-dist).Path
$env:TAURI_CONFIG = @{ build = @{ frontendDist = $env:GEOCODE_FRONTEND_DIST } } | ConvertTo-Json -Compress
```

フロントエンドの型チェック:

```powershell
npm run type-check --prefix src_frontend/frontend
npm run type-check --prefix src_frontend/frontend-mobile
npm run type-check --prefix src_frontend/frontend-admin
npm run build --prefix src_frontend/template-scripts
```

フロントエンドのテスト:

```powershell
python -B scripts/coverage/run_frontend.py
npm --prefix src_frontend/template-scripts exec --no -- playwright install --only-shell chromium
npm --prefix src_frontend/template-scripts run test:browser -- --coverage
python -B scripts/coverage/frontend_report.py --base origin/develop
```

4構成のVitest、ChromiumのIndexedDBテスト、PRの変更行を集計します。[カバレッジの計測方法](scripts/coverage/README.md)

CI とリリースで使うフロントエンドの検証スクリプトは、SQLite 版単体でテストできます。製品バージョンの整合性、ビルドの出力先と同梱資材を検査します。

```powershell
node --test tests/frontend-compat.test.mjs tests/build-frontend-assets.test.mjs tests/frontend-vendor-assets.test.mjs
```

**PostgreSQL 版から移植するときだけ**、[同期手順](src_frontend/scripts/README.md) に従ってコピーした後、SQLite 版のルートで次を実行します。`..` は PostgreSQL 版のルートです。別の配置ではそのパスを指定してください。

```powershell
node scripts/check-frontend-compat.mjs --source-root ..
```

両版の `src_frontend/` と `src/templates/` を直接比較します。製品番号や改行の違いは許容し、内容差・欠落・余剰があればパスを表示して非 0 で終了します。同期対象外のスクリプトやコピー先だけに残ったファイルも確認してください。比較コマンドはファイルを変更しません。

Rust 側の検証（テスト用のPowerShellで実行）:

```powershell
cargo fmt --check
$env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'target/cargo-tests'
$env:CARGO_PROFILE_DEV_DEBUG = '0'
$env:CARGO_PROFILE_TEST_DEBUG = '0'
$env:CARGO_INCREMENTAL = '0'
cargo check --locked --all-targets -j 2
cargo test --locked -j 2 --no-fail-fast -- --test-threads=1
```

AIの対象試験は `ai_features`・`ai_provider_flow`・`ai_operations`・`ai_suggestions` です。[検証手順](docs/AI_ASSISTANT.md#検証手順)に従い、一時メモリーDB・`target/`配下のファイルDBとローカル模擬HTTPサーバーを使います。実LLMへ送信せず、通常利用のDB・設定JSON・ `.env` をテスト値で変更しません。実アプリ起動・ブラウザー・録音・日本語解釈精度の確認は [受入評価](docs/AI_EVALUATION.md) を利用し、自動試験と実施結果を分けて記録してください。

Tauri・画像処理等を含むライブラリと多数の統合テストを同時コンパイルすると、Windowsのコミット上限に達する場合がある。`os error 1455`、`failed to mmap`とともに`E0786`・rlib不足・マクロ解決失敗・コンパイラ内部エラーが出た場合は、まず上記の軽量設定で再実行する。`-j 2`はビルドの同時実行数であり、テスト実行スレッド数や`local_tile_workers`とは別。デバッグ情報の省略はデバッグアサートやオーバーフロー検査を無効にしない。環境変数はこのPowerShellプロセス内だけに適用され、release設定・OSのページング設定は変更しない。デバッガーで変数等を調べる場合は、別のPowerShellでデバッグ情報を有効にし、対象を絞って`-j 1`で実行する。

`ok` は実施して成功した試験、`FAILED` は失敗、`ignored` は未実施として分けて集計する。実exe・実資料・リンク作成権限などの前提が必要な試験を、前提不足のまま早期returnして成功にしない。個別試験を追加実行した場合は、同じ試験を重複加算しない。

配布exeを使う合成データ試験は、リリースビルド後に次の2件を明示実行する。`GEOCODE_TEST_CLI_EXE`の指定は必須。実PBFを用いる長時間試験や基準画像更新までまとめて動かさないよう、`--ignored`には試験名と`--exact`を併用する。

```powershell
$env:GEOCODE_TEST_CLI_EXE = (Resolve-Path './target/release/geocode_web_single.exe').Path
$distributionTests = @(
  'generate_terrain_register_backgrounds_and_resume_with_the_selected_distribution_binary',
  'import_the_new_format_and_render_with_another_configuration_after_removing_sources'
)
foreach ($distributionTest in $distributionTests) {
  cargo test --offline --test local_tile_standard_exe $distributionTest -- --ignored --exact
  if ($LASTEXITCODE -ne 0) { throw "配布exe試験に失敗しました: $distributionTest" }
}
```

HTTP試験はローカルの模擬サーバーと、プロキシを使用しないテスト用クライアントを使う。子プロセス試験は有効な実行ファイルだけを使い、待機期限と失敗時の終了回収を備える。不正exeの起動や外部サービスへの実通信を、エラー再現の代用にしない。

ローカル地図の描画・取り込みに関係する変更では、`node scripts/check-render-compatibility.mjs --offline --target <対象>`も実行する。対象は`x86_64-pc-windows-msvc`と`x86_64-unknown-linux-gnu`の両方。コメント・Rustdocを除いた補助指紋、関連する解決済み推移依存、旧実装から固定した画像を照合する。補助指紋は描画世代には使用しない。

画像を変える修正は`src/tilegen/identity.rs`の該当互換性版を更新する。同じ画素になる最適化・依存更新では、固定画像と取り込み・SDK・世代管理の回帰を確認し、据え置く理由を記録する。確認後の記録更新は`node scripts/check-render-compatibility.mjs --offline --target <対象> --record --reason "20文字以上の判断理由"`を対象ごとに順に実行し、両方を再照合する。期待画像を変更後の実装から再生成して合格にしない。実行構成の認定には`res/tile-render-execution.json`も使い、未認定構成を環境変数で強制解除しない。

検証では、専用の1領域を`CARGO_TARGET_DIR`へ指定し、`CARGO_PROFILE_DEV_DEBUG=0`・`CARGO_PROFILE_TEST_DEBUG=0`・`CARGO_INCREMENTAL=0`をプロセス限定で設定すると、大きなデバッグ情報や増分キャッシュの蓄積を抑えられる。既存アプリのexe・dist・利用者のDBを検証出力にしない。

`cargo clippy` には既存コード由来の警告が残っているため、導入・全体解消は別途段階的に進める想定です。テストコードは現状、整備が進んでいるとは言えませんが、整備を行う方針です。

### Ubuntu Desktop 24.04 x86_64 での検証

現在の正式サポートは Windows です。Ubuntu の[実装計画](docs/plans/UBUNTU_DESKTOP_SUPPORT_PLAN.md)と[実装・検証記録](docs/plans/UBUNTU_DESKTOP_SUPPORT_PROGRESS.md)に受入範囲をまとめています。作業用の新しいチェックアウトを使い、既存の設定や本体 DB は持ち込まないでください。

Rust 1.99.1、Node 24、PowerShell 7、SQLx CLI 0.9.1、Tauri CLI 2.13.1 と [Ubuntu の準備手順](.github/actions/prepare-ubuntu/action.yml)にある開発パッケージを用意します。以下はリポジトリのルートで Bash から実行します。

```bash
set -euo pipefail
export VITE_IP_ADDRESS="" VITE_ASSET_PATH=/assets/
mkdir -p target
run=$(mktemp -d "$PWD/target/ubuntu.XXXXXXXX")
export CREATEDATABASE_PATH="$run/ci.sqlite"
export DATABASE_URL="sqlite:$CREATEDATABASE_PATH"
sqlx database create
sqlx migrate run
pwsh -NoProfile -File scripts/build-frontend-assets.ps1 -SkipCargoBuild -InstallDependencies -OutputRoot "$run/dist"
export GEOCODE_FRONTEND_DIST="$run/dist"
export TAURI_CONFIG="$(node -p 'JSON.stringify({build:{frontendDist:process.env.GEOCODE_FRONTEND_DIST}})')"
printf '%s\n' "$TAURI_CONFIG" > "$run/tauri-assets.json"
node scripts/check-render-compatibility.mjs --target x86_64-unknown-linux-gnu
cargo fmt --check
cargo check --locked --all-targets -j 2
cargo test --locked -j 2 --no-fail-fast -- --test-threads=1
cargo tauri build --config "$run/tauri-assets.json" --bundles deb -- --locked
bash scripts/verify-ubuntu-binary.sh target/release/geocode_web_single
```

描画の確認記録は Windows と Linux の対象別です。共通部分を変更した場合は両方の回帰試験と記録更新を行います。導入後は `bash scripts/verify-ubuntu-binary.sh /usr/bin/geocode_web_single` でも確認します。旧版との比較には `GEOCODE_TEST_BASELINE_EXE` で旧版の絶対パスを渡せます。配布候補の導入・画面試験には専用環境を使い、[仮想画面での検査](tests/ubuntu-desktop-smoke.py) と通常のデスクトップでの受入を分けます。

## プルリクエスト

- PR は許可済みユーザーからのみ受け付けます
- 通常の作業ブランチからの PR は `develop` に向けてください
- リリース時のみ、メンテナーが `develop` から `main` への PR を作成します
- 変更理由を PR 本文に書いてください
- UI 変更はスクリーンショットか短い説明を添えてください
- 仕様変更を伴う場合は `SPECIFICATION.md` も更新してください
- リリースノートに値する変更は `release_notes.md` への追記も検討してください
- 関係のない整形やリファクタリングは、機能変更と分けるとレビューしやすいです
- PR では GitHub Actions の CI が実行されます。詳細は [.github/CICD_PLAN.md](.github/CICD_PLAN.md) を参照してください

## ライセンスと著作権

このリポジトリへのコード、ドキュメント、画像、設定、その他の貢献を投稿することにより、投稿者は、その貢献をこのリポジトリと同じ MIT License の条件で提供することに同意したものとします。

投稿者は、自身の貢献について必要な権利を有していること、または投稿に必要な許諾を得ていることを確認してください。第三者のコード、画像、データ、文章、生成物を含める場合は、その出典とライセンスを明記してください。

各貢献に関する著作権は、特段の合意がない限り、それぞれの投稿者に帰属します。メンテナーは、投稿された貢献を MIT License に基づき、利用、複製、変更、公開、配布できるものとします。

## 開発ガイド

- バックエンドでは SQLite 向けの差分吸収を優先し、フロントエンド互換を壊さないでください
- Windows 単体配布を前提にしているため、配布物サイズと依存追加の影響を意識してください
  - 他のプラットフォームへの対応は大歓迎です。
- 既存 API パスには綴り揺れを含むものがあります。互換性を壊す修正は避け、必要なら段階的に移行してください

## 脆弱性に関する問題

脆弱性と思われる内容は、公開 Issue ではなく `SECURITY_POLICY.md` の案内に従って連絡してください。
