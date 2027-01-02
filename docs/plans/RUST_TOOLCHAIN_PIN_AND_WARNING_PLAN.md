# Rust 1.99.1 の固定とローカル地図のビルド警告改善計画

対象は `support/linux` の `680467c`（v1.21.0）。[Ubuntu 実機の調査記録](UBUNTU_DESKTOP_SUPPORT_PROGRESS.md#L250)を引き継ぐ。**R0～R3 完了。R4 は配布物と自動検証が完了し、Ubuntu Desktop 実機での受入が残る。** [各段階の進捗と検証結果](UBUNTU_DESKTOP_SUPPORT_PROGRESS.md#L297)に記録した。

## 1. 目的と適用範囲

Ubuntu 実機では `stable` の Rust 1.101.0 が使われ、道路・標準・名称付き地図の新規生成がすべて停止した。[認定記録](../../res/tile-render-execution.json)の Windows x64 MSVC・Linux x86_64 GNU の3系列はいずれも `rustc 1.99.1 (58cf8f9c3 2026-10-13)` を要求する。

1. rustup 管理下の通常の `cargo tauri build` で、プロジェクトが認定済みの Rust 1.99.1 を選ぶようにする。
2. 別のコンパイラが選択された場合は、ビルドログから対象系列・ターゲット・認定値・使用値を確認できるようにする。
3. 既存の Windows 版、Ubuntu 版、両 OS の `-s` の動作と、ローカル地図の認定・互換性判定を維持する。Rust 1.101.0 の追加認定は今回の範囲外。

| 対象 | 変更点と維持する条件 |
| --- | --- |
| Windows・Ubuntu の開発者 | ルートと配下で rustup が選ぶ既定の版を固定する。既に 1.99.1 を使用している場合は同じ版。PC 全体の既定値、他プロジェクト、ホスト、ビルドターゲットを変更しない |
| サーバーの自前ビルド・Docker | 本体と `-s` は同じ実行ファイルなので同じ版を使う。[Dockerfile](../../Dockerfile) の `rust:1.99.1-bookworm` と既存のビルド手順を維持する |
| 導入済みのアプリ・サーバー | Rust のインストール、設定・DB・キャッシュの移行は不要。既に未認定のバイナリの判定が変わるのは、認定版で再ビルドして入れ替えた後 |
| CI・配布 | [Windows CI](../../.github/workflows/ci.yml)、[リリース](../../.github/workflows/release.yml)、[Ubuntu の準備](../../.github/actions/prepare-ubuntu/action.yml)の明示的な版指定と配布時の認定検査を維持。既存の認定済みバイナリを比較の基準にする |

## 2. 実装方針

### リポジトリ内での Rust 選択

ルートに `rust-toolchain.toml` を追加する。ホスト名、`targets`、追加コンポーネントを指定しない。Windows の MSVC と Ubuntu の GNU をそれぞれのホストで選択できるようにする。

```toml
[toolchain]
channel = "1.99.1"
profile = "minimal"
```

- [rustup の選択規則](https://rust-lang.github.io/rustup/overrides.html)に従う。`cargo +別版`、`RUSTUP_TOOLCHAIN`、ディレクトリの上書き、rustup を経由しない Cargo、[Cargo の `RUSTC`・`build.rustc`](https://doc.rust-lang.org/cargo/reference/environment-variables.html)に注意する。外部ディレクトリから `--manifest-path` で呼ぶ場合も、実際の作業ディレクトリで選択版を確認する。
- [minimal プロファイル](https://rust-lang.github.io/rustup/concepts/profiles.html)を選び、配布ビルドや Docker に整形・計測用ツールの追加取得を求めない。開発用の `rustfmt` は既存 CI と同様に別途用意する。カバレッジ用のツールは必要な環境だけに導入する。
- 初回のツールチェーン取得が必要な場合がある。オフライン環境では事前に `rustup toolchain install 1.99.1 --profile minimal` を実行する。取得失敗は `build.rs` 実行前に起きるので、手順書に対処を記載する。`rustup default` の変更、起動時の自動切替、アプリからの Rust 操作は行わない。

### ビルド警告と実行時の分離

[build.rs](../../build.rs#L207-L216) の `cargo:warning` を出す直前だけで表示用の詳細を組み立てる。例は実機と同じコンパイラを使った場合の道路地図1行。

```text
道路地図の新規生成は未認定構成のため停止します: コンパイラの構成が未認定です。対象=x86_64-unknown-linux-gnu、認定値=rustc 1.99.1 (58cf8f9c3 2026-10-13)、使用値=rustc 1.101.0 (4fe83d837 2026-12-22)
```

- [共通判定](../../build_support/render_execution.rs#L198-L289)のコンパイラ不一致理由を既存の文言のまま定数化し、判定と表示用関数で共用する。表示用関数は入力値だけで結果が決まるようにし、同ファイルの単体試験から検査する。
- 認定値は道路ではルート、標準では `standard`、名称付きでは `osm` の `configurations[target].compiler` を使う。使用値は判定済みの `ExecutionConfig.compiler`。ログ用に `rustc` を再実行せず、特定 OS や版を警告に埋め込まない。
- コンパイラ不一致時だけ、該当系列ごとに従来の警告1行に追記する。欠損・空値は「未登録」「取得不可」と明示し、改行・制御文字を除いて1行にする。環境変数一覧や実行パスは出さない。他の理由、判定の優先順、認定済み時の出力は変えない。
- `OUT_DIR/render_execution.rs` に書く認定フラグ・理由には詳細を追加しない。[実行時の状態](../../src/tilegen/execution.rs)、[CLI の build-info](../../src/local_tiles/cli.rs#L622-L642)、[サーバーの応答](../../src/local_tiles/service.rs#L331-L361)、GUI に新しい文言を流さない。未認定時にもビルドは従来どおり警告で続行し、生成停止を維持する。

## 3. 実装順と完了条件

各段階で実施内容、OS、コンパイラ、実行コマンド、結果、未確認事項を[進捗記録](UBUNTU_DESKTOP_SUPPORT_PROGRESS.md)に追記する。Windows と Ubuntu、実機と WSL・コンテナを分けて記録する。

### R0　比較基準と試験環境の準備

- [x] Windows `x86_64-pc-windows-msvc` と Ubuntu `x86_64-unknown-linux-gnu` で、変更前の認定済み 1.99.1 の `build-info`、CLI・サーバー応答、描画契約、固定画像試験、対象別の互換性検査結果を保存する。実機の 1.101.0 での警告は未認定時の比較資料にする。
- [x] `rustup show active-toolchain`、`rustc -Vv`、Cargo の参照先・上書きの有無を記録する。既定版が異なる場合は初回の比較用にプロセス単位で 1.99.1 を指定し、R1 の自動選択試験ではその指定を外す。
- [x] 比較元・変更後・未認定試験で `CARGO_TARGET_DIR`、埋め込み資材、試験用の設定・DB を分ける。同じ出力先で全体試験と配布物試験を並行実行しない。利用中のアプリ・DB・既存配布物は置き換えない。

### R1　版の固定

- [x] ルートに上記 TOML を追加。リポジトリ内の通常の `cargo` と `cargo tauri`、`scripts/render-compatibility` のビルドが 1.99.1 を選択することを確認する。リポジトリ外の既定値、両 OS のホストとターゲットが維持されることも確認する。
- [x] [Dockerfile](../../Dockerfile) の `COPY . .` 後にも、導入済みの 1.99.1 で Rust の追加取得なしにビルドできることを確認する。既存の CI・配布設定と6件の認定値を照合する。`Cargo.toml`、`Cargo.lock`、ランタイム設定は変更しない。

### R2　警告の改善と単体試験

- [x] 先に表示の期待値をテストにし、判定理由とビルド表示を分ける。Windows・Linux × 3系列で認定値と使用値を検査し、系列別に異なる認定値を与えて参照先の取り違えも検出する。
- [x] 1.101.0、同じ版番号で末尾が異なる文字列、欠損値、改行を含む値を検査する。認定済み、未知のターゲット、依存不一致、フォント不一致、追加フラグ等で誤ったコンパイラ警告が出ないことを確認する。
- [x] 隔離したビルドで選択版を意図的に変え、他条件が一致する場合の3警告と `build-info` の従来の理由を確認する。通常のビルドに戻すと3警告がなくなることを確認する。認定 JSON の書き換えや判定の迂回は行わない。

### R3　Windows・Ubuntu・サーバーの回帰と互換性の記録

- [x] 両 OS で以下を実施。`desktop_auth_cookies`、`local_tile_cli`、`local_tiles_routes`、`tilegen_core_sdk`、`serve_cached_tiles_and_queries_but_reject_generation_for_uncertified_builds` が実行されたことを確認する。互換性検査ツールの出力先は固定なので、比較元と作業ツリーを分ける。

```sh
cargo fmt --check
cargo check --locked --all-targets
cargo test --locked --manifest-path scripts/render-compatibility/Cargo.toml --target-dir target/render-identity-verification/tools
cargo test --locked --no-fail-fast -- --test-threads=1
cargo test --locked --release --test render_golden --test standard_tile_render --test carto_tile_render --test tilegen_core_import_store -- --test-threads=1
```

- [x] [互換性検査](../../scripts/render-compatibility/src/main.rs#L115-L140)は `build.rs` と `build_support/render_execution.rs` を検査対象に含む。変更直後の差分を確認し、固定画像・取り込み・SDK・世代管理の回帰に両 OS で合格してから、[確認記録](../../tests/fixtures/render-compatibility-review.json)を更新する。`app_build_id` や配布物のハッシュは変わり得る。描画契約、データセット ID、描画世代 ID、復号後の画素は同じ入力で一致させる。
- [x] [開発手順](../../CONTRIBUTING.md#L122-L126)に従い `node scripts/check-render-compatibility.mjs --offline --target <対象> --record --reason "<検証内容と互換性を維持する根拠を20文字以上で記載>"` を両ターゲット分、同じ確認記録へ順に反映する。その後 `--record` と `--reason` を外して両方を再照合する。`res/tile-render-execution.json`、基準画像、描画の互換性版は据え置く。

### R4　配布形式・実機・開発手順の確認

- [x] 両 OS の配布物、サーバー、CLI と隔離したデスクトップで検査した。Windows は検証用の WebView2 ランチャーを使用し、Ubuntu 24.04 は仮想画面で検証した。
- [ ] Ubuntu Desktop 24.04 amd64 実機での自前ビルドと通常セッションでの導入・生成・再起動の確認は、[実機手順](UBUNTU_DESKTOP_MANUAL_VERIFICATION.md)の A3 と A～F に沿って記録する。

| 確認対象 | 合格条件 |
| --- | --- |
| Windows | 既存の Tauri ビルドで exe・NSIS・MSI を作成。隔離環境で通常起動・ログイン・既存地図の表示・生成を確認し、[Windows 配布時の検査](../../.github/workflows/release.yml#L158-L185)を通す |
| Ubuntu Desktop 24.04 amd64 | 既定の `stable` が別版の実機で、上書き指定なしの `cargo tauri build` から認定版が選ばれる。検証用 `.deb` の導入前後に[バイナリ検査](../../scripts/verify-ubuntu-binary.sh)を行い、[実機手順](UBUNTU_DESKTOP_MANUAL_VERIFICATION.md)に沿ってログインからモナコの生成・再起動後の表示まで確認する |
| 両 OS の `-s` | [既定の待受](../../src/launch.rs#L94-L103)は引数解析試験で、実際の起動は試験用設定と `-s 127.0.0.1:3000` で確認。`/health-check`、認証 Cookie と HSTS、保存 PNG の配信、新規生成、正常終了を変更前と比較する。未認定時は既存 PNG が利用でき、生成が必要な現行世代は 503、旧非互換世代は 410 を維持する |
| CLI・診断 | 認定版の `local-tiles build-info --json` でターゲット、コンパイラ、`execution.verified`、`execution.standard.verified`、`execution.osm.verified`、`standard_generation_verified`、`osm_generation_verified` を確認。5項目すべて `true`、各系列の `reason` は `null`。JSON の構造と終了コードも従来どおり |

- [x] [README](../../README.md#前提ツール) と [CONTRIBUTING](../../CONTRIBUTING.md#rust-の選択と認定結果の確認) に、選択範囲、事前導入、開発用 `rustup component add rustfmt --toolchain 1.99.1`、上書きの切り分け、`build-info` による実測手順を追記する。
- [x] 将来の Rust 更新では、両 OS の認定候補を隔離して検証し、TOML、CI・配布、Docker、認定記録、関連試験、開発手順の整合を確認する。今回の固定とは別の変更として扱う。

## 4. 切り戻し

未認定の誤許可、実行時の応答差、描画や取り込みの差、Windows・サーバーの起動不良があれば配布を止める。版固定と警告改善を分けて管理し、問題のある変更と対応する互換性確認記録を一緒に戻す。必要に応じて従来どおりプロセス単位で 1.99.1 を指定して再ビルドし、R0 の結果と比較する。利用者の設定・DB・タイルには変更を加えない。
