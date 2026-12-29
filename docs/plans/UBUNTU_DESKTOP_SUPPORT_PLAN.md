# Ubuntu Desktop（x86_64）対応の実装計画

調査基準は v1.20.0（`31fca72`）。[実装・検証記録](UBUNTU_DESKTOP_SUPPORT_PROGRESS.md)で各段階の進捗と未確認事項を管理する。正式サポートは受入完了まで Windows のみ。

## 1. 対象とする使い方

Ubuntu Desktop に `.deb` をインストールし、一般ユーザーが初回設定からオフライン地図の作成・表示まで完結できるようにする。Windows 版と同様に、1つの実行ファイルで次の操作を提供する。

| 起動方法 | Ubuntu での到達点 |
| --- | --- |
| アプリ一覧または引数なし | Tauri の初回設定、通常地図・管理画面、内蔵 Axum と SQLite の起動・終了 |
| `geocode_web_single -s 127.0.0.1:3000` | GUI で設定済みの同じアカウントからサーバー単体で起動し、通常ブラウザから利用 |
| `geocode_web_single local-tiles gui` | 通常の HTTP サーバーを起動せずに初期設定、保存先変更、地図生成、道路網作成・経路検索を実行 |
| `geocode_web_single local-tiles …` | 既存 CLI で資料の検査、取り込み、登録、事前生成、照会、取消・再開を実行。管理画面のワーカーも同じバイナリを使用 |

初回の対応対象は **Ubuntu Desktop 24.04 LTS amd64** とする。Rust ターゲットは `x86_64-unknown-linux-gnu`。ターゲット名だけで Ubuntu の版や動作環境は判定できないため、正式対応を表明する版ごとに受入試験を行う。

GUI 依存を取り除いた Ubuntu Server 版、初回設定専用 CLI、systemd サービス、ARM64、他ディストリビューション向けの配布は別計画とする。Windows の設定・カタログ一式の自動移行、旧版互換用の `catalog rebind` の Linux 移植も分ける。Ubuntu 内での現行の保存先変更と、互換形式の完成 DB の登録は今回の対象に含める。

## 2. 予備検証で分かったこと

WSL 2 の Ubuntu 22.04.5 LTS x86_64 で、Rust 1.99.1、GTK 3.24.33、WebKitGTK 2.50.4 を使用した。Linux 側の一時コピーに既存の `dist` を配置し、`SQLX_OFFLINE=true` で最適化なしのテスト用ビルドを実行した。ソース、基準画像、認定記録は変更していない。

| 試験群 | 成功数 | 確認できたこと |
| --- | ---: | --- |
| `render_golden` | 1 | 道路35枚の画素・寸法・色解釈 |
| `standard_tile_render` | 4 | 標準・地形7枚の画素、入力順、保存場所、タイル境界 |
| `carto_tile_render` | 4 | 名称付き2枚の画素、固定フォント、文字・地物の表示切替 |
| `tilegen_core_import_store` | 11 | 道路 PBF、投影、ズーム別の形状簡略化、取消、重複・上書き防止 |

20件成功、失敗0件。基準画像の更新専用2件は実行対象外。計44枚の画素が一致した。既存の Rust による取り込み・描画処理と同梱フォントを継続利用する。

一方、同じバイナリの `local-tiles build-info --json` は3系列すべてで `verified=false` だった。同じ `Cargo.lock` でも依存指紋と既定 CPU 機能が Windows と異なる。[現行の生成認定](../LOCAL_TILES.md#世代とビルド来歴の確認)により、新規取り込み・完成 DB 登録・世代準備・背景追加・事前生成・要求時生成が制限される。描画単体の成功と配布物の生成可否を個別に判定する。

実行ファイルの GTK・WebKitGTK への動的依存も確認した。フロントの新規生成、release ビルド、実際の HTTP 配信、デスクトップ操作、配布後の更新、大規模データは未検証である。

## 3. Windows 版で維持する条件

| 対象 | 変更前後で照合する内容 |
| --- | --- |
| 起動と配布 | 通常起動、`-s`、管理 GUI・CLI、コンソールの扱い、WebView2、アプリ識別子、インストール先、NSIS・MSI・単体 exe |
| 設定とデータ | 既定の `~/.geocode-web-single`、JSON のキー・既定値・優先順位、既存の配備鍵、DB・画像・添付ファイル、設定バックアップと Windows ACL |
| 保存先と排他 | ドライブ名・UNC・長いパスの解釈、既存のダイアログ、共有モード、リンク検査、移設・復旧手順。Windows 限定のテストも継続する |
| タイル互換性 | 道路、`standard-v1`、`standard-v2` の認定条件、固定画像、完成 DB 形式、カタログの schema 1 と SQL チェックサム、データセット ID・描画世代 ID・SDK キャッシュキー・XYZ URL |
| 利用中の地図 | 保存 PNG、登録済み背景・共有 URL、ジョブ履歴・中断した事前生成の再開。Windows 利用者に再取り込みや背景の再登録を求めない |
| Web フロント | PostgreSQL 版と共通の `src_frontend` と `src/templates`、既存の HTTP API を維持する。OS 別の操作は Tauri 側と専用の `tile-manager` 内で扱う |

作業を U0〜U6 に分割し、各変更で既存の Windows CI を通す。OS 固有の実装は小さな関数・モジュールに閉じ込め、Linux 専用依存は Cargo のターゲット別設定に置く。共通処理を変える場合は、変更前の Windows で期待結果を固定してから両 OS で照合する。ビルド来歴の `TILEGEN_BUILD_ID` はソース変更で変わり得るため、互換性の判定には使わない。

## 4. 実装順序と完了条件

| 段階 | 主な作業 | 次へ進める条件 |
| --- | --- | --- |
| U0 | Windows の基準と Ubuntu の対象版を記録 | 変更前の再現手順・試験用データ・期待結果が揃う |
| U1 | Ubuntu のクリーンビルドと認定前の CI | 新規生成した資材で debug・release の4試験群に成功し、未認定時の制限を確認できる |
| U2 | タイルの実行構成を対象別に認定 | Windows の認定を維持し、検証済み Ubuntu 構成だけで3系列を生成できる |
| U3 | 設定初期化・SQLite 排他・保存先変更 | 両 OS の初回設定・再起動、競合・失敗・復旧の試験が通る |
| U4 | ファイル選択・ワーカー・経路検索 | 管理画面から生成・再接続・中断後の復旧・経路配信まで確認できる |
| U5 | Ubuntu Desktop の実機と Windows 更新試験 | インストールした配布候補で第6節の受入条件を満たす |
| U6 | 配布の自動化・文書整備 | Windows 配布を維持し、検証済みの Ubuntu パッケージだけを公開候補にできる |

U1 後は U2 と U3 を並行して進められる。U3・U4 で依存やビルド条件が変わった場合、U2 の照合を最終構成でも繰り返す。実施結果は段階ごとに `docs/plans/UBUNTU_DESKTOP_SUPPORT_PROGRESS.md` に記録する。

### U0　変更前の基準

- Windows x64 MSVC で対象コミット、ツールチェーン、ビルド設定、3系列の `build-info`、テスト結果を保存する。現行配布版で隔離したサンプル環境を作り、背景・共有・PNG・中断ジョブを含む更新試験用のコピーを残す。
- 両 OS で同じ検証用 PBF、陸域、DEM、名称データ、座標とズームを使う。入力のハッシュ、実効オプション、期待する ID・画素・地物件数を記録する。利用中の設定、鍵、本体 DB、生成物を試験や CI に持ち込まない。
- Ubuntu の対象版、ビルド環境、デスクトップの表示環境、ローカルファイルシステムを記録する。WSL は補助検証に使い、配布試験はクリーンな Ubuntu Desktop で行う。

### U1　ビルドと CI

主な対象は [CI](../../.github/workflows/ci.yml)、[資材生成スクリプト](../../scripts/build-frontend-assets.ps1)、[justfile](../../justfile)、[Cargo.toml](../../Cargo.toml)、[build.rs](../../build.rs)。

1. 既存のフロント4構成と Windows の Rust ジョブを維持し、Ubuntu 用の Rust ジョブを追加する。対象版に合わせて環境を固定し、Rust 1.99.1、Node 24、SQLx CLI 0.9.1、Tauri 2、[Linux 用のビルド依存](https://v2.tauri.app/start/prerequisites/#linux)を揃える。実際に使った版を記録し、OS・ターゲット別にキャッシュを分ける。
2. Windows と同じ `npm ci`、型検査、テンプレート資材の検査、隔離した SQLite へのマイグレーションを行う。PowerShell 7 の既存スクリプトを優先し、`npm.cmd` と実行ファイル拡張子の差を扱う。各回専用の `target/` 配下で資材を生成し、`GEOCODE_FRONTEND_DIST` と Tauri の `build.frontendDist` を同じ絶対パスにする。既存の `dist` は使い回さない。
3. `cargo check --locked --all-targets` と第5節の4試験群を実行する。生成認定が前提の統合試験は U2 で追加する。既存の失敗を隠すための早期 return、検査の削除、基準画像の更新は行わない。
4. 既存の [Dockerfile](../../Dockerfile) は開発用の別経路として扱う。ツールの版・資材生成・Windows 向け bundle 設定との差を整理し、ホストの `node_modules`、設定や DB が混入しないよう確認する。

### U2　3系列の生成認定

[描画世代識別の計画](LOCAL_TILE_RENDER_IDENTITY_PLAN.md)を引き継ぎ、取り込み・描画の互換性と実行環境の認定を分離する。

1. [認定記録](../../res/tile-render-execution.json)と[照合処理](../../build_support/render_execution.rs)を拡張する。道路・標準地形・名称付きの系列ごとに、対象、依存指紋、rustc、CPU 機能、最適化レベル、Rust フラグ、アプリ feature、コンパイララッパーの条件を**検証済みの組み合わせ単位**で照合する。Windows の既存値をそのまま1構成として移し、Linux 用の値との混在を拒否する。名称付きは引き続き同梱フォントのハッシュを確認する。
2. `build.rs` が受け取る `TARGET` と [互換性検査ツール](../../scripts/render-compatibility/src/main.rs)の `cargo metadata --filter-platform` を一致させる。ツールに対象指定を追加し、従来の Windows での呼び出しも維持する。[確認記録](../../tests/fixtures/render-compatibility-review.json)は共通のソース・基準画像・フォントと対象別の依存情報を持つ。`--record` で片方の更新時に他方を消さず、共通部分が変わる場合は両方で再照合する。
3. まず認定前に4試験群と SDK・識別の回帰を比較する。過去に投影値のわずかな差で形状簡略化の固定点が変わった[実データ由来の試験](../../tests/tilegen_core_import_store.rs)を含める。同じ入力・設定で ID、描画契約、復号後の画素が一致した構成を認定候補に加え、理由と検証結果を残して再ビルドする。PNG の圧縮バイト列や SQLite ファイル全体の一致は要求しない。
4. 未知の対象、依存情報の取得失敗、CPU 機能の混在、追加フラグ、フォント差し替えを試験する。影響を受ける系列の新規生成だけを停止し、カタログ照会と有効な保存 PNG の配信は継続する。未生成の現行互換世代は HTTP 503、旧非互換世代は 410 を維持する。
5. 認定候補を組み込んだ両 OS の release バイナリで、第5節の3件の CLI 試験を通す。全体試験も開始し、U3・U4 で解消する課題を記録する。描画や取り込みの差が残る場合は Ubuntu の該当系列を未認定に戻し、原因を解消する。環境変数での強制許可、期待画像の作り直し、Windows の世代変更で差を吸収しない。

### U3　設定初期化、DB 排他、保存先変更

- **設定の受け渡し**　[起動処理](../../src/main.rs)の `apply_env_vars` と [CONFIG](../../src/config.rs)、`src/local_tiles/config.rs` の利用箇所を整理する。初回設定完了・通常再起動・`-s` の各経路で、JSON と起動時の環境変数から実効設定を構築し、初回参照前に渡す。[Rust の安全条件](https://doc.rust-lang.org/std/env/fn.set_var.html#safety)を満たすよう、Tokio・Tauri の起動後にプロセス全体の環境変数を書き換える処理を解消する。配備鍵の環境変数優先、アップロード上限の JSON 優先、カメラの未設定値、許可オリジンの追加を両 OS で照合する。
- **ファイルの照合**　[カタログ接続](../../src/local_tiles/catalog_database.rs)の `same_open_file` と [完成 DB](../../src/tilegen/dataset.rs)の `fingerprint` を点検する。Unix では同じ DB を SQLite の外で開いて閉じると[既存のロックに影響し得る](https://www.sqlite.org/howtocorrupt.html)。接続前後のデバイス番号・inode・リンク数をパスの属性から確認し、別のファイル記述子を閉じる時点も見直す。置換検知を維持し、競合時は処理を中止する。
- **保存先の保護**　[保存先変更](../../src/local_tiles/catalog_database/storage.rs)の `hold_file` は非 Windows で `freeze` を無視する。既存の設定・カタログ所有者ロックと SQLite トランザクションを活用し、Ubuntu では本体・CLI・ワーカーの利用中に保存先を切り替えられないよう、対象 DB に対応する協調ロックを設計する。取得順、保持期間、適用直前の再照合を決める。外部プロセスによる置換を検知した場合も古い選択を適用しない。
- **異常系**　別プロセスによる同時使用、シンボリックリンク・ハードリンク、保存先の重複、権限不足、ディスク不足、書き込み途中の終了を再現する。更新拒否時の既存 DB・設定の保持と、中断記録からの復旧を確認する。設定・バックアップ・鍵の権限と、作業ファイルの公開時に既存ファイルを上書きしないことも確認する。
- **パス**　日本語・空白・大文字小文字・`%`・`#` を含むパス、陸域の `.prj`、相対パスと SQLite URL の往復を試す。Windows 由来のドライブ名や `ID\data.sqlite` を Linux で無条件に書き換えない。解決できなければ選び直しを案内し、空 DB の自動作成や元データの変更を防ぐ。

### U4　タイル管理画面と独立ワーカー

1. [管理画面ホスト](../../src/tile_manager/desktop.rs)の `tile_manager_pick_path` に Linux 用のファイル・フォルダー選択を追加する。既存の呼出元検証、入力種別、取消時に値を変えない動作、絶対パスの手入力を維持する。Windows の既存ダイアログは残す。
2. [プロセス起動](../../src/tile_manager/process.rs)と [ワーカー](../../src/tile_manager/worker.rs)で、パッケージから自身を再起動できること、管理画面を閉じても処理が続くこと、再接続で進捗・履歴が復元されることを試す。取消、強制終了、孤立した受付の検知、事前生成の再開、二重実行の拒否、ログと標準出力の分離を確認する。
3. [既存の管理画面試験](../../tests/tile_manager.rs)の Windows 限定箇所から共通のシナリオを抽出し、Unix の子プロセス回収とタイムアウトを追加する。試験が起動したプロセスだけを回収する。Windows のプロセスハンドルを使う試験は維持する。
4. 道路網作成はタイル描画と別経路で試す。同じ PBF から車・徒歩の経路を検索し、作り直し中の取消で旧道路網が残ること、設定保存・再起動後に通常地図から許可した経路配信先を利用できることを確認する。

## 5. 自動検証と配布候補の照合

[開発ガイド](../../CONTRIBUTING.md)に従い、隔離した資材と試験用 DB を準備する。認定前には以下の4試験群を両 OS で実行する。

```sh
cargo test --locked -j 2 --test render_golden --test standard_tile_render --test carto_tile_render --test tilegen_core_import_store -- --test-threads=1
cargo test --locked --release -j 2 --test render_golden --test standard_tile_render --test carto_tile_render --test tilegen_core_import_store -- --test-threads=1
```

認定候補の追加後は [互換性検査スクリプト](../../scripts/check-render-compatibility.mjs)で各ターゲットを照合し、`cargo fmt --check`、`cargo check --locked --all-targets -j 2`、`cargo test --locked -j 2 --no-fail-fast -- --test-threads=1` を実施する。生成・再開、SDK、カタログ、混在 DEM、共有参照、HTTP、初期設定・DB 移行を含む。U5 に進む前に両 OS の全体試験を通す。自動実行対象外の試験は成功数に含めず、理由と個別実行結果を残す。

U2 ではビルド直後の release バイナリを使う。U5 では Windows の単体 exe と Ubuntu の `.deb` からインストールした実行ファイルをそれぞれ指定し、同じ検査を繰り返す。`local-tiles build-info --json` の終了コードが 0 で、`execution.target` が配布対象と一致し、`execution.verified`、`execution.standard.verified`、`execution.osm.verified`、`standard_generation_verified`、`osm_generation_verified` がすべて `true` であることを確認する。

| 試験群 | 実行する試験名 |
| --- | --- |
| `local_tile_cli` | `use_only_temporary_configuration_for_binary_import_and_return_json_and_exit_codes` |
| `local_tile_standard_exe` | `generate_terrain_register_backgrounds_and_resume_with_the_selected_distribution_binary` |
| `local_tile_standard_exe` | `import_the_new_format_and_render_with_another_configuration_after_removing_sources` |

`GEOCODE_TEST_CLI_EXE` に配布バイナリの絶対パスを設定する。道路は `--exact`、標準・名称付きの2件は各々 `--ignored --exact` で指定し、各回1件が実際に成功したことを確認する。管理ワーカーの実行ファイル指定には `GEOCODE_TILE_MANAGER_TEST_EXE` を使う。基準画像を更新する試験は通常の CI に含めない。

## 6. U5　デスクトップと更新の受入試験

[既存の Tauri 設定](../../tauri.conf.json)の Windows 向け bundle は維持し、Linux 専用の設定に `deb` と既存の PNG アイコンを指定する。[Tauri の Debian パッケージ](https://v2.tauri.app/distribute/debian/)を作成し、開発ツールやソースツリーのない Ubuntu Desktop へ導入する。Windows は変更前の配布版と U0 の試験データから更新する。

| 試験 | 合格条件 |
| --- | --- |
| インストールと更新 | Ubuntu のアプリ一覧と端末の両方から起動できる。必要な共有ライブラリが解決され、一般ユーザーで初期設定・終了・再起動できる。前の配布候補から更新してもデータが残る。Windows は NSIS・MSI・単体 exe の各経路で確認する |
| 本体とサーバー | 初回設定画面・通常起動・管理 GUI からの初期設定を別環境で確認する。ログインと更新、マーカー、画像・添付、バックアップ、共有を試す。`-s` で同じデータを表示し、Ctrl+C 後に再起動できる |
| WebView | Ubuntu の WebKitGTK と Windows の WebView2 で独自プロトコル、IPC、localhost の Cookie、ラスタ・ベクタ地図、印刷・PDF、外部リンク、ファイル操作を確認する。WebGL2・3D、パスキー、カメラ、マイク、位置情報は権限拒否・利用不可時の案内も確認する |
| ローカル地図 | 小地域の PBF・DEM・陸域で道路、標準、名称付きの取り込み・完成 DB 登録・描画世代準備・背景登録・事前生成を試す。元資料を参照できない状態で、未生成 XYZ の初回生成と再取得、アプリ再起動後のオフライン表示、経路検索に成功する |
| 互換性と復旧 | Windows の既存 URL・背景・共有・保存 PNG を維持し、中断した事前生成を再開できる。Ubuntu で保存先の変更・競合・中断復旧が成功し、旧版用 `catalog rebind` は変更を行わず対応範囲を案内する |
| 実データ | 代表的な広域資料で所要時間、ピーク常駐メモリ、作業領域・完成 DB・PNG の容量を記録する。全国資料の実測と小地域の結果を分け、未検証の規模を明示する |

表示方式、GPU、WebKitGTK の版を記録し、対象版の既定セッションを優先する。環境依存の機能差は原因、影響、通常ブラウザでの利用可否を記録する。Windows に新たな制約が生じた場合は該当変更を修正して再試験する。

## 7. U6　配布・文書・差し戻し

- [リリース処理](../../.github/workflows/release.yml)のタグ検証、Windows ジョブ、`windows` 成果物、NSIS・MSI・単体 exe、ドラフト作成を維持する。Ubuntu は独立したジョブと成果物名で試行し、既存の Windows 配布に Ubuntu ジョブの成功を必須としない。
- 正式配布時は同一タグ・コミットの合格済み成果物だけを1か所でドラフトへ集約する。配布対象を明示して SHA-256 を生成し、チェックサムファイル自身を除外する。ビルド時と導入後の実行ファイル、対象版、検証結果を対応付ける。
- Ubuntu 固有の障害時は該当パッケージを公開対象から外し、Windows 単独でのドラフト作成を確認する。共通処理に Windows の回帰があれば、その変更の取り込み・出荷を止める。該当変更を戻し、Windows の認定・更新試験を再実行する。データの削除や再生成を復旧の前提にしない。
- 受入完了後に [README](../../README.md)、[仕様書](../../SPECIFICATION.md)、[開発ガイド](../../CONTRIBUTING.md)、[CI/CD 計画](../../.github/CICD_PLAN.md)、[ローカル地図](../LOCAL_TILES.md)、[全国導入手順](../JAPAN_LOCAL_TILES_SETUP.md)を更新する。対象 OS・アーキテクチャ、導入・更新、起動例、保存先、確認済みの機能差を記載する。全国導入は PowerShell 7 での動作を検証するか、同じ処理を行う CLI 手順を用意する。

**完了判定**　対象 Ubuntu Desktop で U1〜U5 に合格し、Windows の既存資産を保持した更新と従来の配布経路を確認し、両 OS の試験記録・制限・配布物を照合できた時点で、正式サポートの表記を更新する。
