# 両版の ammonia 4.2.9 更新と SQLite 版の PowerShell 試験改善計画

**A0～A4 の実施状況は[進捗・検証結果](AMMONIA_UPDATE_AND_POWERSHELL_TEST_PROGRESS.md)を参照。** PostgreSQL 版（GeoCode-Web）と SQLite 版（GeoCode-Web-Single）の依存更新、SQLite 版の Windows 試験改善を独立して検証する。以下の相対リンクは SQLite 版を指し、PostgreSQL 版のパスは同版のルートを基準とする。

## 1. CI で確認した事象

| 対象と調査時点 | 失敗内容 | 対応 |
| --- | --- | --- |
| PostgreSQL 版 v1.51.0、`fix/login-import-css`、`bc1ae9bfc7` | [依存関係の安全性](https://github.com/itsuki-maru/GeoCode-Web/actions/runs/53244115570/job/164885969862)で本体の `ammonia 4.2.7` が監査対象の依存として検出された。Docker 同梱 SQLx CLI の監査は通過 | 本体を更新し、既存の監査を両方通す |
| SQLite 版 v1.21.0、`support/linux`、`6bfb8f01b9` | [Windows の Test Rust](https://github.com/itsuki-maru/GeoCode-Web-Single/actions/runs/53243687546/job/164884605432) で `local_tile_rebind` の 25 件中 1 件が失敗。PowerShell 子プロセスが 30 秒で時間切れ。Ubuntu は成功 | 同じ依存を予防的に更新。時間切れは Windows 試験内で別途対応 |

[RustSec の RUSTSEC-2026-0756](https://rustsec.org/advisories/RUSTSEC-2026-0756.html) は `4.2.0` 以上 `4.2.9` 未満で、`style` 属性を許可し `filter_style_properties` を有効にした場合に、深く入れ子になった CSS の処理で panic が起こり得る問題。両版の[背景地図の出典](../../src/handler/background_maps.rs#L72)と[公開 Markdown](../../src/handler/marker_forms/public_markdown.rs#L171)にこの設定は見当たらない。現行の許可条件を保ち、両版で修正版を使う。

Windows では [同じ試験の前回実行](https://github.com/itsuki-maru/GeoCode-Web-Single/actions/runs/53224407691/job/164822452196)は成功。失敗時は標準出力・標準エラーの末尾がともに空で、2 回の `Plan` のどちらが停止したかは不明。同一リビジョンでの調査時は単独 3 回、既定並列での 25 件通し 3 回とも成功した。負荷や停止原因は未確定であり、上限延長後も再発を判別できるようにする。いずれの失敗も[外部フォントの削除](OFFLINE_AUTH_CSS_PLAN.md)に起因する証拠はない。

## 2. 変更範囲

| 変更単位 | 実装時に変更するファイル | 方針 |
| --- | --- | --- |
| PostgreSQL 版の依存更新 | ルートの `Cargo.toml` と `Cargo.lock` | `ammonia = "4.2.9"` に下限を引き上げ、解決版を 4.2.9 にする |
| SQLite 版の依存更新 | ルートの [Cargo.toml](../../Cargo.toml#L54) と [Cargo.lock](../../Cargo.lock#L105) | 同じ手順で独立に更新。両版のロックファイルを相互コピーしない |
| SQLite 版の試験改善 | [tests/local_tile_rebind.rs](../../tests/local_tile_rebind.rs#L1121) の該当試験のみ | `powershell.exe` の 1 回ごとの上限を 30 秒から 60 秒に延長し、呼び出しを区別する |

- 依存の互換バージョン指定を維持する。厳密固定の `=4.2.9` への変更、一括更新、監査除外、別のロックファイルや Docker 同梱 SQLx CLI の更新は行わない。
- HTML の許可規則、DB・移行処理、認証、フロント資材のソース、起動モード、待受、Tauri 設定、製品バージョン、Rust 固定版、描画認定値、CI の並列度とジョブ上限は維持する。
- [配布用 PowerShell](../../scripts/rebind-local-tile-catalog.ps1)、移設 CLI、[共通の子プロセス管理](../../tests/support/process_output.rs)、他の試験の待ち時間は変更しない。再試行、固定の待機、試験の除外・直列化は追加しない。

## 3. 実装順と合格条件

実装開始時に SQLite 版の `docs/plans/AMMONIA_UPDATE_AND_POWERSHELL_TEST_PROGRESS.md` を作成する。各段階で両版の対象 SHA、環境、差分、コマンド、件数・所要時間と結果を記録する。調査時の結果、変更後のローカル検証、GitHub Actions、実機確認は分け、未実施や失敗も理由とともに残す。

### A0　更新前の基準を記録

1. 両リポジトリでブランチ、HEAD、作業差分、Rust と Cargo の版、`cargo tree --locked -i ammonia` を確認。調査時点から進んでいれば利用箇所と既存の修正を再確認し、利用者の変更を保護する。
2. 各版の CI 手順に合わせて現行ソースから資材を用意する。[前回の検証記録](OFFLINE_AUTH_CSS_PROGRESS.md)にある旧 `dist` の混在を避ける。PostgreSQL は専用の一時クラスター、SQLite は一時プロファイルとテスト用 DB を使う。
3. 両版の関連試験、A1・A2 の監査、A3 の対象試験について更新前の結果を採取する。監査ツールとアドバイザリー DB の版・取得時点、Windows の PowerShell 版と並列条件を記録する。

**完了条件**　既存の失敗と変更後の回帰を比較できる。時間切れの再現は着手条件にしない。

### A1　PostgreSQL 版で依存を更新し、監査と関連試験を確認

`Cargo.toml` の宣言を変更し、同版のルートで次を実行する。A2 でも SQLite 版のルートで同じ手順を使う。

```sh
cargo update -p ammonia --precise 4.2.9
git diff -- Cargo.toml Cargo.lock
cargo tree --locked -i ammonia
cargo fetch --locked
cargo test --locked --lib public_markdown
```

`Cargo.lock` の差分は `ammonia` の版とチェックサムだけを想定する。他の依存差分や旧版の併存があれば原因を確認してから進む。

PostgreSQL 版は `.github/workflows/ci.yml` の監査手順を使う。専用の `cargo-audit 0.22.0` を PATH の先頭に置き、`SQLX_CLI_VERSION` は CI と同じ `scripts/ci/versions.py` の出力を使用する。両監査の終了コードと対象別の検出結果を個別に記録する。統合試験には `GEOCODE_TEST_PG_BIN` を設定する。

```sh
python -B scripts/ci/audit_rust.py
bash docker/sqlx-cli/prepare.sh "$SQLX_CLI_VERSION" target/ci-tools/sqlx-cli
python -B scripts/ci/audit_rust.py --sqlx-cli
python -B scripts/postgres-transfer-tests/run.py -- --test admin_background_maps --test marker_forms --test form_transfer -- --test-threads=1
```

**完了条件**　本体の `RUSTSEC-2026-0756` が消え、本体・SQLx CLI ともに既存の監査基準を満たす。次の共通確認項目が更新前と一致する。

| 両版の確認項目 | 維持する動作 |
| --- | --- |
| `admin_background_maps` | 新規・変更時は許可した書式と HTTP/HTTPS リンクを残し、相対 URL や危険な属性を除く。処理後 255 文字の上限と、出典を変更しない編集時の既存 HTML を維持 |
| `public_markdown`、`marker_forms` | 公開投稿の危険な HTML・URL を除去。日本語、コード、許可したリンクと書式、所有者による編集の扱いを維持 |
| `form_transfer` | 既存 Markdown が JSON 取り込みと再出力で変化しない |

既存試験で確認できない境界値や表示は一時データで更新前後を比較する。差が出た場合は期待値を書き換えず、入力と差分を調べる。

### A2　SQLite 版で依存を更新し、描画互換性を確認

A1 の依存更新・単体試験を適用する。ルートの `Cargo.lock` を `cargo audit --json` で比較し、対象の指摘の解消と新規指摘の有無を確認する。既存の別件は分けて記録する。PostgreSQL 版専用の監査スクリプトは移植しない。

```sh
cargo test --locked --test admin_background_maps --test marker_forms --test form_transfer -- --test-threads=1
node scripts/check-render-compatibility.mjs --target x86_64-pc-windows-msvc
node scripts/check-render-compatibility.mjs --target x86_64-unknown-linux-gnu
```

**完了条件**　両 OS で A1 の共通項目が通り、両版とも `ammonia` は 4.2.9 のみでチェックサムが一致する。Windows・Ubuntu の道路地図、標準地図、名称付き地図は既存の認定値と一致する。差異があれば `--record` で上書きせず、依存経路を調べる。

### A3　SQLite 版の Windows 試験で上限と失敗時の診断を改善

[Windows 64 ビット限定の試験](../../tests/local_tile_rebind.rs#L2)の [`shell` 呼び出し](../../tests/local_tile_rebind.rs#L1154-L1210)に限定する。一時的な遅延に余裕を持たせつつ、停止を検出できるよう現行の 2 倍を上限とする。試験内で 60 秒の定数を共有し、既存の `output_with_timeout` に各回渡す。2 回分の待ち時間は最大で計 60 秒増える。`powershell.exe` の引数、子プロセス限定の `RemoteSigned`、日本語を含む同一の出力パスを維持する。

| ログ上の段階 | 期待する結果 |
| --- | --- |
| `Plan 初回作成` | 終了成功。作成ファイルを `Signed<Plan>` として読み取れる |
| `Plan 既存ファイルの上書き拒否` | 同じパスを再指定すると正常に起動したプロセスが非ゼロで終了。ファイルのバイト列が初回と一致 |

1. `shell` に段階名を渡し、呼び出し直前から `Instant` で計測する。無条件の `unwrap()` を置き換え、失敗時に段階、上限、経過時間、入出力エラーの種類または期待した成否と実際の終了状態を報告する。起動失敗、時間切れ、出力上限超過はどちらの段階でも失敗とする。
2. 出力が空でも判別できる形式にする。通常終了時は標準出力・標準エラーの長さ、必要な場合のみ機密部分を除いた短い末尾を使う。共通処理のエラーに含まれる出力末尾は、安全に表示できる範囲に絞って一度だけ出す。計画 JSON、署名、設定値、環境変数はログに追加しない。
3. 共通処理の出力制限とタイムアウト時の子プロセス終了・回収を維持する。後続の CLI 適用、設定ファイルとデータの不変性、`--force` 拒否の検証も残す。

Windows x64 で次の 2 コマンドを各 3 回実行し、各回の結果を記録する。2 番目は CI 同様の既定並列で、共通の出力取得・時間切れ時の回収試験も含む。

```sh
cargo test --locked --test local_tile_rebind cli_inspects_and_applies_signed_plans_without_a_server_or_configuration_writes -- --exact
cargo test --locked --test local_tile_rebind
```

**完了条件**　単独・全件とも各回成功し、対象試験が実際に実行されている。一時的な検証用コピーで各段階の時間切れ、起動失敗、想定外の終了状態を模擬し、空出力でも段階と原因を識別できること、2 回目の時間切れが成功扱いにならないことを確認する。模擬用の変更は取り込まない。再発時は診断を保存し、上限の再延長に先立ち停止箇所を調べる。

### A4　全体試験と起動モード別の回帰確認

対象リビジョンの CI と同じ資材・ツールチェーン・環境設定で実行する。GitHub Actions は通常の更新後に対象 SHA とジョブの結果を照合する。

| 対象 | 自動試験・ビルド |
| --- | --- |
| PostgreSQL 版 | `cargo fmt --all -- --check`、`python -B scripts/postgres-transfer-tests/run.py -- --all-targets --no-fail-fast -- --test-threads=1`。既存 CI の監査、フロント、Windows ビルドスクリプト、対象 PR のコンテナビルドも確認 |
| SQLite 版 Windows x64 | [Windows CI](../../.github/workflows/ci.yml) の `cargo fmt --check` と `cargo test --locked`。既定並列で対象試験を含む全体の成功を確認 |
| SQLite 版 Ubuntu Desktop 24.04 x86_64 | [Ubuntu 準備手順](../../.github/actions/prepare-ubuntu/action.yml)の描画互換性・リリース試験、`cargo fmt --check`、`cargo check --locked --all-targets -j 2`、`cargo test --locked -j 2 --no-fail-fast -- --test-threads=1`、リリースビルドと `scripts/verify-ubuntu-binary.sh`。Windows 専用試験は対象外 |

- **PostgreSQL 版**　既存のサーバー構成と専用 DB でログイン、地図表示、出典の新規保存と再編集、公開フォーム送信、所有者編集、再表示を確認する。
- **SQLite 版の通常起動**　Windows と Ubuntu で各 Tauri ウィンドウから同じ操作を確認する。既存ローカル地図の表示と小規模なテスト用 PBF からの新規生成を確認する。
- **SQLite 版のサーバーモード**　両 OS で空きポートを確認して起動し（例 `-s 127.0.0.1:3000`）、ブラウザーから同じ保存・表示操作を行う。待受、認証、静的資材、ローカルタイル配信と終了動作を更新前と比較する。

**完了条件**　両版で `git diff --check` が通り、記録用文書を除く差分が第 2 節の範囲に収まる。監査、関連試験、全体試験、描画互換性、各モードの結果を確認し、未確認の実機や CI は合格に含めない。

## 4. 問題発生時の対応

- 依存更新で保存内容の変化、監査失敗、描画認定の不一致、起動回帰が出た版は配布を保留する。切り分け時はその版の `Cargo.toml` と `Cargo.lock` の該当差分を一組で戻し、同じ一時データで比較する。旧版への切り戻しでは監査指摘が残るため、解消扱いにしない。
- Windows 試験の変更に問題があれば `tests/local_tile_rebind.rs` の該当差分だけを戻す。両版の依存更新、配布スクリプト、利用者の DB・設定には手を加えない。
