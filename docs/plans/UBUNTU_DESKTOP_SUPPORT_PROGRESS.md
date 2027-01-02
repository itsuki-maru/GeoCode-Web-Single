# Ubuntu Desktop（x86_64）対応の実装・検証記録

[実装計画](UBUNTU_DESKTOP_SUPPORT_PLAN.md)に対応する。基準コミットは `31fca72`（v1.20.0）。Ubuntu Desktop の受入が完了するまで正式サポートは Windows のみ。

実機で行う U5 の手順と記入欄は[Ubuntu Desktop 実機検証手順・チェックリスト](UBUNTU_DESKTOP_MANUAL_VERIFICATION.md)を参照する。

U5 の実機検証では、v1.20.0 検証版の既定設定でログインできず、`secure_cookie` を文字列 `"false"` に変更するとログインできた。v1.21.0 の main 取り込み後の[ログイン不具合修正計画](UBUNTU_DESKTOP_LOGIN_FIX_PLAN.md)に原因と回帰試験をまとめた。修正版を実装し、Ubuntu 24.04 の隔離環境と Windows で検証した。末尾の L0～L4 に結果を記載する。修正版の Ubuntu Desktop 実機での受入は未完了。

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

## Ubuntu デスクトップのログイン修正（v1.21.0）

[修正計画](UBUNTU_DESKTOP_LOGIN_FIX_PLAN.md)の各段階を以下に記録する。アプリの比較元は `ceeca86`。上の U0～U6 の件数・成果物は v1.20.0 の記録。試験では専用の設定と SQLite を使用し、実ユーザーの設定は変更しない。

### L0　変更前の比較

- Windows x64 の `ceeca86` のライブラリと起動コードを用い、設定先・WebView2 プロファイルの隔離、非表示化、試験操作の追加を行った検証用ランチャーで確認した。通常起動と `-s 127.0.0.1:3000` の両方で発行・更新・削除時の認証 Cookie 2本と HSTS は `"true"` ならあり、`"false"` ならなし。WebView2 でフォームから地図に入り、保護 API・更新・ログアウトは 200、失効後の認証確認・更新は 401、再ログイン後の認証確認は 200。
- [認証 Cookie の結合試験](../../tests/desktop_auth_cookies.rs)を追加。Windows では変更前に通常起動相当、サーバー、ルーター単体の各2設定が成功した。

- Ubuntu 24.04 コンテナの Xvfb で変更前の本体を初回設定・再起動し、同じ内蔵サーバーへ試験用の WebKitGTK ビューから接続。どちらも既定値で `POST /account/token` だけが 200、直後の `/external-site-url`・`/account/auth`・`/account/refresh` は 401。認証 Cookie と HSTS は有効だった。設定値を `"false"` にすると認証・更新・ログアウトまで 200、ログアウト後の認証と更新は 401。`-s 127.0.0.1:3000` は両設定で Cookie と HSTS が設定どおり。Linux 結合試験も変更前はデスクトップのアクセス用 Cookie に `Secure` が付いて失敗し、今回の不具合を検出できた。

- WebKitGTK 2.52.6、libsoup 3.4.4、外部ネットワークなしで、認証を直しても画面が開けない別の問題を確認した。`"false"` で API が通っても、ログイン用 CSS は 200 の後に `Unable to preload CSS` となり、フォームが出なかった。試験用コピーで Google Fonts の `@import` だけを取り除き、同じバイナリでログインフォームから地図への遷移と `/account/auth` 200 を確認した。L2 ではこの依存も Ubuntu の通常起動に限定して取り除く。

### L1　起動条件の分離

[src/config/runtime.rs](../../src/config/runtime.rs) でデスクトップ専用の初期化を分け、[src/main.rs](../../src/main.rs) の初回設定直後と設定済み起動から実際の待受とメイン画面 URL を渡した。`-s` は従来の初期化経路を維持。未初期化、別アドレス・ポート、HTTPS、異なるホストやパスでは例外を適用しない。設定の保存・補完、許可オリジン、パスキーの検証順序は変更していない。

- Windows と WSL Ubuntu 22.04 の両方で `cargo test --locked --lib http_auth_requires_the_packaged_linux_desktop_endpoints` が各1件成功。引数なしの Linux x86_64 GNU 向け本体だけが固定の待受・URL で例外を利用する。

### L2　認証用 Cookie とログイン画面

- [src/auth.rs](../../src/auth.rs) で `access_token` と `refresh_token` の発行・削除に同じ `Secure` 判定を使用。パスワード認証、TOTP・パスキー完了、更新、ログアウト、パスワード変更に伴う失効の呼び出し元を確認した。期限・パス・`HttpOnly`・`SameSite=Strict` は変更していない。`CONFIG.secure_cookie` は従来どおり検証し、HSTS、パスキーの一時 Cookie と公開地図の閲覧 Cookie には適用を継続する。
- L0 の切り分けに基づく計画への追加として、[静的ファイル配信](../../src/handler/assets.rs)で同じ起動条件の PC 版ログイン CSS に限り、先頭の Open Sans 外部読み込みを省く。フォント指定は既存の代替書体を使用。Windows と `-s` はビルド済みの CSS をそのまま返す。Vite の生成形式が変わった時に検出できるよう実際の CSS の応答を結合試験に追加した。
- `cargo fmt --check` と `git diff --check` に合格。実行試験の結果は L3 に記録する。

### L3　自動試験

- Windows x64 MSVC と WSL Ubuntu 22.04.5 x86_64（Rust 1.99.1）で `cargo fmt --check`、`cargo test --locked --offline --no-fail-fast --test desktop_auth_cookies --test account_security --test password_login_policy --test handler_sqlite --test passkeys --test security_headers -- --test-threads=1` が成功。両 OS とも6群38件。子プロセスの6ケースは親の1件として集計した。
- 新規試験は起動条件3種類 × 設定2値を別プロセスで検査した。設定と逆の環境変数、WebKitGTK を名乗るヘッダー、同じ Host・Origin、転送ヘッダーを使っても `-s` の挙動は設定どおり。認証 Cookie 2本の発行・更新・削除と失効、誤パスワード、TOTP 完了前、HSTS、パスキーの一時 Cookie、公開ライブ地図の閲覧 Cookie、保存値と環境変数の保持、ログイン CSS の配信内容を確認した。
- [Ubuntu 起動試験](../../tests/ubuntu-desktop-smoke.py)に[WebKitGTK の試験用ビュー](../../tests/ubuntu-webkit-login.py)を追加した。Ubuntu 24.04 コンテナで Xvfb・外部通信遮断・一般ユーザー・一時 HOME を使用。デバッグ版は読み取り専用で同じフロント資材を渡した。本体の初回設定後と通常再起動後の両方で保存値は `"true"`、認証 Cookie は `Secure` なし、HSTS はあり。同じ待受の `-s` に切り替えると `Secure` と HSTS はともにあり。ローカル地図管理画面のファイル選択・取消と HTTP 非起動も成功。
- 試験用ビューは本体の `http://localhost:3000` を開き、Cookie の手動転送なしでログイン、外部サイト設定、認証確認、更新、再確認、ログアウトが順に 200。失効後の認証確認と更新は 401。続いて `/index` のフォームを送信して地図画面へ遷移し、認証確認が 200 となった。

#### 全体試験と再実行

両 OS とも `cargo test --locked --offline --no-fail-fast -j 5 -- --test-threads=1` を実行した。集計は各テスト実行ファイルの最終結果と Doc-tests に基づき、親が起動した子プロセスは重複計上していない。対象を絞った38件も全体件数に含む。

| 環境 | 成功 | 失敗 | ignored |
| --- | ---: | ---: | ---: |
| Windows x64 MSVC 全体 | 1,029 | 0 | 16 |
| WSL Ubuntu 22.04.5 全体・初回 | 1,005 | 2 | 14 |
| 同 Ubuntu、失敗を含む2群のみ再実行 | 13 | 0 | 1 |

- 初回は [answer_delete](../../tests/answer_delete.rs) の `delete_missing_snapshot_and_ambiguous_body_requires_fresh_confirmation` で削除後の本文に `missing-definition` が残った。[tile_manager](../../tests/tile_manager.rs) の `worker_cleanup_reaps_owned_processes_after_panic_and_timeout` は自分自身を子プロセスとして起動する箇所で `ENOENT`。後者は同じ出力先を使う配布バイナリ試験が並行して `tile_manager` を再ビルドしていた。この時点ではどちらも原因は未確定だった。
- 別の Cargo 実行を終えた後、ソース変更なしで全体試験のコマンドに `--test answer_delete --test tile_manager` を追加して2群を再実行し、5件と8件が成功。さらに失敗した2件をそれぞれ同じ試験バイナリの `--exact` で5回ずつ再実行し、いずれも5回成功した。この再実行では初回の失敗は再現せず、Ubuntu 全体を通した2回目の実行はしていない。認証関連の失敗は両 OS ともなし。

#### 初回失敗2件の原因調査（2027-01-02）

**2件ともログイン修正前の `ceeca86` と修正後で同じ条件により再現した。** WSL Ubuntu 22.04.5 の隔離コピーを使い、Rust の実装差分を `src/auth.rs`、`src/config/runtime.rs`、`src/handler/assets.rs`、`src/main.rs` の4ファイルに限定した。各テストの元のコード、共通処理、ビルド定義、依存バージョンは同一。以下の計測と対照実験だけに使ったコードは、配布物やリポジトリのテストに含めていない。

##### 1. 回答削除後に `missing-definition` が残る

[試験の `submit`](../../tests/answer_delete.rs#L174-L188) は POST 後に `ORDER BY create_at DESC, id DESC LIMIT 1` で投稿した回答の ID を推定する。投稿時刻は[マーカー](../../src/handler/marker_forms.rs#L717)と[図形](../../src/handler/marker_forms.rs#L928)のどちらも `Utc::now()` を使う。時計が戻ると、直前の既存回答が新しい投稿より上位になり、その既存 ID を DELETE に渡してしまう。指定どおりの削除が成功しても、新しい投稿は本文に残るため [529行目](../../tests/answer_delete.rs#L529)で失敗する。

- 元の修正後バイナリで該当1件を100回繰り返すと全件成功した。初回全体試験の所要時間から推定した回答削除試験の時間帯付近では、WSL の `systemd-resolved` が 07:26:49.624（JST）に時計変更を記録。前後の journal の実時刻と単調時計の差から、時計が約616 ms戻っていたことを確認した。
- 比較試験では一時 SQLite 内の最後の投稿時刻だけを調整した。さらに OS の時刻も DB の時刻も操作せず、実際の WSL の時計補正を挟むよう投稿を待機させた。このとき新しい投稿は直前の回答より約351 ms古い時刻になった。投稿前後の ID 集合の差で検出した追加行と時刻順で取得した行が異なり、削除後も追加行が1件残った。

| 最終投稿の時刻条件 | 現行テストの時刻順で ID を取得 | 対照実験で新規 ID を差分取得 |
| --- | --- | --- |
| 直前より5 ms後、または同時刻 | 各4件成功 | 未実施 |
| 直前より5 ms前、または616 ms前 | 各4件で同じ失敗 | 各4件成功 |
| 実際の時計補正をまたぐ | 4件で同じ失敗 | 4件成功 |

各条件の4件は、変更前後 × マーカー・図形。初回の DB はメモリ上で、各投稿時刻と選択 ID の記録が残っていないため、初回も同じ時刻逆転だった可能性が高いと判断する。[実際の削除画面](../../src_frontend/frontend/src/components/map-object/AnswerDeleteModal.vue#L126-L128)は選択した `answer.id` を渡し、[削除処理](../../src/handler/marker_forms/answer_edit.rs#L910-L930)は指定 ID と revision を検査する。今回の誤選択はテスト側で起きた。また、試験は Cookie を手動設定し、変更したログイン画面・Cookie 発行経路を通らない。

**再発防止案**　この試験の `submit` で対象に紐づく ID の投稿前後の差を取り、新規 ID が1件であることを確認して使う。待ち時間や再試行に依存せず、本文検査を維持できる。

##### 2. ワーカー終了試験の `ENOENT`

[テスト](../../tests/tile_manager.rs#L516-L537)は `current_exe()` が返した自分自身のパスを使って試験用の子プロセスを起動する。失敗したのは `spawn()` で、子プロセスの追跡や終了処理に入る前だった。

- 初回は全体試験の実行中に、同じ Cargo 出力先で[配布バイナリの検証](../../scripts/verify-ubuntu-binary.sh#L48-L51)を並行実行した。両ログの `tile_manager` は同じ `target/debug/deps/tile_manager-0bb5d30e2178e5c8`。配布物の検証でも Cargo がこのテストを再ビルドした。
- ソースを変えずに `cargo test -vv` を再実行すると、Cargo は ``the file `capabilities` is missing`` と再ビルド理由を報告した。既存の [Tauri ビルド](../../build.rs#L264)で `cargo:rerun-if-changed=capabilities` が出力される一方、このディレクトリは存在しない。再ビルドだけなら正常に終了する。
- 再現試験では同じ出力先への `cargo test --locked --offline -j 2 --test tile_manager --no-run` と既存のテスト実行を重ねた。実行中の inode は `2115567`、同じパスのファイルは `2114771` に変わり、`/proc/<pid>/exe` のリンク先に `(deleted)` が付いた。ビルドは成功し、テストは初回と同じ537行目で `NotFound`、OS エラー2となった。
- 修正前後とも、同じ内容のファイルを別 inode で置換するだけで同じ失敗を再現。置換しない対照では両方とも成功した。初回の inode 記録はないが、時系列、同じ出力先、実際の再ビルドでの再現が一致しており、原因は並行実行による置換と判断する。

**再発防止策**　[既存 CI](../../.github/workflows/ci.yml#L273-L279)と同様に全体試験の終了を待って配布物試験を行う。並行する場合はビルド開始時点から `CARGO_TARGET_DIR` を分離する。`--test-threads=1` は別の Cargo プロセスのビルドを直列化しない。

**調査後の再確認**　修正後の元のテストに対して `cargo test --locked --offline -j 5 --no-fail-fast --test answer_delete --test tile_manager -- --test-threads=1` をほかのビルドと重ねず実行し、5件・8件成功、失敗0件、既定の除外1件。今回の調査によるアプリ本体、テスト、CI、配布物の変更はない。

### L4　配布候補と受入状況

#### 起動モード別の比較

| 環境 | 修正後の確認結果 |
| --- | --- |
| Windows デスクトップ、WebView2 | L0 と同じ隔離ランチャーで修正後のデバッグ用ライブラリと起動コードを検証。フォームから地図へ遷移し、保護 API・更新・ログアウトは 200、失効後の認証と更新は 401、再ログイン後は 200。発行・更新・削除時の `Secure` と HSTS は保存設定2値とも変更前と一致。Windows インストーラーは未検証 |
| Windows `-s 127.0.0.1:3000` | `"true"` なら `Secure` と HSTS は両方あり、`"false"` なら両方なし。修正前と一致 |
| Ubuntu 24.04、配布候補のデスクトップ | 外部通信を遮断したコンテナで `dpkg -i` 後、Xvfb と一般ユーザーで実行。GTK 3.24.41、WebKitGTK 2.52.6、libsoup 3.4.4。空の HOME で初回設定・再起動し、L3 の WebKitGTK 認証・フォーム・管理画面の試験に合格。保存設定は `"true"` のまま、認証 Cookie のみ `Secure` なし、HSTS あり |
| Ubuntu 24.04、配布候補の `-s 127.0.0.1:3000` | 本体終了後、同じ HOME・待受で `Secure` と HSTS が両方あり、Ctrl+C で終了。保存値2種の比較は L3 の結合試験でも実施 |

- v1.20.0 で試験用アカウントを作成し、v1.21.0 に上書き導入。設定 JSON の SHA-256 は一致し、本体 DB は同じファイル（デバイス番号・inode）を保持した。更新後は **Tauri 本体のウィンドウ** にキー入力してログイン。ログイン前の 401 と区別し、`/account/token`・`/external-site-url`・`/account/auth` の各 200 と地図画面の資材読み込みを確認した。
- [Ubuntu バイナリ検証スクリプト](../../scripts/verify-ubuntu-binary.sh)は WSL の release 実行ファイルで6件成功。パッケージを導入した Ubuntu 24.04 でも依存ライブラリの解決、デスクトップエントリ、地図生成3系列の認定を確認した。
- 導入したバイナリの CLI でモナコ PBF を取り込み、背景登録、58枚の事前生成、同条件で58枚再利用・再描画0枚を確認した。元資料を退避して `-s` で既存タイルは `HIT`、新規は `MISS → HIT`、再起動後も `HIT`。全4回とも 200 でキャッシュの PNG と一致した。
- 本体を起動し、同一オリジンの試験用 WebKitGTK ビューからオフラインでログイン。既定の背景登録では日本周辺に移動が制限されるため、試験用の「モナコ検証」だけ管理 API で「海外の地図も表示する」を有効にした。地図画面でこの背景を選択して `43.739,7.423` を検索し、ズーム14～17のタイル読み込みとズーム17の対象地点付近で単色でない画像を確認。本体再起動後も成功した。[実機手順書](UBUNTU_DESKTOP_MANUAL_VERIFICATION.md)の F に管理画面での設定を追記した。アプリの背景登録の既定値は変更していない。

#### v1.21.0 実機検証用の成果物

`ceeca86` に今回の変更を加え、WSL Ubuntu 22.04.5 で `x86_64-unknown-linux-gnu` 用にビルドした。保存先は `target/ubuntu-verification/v1.21.0-login/`。旧検証版はそのまま保持している。

| 対象 | SHA-256 または識別子 |
| --- | --- |
| `GeoCode-Web-SingleBin_1.21.0_ubuntu-24.04_amd64_login-verification.zip` | `065d3fb4e16eeccee0ce5608fdf7d8593e0b25172968c8f8ec98277929f6a183` |
| `GeoCode-Web-SingleBin_1.21.0_amd64.deb` | `f23f6c43b6add156c093e11b05c4a0ab0649de7b51651cedaf5d4d0d35275e23` |
| 導入後の `/usr/bin/geocode_web_single` | `3ebdf23fe45b111585da75b85f8c929b7cfa3350c502467a1437dce075e3ccb4` |
| `app_build_id` | `e77f644f10aa9c7b63a477cc7c0eb692552e391a0c6883d72ff4343263bf4eea` |
| モナコ PBF | `e43e2a4d0cddb9bf21794cb8f27e12bcc0941a3fa4d57d507b3dfd555cf10f80` |

ZIP の CRC と展開結果を確認し、WSL でも `unzip` 後に `sha256sum -c checksums.txt` で手順書・パッケージ・PBF の3件がすべて一致した。`dpkg-deb` で `geo-code-web-single-bin 1.21.0 amd64` を確認した。ビルド時に Tauri がパッケージ情報を反映するため、実機照合には導入後の実行ファイルの値を使う。

**残る受入は Ubuntu Desktop 24.04 amd64 実機。** [手順書](UBUNTU_DESKTOP_MANUAL_VERIFICATION.md)の A2・B1・B2 で更新と既定設定での認証を確認する。暫定回避で変更した場合だけ、アプリと `-s` を終了して現行設定を退避し、`secure_cookie` だけを文字列 `"true"` に戻す。自動での設定変更は行わない。新規ユーザーでの初回設定、実時間での認証更新、実機の画面操作による取り込み・生成・表示と目視確認も残る。

## Ubuntu 実機の自前ビルドで3系列が未認定となる警告（v1.21.0）

[版の固定と警告改善の実装計画](RUST_TOOLCHAIN_PIN_AND_WARNING_PLAN.md)を作成した。以下は変更前の調査結果と手動での対処方法。R0 以降の結果は本節の後に記載した。

**実機の3警告の原因は、ビルドに使われた Rust 1.101.0 と認定済みの Rust 1.99.1 の不一致と確定した。** 実機でビルドしたバイナリの `build-info` とシェルの `rustc --version` はともに `rustc 1.101.0 (4fe83d837 2026-12-22)`。ターゲットは認定対象の `x86_64-unknown-linux-gnu` で、`rustup show active-toolchain` は `stable-x86_64-unknown-linux-gnu (default)` だった。実機で 1.99.1 を指定した再ビルドと認定結果の確認は未実施。

[ビルド処理](../../build.rs#L76-L82)は Cargo の `RUSTC` でバージョンを取得し、前後の空白を除いた全文を[認定記録](../../res/tile-render-execution.json)と比較する。`x86_64-unknown-linux-gnu` の3系列とも `rustc 1.99.1 (58cf8f9c3 2026-10-13)` が必要。同じ版番号でも末尾の表記などが違えば不一致になる。[判定順](../../build_support/render_execution.rs#L237-L289)から、この警告では対象ターゲットと依存関係の照合、名称付き系列の固定フォント照合は通過している。最適化・ラッパー・CPU 機能・追加フラグ等は後続の判定なので、再ビルド後の確認が必要。ログイン修正 `680467c` でこれらの判定、認定記録、Cargo の依存関係に変更はない。

### 影響と再現結果

[実行時の判定](../../src/tilegen/execution.rs)はビルド時の結果を使う。ビルドが完了しても3系列すべてが未認定なら、新規取り込み、描画世代の準備、背景の追加、事前生成、未生成タイルの作成が停止する。[保存済み PNG](../../src/local_tiles/service.rs#L627-L640)と照会は利用でき、現行世代の未生成タイルへの要求は HTTP 503 になる。導入先で Rust を入れ替えても、既存バイナリの判定は変わらない。

WSL Ubuntu 22.04.5 の一時プロジェクトで、`build.rs` の `certify_render_execution` と `build_support/render_execution.rs` をそのまま使い、同じ本体の Cargo メタデータ、認定記録、フォントで比較した。差分確認のための判定処理だけをビルドした。

| 照合対象 | 道路・標準・名称付きの結果 |
| --- | --- |
| 手元の既定 `stable`、`rustc 1.100.0 (0ef1bc386 2026-11-09)` | 報告と同じ3警告。すべて `false` |
| 同環境で `RUSTUP_TOOLCHAIN=1.99.1` を指定 | 3警告なし。すべて `true` |
| 前回の実機検証用 v1.21.0 バイナリ | `build-info` で認定済みの1.99.1、3系列と追加の生成確認2項目がすべて `true` |

### 実機での切り分けと再ビルド

リポジトリ直下で、今回ビルドしたファイルを直接指定する。インストール済みの `/usr/bin/geocode_web_single` と区別し、出力先を変更している場合はパスを読み替える。

```bash
rustc --version
rustup show active-toolchain
./target/release/geocode_web_single local-tiles build-info --json | python3 -c '
import json, sys
d = json.load(sys.stdin)
e = d["execution"]
print(e["compiler"], e["target"])
for name, result in [("roads", e), ("standard", e["standard"]), ("osm", e["osm"])]:
    print(name, result["verified"], result["reason"])
print(d["standard_generation_verified"], d["osm_generation_verified"])'
```

[Ubuntu CI](../../.github/actions/prepare-ubuntu/action.yml#L20-L23) は 1.99.1 を指定する。調査時点ではリポジトリ直下に `rust-toolchain.toml` がなかった。現在は通常のビルドで [1.99.1 が選択される](../../rust-toolchain.toml)。rustup 管理の Cargo を使い、通常の `dist` が準備済みなら次のように[今回のコマンドだけ指定](https://rust-lang.github.io/rustup/overrides.html)できる。既にインストール済みなら1行目は不要。[開発手順](../../CONTRIBUTING.md#ubuntu-desktop-2404-x86_64-での検証)の隔離資材を使っている場合は `--config "$run/tauri-assets.json"` も引き続き指定する。

```bash
rustup toolchain install 1.99.1 --profile minimal
RUSTUP_TOOLCHAIN=1.99.1 rustc --version
RUSTUP_TOOLCHAIN=1.99.1 cargo tauri build --bundles deb -- --locked
```

再度 `build-info` を実行し、期待するコンパイラ・ターゲット、3系列の `true` と理由なし、最後の2項目の `true` を確認する。シェルとバイナリのコンパイラが異なる場合は `type -a cargo rustc`、[Cargo の `RUSTC` と `build.rustc`](https://doc.rust-lang.org/cargo/reference/environment-variables.html)、確認したファイルの出力先を点検する。今回の調査ではアプリ本体や認定条件、Windows を含む既定ツールチェーンは変更していない。

## Rust 版固定とビルド警告の改善（v1.21.0）

[実装計画](RUST_TOOLCHAIN_PIN_AND_WARNING_PLAN.md)の記録。比較元は `680467c`。以降の自動試験は Windows x64 MSVC と WSL Ubuntu 22.04.5 x86_64 GNU で行い、Ubuntu Desktop 24.04 実機と区別する。

### R0　変更前の比較基準

- リポジトリ直下で `rustup show active-toolchain`、`rustc -Vv` と Cargo の参照先を確認。両 OS とも `~/.cargo/bin` 配下の rustup 経由、既定は `stable`、ツールチェーンとコンパイラの環境変数による上書きなし。Windows の既定は 1.99.1、WSL は 1.100.0。WSL の比較基準に限りプロセスで 1.99.1 を指定した。未認定の比較例は上記実機の 1.101.0。
- `git archive 680467c` の隔離コピーを用意。前回の検証用資材を複製し、比較元と変更後の Cargo 出力先を分離。`local-tiles build-info --json` を `target/r-check/R0-{win,linux}-build.json` に保存。Windows の debug 版と WSL の release 版で両方とも `rustc 1.99.1 (58cf8f9c3 2026-10-13)`、3系列の理由なし、認定5項目すべて真。WSL の出力は L4 の比較用ファイルと一致した。Ubuntu の `-s` の認証とモナコ配信の基準は同じバイナリの L4 の記録を使用。
- 両 OS の `node scripts/check-render-compatibility.mjs --offline --target <対象>` は各40ソース・固定画像・フォント・依存の照合に合格。変更前の全体試験で使用した debug 試験バイナリ4群（`render_golden`、`standard_tile_render`、`carto_tile_render`、`tilegen_core_import_store`）を `--test-threads=1` で再実行。両 OS とも20件成功、基準画像を更新する2件は既定どおり除外。
- Windows の比較は L4 の隔離 WebView2 ランチャーと対象ライブラリの一致を確認した。変更前 exe の CLI は `--config` で隔離し、モナコ58枚生成・58枚再利用。隔離した `-s 127.0.0.1:3000` で `/health-check` 200、保存済み PNG の HIT と未生成の MISS → HIT がすべて 200、Ctrl+C 終了を確認した。

### R1　Rust 1.99.1 の固定

- ルートの [rust-toolchain.toml](../../rust-toolchain.toml) に `channel = "1.99.1"` と `profile = "minimal"` を追加。CI・リリース・Ubuntu 準備手順の3か所、Docker のベースイメージ、両ターゲット × 3系列の認定値と一致した。
- 上書き指定を外し、Windows と WSL のリポジトリ直下および `scripts/render-compatibility` で `rustup show active-toolchain` がルートのファイルを指すことを確認。`rustc -Vv` と `cargo -V` は両方とも 1.99.1。ホストは従来の MSVC / GNU を維持し、親ディレクトリではいずれも既定の `stable`。`cargo tauri --version` は Windows 2.1.0、WSL 2.13.1。
- 両 OS で `cargo fmt --check`、`cargo test --locked --offline --manifest-path scripts/render-compatibility/Cargo.toml --target-dir target/render-identity-verification/tools`（各13件）、対象別の互換性検査に合格。
- Docker は指定の公式 `rust:1.99.1-bookworm`、`WORKDIR /web`、`COPY . .` とプロジェクトの `.dockerignore` を使って確認。イメージ取得後は外部通信を遮断し、ローカルのクレートを読み取り専用で参照した。`rustup show active-toolchain` は `/web/rust-toolchain.toml`、Rust・Cargo は 1.99.1。R2 反映後の互換性検査ツールが追加取得なしでビルドでき、16件成功。アプリ全体の開発用 Docker イメージ作成までは行っていない。

### R2　コンパイラ警告の改善

- [共通判定と表示の試験](../../build_support/render_execution.rs)を先に追加した。未実装時は `build_warning` が見つからずコンパイルできないことを確認。実装後、Windows と WSL で R1 と同じ互換性検査ツールの試験が各16件成功した。対象別・系列別の認定値、実機の 1.101.0 の文字列、同じ版で末尾違い、欠損・改行・制御文字、他の不一致理由の優先を検査した。
- [ビルド処理](../../build.rs)で従来の理由を保存した後、コンパイラ不一致の警告に限ってターゲット・認定値・使用値を追記した。認定値は対応する系列の対象設定から参照。理由の定数を共用し、認定条件・生成する定数の形式・実行時のコードは変更していない。
- 別の WSL コピーで `cargo +stable build --locked --offline -j 4` が成功。検証環境の `stable` は 1.100.0。3系列の警告に各1回ずつ `対象=x86_64-unknown-linux-gnu、認定値=rustc 1.99.1 (58cf8f9c3 2026-10-13)、使用値=rustc 1.100.0 (0ef1bc386 2026-11-09)` を確認した。`local-tiles build-info --json` は認定5項目がすべて偽、3系列の理由は従来の「コンパイラの構成が未認定です。」のまま。コマンド後の `rustc --version` は 1.99.1 に戻った。実機の 1.101.0 そのものでのビルドは未実施。
- Ubuntu 24.04 コンテナで外部通信を遮断し、同じ試験用モナコ DB を使って未認定版と R0 の認定版を順に `-s 127.0.0.1:3000` で起動。`/health-check` と両世代の保存済み PNG は 200、旧非互換世代の未生成分は 410。現行世代の未生成分は未認定版で 503（警告の詳細を含まず、PNG を作らない）、認定版では 200 MISS → HIT、再起動後も 200 HIT。

### R3　全体回帰と描画互換性

`cargo fmt --check`、`cargo check --locked --offline --all-targets` は両 OS とも成功。全体試験は `cargo test --locked --offline --no-fail-fast -j 4 -- --test-threads=1`。配布物の作成と試験には全体試験とは別の Cargo 出力先を使った。

| 試験 | Windows x64 | WSL Ubuntu x86_64 |
| --- | ---: | ---: |
| 全体（成功 / 失敗 / 除外） | 1,032 / 0 / 16 | 1,010 / 0 / 14 |
| `--release` 固定画像・取り込み4群（成功 / 失敗 / 除外） | 20 / 0 / 2 | 20 / 0 / 2 |
| 互換性検査ツールの単体試験（R2 反映後） | 16 / 0 / 0 | 16 / 0 / 0 |

- 全体は各73群の最終結果を集計し、子プロセスの出力を重複計上していない。`desktop_auth_cookies`、`local_tiles_routes`、`local_tile_cli`（Windows 14件、Ubuntu 11件）、`tilegen_core_sdk`（各13件成功、外部資料を要する1件は除外）、`serve_cached_tiles_and_queries_but_reject_generation_for_uncertified_builds` と既定待受の試験を確認した。L3 初回に失敗した回答削除・ワーカーの2件も初回から成功。
- release は R0 と同じ4群を `--test-threads=1` で実行。基準画像を書き換える2件は実行していない。両 OS の通常ビルドで未認定の3警告が出ていないことを確認した。
- 更新前の対象別照合では、両方とも `build.rs` と `build_support/render_execution.rs` の2ファイルと共通指紋の差だけを検出した。上記回帰とモナコの比較に合格後、`node scripts/check-render-compatibility.mjs --offline --target <対象> --record --reason ...` を Windows → Ubuntu の順に実行し、[同じ確認記録](../../tests/fixtures/render-compatibility-review.json)へ反映した。変更は2ファイルの指紋と対象別の共通指紋・判断理由のみ。
- `--record`・`--reason` を外して各ホストで再照合し、両方とも40ソース、3系列の固定画像、フォント、推移的依存が一致した。認定 JSON、描画互換性版、基準画像、Cargo の依存関係は据え置いた。

### R4　配布物、サーバー、デスクトップと開発手順

**自動検証は合格。Ubuntu Desktop 24.04 amd64 実機での受入は未実施。** 既存のフロントエンド資材を隔離コピーし、Rust の上書き指定を外して `cargo tauri build --config <資材設定> --bundles <形式> -- --locked --offline` を実行した。Windows は `nsis,msi`、WSL は `deb`。配布用の `local-tiles build-info --json` は両 OS とも 1.99.1、各対象のターゲット、認定5項目 `true`、3系列の `reason` は `null`。R0 と同じ OS で比較した JSON の差は `app_build_id` のみ。

#### Windows x64

- exe・NSIS・日本語 MSI を `target/r-check/distro/release/` 配下に作成。インストーラーは実行していない。[配布時の検査](../../.github/workflows/release.yml#L161-L190)と同じ4件を、全体試験で作成済みの試験 exe に `--exact` を指定して個別実行。配布用 exe と R0 の比較用 exe を使い、道路地図 CLI、地形・背景登録と再開、元資料なしでの再描画、更新をまたぐ地図保持が各1件成功した。
- 利用者の環境に触れないよう、変更後の debug ライブラリと本体の起動処理を使い、一時設定・専用 WebView2 プロファイル・非表示窓で検査した。デスクトップと `-s 127.0.0.1:3000` の両方で `secure_cookie` の真偽に応じて Secure と HSTS が切り替わり、ログイン・更新・ログアウト・失効後 401・終了コード 0・ポート解放を確認。WebView2 のフォームからログインし、モナコを選択、再起動前後ともズーム14～17で実画像を確認。
- PowerShell 7.6.9 で release exe の `build-info --json > ファイル` がパイプ切断（OS エラー 232）となり、空ファイルができた。以前の 1.20.0 と今回の 1.21.0 で同じ現象を再現。両方とも CI と同じ `| ConvertFrom-Json` で成功。今回の exe は標準出力を親プロセスで読み取ると3回とも終了コード 0、内容も同一。`| Set-Content -Encoding utf8` でも同じ JSON を保存できた。既存の実行処理は変更していない。

#### Ubuntu x86_64

- WSL の既定 `stable` は 1.100.0 のまま、ルートから 1.99.1 で作成した。通信を遮断した Ubuntu 24.04 コンテナ内で、L4 の同一バージョンの候補から今回の `.deb` へ更新。設定の SHA-256 と本体 DB の inode が維持され、デスクトップエントリ、共有ライブラリ、初回設定、通常再起動、ファイル選択・取消、管理画面を確認した。
- [配布物検査](../../scripts/verify-ubuntu-binary.sh)は導入前の release バイナリと、導入後に取り出した `/usr/bin/geocode_web_single` で各6件成功。導入後のバイナリは `dpkg-deb -x` の展開結果とも一致。CLI 4件に加え、経路・地図ワーカーの再接続、取消・再開を検証した。
- 仮想画面上で Tauri のログインフォームから認証し地図画面まで到達。WebKitGTK 2.52.6 でデスクトップは Secure なし、サーバーは Secure あり、HSTS は両方あり。外部通信なしでモナコの「海外の地図も表示する」を有効にし、再起動前後の2回、Leaflet でズーム14～17のローカル画像とズーム17の色のある画素を確認した。

#### モナコの出力とサーバーモード

- 両 OS とも標準地図58枚を生成し、同条件の再実行で58枚すべてを再利用。元 PBF を退避後、`-s 127.0.0.1:3000` の `/health-check` と保存済み PNG は 200。未生成の1枚は 200 MISS → HIT、再起動後も 200 HIT。Ctrl+C で正常終了した。Ubuntu では未認定版も同じ DB で再検査し、R2 と同じ保存済み 200、現行未生成 503、旧非互換未生成 410 を確認した。
- Windows の R0・R4、Ubuntu の旧・新 `.deb` の4条件でデータセット ID `c4580408f18e213b05ac4e382821a5caced3168798d25539100f4822a0ade035`、描画世代 ID `db270ddf6d5190728c208f0e806c77bd862fd503abed8e0afdfb6b57aef0f3ab`、59枚すべての PNG の SHA-256 が一致した。Windows の初回検証では一時フォルダー2件の後片付けが長いパスで失敗した。検証スクリプト側で長いパスに対応し、再試験は後片付けを含め成功。初回の一時フォルダー2件も検証後に削除した。

#### 手順と実機の残確認

[README](../../README.md#前提ツール) と [開発手順](../../CONTRIBUTING.md#rust-の選択と認定結果の確認)に、事前導入、上書き、実行ファイルの確認方法、将来の版更新時の検証範囲を記載した。実機用は旧 ZIP を残して `target/ubuntu-verification/v1.21.0-rust/` に別途作成した。ログと配布物を残し、検証用コピーと中間ファイルを整理した。以下の値は今回の同梱版専用。

| 対象 | SHA-256 または識別子 |
| --- | --- |
| `GeoCode-Web-SingleBin_1.21.0_ubuntu-24.04_amd64_rust-verification.zip` | `62569b9c5f159227895a2745b4819a8aef28bfdfce7d4d8aff98789df76ceec8` |
| `GeoCode-Web-SingleBin_1.21.0_amd64.deb` | `d3533e9b96b49d597b8438e4c25817d8b5cb2d6f0af89ea5785afadb1b4398ce` |
| `/usr/bin/geocode_web_single` | `cd3ea55ada632ad3e116b32302a2ff4577127eef653e45949a6de77b82a7dffd` |
| `app_build_id`（Ubuntu） | `d5b06efa3a53cd12be6d4342906d8a8384ecc633f1ee384ebafd393233ae1954` |

ZIP の CRC を検査した。初回は Ubuntu の `unzip` で PBF の日本語のフォルダー名が変わり、チェックサム照合で検出した。Unicode パス情報を追加して再作成し、WSL の別ディレクトリで展開後、`sha256sum -c checksums.txt` で手順書・パッケージ・PBF の3件がすべて一致した。`.deb` は検査済みのファイルとバイト単位で一致し、`dpkg-deb` で `geo-code-web-single-bin 1.21.0 amd64` を確認。手順書の Bash 15ブロックは `bash -n` で構文確認した。

- [ ] Ubuntu Desktop 24.04 amd64 実機で、既定の `stable` が 1.101.0 のまま[実機手順 A3](UBUNTU_DESKTOP_MANUAL_VERIFICATION.md#L52)を実施し、上書き指定なしで 1.99.1 が選択されること、3警告が出ず認定5項目が真になることを確認する。
- [ ] [実機手順 A～F](UBUNTU_DESKTOP_MANUAL_VERIFICATION.md)で ZIP 同梱版の導入、通常セッションでのログイン、管理画面からの取り込み・生成、再起動後の表示を確認する。実機で確認した項目だけを記録する。

## Ubuntu のアプリ一覧と直接起動で既定ブラウザが開く事象の調査（2027-01-02）

**実機で解消済み。** 利用者から、古いバイナリを削除した後、正常に Tauri ウィンドウが開くようになったとの報告を受けた。アプリ本体やパッケージの変更は行っていない。

実機は自前ビルドの `.deb` を使用。削除前は `cargo run` で Tauri が表示され、アプリ一覧と `/usr/bin/geocode_web_single` の直接起動では既定ブラウザだけが開いていた。端末の `type -a` は `/usr/local/bin`、`/usr/bin`、`/bin` の順だった。メニューから旧版が優先された可能性が高い。絶対パスでの直接起動は `PATH` を検索しないため、同じ症状が出た理由までは特定できていない。

- [引数なしの起動](../../src/launch.rs#L14-L18)はデスクトップモード。[初回設定後](../../src/main.rs#L215-L227)と[通常起動](../../src/main.rs#L491-L503)は `http://localhost:3000/index` を Tauri の WebView に読み込む。[外部リンク処理](../../src/main.rs#L85-L105)はクリック時に動き、通常の `localhost` は対象外。リリース版で既定ブラウザへ切り替える処理は確認できなかった。
- R4 の `.deb` は `/usr/bin/geocode_web_single` と `/usr/share/applications/GeoCode-Web-SingleBin.desktop` を収録。起動指定は `Exec=geocode_web_single`。絶対パスを含まないため、[Desktop Entry 仕様](https://specifications.freedesktop.org/desktop-entry/latest/exec-variables.html)に従いデスクトップ環境の `PATH` で検索される。削除前の実機でアプリ一覧から起動したプロセスの実行元は未確認。
- Ubuntu 24.04.5・WebKitGTK 2.52.6 の通信を遮断した検証環境で、HTTP の既定ハンドラーを記録用に差し替え、GIO と `xdg-open` の要求を検出できることを先に確認した。実機で作成したパッケージは手元にないため R4 の検証版で比較した。

| 検証条件 | 結果 |
| --- | --- |
| Xvfb、同名コマンドなし | GIO から desktop ID を指定した初回・通常起動、`/usr/bin` 直接起動、比較用 debug 版のすべてで本体 PID のウィンドウを確認。外部ブラウザ要求0件 |
| Weston の仮想 Wayland | 導入版と debug 版の直接起動でタイトルと描画用バッファの割り当て、HTTP 200 を確認。外部ブラウザ要求0件 |
| `/usr/local/bin` に旧検証版 1.20.0、`/usr/bin` に R4 版 1.21.0 を配置し前者を優先 | メニュー経由は旧版、絶対パス指定は R4 版が TCP 3000 を待ち受けた。両方とも Tauri が開いた |
| `/usr/local/bin` にブラウザを開く模擬コマンドを配置 | GIO と `gtk-launch` でブラウザ要求を検出。検証用に `Exec=/usr/bin/geocode_web_single` とした desktop 項目と直接起動では Tauri が開いた |

再発時は、現象が出ている間に `ss -ltnp 'sport = :3000'` で待受 PID を調べ、`readlink /proc/<PID>/exe` で起動元を確認する。両パスの `readlink -f`、`sha256sum`、`dpkg-query -S` と自前の `.deb` に含まれる実行ファイルを照合する。実体と用途を確認するまで既存ファイルを削除しない。
