# Ubuntu Desktop（x86_64）対応の実装・検証記録

[実装計画](UBUNTU_DESKTOP_SUPPORT_PLAN.md)に対応する。基準コミットは `31fca72`（v1.20.0）。Ubuntu Desktop の受入が完了するまで正式サポートは Windows のみ。

実機で行う U5 の手順と記入欄は[Ubuntu Desktop 実機検証手順・チェックリスト](UBUNTU_DESKTOP_MANUAL_VERIFICATION.md)を参照する。

## 進捗の概要

| 段階 | 到達点 | 残る確認 |
| --- | --- | --- |
| U0 | Windows 旧版の基準を固定 | 実際のインストーラー更新は U5 |
| U1 | Linux 上で資材生成・ビルド・CI 定義を確認 | GitHub の Ubuntu 24.04 ジョブ |
| U2 | 両ターゲットで3系列を認定、固定画像と更新試験に合格 | 配布するタグで再確認 |
| U3 | 設定・DB 排他・競合・保存先変更の自動試験に合格 | 書き込み途中の OS 停止 |
| U4 | GTK の選択・取消、別プロセスの地図作成と経路検索に合格 | 実機での一連の画面操作と経路配信 |
| U5 | Ubuntu の隔離環境で導入・上書き・起動に合格、Windows の配布形式を作成 | Ubuntu Desktop 実機と Windows インストーラー更新 |
| U6 | 手動の試験配布経路と開発手順を追加 | Actions 上のドラフト作成、受入後の正式対応表記 |

## U0　変更前の基準

対象は Ubuntu Desktop 24.04 LTS amd64、Rust ターゲットは `x86_64-unknown-linux-gnu`。既存の Windows x64 MSVC と Rust 1.99.1 を揃える。ローカルの補助環境は WSL 2 Ubuntu 22.04.5 LTS（Linux 側の ext 系ファイルシステム、GTK 3.24.33、WebKitGTK 2.50.4）。WSL での成功と対象 OS のデスクトップ受入は分けて集計する。

### Windows の基準試験

- Git のアーカイブから変更前のソースを隔離展開し、Node 24.11.0 で4構成の資材を別途生成。SQLx オフライン情報と `Cargo.lock` を使い、Rust 1.99.1 MSVC、テスト用デバッグ情報・増分コンパイルなしで実行した。ユーザーの設定・DB は使っていない。
- 4描画・取り込み試験群に `tilegen_core_sdk`、`local_tile_cli`、`local_tiles_routes`、`local_tile_jobs`、`local_tile_catalog` を加えた9群で **63件成功、3件対象外**。ハードリンク作成が制限環境で拒否された1件は同一ソースで再実行して成功した。対象外は基準画像更新2件と外部資料を使う SDK 試験1件。
- `local-tiles build-info --json` は3系列とも認定済み。依存指紋の先頭12桁は道路 `288a4b295674`、標準 `cdf13d4ddcc8`、名称付き `11fee4d4a796`。

### 旧版と新版の比較方法

[更新試験](../../tests/support/tile_upgrade.rs)で、合成 PBF・地名・陸域・DEM を使い、旧版 CLI で各系列の背景と2枚のタイルを作成する。共有スナップショットと1枚生成済みの中断状態は試験内で再現する。元資料の参照を停止し、新版 CLI から同じカタログを開き、登録済み URL・保存 PNG・履歴・共有・完成 DB を保持したまま事前生成を再開する。

`GEOCODE_TEST_BASELINE_EXE` と `GEOCODE_TEST_CLI_EXE` に旧版・新版の絶対パスを設定する。新規の `GEOCODE_TEST_BASELINE_DIR` を指定すると更新直前のコピーも保存する。コピー内には試験用の絶対パスがあるため、別環境では試験を再実行する。

```sh
cargo test --locked --test local_tile_standard_exe preserve_local_map_across_binary_upgrade -- --ignored --exact --nocapture
```

変更前の Windows 版を両方に指定して1件成功。地物件数は道路1、標準13、名称付き14。入力、データセット ID、描画世代 ID、SDK キー、東経139.7・北緯35.7のズーム17・18の画素ハッシュを[比較基準](../../tests/fixtures/ubuntu-tile-upgrade.json)に固定した。実際の強制終了やインストーラーでの更新は別途試験する。

## U1　クリーンビルドと CI

Windows の Rust ジョブを残し、Ubuntu 24.04 用にビルド環境と組み込み資材を隔離する。WSL では Node 24.11.1、npm 11.6.2、PowerShell 7.7.0 で4構成の `npm ci`、型検査、資材の生成が成功した。

- [Ubuntu 共通準備](../../.github/actions/prepare-ubuntu/action.yml)と [CI](../../.github/workflows/ci.yml) に、独立した Ubuntu 24.04 のジョブを追加した。Node 24、Rust 1.99.1、SQLx CLI 0.9.1 を使用する。PowerShell での npm 起動、パス検査、開発用コンテナのビルド手順も見直した。GitHub のジョブ自体は未実行。
- WSL の Linux ファイルシステムにベースコミットを展開し、新規の `target/ubuntu-dist` を `GEOCODE_FRONTEND_DIST` と `TAURI_CONFIG` の両方に指定した。SQLx CLI 0.9.1 による新規 DB への移行36件、`cargo check --locked --all-targets` が成功。
- 変更前の Linux 版で `render_golden`、`standard_tile_render`、`carto_tile_render`、`tilegen_core_import_store`、`tilegen_core_sdk` を実行した。debug・release とも **33件成功、3件対象外**。固定画像44枚の復号後の画素と、投影・LOD の回帰を確認した。認定を変更する前の Windows release でも、SDK を除く4群 **20件成功、2件対象外**。
- フロント互換性・埋め込み資材・管理画面の Node 試験5ファイルは WSL で62件成功。Windows では当初60件成功、制限環境外で再試験し **61件成功、1件対象外**。ファイルのシンボリックリンク作成に必要な権限がない。

## U2　描画・取り込みの認定

[認定記録](../../res/tile-render-execution.json)を形式2に移行した。ターゲットごとにコンパイラ、CPU 機能、最適化、フラグ、ラッパーと依存指紋をまとめて比較する。ビルドと[互換性検査](../../scripts/render-compatibility/src/main.rs)は同じ対象で依存関係を解決する。既存の Windows の値、ID の算出、フォント、固定画像は維持した。

| Linux x86_64 | 道路 | 標準地形 | 名称付き |
| --- | --- | --- | --- |
| 依存指紋の先頭12桁 | `77c1c749d0dd` | `daa642d97288` | `2cabc8d2201f` |
| U1 の生成認定 | false | false | false |
| U2 の生成認定 | true | true | true |

- 互換性検査ツールの試験13件が成功。Windows で両ターゲット、WSL で Linux ターゲットの確認記録を照合した。WSL の debug 版で U0 と同じ ID・画素・再開を確認した。Linux の変更前バイナリは生成が未認定のため、Linux 側の新旧両方に認定候補を指定した。
- Windows で旧版・新版の Cargo 出力先を共有した初回の release ビルドでは、旧形式用のビルドスクリプトが再利用されて認定が止まった。検証用に再コンパイルした。版を切り替えて比較する際は出力先を分ける。

### release 構成での結果

- 両 OS で計画第5節の4群が **各20件成功、2件対象外**。除外は期待画像を作り直す試験。配布候補の `local-tiles build-info --json` のターゲットと5個の認定フラグも一致した。
- Windows 単体 exe、Linux のビルド直後、Ubuntu に導入した実行ファイルのいずれも、道路・標準・名称付きの CLI 3件と更新1件が各1回ずつ成功した。Windows は `31fca72` の release exe から更新。Ubuntu の導入後は初回候補と再ビルドした候補で比較した。
- [検査スクリプト](../../scripts/verify-ubuntu-binary.sh) は各試験の成功数が1件であることも照合する。旧版を指定しない CI は対象の実行ファイルと U0 の固定値を照合する。異なるバイナリ間の検査は上記のように別途行う。

## U3　設定と保存先

起動時に [実効設定](../../src/config/runtime.rs) を確定し、初回設定・通常起動・`-s` で共有する。デスクトップの処理からプロセス全体の環境変数の書き換えを除いた。3種類の配備鍵は環境変数を優先し、容量・カメラ設定は JSON の値と未指定状態を反映する。両 OS の起動設定5件が成功した。

- [Unix の協調ロック](../../src/db/usage.rs) は、設定、親ディレクトリ、DB ごとの `*.usage.lock`、カタログ所有者、SQLite の順で取得する。プールの最後の参照がなくなるまで共有し、保存先変更時は排他取得する。ロックファイル未作成の旧 DB を照会中は、同じ親の別 DB への切替も保守的に拒否する。外部プログラムによる書き換えを強制的に止めるものではない。
- Unix では DB を別途開閉せず、ファイル属性で同一性とリンク数を確認する。管理画面は保存先の確認時の情報を適用時にも渡す。Windows のドライブ表記・区切り文字のある相対パスは自動変換しない。新規の設定・画像ディレクトリは 0700、既存の権限は変更しない。
- Linux の全体試験初回で、画像回答を扱う `layer_forms` と `marker_forms` の2件が失敗。テストの保存先に Windows 固有の区切り文字があったため、両 OS 共通の区切りに修正した。

修正後の `--lib`、`layer_forms`、`marker_forms`、`local_tile_config`、`tile_manager`、`tile_storage_unix` の6群で **560件成功、3件対象外**。日本語・空白・大小文字・`%20`・`#`・`?` を含む保存先、SQLite URL の往復、Windows パスの拒否、初回設定とバックアップ権限を確認した。[Unix 専用3件](../../tests/tile_storage_unix.rs) は他プロセスの利用中の切替拒否、リンクとファイル置換の拒否、管理 DB の COMMIT 前後に相当する記録からの復旧を確認した。中断記録は試験用に作成した。

追加で Ubuntu 24.04 一時コンテナの専用 tmpfs（32 MiB）上に同じ試験用設定を作成し、一般ユーザーで書き込み権限のない状態と空き容量ゼロの状態を試した。保存先変更がそれぞれ `EACCES`、`ENOSPC` で失敗し、設定・旧本体 DB・選択した本体 DB・管理 DB の内容が不変であることを照合した。権限と空き容量を戻すと切替は成功した。この1件は隔離環境での追加試験であり、通常のテストではディスクを埋めない。

## U4　管理画面とワーカー

[管理画面](../../src/tile_manager/desktop.rs) で Linux の GTK ファイル・フォルダー選択を追加。GTK の処理はメインスレッドで行い、取消時は選択値を維持する。Windows のダイアログを維持した。陸域資料は同じ綴りのベース名と小文字の `.prj` が必要。

- [管理画面の共通試験](../../tests/tile_manager.rs) は Windows 7件成功・2件対象外、Linux 8件成功・1件対象外。Linux では試験が起動した子の親・開始時刻・ファイルを照合し、pidfd で回収する。Windows のハンドルによる回収を維持した。panic とタイムアウト時の回収、同じ道路網での車・徒歩検索、取消中に不完全な世代を公開しないことを確認した。
- 別途 `GEOCODE_TILE_MANAGER_TEST_EXE` に配布候補を指定し、既定で対象外の `complete_independent_worker_jobs_after_dropping_the_manager_and_support_reconnect_cancel_and_resume` を両 OS で実行し各1件成功。Ubuntu ではインストール後にもこの試験と道路網作成・再接続試験が成功した。
- Ubuntu 24.04 の専用 Xvfb で GTK ダイアログから試験用の PBF ファイルを選択し、パス表示が変化すること、再度開いて取消後に表示が保持されることを確認した。ここでは選択だけを試し、地図の取り込みは合成 PBF と CLI・ワーカーで別に検証した。Xvfb でキーを連続送信した際に GTK の `WIDGET_REALIZED_FOR_EVENT` 警告が出た。テストで入力欄やダイアログの切替時にキー入力の間隔を設け、2回連続で同じ警告が出ずに合格した。

## U5　パッケージと受入

[Linux 専用設定](../../tauri.linux.conf.json)で Debian パッケージを作成した。Tauri CLI 2.13.1、ビルド環境は WSL の Ubuntu 22.04。パッケージを導入し、一般ユーザーでの動作を Ubuntu 24.04.5 amd64 の一時コンテナで確認した。外部ネットワークを遮断し、ソース・開発ツール・ユーザーの設定を持ち込まず、GTK 3.24.41、WebKitGTK 2.52.6、Xvfb、ソフトウェア描画で実行した。

- 初回候補の導入、共有ライブラリ解決、デスクトップエントリ検査、`build-info`、[画面試験](../../tests/ubuntu-desktop-smoke.py) が成功した。初回設定、HTTP 応答、通常再起動後の設定保持、管理画面の描画と HTTP 非起動、`-s` の Ctrl+C 終了を確認した。
- 同じ v1.20.0 の別ビルドで上書きし、再起動前後の設定ファイルの SHA-256 と本体 DB のデバイス番号・inode が同じであることを確認。導入先の実行ファイルで CLI・更新・ワーカーの計6件が成功した。公開バージョンをまたぐ apt 更新は未確認。
- Windows は Tauri CLI 2.1.0 の `cargo tauri bundle` を使い、検証済み release exe のコピーから NSIS と日本語 MSI の作成に成功。ユーザーの環境にインストーラーは適用していない。
- 実機の既定セッション・GPU、アプリ一覧からの起動、フォルダー・各ファイル種別の選択、地図を操作する一連の受入、機器権限、広域・全国資料の性能、Windows NSIS・MSI による更新は未確認。[受入表](UBUNTU_DESKTOP_SUPPORT_PLAN.md)に従い別途記録する。

### 実機手順の事前確認（Ubuntu 24.04.5 コンテナ）

更新候補を `apt install` で導入し、一般ユーザーの一時 HOME で初回設定後、[Geofabrik モナコ](https://download.geofabrik.de/europe/monaco/)の PBF で[実機手順](UBUNTU_DESKTOP_MANUAL_VERIFICATION.md)の数値とコマンドを確認した。初回設定は Xvfb、取り込み・背景登録・事前生成は CLI を使った。実機の画面操作とオフラインでの目視は未実施。

- 使用した PBF の SHA-256 は `e43e2a4d0cddb9bf21794cb8f27e12bcc0941a3fa4d57d507b3dfd555cf10f80`。CLI の既定では面の構成要素に不足があり停止した。GUI 既定と同じ `--invalid-areas skip-feature` を指定すると、`standard-v2` で5,581地物を取り込めた。データ更新により地物数は変動する。
- 西 7.410、南 43.725、東 7.435、北 43.748、ズーム14〜16で計画58枚、生成58枚。2回目は新規0枚・再利用58枚。
- 外部接続を遮断し、入力 PBF を退避した状態で、ズーム16の事前生成済み PNG は `HIT`、ズーム17の未生成 PNG は `MISS → HIT → サーバー再起動後も HIT`。4回とも HTTP 200、`image/png`、256 × 256、保存ファイルと同一だった。

## U6　試験配布の準備

[リリース処理](../../.github/workflows/release.yml) のタグ push は Windows のみ。手動実行で `include_ubuntu` を選んだ場合に限り、別ジョブで検証した amd64 のパッケージを同じタグのドラフトに追加する。Ubuntu の失敗時は Windows 単独で続行する。チェックサムは exe・msi・deb に限定する。ドラフト作成・公開は実行していない。正式対応の表示変更と一般向けの導入手順は実機受入後に行う。[開発手順](../../CONTRIBUTING.md)と[CI/CD 計画](../../.github/CICD_PLAN.md)には検証方法を追記した。

### 配布候補の照合

リリース処理のチェックサム作成部分をローカルで実行し、Windows のみの3ファイルと Ubuntu を含む4ファイルの両方で `sha256sum --check` に成功した。下表は今回の検証用ビルドの記録である。正式版 v1.20.0 の公開物とは区別する。ローカルの `target/ubuntu-verification/` に4ファイルと `checksums.txt` を集約して再照合した。ビルド成果物は Git の管理対象外。

| 対象 | SHA-256 |
| --- | --- |
| Windows 単体 exe | `5cf7753e086d905bdfc59b62e7bc42feaed04e80551afae0f7b5b7dcecb8678b` |
| Windows NSIS | `05ebd9ea5eb72c3191027b7790ca7cb2fa62087dfeb4ffe04b79c977f3862756` |
| Windows MSI | `b372ecb5c21ee8f335d1a4a60b1c014491864c90607d29fa9cf94fe0c88c6897` |
| Ubuntu 初回候補 .deb | `b77114e1a7cba23d583be97247e782d375535828175155005f5ae7c7b57f3f18` |
| Ubuntu 更新候補 .deb | `8a210725576346926b2b9fded0ebf6bdeea039cc71732cdd42d60444a5119386` |
| 更新後の `/usr/bin/geocode_web_single` | `d7c9406a78a121fbb6be11d904619171d5e17050280890176f256bb388b4362a` |

## 全体の検証結果

`cargo fmt --check`、`cargo check --locked --all-targets`、`cargo test --locked --no-fail-fast -- --test-threads=1` を実行。テスト内で別プロセスの試験を起動する場合は親側の結果だけを数えた。

| 実行環境 | 全体試験の成功 | 失敗 | 既定で対象外 |
| --- | ---: | ---: | ---: |
| Windows x64 MSVC | 1,023 | 0 | 16 |
| WSL 2 Ubuntu 22.04.5 x86_64 | 999 | 0 | 13 |

- 全体試験開始後に追加した管理ワーカー試験と、既定で対象外の配布バイナリ試験は U2・U4 に別記した。合計には加算していない。Linux の全体試験は保存先の3件・パス再選択の1件を有効化した後、ワーカー試験の追加前の集計である。
- 共通で対象外の13件は性能計測2件、外部資料3件、基準画像の書き出し2件、PostgreSQL 連携1件、ブラウザの手動確認用2件、実行ファイルを指定する3件。この最後の3件は個別実行で成功した。Windows の残り3件はシンボリックリンク権限が必要な試験、実画面用フィクスチャ、個別実行で成功した独立ワーカー試験。
- `git diff --check`、CI・リリース・共通アクションの YAML 構文、実装計画・進捗・文書索引の相対リンク、対象試験名と固定画像数を確認した。GitHub Actions 上での実行と開発用 Dockerfile 自体のビルドは未確認。
- Ubuntu 24.04 の実機と GitHub Actions での結果は上表に含まない。初回の Linux 不合格2件は原因修正後に単独の試験群と全体の両方で成功した。
