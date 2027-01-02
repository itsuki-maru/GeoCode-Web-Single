# Tauri によるフロントエンド資材の重複埋め込み解消計画

対象は `support/linux` の `4195dd1`（v1.21.0）。**E0～E4 を実施。実装済み。** [検証記録と残件](TAURI_ASSET_DEDUPLICATION_PROGRESS.md)に各段階の結果を記載した。 Windows x64 MSVC、Ubuntu Desktop 24.04 amd64、両 OS のサーバーモード（`-s`）を対象とする。

## 1. 目的と調査結果

配布用実行ファイルに必要な画面・動画変換・対応ソースを残し、本体とローカル地図管理の Tauri がそれぞれ埋め込む同一資材を取り除く。通常の `cargo tauri build` でも、CI と同様に大容量の資材が重複しない状態にする。

| Windows x64 の比較対象 | 本体 exe（バイト） | 日本語 MSI（バイト） |
| --- | ---: | ---: |
| [公開版 v1.21.0](https://github.com/itsuki-maru/GeoCode-Web-Single/releases/tag/v1.21.0) | 253,991,936 | 178,196,480 |
| 調査時の `support/linux`、ルートの `dist` を使ったビルド | 531,461,632 | 455,712,768 |
| 差 | 277,469,696 | 277,516,288 |

- 調査した MSI の File テーブルには本体 exe が1件。exe 内で Tauri の圧縮済み資材180件（計 138,750,848 バイト）を各2回照合した。計 **277,501,696 バイト**で、MSI の増加分との差は 14,592 バイト。公開版との比較は原因調査の参考値とし、改修効果は E0 の同一条件のビルドで判定する。
- [MOV 対応資材](../../src_frontend/template-scripts/build-mov-assets.ts)のうち、FFmpeg 対応ソース ZIP は原本 127,214,605 バイト、Tauri 圧縮版は 124,046,783 バイト × 2。Wasm は原本 34,716,119 バイト、圧縮版は 10,163,496 バイト × 2。フロントエンド対応ソース ZIP も原本1件と圧縮版2件がある。
- 本体と地図管理の `generate_context!` は v1.21.0 タグにも存在する。現在の[既定設定](../../tauri.conf.json#L6-L8)の相対パス `dist` はディレクトリとして処理される。一方、[リリース手順](../../.github/workflows/release.yml#L142-L161)の Windows ドライブ付き絶対パスは固定版の Tauri で URL と解釈され、Tauri の資材列挙が省かれることを設定解析で確認した。Linux の絶対パスはディレクトリになる。OS やパス表記によるこの差に依存しない。

## 2. 変更する範囲

### Tauri の標準資材を空にする

[本体](../../src/main.rs#L530-L534)と[地図管理](../../src/tile_manager/desktop.rs#L526-L539)の両方で、コンテキスト生成時に空の標準資材を明示する。各ファイルの非公開関数に生成処理を切り出し、起動処理と試験が同じ関数を呼ぶ。各ウィンドウのビルダー、状態、コマンド、終了処理は独立のまま維持する。

採用した方式は次のとおり。E1 で変更前の失敗を確認してから E2 で両コンテキストを切り替えた。

```rust
fn desktop_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!(assets = tauri::utils::assets::EmbeddedAssets::new(
        Default::default(),
        &[],
        Default::default(),
    ))
}
```

- [Cargo.lock](../../Cargo.lock) の `tauri` 2.9.5、`tauri-macros` / `tauri-codegen` 2.5.5、`tauri-utils` 2.8.3 を確認した。`tauri-macros/src/context.rs` が `assets` 式を受け取り、`tauri-codegen/src/context.rs` の `context_codegen` は指定時に `frontendDist` の列挙・圧縮を省く。Tauri 更新時も両経路の試験を実行する。
- 実行時の `set_assets` ではコンパイル時の格納を防げない。`frontendDist` を空配列やダミー URL にする方法は、CI の上書きや WebView の基準 URL に影響し得るため採用しない。検証で想定と異なる結果が出た場合は、生成された資材とコンテキストを調べ直す。
- [build.rs](../../build.rs#L219-L258) の `Asset`・`Templates`、`tauri_build::build()`、`GEOCODE_FRONTEND_DIST` と `TAURI_CONFIG`、[資材ビルドスクリプト](../../scripts/build-frontend-assets.ps1#L184-L199)、[Ubuntu の準備処理](../../.github/actions/prepare-ubuntu/action.yml#L51-L58)は維持する。`dist` の生成と存在確認も継続する。依存追加、Rust・Tauri の更新、インストーラーの圧縮方式変更は行わない。

### 維持する配信経路

| 対象 | 維持する処理と条件 |
| --- | --- |
| 初回設定 | [`app-setup://index`](../../src/main.rs#L391-L419) と `include_str!`。設定保存後のウィンドウ遷移、アイコン、IPC、権限を維持 |
| 本体・サーバー | デスクトップは `http://localhost:3000/index`、`-s` は指定した待受で Axum を使用。[PC・モバイル・テンプレート](../../src/lib.rs#L68-L138)、[管理画面](../../src/handler/admin.rs#L128-L143)、[静的ファイル](../../src/handler/assets.rs#L25-L80)を既存の RustEmbed から配信 |
| ローカル地図管理 | [`tile-manager://localhost/index.html`](../../src/tile_manager/desktop.rs#L411-L537)、専用 HTML・JS・CSS、許可済みの Leaflet 資材、プレビュー、ナビゲーション制限と CSP を維持。通常の HTTP サーバーを起動しない |
| MOV・ライセンス | [対応ソース生成](../../src_frontend/template-scripts/build-sources.ts)、Worker・Wasm、2種類のソース ZIP、ライセンス文書、既存の `/licanses` と[リリース別添](../../.github/workflows/release.yml#L200-L215)を維持。追加ダウンロードや端末側の FFmpeg 導入を要求しない |

既存の認証、Cookie、HSTS、待受、DB、利用者設定、地図データ・キャッシュ、描画認定、CLI の仕様を変更しない。Tauri の標準ファイル配信を必要とする `WebviewUrl::App` や `asset_resolver` の利用が新たに見つかった場合は、その画面を調査し、空にしてよい範囲を再評価する。

## 3. 実装順と完了条件

### E0　比較基準を保存する

- [x] 変更前のソースと、同じ入力から作ったフロントエンド資材を保存する。両 OS で Rust 1.99.1、Tauri CLI、対象トリプル、ビルド引数、`dist` 内の相対パス・サイズ・SHA-256 を記録する。比較元と変更後、全体試験と配布物試験で出力先を分け、利用中の `dist`、設定、DB、既存成果物を上書きしない。
- [x] 次の4条件で配布用の本体、インストーラーのバイト数と SHA-256、`local-tiles build-info --json` を採取する。Ubuntu は `dpkg-deb -x` の展開結果も測る。Windows では MSI の File テーブルと本体の実サイズを照合する。

| OS | 既定ビルド | CI 相当のビルド |
| --- | --- | --- |
| Windows | 上書きなしの `dist`、`cargo tauri build -- --locked`（NSIS・MSI） | [Windows 配布手順](../../.github/workflows/release.yml#L138-L161)と同じ絶対パスを使い `--config` を指定 |
| Ubuntu | 上書きなしの `dist`、`cargo tauri build --bundles deb -- --locked` | [Ubuntu 配布手順](../../.github/workflows/release.yml#L236-L255)と同じ絶対パスを使い `--config` を指定 |

- [x] 本体内の FFmpeg 対応ソース ZIP、Wasm、フロントエンド対応ソース ZIP の原本数を測る。変更前の `tauri-codegen-assets` から同じ3種の Brotli 圧縮物を展開して原本と照合し、圧縮物を比較用に保存する。既定ビルドで重複を検出でき、既に重複のないビルドも識別できることを確認する。

### E1　再発を検知する試験を先に用意する

- [x] 両方の生成処理を既存の引数なしマクロのまま非公開関数へ切り出す。各関数を使う単体試験で `context.assets().iter().next().is_none()` を要求する。試験専用の別コンテキストは作らない。ウィンドウやサーバーを起動せず、既定の相対パスで変更前の失敗を両方確認する。
- [x] 実行ファイル検査は、原本と E0 の圧縮物から候補位置を絞り、ファイル全体のバイト一致を確認する。変更後の release では各原本1件、各圧縮物0件を期待する。Windows の CI 相当など変更前から圧縮物がない場合は、同じ OS・同じ資材の既定ビルドから採取した比較用データを使う。比較用入力の欠落や対象0件は成功扱いにしない。古い出力ディレクトリの残骸、アイコン、ファイル名の文字列だけで重複を判定しない。

### E2　両コンテキストで重複を止める

- [x] 本体と地図管理を同じ変更で切り替える。両 OS の既定・CI 相当で E1 の単体試験が通り、両方で標準資材が0件になることを確認する。既存の `cargo test` の対象に含め、片方だけ引数なしに戻した場合にも検出できることをディレクトリ指定の条件で確認する。
- [x] `cargo fmt --check` と `cargo check --locked --all-targets` を両 OS で実行する。
- [ ] `cargo run` と `cargo run -- local-tiles gui` の開発時起動、通常の資材指定と隔離した資材指定を確認する。実機の既存データを使わない。 Ubuntu は両条件で確認済み。Windows では一時ランチャーを使用し、通常プロファイルの直接起動は保留。

### E3　機能と互換性の回帰を検証する

- [x] 両 OS で以下を実行する。release の HTTP 試験では埋め込まれた実データを使う。debug のファイル参照での成功だけでは配布物の合格としない。

```sh
cargo test --locked --no-fail-fast -- --test-threads=1
cargo test --locked --release --test lib_handlers --test desktop_auth_cookies --test media_assets -- --test-threads=1
cargo test --locked --release --test render_golden --test standard_tile_render --test carto_tile_render --test tilegen_core_import_store -- --test-threads=1
node --test tests/frontend-compat.test.mjs tests/build-frontend-assets.test.mjs tests/frontend-vendor-assets.test.mjs
node --test tests/tile-manager-paths.test.mjs tests/tile-manager-ui.test.mjs
```

- [x] [公開配信試験](../../tests/lib_handlers.rs#L135-L180)、[認証試験](../../tests/desktop_auth_cookies.rs)、地図管理の `restrict_manager_commands_to_bundled_page` と `preview_resolves_only_active_cached_tiles_in_the_last_snapshot` が実行されたことを確認する。Chrome・ffmpeg・ffprobe を用意した隔離コピーで `npm --prefix src_frontend/template-scripts run test:mov` を実行し、実際の配布版でも対応する MOV の変換・送信・再生を確認する。
- [x] `node scripts/check-render-compatibility.mjs --offline --target <対象>` を `x86_64-pc-windows-msvc` と `x86_64-unknown-linux-gnu` で実行する。今回の2ファイルは[描画互換性の照合範囲](../../scripts/render-compatibility/src/main.rs#L86-L140)の外。差が出た場合は理由を調べる。確認記録、認定 JSON、互換性版、基準画像の更新は予定しない。

### E4　配布物で容量と実動作を確認する

- [x] E0 と同じ4条件で再ビルドし、最終 exe・ELF に対して E1 の検査を行う。MSI・NSIS・deb の変更前後の差を記録する。通常の Windows MSI は約 456 MB から約 178 MB への縮小を見込む。既に小さい Windows CI 相当は同水準を維持し、Ubuntu は同一条件の実測で比較する。固定サイズだけで判定せず、複製が残る場合や容量差を説明できない場合は調査を続ける。
- [x] [Windows 配布時の CLI 検査](../../.github/workflows/release.yml#L163-L192)、Ubuntu の[導入前後のバイナリ検査](../../scripts/verify-ubuntu-binary.sh)と[仮想画面試験](../../tests/ubuntu-desktop-smoke.py)を行う。
- [ ] インストーラーの導入・更新は専用 VM 等で行い、Ubuntu は `/usr/bin/geocode_web_single` とアプリ一覧からの起動先が一致することも確認する。 Ubuntu はコンテナで確認済み。Windows の導入と更新は専用 VM での確認が残る。
- [ ] ビルド元の `dist` やソースツリーに依存しない隔離環境で次を確認する。仮想画面での結果と実機での結果は分けて記載する。 完全オフラインの Windows のログイン画面について、変更前後で同じ CSS 読み込み失敗を確認した。

| 確認対象 | 合格条件 |
| --- | --- |
| デスクトップ | Windows WebView2 と Ubuntu WebKitGTK で初回設定、通常起動、ログイン・更新・ログアウト、地図表示、再起動、正常終了が従来どおり。外部通信なしでも画面が表示される |
| 地図管理 | ファイル選択・取消、Leaflet とプレビュー、取り込み、事前生成、ワーカー再接続を確認。管理画面単独では TCP 3000 を使用しない |
| サーバー | `-s 127.0.0.1:3000` で GUI なし、`/health-check`、PC・モバイル・管理画面、認証 Cookie と HSTS、保存済みタイルと新規生成、Ctrl+C 終了を変更前と比較 |
| 静的ファイル | 未ログインで `/licanses` から対応ソース ZIP 2件とライセンス資料に到達できる。配信した内容とビルド入力・リリース別添の SHA-256 が一致。Wasm・Worker の MIME、CSP、キャッシュ制御、ZIP のダウンロード指定が従来どおり |
| 地図の互換性 | `build-info` の `execution.verified`・`execution.standard.verified`・`execution.osm.verified`・`standard_generation_verified`・`osm_generation_verified` がすべて真、3系列の理由が `null`。[モナコの比較基準](UBUNTU_DESKTOP_SUPPORT_PROGRESS.md#L353-L356)と同じ入力で58枚生成・58枚再利用、追加1枚の MISS → HIT、再起動後の HIT、地図 ID・描画世代 ID・59枚の PNG が一致。`app_build_id` の変化は許容 |

## 4. 記録と切り戻し

[実装・検証記録](TAURI_ASSET_DEDUPLICATION_PROGRESS.md)に、E0～E4 ごとに対象コミット、設定、実行コマンド、成否・除外・未実施理由、容量と格納数、再試験結果を記録する。実機未確認の項目は保留として明示する。

画面欠落、配信不備、認証・地図の回帰、配布物の重複が残った場合は配布を見合わせる。必要に応じて両方のコンテキスト変更と対応する試験を一緒に戻し、E0 の設定と資材で再ビルドする。利用者の設定・DB・タイルの変更や復元は必要としない。
