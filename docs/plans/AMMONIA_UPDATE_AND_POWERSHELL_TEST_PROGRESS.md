# ammonia 更新と PowerShell 試験改善の進捗・検証結果

[実装計画](AMMONIA_UPDATE_AND_POWERSHELL_TEST_PLAN.md) の A0～A4 を記録する。日付は 2027-01-02（日本時間）。実装差分は以下の HEAD を基準にした各リポジトリの作業ツリー。ローカル検証と GitHub Actions・配布物の実機確認は区別する。

| 版 | ブランチ | 開始時の HEAD | 開始時の差分 |
| --- | --- | --- | --- |
| PostgreSQL 版 v1.51.0 | `fix/login-import-css` | `bc1ae9bfc77353acc45478d55ea58857da7450e1` | なし |
| SQLite 版 v1.21.0 | `support/linux` | `6bfb8f01b9e1cb1e210035cfa7c3adea450573fa` | 本件の実装計画書のみ |

**A0～A3 完了。A4 のローカル試験は全環境で合格。** 変更を含む GitHub Actions と配布パッケージを導入した実機確認は未実施。

| 全体試験 | 成功 | 失敗 | 既定の ignore |
| --- | ---: | ---: | ---: |
| PostgreSQL 17.9 | 509 | 0 | 2 |
| SQLite / Windows x64 | 1,034 | 0 | 16 |
| SQLite / Ubuntu 24.04 amd64 | 1,012 | 0 | 14 |

## A0　更新前の基準

- 両版とも `Cargo.toml`、`Cargo.lock` の `ammonia` は 4.2.7。利用箇所は背景地図の出典と公開 Markdown の 2 経路。
- Windows x64 は Rust/Cargo 1.99.1、Windows PowerShell 5.1.26100.10248、PowerShell 7.6.9、Node.js 24.11.0。`scripts/build-frontend-assets.ps1 -SkipCargoBuild -OutputRoot target/a-check/assets` で現行資材を生成し認証 CSS 4 件を確認。ルートの `dist` は使用せず、`GEOCODE_FRONTEND_DIST` と `TAURI_CONFIG` に生成先を指定した。
- Windows の Rust 試験は専用 `target/a-check/win` で CI と同様にデバッグ情報・インクリメンタルを無効化。コンパイルは `SQLX_OFFLINE=true` と既存のメタデータを使用し、実行時は試験用 DB を使用する。`local_tile_rebind` の全件実行に並列数の指定は行わない。

### 依存監査の比較基準

- 両版で `cargo tree --locked -i ammonia` に本体直下の 4.2.7 のみを確認。監査用の WSL Ubuntu 22.04.5 では Rust/Cargo 1.100.0、CI と同じ `cargo-audit 0.22.0` を専用配置した。最初の `/tmp` の作業領域を再利用できなかったため、専用キャッシュに再作成した。
- 13:39 JST に使用した RustSec DB は `4aa6f0f063d6bc82de71ffb96c2e6ac5477029e2`（1,729 件）。PostgreSQL 版では CI の `scripts/ci/versions.py` から SQLx CLI 0.9.1 を取得し、`docker/sqlx-cli/prepare.sh` で配布元のチェックサムと同梱ロックを確認。
- PostgreSQL 版 `python3 -B scripts/ci/audit_rust.py` は終了 1（1.76 秒）。有効な脆弱性は `ammonia 4.2.7` の `RUSTSEC-2026-0756` 1 件、有効な unsound 0 件、非使用 6 件。`--sqlx-cli` は終了 0（1.36 秒）、有効 0 件、非使用 1 件。
- SQLite 版 `cargo audit --json` は終了 1（1.33 秒）。脆弱性は同じ `ammonia` の 1 件のみ。

### 比較する試験

`cargo test --locked --lib public_markdown` と `cargo test --locked --test admin_background_maps --test marker_forms --test form_transfer -- --test-threads=1` を基準とする。PostgreSQL 版の統合試験は CI の一時クラスター用ラッパーを通す。

- Windows では公開 Markdown 6 件（0.01 秒）、背景地図 10 件（5.26 秒）、マーカー 7 件（8.54 秒）、フォーム転送 8 件（6.30 秒）が成功。別 DB 版の結果を必要とする 1 件は既定の ignore。
- 追加の一時試験で両リポジトリの `clean_attribution` と公開 Markdown の本体コードが同一であることを確認して抽出。Windows のビルドで得たライブラリを使い、日本語 255/256 文字、HTML エスケープ後の境界、相対リンク、HTTP/HTTPS、危険な属性の除去、コード・リンク・折り畳み表示の処理結果を採取した。出力 SHA-256 は `4359e8d81f83f51e4d998d25ef56ee275442d77499cee429916a116504f49230`。

- Windows の `cargo test --locked --test local_tile_rebind cli_inspects_and_applies_signed_plans_without_a_server_or_configuration_writes -- --exact` は 1/1（1.09 秒）、`cargo test --locked --test local_tile_rebind` は 25/25（6.73 秒）。30 秒の時間切れは今回も再現せず。秒数は各テストバイナリの実行時間でコンパイルを含まない。

- PostgreSQL 版は `git archive` で分離した作業コピーから `docker build --target assets --build-arg VITE_IP_ADDRESS= --build-arg VITE_ASSET_PATH=/assets/` で資材を生成。PostgreSQL 17.9、Rust/Cargo 1.97.1。`GEOCODE_TEST_PG_BIN=/usr/lib/postgresql/17/bin` で `python3 -B scripts/postgres-transfer-tests/run.py --` の後に `--lib public_markdown`、続いて `--test admin_background_maps --test marker_forms --test form_transfer -- --test-threads=1` を指定。6、10、7、7 件成功（0.00、7.10、12.21、8.39 秒）。転送試験 1 件は既定の ignore。
- PostgreSQL の一時クラスターでサーバーを起動。ログイン・画面資材・認証 200、出典 255 文字保存、260 文字は 400、再編集と再取得、公開投稿の安全化、所有者編集（revision 2）、更新・失効後 401、終了を確認（1.30 秒）。保存された公開投稿の SHA-256 は `11795000d284ffefe9a560a3aca5de3b62c414fabd26d043a2e47d2a69bf78c4`。
- Windows で PostgreSQL 版 `node --test tests/windows-frontend-build.test.mjs tests/docker-frontend-build.test.mjs` は 10/10（74.77 秒）。SQLite 版 `node --test tests/frontend-compat.test.mjs tests/build-frontend-assets.test.mjs tests/frontend-vendor-assets.test.mjs` は 19 成功、1 スキップ（12.27 秒）。いずれも変更前の資材検査。

- Ubuntu 24.04 amd64 の隔離コンテナ、GTK 3.24.41、WebKitGTK 2.52.6、Rust/Cargo 1.99.1。`git archive` の現行ソースに Windows で生成した同一の埋め込み資材を配置し、`SQLX_OFFLINE=true` でコンパイル。公開 Markdown 6 件、背景地図 10 件、マーカー 7 件、転送 8 件が成功（0.00、5.26、9.27、6.94 秒）、既定の ignore 1 件。
- A0 の比較基準を確定。更新前後で同じビルド条件を使う。隔離画面での比較結果は A4 に併記する。

## A1　PostgreSQL 版の更新

**完了。** 宣言を `ammonia = "4.2.9"` として `cargo update -p ammonia --precise 4.2.9 --offline` を実行した。`cargo tree --locked --offline -i ammonia` で本体直下の 4.2.9 のみを確認。`cargo fetch --locked --offline` と `git diff --check` に成功。`Cargo.lock` は対象の版とチェックサムだけが変化した。

- A0 と同じ RustSec DB・ツール・監査手順で本体は終了 0（1.88 秒）、SQLx CLI は終了 0（1.80 秒）。いずれも有効な脆弱性と unsound は 0 件。対象の指摘が消えた。非使用の 6 件と 1 件は変化なし。除外条件は追加していない。
- PostgreSQL 17.9 で A0 と同じ関連試験を再実行。公開 Markdown 6 件、背景地図 10 件、マーカー 7 件、転送 7 件が成功（0.00、6.03、9.88、6.57 秒）。合計 30 成功、失敗 0、既定の ignore 1 件。

## A2　SQLite 版の更新

- SQLite 版のルートでも A1 と同じ手順を実行。4.2.9 のみが解決され、両版のチェックサムは `31d30c5f6bff153d139047bcfc412b8e37a2d1430153f5bcf4d09994889bc143` で一致。ルートの依存定義、対象パッケージの版・チェックサム以外の差分なし。
- A0 と同じ DB の `cargo audit --json` は終了 0（2.14 秒）。脆弱性 1 → 0 件。Windows の一時試験で出典の境界値と公開 Markdown を再確認。出力は A0 とバイト単位で一致した。
- Ubuntu 関連試験は公開 Markdown 6 件、背景地図 10 件、マーカー 7 件、転送 8 件が成功（0.00、7.00、12.02、9.42 秒）。既定の ignore 1 件。描画検証ツールの単体試験 16 件成功、`node scripts/check-render-compatibility.mjs --target x86_64-unknown-linux-gnu` で 40 ソース、3 系列の画像・フォント・推移的依存の認定値に一致。

- Windows の関連試験は同じ順に 6、10、7、8 件が成功（0.01、9.97、17.04、12.86 秒）、既定の ignore 1 件。`cargo test --locked --manifest-path scripts/render-compatibility/Cargo.toml --target-dir target/render-identity-verification/tools` は 16/16。Windows から `--target x86_64-pc-windows-msvc` と `--target x86_64-unknown-linux-gnu` の両方を照合して合格。認定値の再記録は行っていない。

**A2 完了。** 両 OS の関連試験は各 31 成功・失敗 0、各 1 件は既定で除外。更新前後で結果は同じ。

## A3　Windows の PowerShell 試験

**完了。** [対象試験](../../tests/local_tile_rebind.rs#L1154)の `powershell.exe` 2 回だけを各 30 秒から 60 秒に延長。段階を「Plan 初回作成」「Plan 既存ファイルの上書き拒否」に分け、単調時計で親側の経過時間を測る。子プロセス起動・待機エラーは種類と理由の先頭行、成否の不一致は終了状態と出力量を表示する。署名付き計画や設定を含み得る出力末尾、バイト列をそのまま表示しない。CLI、配布用スクリプト、子プロセスの停止・回収処理、ほかの上限は変更していない。

| Windows での確認 | 1 回目 | 2 回目 | 3 回目 |
| --- | --- | --- | --- |
| A0 と同じ対象試験のみ | 1/1（1.98 秒） | 1/1（1.59 秒） | 1/1（1.56 秒） |
| `local_tile_rebind` 既定並列 | 25/25（6.73 秒） | 25/25（6.94 秒） | 25/25（7.21 秒） |

- 再コンパイルを避けるため、反復時だけビルドスクリプトが監視する空の `capabilities` ディレクトリを設け、終了時に除去した。権限設定は追加していない。A4 全体試験ではこのディレクトリを設けない。
- 追跡外の一時コピーで試験のクロージャと実際の `tests/support/process_output.rs` を組み合わせ、各段階で期待どおりの終了、無出力の時間切れ（模擬時 250 ms）、起動先なし、8 MiB 超過、期待と逆の終了を検証。計 10 条件すべて期待どおり。異常 8 条件は段階・上限・経過と原因を示して失敗し、2 回目も例外を上書き拒否成功と誤認しなかった。標準出力・標準エラーに入れた識別用文字列の露出なし。
- 元の CI の停止要因は未確定。今回の反復では再発せず、恒常的に 30 秒を超える処理は観測していない。

## A4　全体試験と起動モード別の確認

### 起動・保存・再表示の比較

| 経路 | 比較結果 |
| --- | --- |
| PostgreSQL サーバー | 更新前 1.30 秒、更新後 1.06 秒。PostgreSQL 17.9 の一時 DB とループバック上の実サーバーで HTTP 検証。両方とも成功 |
| Windows x64 | `-s 127.0.0.1:3000` と Chrome 159.0.8154.113、通常起動と WebView2 159.0.4402.78。専用デスクトップで両方ともログイン画面から地図へ遷移し正常終了。更新前計 15.86 秒、更新後計 18.88 秒 |
| Ubuntu 24.04 amd64 | Xvfb、WebKitGTK 2.52.6 を使用。初回と再起動で [Tauri と WebKit の既存試験](../../tests/ubuntu-desktop-smoke.py)を実行し、両起動と `-s` に保存・再取得の HTTP 試験を追加。更新前の debug は 18.46 秒、更新後の release は 16.81 秒でいずれも成功 |

- 全経路で管理者ログイン、背景地図の出典から危険な属性と相対リンクの除去、保存・再編集・再取得、HTML 変換後 255 文字の保存と 260 文字の拒否（400）を確認。公開フォーム送信後の安全化済み Markdown はすべて A0 と同じ SHA-256。所有者編集の原文と revision 2、トークンの更新と失効後の 401 を確認。Ubuntu は Cookie と HSTS の既存モード別判定にも合格。
- SQLite 両 OS で同じ合成道路 PBF（178 バイト）をテスト用データセットに取り込み、z14 を新規生成。通常起動とサーバーで `14/14549/6450` の PNG をキャッシュから再利用。更新前後・両 OS で SHA-256 は `6393004f6aa3e5ec151546524a86df57b2219c76e267d2310137deace460e553` に一致。
- Windows は既知のフォルダーから利用者設定を読まないよう、同じ本体ライブラリと `src/main.rs` を使い、設定先と WebView2 の保存先を一時領域に限定した検証用ランチャーを使用。タイル CLI はビルドした本体に `--config` を明示した。通常起動と `-s` は配布 exe そのものの検証には含めない。
- 検証準備で Windows の初期 DB 未作成、ブラウザー・WebView2 のプロファイル解決、Ubuntu の出典一覧の応答形式を誤認した一時検証スクリプトの失敗があった。専用 DB の初期化、OS パスと一時プロファイルの分離、`backgrounds` の参照で解消し、更新前後を同じ検査で再確認した。製品の設定やコードには反映していない。

### 全体試験

- Ubuntu で `cargo build --locked --release -j 6` に成功（4 分 44 秒）。続いて `cargo test --locked --release -j 2 --test render_golden --test standard_tile_render --test carto_tile_render --test tilegen_core_import_store -- --test-threads=1` は 20 成功、0 失敗、既定の ignore 2 件（コンパイル込み 4 分 52 秒）。本体ビルドはローカルの並列数を 6 にした。

- PostgreSQL 版 `cargo fmt --all -- --check` は成功。`python3 -B scripts/postgres-transfer-tests/run.py -- --all-targets --no-fail-fast -- --test-threads=1` は 509 成功、0 失敗、既定の ignore 2 件（6 分 46 秒）。対象外は診断用ベンチマークと SQLite からの転送。Windows、Ubuntu ともテストが内部から再実行した子プロセスは二重計上しない。
- PostgreSQL 版の PR 向け `docker build --pull --progress=plain --build-arg VITE_IP_ADDRESS= --build-arg VITE_ASSET_PATH=/assets/` に成功（2 分 51 秒）。ローカルイメージ `sha256:c0a927052b3e60f7b7a1c76fc6e851e00f274e47e407105be7582cf662b54ad3` 内の release 実行ファイルを一時クラスターで追加検証し、A0 の HTTP 試験と同じ結果を確認（0.54 秒）。
- CI が使う Rust/Cargo 1.97.1 に合わせて PostgreSQL 版の両監査も再実行。同じツール・DB で本体と SQLx CLI がともに終了 0（2.20 秒、1.18 秒）。A1 と同じ分類だった。

- 既定で除外されるフォーム転送は今回の試験用出力を両版の隔離コピー間で受け渡して別途実行。SQLite 版 `cargo test --locked --test form_transfer postgres_export_can_be_recreated_in_sqlite -- --exact --ignored` は 1/1（0.48 秒）、PostgreSQL 版 `python3 -B scripts/postgres-transfer-tests/run.py -- --test form_transfer sqlite_export_can_be_recreated_in_postgres -- --exact --ignored` は 1/1（0.58 秒）。いずれも全体の合格数には加算していない。

- Windows の `cargo fmt --check`、`cargo test --locked` が成功（10 分 19 秒、ビルドは同時 3 ジョブ、試験は既定並列）。全体 1,034 成功、0 失敗、既定の ignore 16 件。`local_tile_rebind` も 25/25（9.81 秒）で、対象試験と時間切れ時の子プロセス回収試験の実行を確認。
- Ubuntu の `bash scripts/verify-ubuntu-binary.sh target/release/geocode_web_single` は 3 系列の描画・取り込み構成が認定済み。CLI、地図生成・移行、ワーカー再接続・再開の実行ファイル試験 6/6 が成功（ビルド待ちを含めて 7 分 17 秒）。通常除外される試験を含むため全体件数とは別集計。

- Ubuntu の `cargo fmt --check` と `cargo check --locked --all-targets -j 2` は成功（後者は 1 分 55 秒）。`cargo test --locked -j 2 --no-fail-fast -- --test-threads=1` は 1,012 成功、0 失敗、既定の ignore 14 件（9 分 44 秒）。PowerShell の対象試験は Windows 64 ビット専用であり Ubuntu の成功件数には含めていない。

### 差分と残る確認

- 両版で `git diff --check` に成功。Git の開始時点と機械比較し、各 `Cargo.toml` は `ammonia` の宣言のみ、各 `Cargo.lock` は同パッケージの版とチェックサムのみ変更。SQLite 版のその他の実装差分は [Windows 試験内の PowerShell 部分](../../tests/local_tile_rebind.rs#L1154-L1211)に限定した。監査方針、製品バージョン、配布用スクリプト、共通の子プロセス管理、Rust 本体の処理、DB、フロント、認証設定、描画認定値、ワークフローに変更はない。
- 作業ツリーでの検証結果。コミット、プッシュ、GitHub Actions の手動再実行は行っていない。次の通常の CI で新しい対象 SHA と PostgreSQL の依存監査、フロント・コンテナビルド、SQLite の Windows・Ubuntu 試験を照合する。旧 SHA の CI 再実行では新しい差分は検証できない。
- 今回の変更後に MSI や .deb を導入した物理端末での確認は行っていない。Ubuntu はコンテナの仮想画面、Windows は専用ランチャーでの検証である。既存のクライアントプロファイルと実運用 DB は使用していない。
