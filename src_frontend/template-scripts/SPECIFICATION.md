# Tera用スクリプト仕様

## 1. 対象

Tera HTMLから読み込むTypeScript/ES Modulesを管理する。Leaflet地図、公開入力フォーム、画像プレビュー、3D空間ビューアをDOM上で動作させる。

関連: [全体構成・配布](../SPECIFICATION.md)、[TeraのデータとURL](../../src/templates/SPECIFICATION.md)、[PC UI](../frontend/SPECIFICATION.md)、[モバイル UI](../frontend-mobile/SPECIFICATION.md)、[機能詳細](../../SPECIFICATION.md)。

## 2. ディレクトリと責務

```text
template-scripts/
├── src/
│   ├── entries/             ページ入口・編集ソースの順序定義
│   ├── map/
│   │   ├── types.ts         通常・別画面・一時共有の初期データ型
│   │   ├── bootstrap.ts     初期データの読み取り・検証
│   │   ├── read-only-page.ts 閲覧専用ページの組み立て
│   │   ├── common/          地図表示・検索・図形・設定保存など
│   │   ├── editor/          編集画面の処理
│   │   └── print/           印刷プレビュー・CSS
│   ├── live-map/            公開レイヤ、タイル、操作UI
│   ├── marker-form/         フォーム型・初期化・画像縮小
│   ├── media/               PC・モバイルで共用する登録画面・ファイル一覧・3Dリンク生成
│   ├── spz-viewer/          SPZの検査・参照・取得・描画
│   ├── glb-viewer/          GLBの検査・取得・描画・操作
│   ├── viewer/              3D専用画面のライフサイクル、保存名検査、HTTP取得、プレビュー
│   └── dom.ts               DOM補助
├── tests/                   Vitestテスト
├── prototypes/glb-viewer/   ローカルGLBの検証用ビューア（本体の配布対象外）
├── vite.config.ts           entry生成・出力規則
└── dist/                    生成JS・CSS・manifest
```

Scaniverse のメッシュ（GLB）の確認手順は[GLB検証用ビューア](prototypes/glb-viewer/README.md)を参照。検証用ビューアは端末内のファイルを開く。GeoCode-Webの専用画面は[登録API](../../docs/FILE_MANAGEMENT.md#3d空間の登録閲覧)で保存したGLBを取得する。

### 共通地図処理の探し方

| ファイル群（map/common）                          | 責務                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `map-runtime`、`base`、`page-controls`            | 初期地図、基本操作、コントロール                                                     |
| `layer-groups`、`marker-layers`、`overlay-events` | レイヤ構築、表示同期                                                                 |
| `marker`、`map-object-focus`                      | マーカー表示、位置情報、対象への移動                                                 |
| `marker-clustering`                               | 通常・別画面・登録地図のクラスタ切替、ズーム制約、固定OFF設定                        |
| `search`                                          | 検索、対象絞り込み、表示再構築                                                       |
| `shape-*`                                         | 図形スタイル、矢印、復元、メモ、計測、表示範囲                                       |
| `shape-renderer`                                  | 原本と描画キャッシュの分離、範囲・縮尺による遅延生成、分割更新・取消、キャッシュ上限 |
| `content*`、`markdown-*`                          | Markdown・埋め込み、サニタイズ、ファイル操作                                         |
| `storage`、`map-view-persistence`                 | 背景・表示設定、中心とズームの保存                                                   |
| `tile-*`、`nowcast-*`                             | 重ね合わせタイル、出典、雨雲時刻・更新                                               |
| `map-ui-visibility`、`visibility-controls`        | UI・表示切り替え                                                                     |
| `print-state`                                     | 印刷状態と用紙等の共有定義                                                           |
| `share-snapshot`                                  | 共有データ型・対象削減・検証、親originの許可判定                                      |

## 3. エントリーとビルド

| entry                  | 実装入口                          | 公開JS                                     |
| ---------------------- | --------------------------------- | ------------------------------------------ |
| `map`                  | 仮想entry、PC編集ソース           | `/assets/template-map.js`                  |
| `map-mobile`           | 仮想entry、モバイル編集ソース     | `/assets/template-map-mobile.js`           |
| `map-anather`          | `entries/map-anather.ts`          | `/assets/template-map-anather.js`          |
| `temporary-map`        | `entries/temporary-map.ts`        | `/assets/template-temporary-map.js`        |
| `temporary-map-mobile` | `entries/temporary-map-mobile.ts` | `/assets/template-temporary-map-mobile.js` |
| `read-only-map-print`  | `entries/read-only-map-print.ts`  | `/assets/template-read-only-map-print.js`  |
| `live-map`             | `entries/live-map.ts`             | `/assets/template-live-map.js`             |
| `marker-form`          | `entries/marker-form.ts`          | `/assets/template-marker-form.js`          |
| `image-preview`        | `entries/image-preview.ts`        | `/assets/template-image-preview.js`        |
| `spz-viewer`           | `entries/spz-viewer.ts`           | `/assets/template-spz-viewer.js`           |
| `glb-viewer`           | `entries/glb-viewer.ts`           | `/assets/template-glb-viewer.js`           |

Vite出力はES2022、`dist/`、manifestは `template-manifest.json`。entry名は固定、共有chunkは `template-[name]-[hash].js`、資材は `template-[name]-[hash][extname]`。Teraから直接参照する3D空間用CSSは `template-spz-viewer.css` と `template-glb-viewer.css` に固定する。entry以外の生成物も必要なため、配布時はdist全体をコピーする。

### 3.1 編集画面の仮想entry

[vite.config.ts](vite.config.ts) の `editorEntryPlugin` が [editor-entry-sources.ts](src/entries/editor-entry-sources.ts) に定義されたソースを読み、共通preludeとprofileを付加して結合する。各ソースは独立した実行単位ではなく、結合後の共有スコープに依存する。

順序は、mode → PC/mobile base → PCのみshape-filter → shape-state → measurement → metadata → delete → geometry → drawing → controls → final。finalの前にfocus用bridgeを挿入する。順序の変更は参照・初期化タイミングに影響する。

profileは `isMobile` と操作文言を持ち、入力判定や保存後の更新差を切り替える。編集ファイルには `@ts-nocheck` があり、型チェックだけでは結合後の実行を保証できない。閲覧専用・live-mapにも型チェックを抑止する境界がある。

### 3.2 ブラウザ資材

Leafletの `L`、marked、filterXSS等はTera HTMLが先に読み込む。npm管理vendorを配布資材へコピーする処理はPC側 `scripts/copy-vendor-assets.mjs` が担当する。Panzoomはこのプロジェクトの依存。依存の具体的なバージョンは [package.json](package.json) とlockfileを参照。

ベクタ背景を選ぶ場合だけMapLibre本体・CSS・Workerを読み込む。bridgeも既存の `window.L` を使用し、Workerは既存の `/assets/{uri}` に合わせた単一階層のJSとして配信する。`template-third-party-licenses.txt` はViteのモジュール一覧に加え、MapLibre本体・Workerの同梱source mapに現れる依存と実行時依存も収録する。依存や提供元のライセンス本文を取得できない場合はビルドを失敗させ、無言で省略しない。

MOV選択時に、PC・モバイルの共通処理が `/assets/mov-ffmpeg-0.13.0.js` を読み込む。[build-mov-assets.ts](build-mov-assets.ts) が変換処理と専用Workerを別々のESモジュールにまとめ、シングルスレッド版の `@ffmpeg/core` のJSとWasmを合わせて4ファイルを出力する。バージョンを変更するときは、[読込元](src/media/mov.ts)、[変換処理](src/entries/mov-ffmpeg.ts)、サーバーが専用CSPを付けるWorker名とライセンスの参照先も合わせる。

#### 対応ソースの配布

通常のViteビルドで [build-sources.ts](build-sources.ts) が次のZIPを生成し、ライセンス画面（`/licanses`）から同じ配布元の `/assets/` にリンクする。利用者がダウンロードを選ぶまでZIPは読み込まない。

- `geocode-frontend-sources.zip` はこの版のPC・モバイル・管理画面・共通スクリプト・HTMLテンプレート、依存ロック、[ビルド手順](licenses/Frontend-SOURCES.md)とMIT全文。収録対象はフロントエンドのビルド入力に限定し、サーバー実装、環境変数ファイル、ローカルのnpm設定は収録しない。配布にはクリーンな作業ツリーを使う。
- `mov-ffmpeg-sources-0.13.0.zip` は [上流のビルド定義](https://github.com/ffmpegwasm/ffmpeg.wasm/blob/v0.13.0/Dockerfile) に対応するソース、パッチ、ビルドスクリプト、[再ビルド手順](licenses/FFmpeg-SOURCES.md)、バイナリのSHA-256。両ZIPに `template-third-party-licenses.txt` を収録し、MIT・GPL本文や第三者の著作権表示を単独でも提供する。

初回は[取得先とSHA-256の一覧](licenses/ffmpeg-sources.json)に従い約127 MBを取得し、リポジトリ直下の `target/mov-sources/downloads/` に保存する。既存の対応ソースZIPを展開した `sources/` の絶対パスを環境変数 `GEOCODE_FFMPEG_SOURCE_DIR` に指定するとソース取得の通信は発生しない。欠損やハッシュ不一致時はビルドが失敗する。コア更新時はnpmのロック、JS・Wasmのハッシュ、ライブラリのリビジョン・ライセンスと再ビルド手順、ZIP名と各リンク、配布処理を一緒に見直す。過去の配布版に対応するZIPもその版と一緒に保管する。

## 4. 初期データ

| データ                                  | 利用画面                   | 主な項目                                                                                              |
| --------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------- |
| `window.__GEOCODE_MAP_BOOTSTRAP__`      | 編集・別画面・一時共有     | page、tileServers、layers、markers、shapes、initialView等                                             |
| `window.__GEOCODE_LIVE_MAP_BOOTSTRAP__` | 位置共有                   | publicId、tileServers、tileOverlays、isCheckOverlay、publishedLayers                                  |
| `window.__GEOCODE_MARKER_FORM__`        | マーカー・図形公開フォーム | schema、submissionPath、isPasswordProtected。詳細は [フォームbootstrap](src/marker-form/bootstrap.ts) |
| HTMLのDOM・属性                         | 画像プレビュー             | Teraで設定された画像URL等                                                                             |
| `body[data-spz-filename]`                 | 3D空間ビューア             | 認可済みのSPZ保存名                                                                                  |
| `body[data-glb-filename]`                 | 3D空間ビューア             | 認可済みのGLB保存名                                                                                  |
| `body[data-glb-size]`                     | 3D空間ビューア             | 認可済みのGLBの実サイズ（バイト）                                                                    |

[types.ts](src/map/types.ts) では、編集画面の `shapes` と別画面の `shapes` は配列、一時共有はIDをキーにしたオブジェクトである。各画面のpage値、selectedLayer、isMaster、markerId、isCluster、isChecked、isMapUiHiddenなども異なる。

[bootstrap.ts](src/map/bootstrap.ts) はpage・主要コンテナ・初期座標の型等を検証するが、ネストした全レコードの厳密検証ではない。編集HTMLはbootstrapから旧来の変数名へ値を展開し、結合スクリプトが参照する。すべてのentryが同じ検証関数を通ると解釈しない。

全画面地図のbootstrapは、サーバーが許可した共有送信先を `shareParentOrigins` に持つ。一時共有は任意の `shareSnapshot` に保存済み表示状態・背景地図・タイル定義を持ち、指定時は `isStoredShareMapSnapshot` でも検証する。共有対象の `layers`・`markers`・`shapes` は既存のbootstrap項目を使用する。転送型との違いは [共有スナップショット](#全画面地図の共有スナップショット) を参照する。

Tera変数の正本とJSON埋め込み処理は [テンプレート仕様](../../src/templates/SPECIFICATION.md) を参照。

## 5. ページ別動作

- **3D空間ビューア**は [SPZ](src/entries/spz-viewer.ts) と [GLB](src/entries/glb-viewer.ts) の専用画面でのみ Three.js を読み込む。[共通処理](src/viewer/)で形式と保存名を確認し、同一オリジンから1回だけ取得する。親に `{形式}-viewer-ready`、終了時に `{形式}-viewer-close` と保存名を通知する。閉じる操作やページ離脱で通信を中断し、描画資源を解放する。
  - 両形式で[共通スタイル](src/viewer/viewer.css)を使用する。画面全体を描画領域とし、右上に「閉じる」ボタンを重ねる。モーダルでは起動中・表示中・エラー時とも上端・右端から各16px空け、端末のセーフエリアがそれより広い場合はそちらを優先する。単独のタブで開いた場合は画面サイズに応じて余白を変える。ヘッダーやファイル情報は表示しない。アプリの[アイコン](../frontend/public/icon-192x192.png)はビルド時に埋め込み、ブラウザのタブに表示する。
  - SPZは先頭8 KiBまでを検査して、先頭を含むストリームをSparkへ渡す。[SPZの試験手順](../../docs/SPZ_VIEWER_IMPLEMENTATION_PLAN.md)を参照。
  - GLBは先頭12バイトの宣言長が保存済みファイルの実サイズと一致することを確認し、1つのバッファに受信する。埋め込み画像・参照先の検査後にGLTFLoaderへ渡す。ローカルのファイル選択とサンプルは試作に限定する。[GLBの試験手順](../../docs/GLB_VIEWER_IMPLEMENTATION_PLAN.md)を参照。
- **登録画面・一覧**は [共通のVueコンポーネント](src/media/) を各アプリでビルドし、各アプリの `@/` からストア、APIクライアント、共通UIを参照する。[登録前検査](src/media/upload-ui.ts)でSPZ・GLBの形式を確認し、選択時と送信直前に公開設定を取得する。GLBではBINの全体を読み込まずに三角形数・テクスチャ数を集計する。[一覧のプレビュー](src/media/ModelPreviewModal.vue)は保存名に対応する専用画面をiframeで開き、オリジン・ウィンドウ・保存名・形式を照合した起動と終了の通知を受け取る。
- **マーカーからの3D表示**は[共通のリンク判定](src/map/common/content-actions.ts)を使い、最新の本文がSPZまたはGLBの正規リンク1件だけの場合に利用者のクリック・タップで直接開く。複数リンク、説明文との併記、図形メモはポップアップで選ぶ。[起動処理](src/map/common/model-preview.ts)は埋め込み地図では親画面に通知し、一時共有地図では[地図内のダイアログ](src/viewer/standalone-preview.ts)を開く。公開ライブ地図は別タブで開く通常リンクを使う。

- **編集地図**: マーカー・図形の作成、移動・編集、削除、計測など。fetchによる更新、トークン更新と親画面通知を持つ。
- **別画面・一時共有**: `initializeReadOnlyMapPage` が地図を組み立て、表示・検索・計測を提供する。編集用の保存操作を共有しない。
- **印刷**: 通常地図は `map-anather` の `print=1` で `initializePrintPreview` に分岐する。PC全画面地図・一時共有地図は静的HTMLと `read-only-map-print` のentryを使う。
- **位置共有**: `/live-api/maps/{publicId}/positions` を取得して位置表示を更新する。公開レイヤ・タイルと位置情報を扱う専用entryで、通常地図bootstrapとは別構成。
- **公開フォーム**: フォーム定義から入力UIを構築し、画像縮小などを行い、指定されたsubmissionPathへFormDataをPOSTする。マーカー・図形で共有する。
- **画像プレビュー**: Teraが設定した対象を表示し、Panzoom等で操作する。
  - モバイル版の通常地図では `image-preview.html` の表示領域に合わせて画像全体を表示する。ファイル一覧と[画像の拡大・移動処理](src/media/mobile-image-zoom.ts)を共有し、画像自体を初期表示の1〜10倍に拡大・縮小する。回転時には画像の縦横比に合わせて表示枠と移動範囲を更新する。
  - 一時共有地図の通常共有・スナップショット共有では、マーカー本文と図形メモの画像を[ページ内のダイアログ](src/map/common/temporary-image-preview.ts)で開く。同一オリジンの `/static/images/{filename}` から元画像を取得し、縦横比を保って全体が収まる最大サイズで表示する。PC版では各辺に白枠と背景クリック用の余白を16pxずつ確保し、モバイル版では画面全体を使う。共通の拡大・移動処理で初期表示の1〜10倍に拡大・縮小し、画面回転時は倍率を保って表示枠と移動範囲を更新する。印刷用の地図にはこの操作を登録しない。

細かな図形種別、制限値、共有期限、印刷用紙、ナウキャストの仕様は [ルート仕様書](../../SPECIFICATION.md) を参照する。

## 6. Vueと編集地図の通信

実装: PC/mobileの `components/map/MapIframe.vue`、[map-editor-final.ts](src/map/editor/map-editor-final.ts)。

### 6.1 親画面から地図

| type                     | データ                                                         | 応答・用途                                          |
| ------------------------ | -------------------------------------------------------------- | --------------------------------------------------- |
| `focus`                  | objectType、id、lat、lng                                       | 対象へ移動・表示。応答なし                          |
| `mapViewRequest`         | requestId                                                      | `mapViewResult`。編集地図の現在の中心とズームを取得 |
| `mapObjectFilter`        | markerIds、shapeIds（配列またはnull）                          | 一覧に対応する絞り込み。応答なし                    |
| `markerFilter`           | ids                                                            | 地図側に残るマーカー用受信処理                      |
| `mapObjectUpdate`        | requestId、payload（既存の更新値またはobjectType＋完全object） | `mapObjectUpdateResult`。未生成対象も追加・更新     |
| `mapObjectDelete`        | requestId、id、objectType（省略時marker）                      | `mapObjectDeleteResult`。図形・マーカーを冪等に除去 |
| `tileOverlaysUpdate`     | requestId、tiles                                               | `tileOverlaysUpdateResult`                          |
| `mapRuntimeProbe`        | requestId                                                      | 同じnonceの`mapRuntimeReady`でruntimeIdを確認       |
| `mapObjectsInitialize`   | requestId、runtimeId、snapshot                                 | `mapObjectsInitializeResult`。初期原本の登録        |
| `mapObjectChangedResult` | mutationId、runtimeId、success                                 | 保存済み差分の受領確認                              |
| `mapObjectWriteResult`   | requestId、runtimeId、status、data                             | 親が所有する保存HTTPの結果                          |

結果メッセージはrequestIdとsuccessを返す。更新payloadは各Vueの [MapObjectUpdatePayload](../frontend/src/interface.ts) を参照し、マーカー／図形の識別と更新値を渡す。Vue側は通常の表示差分は2秒、初期化は30秒で未応答をfalseとし、画面破棄時も待機を解除する。保存要求は固定タイムアウトで自動再送せず、親で完了まで管理する。要求送信自体はDB更新ではなく、親で更新したデータを地図表示へ反映するために使用する。

### 6.2 地図から親画面

| type                      | データ・用途                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `mapRuntimeReady`         | requestId、runtimeId。probe応答で現runtimeを確認。再生成時は親の最新原本を要求           |
| `mapObjectChanged`        | operation、objectType、object／id、mutationId。保存済み差分                              |
| `mapObjectWriteRequested` | requestId、runtimeId、url、method、body。親へ保存通信を委譲                              |
| `callParentReload`        | layerId（省略・null可）、message。互換・復旧用の再取得要求。通常の保存では使用しない     |
| `callParentLoginRedirect` | message。ログイン画面への遷移要求                                                        |
| `callParentFunction`      | messageに画像URL等。PC用画像表示                                                         |
| `callParentImagePreview`  | messageに画像URL等。モバイル用画像表示                                                   |
| `openSpzViewer`           | filenameに正規のSPZ保存名。PC・モバイルの通常地図とPC全画面地図で使用                     |
| `openGlbViewer`           | filenameに正規のGLB保存名。PC・モバイルの通常地図とPC全画面地図で使用                     |
| `userLocationUpdate`      | position。現在位置共有への連携                                                           |
| `userLocationError`       | code。位置情報取得失敗                                                                   |
| `printOpen`               | PCの印刷開始                                                                             |
| `mapViewResult`           | requestId、view（latitude、longitude、zoom）。PC・モバイルの登録地図へ初期位置を引き継ぐ |

親側は許可originとiframeのcontentWindowを確認する。編集地図側は送信元がwindow.parentで、同一originまたは `http://localhost:5173` / `http://localhost:3000` の場合に受け付ける。この許可値はapp-initの動的設定とは異なる。

登録地図を開くときの位置取得は、トップiframeのorigin・contentWindow・要求IDと座標値を検証し、500msで打ち切る。取得した位置は検索queryに含めず、POSTの任意項目 `initial_view` として送信し、`answerPreview.initialView` に渡す。有効な継承位置がある場合は初回の全対象fitBoundsを行わず、未取得・不正の場合は従来どおり対象全体へ合わせる。登録地図内の移動は通常地図の保存位置へ書き戻さない。

要求への応答は要求元originに送る。一方、ログイン・再読み込み・画像表示通知には送信先 `"*"` の既存処理がある。すべての送信でoriginを限定していると記述しない。

### 6.3 印刷通信

PCの [PrintMapModal.vue](../frontend/src/components/map/PrintMapModal.vue) が編集地図と印刷iframeを仲介する。

1. 親→編集地図: `printStateRequest`（requestId）。
2. 編集地図→親: `printStateResult`（requestId、state）。中心・ズーム、背景、タイル、マーカー・図形・名前の表示状態。
3. 印刷iframe→親: `printReady`。
4. 親→印刷iframe: `printInitialize`（state）。親が対象layerIdsを追加する。
5. 印刷iframe→親: `printInitialized`、失敗時は `printError`。
6. 親→印刷iframe: `printExecute`。印刷iframeからの終了要求は `printClose`。

親は送信元windowとoriginを区別し、state応答はrequestIdも検証する。読み込みは15秒でエラー表示になり、再試行できる。詳細状態・用紙は [print-state.ts](src/map/common/print-state.ts)、実装は [print-preview.ts](src/map/print/print-preview.ts)。

PC全画面地図・一時共有地図は「地図を印刷」または `Ctrl+P`／`Command+P` で、地図自身が画面中央に印刷ダイアログを開く。右上の「閉じる」は通常地図と共通のスタイルを使用する。全画面モーダルの親画面でショートカットを受けた場合は `readOnlyPrintOpen` を表示中の地図iframeに送る。地図は送信元windowと許可originを確認する。モバイル用共有地図では専用のボタンとショートカットを登録しない。

地図は開始時点で表示条件を満たす保持済み地物と、`PrintMapState` の表示設定から `ReadOnlyPrintSnapshot` を作る。画面外の地物を含み、非選択グループ・絞り込み・文字列検索・表示切替で除外した地物は転送対象から外す。一時共有地図で使う地物は、共有時に保存され、地図へ配信されたマーカー・図形に限る。スナップショット作成時の絞り込みで除外された地物や、共有対象外の地物は転送データに含まれない。地物が0件の場合も背景地図と表示中のタイルを印刷できる。地物の合計10,000件超、またはUTF-8 JSONが32MiB超の場合は案内して停止する。

初期データを含まない `/assets/read-only-map-print.html` を同一オリジンのiframeに読み込み、送信元window・origin・要求ID・データ形式を確認して印刷データを渡す。再試行でも押下時点の複製を使う。地物やフォーム本文の再取得、共有URLの再アクセス、パスワード再入力は行わない。画像・タイルは必要時に既存の配信元から取得する。共有期限切れ・停止後も、開いている地図に配信済みの対象は印刷できる。用紙・表示・色分け凡例・印刷・PDFは既存のプレビュー処理を使用する。

### 6.4 全画面地図の共有通信

`map-anather` の通常表示だけに「現在の地図を共有する」を追加する。登録地図と印刷には出さない。押下時に `runtime.getShareSnapshot()` で保持済みデータを複製し、`{ type: "shareMapSnapshot", snapshot }` を `window.parent` へ送る。編集地図や印刷の要求／応答とは別の通知で、requestIdは持たない。

送信先は [share-snapshot.ts](src/map/common/share-snapshot.ts) の `resolveShareParentOrigin` が `document.referrer` のoriginと自分のoriginを比較して決める。同一origin、またはRustがbootstrapの `shareParentOrigins` に明示したoriginだけを許可する。リリース版は同一originのみ、Rust開発ビルド（`debug_assertions`）は `http://localhost:5173` だけを追加する。referrerやURLパラメーターから任意のoriginを信頼せず、共有データを `"*"` へ送信しない。

親の [FullScreenMapModal.vue](../frontend/src/components/map/FullScreenMapModal.vue) は全画面表示中であること、現在のiframeの `contentWindow` と `event.source`、iframe URLのoriginと `event.origin`、`isShareMapSnapshot` の検証を確認する。その後 `MapView` が既存共有設定をsnapshotモードで開く。設定・結果の表示中の追加通知は使わず、元の地図iframeを再生成しない。操作と前面モーダルの詳細は [PC UI仕様](../frontend/SPECIFICATION.md#全画面地図のスナップショット共有) を参照する。

## 7. 設定保存と表示

### 通常編集地図の親原本同期

`data_source=parent` のPC・モバイル編集地図は、空のbootstrapでruntimeを準備し、`mapRuntimeReady` → `mapObjectsInitialize` → 適用結果の確認で原本を登録する。iframeのnative loadだけでは地図初期化完了としない。初期化中の作成・印刷を止め、図形の分割描画と印刷用whenIdleの待機条件を維持する。直接アクセスの既定モードは従来のサーバー埋め込みを利用する。

親はアカウント・取得範囲ごとのPinia原本を持つ。子で確定した変更は `mapObjectChanged` と受領確認で同期する。埋め込みモードの図形・マーカーPOST/PUT/DELETEは `mapObjectWriteRequested` で親へ委譲し、親がHTTP結果と原本の更新を所有する。子の破棄によって保存済み変更をキャッシュから欠落させず、保存要求を自動再送しない。再生成時は `mapDataRequested` で親の最新原本を要求し、古い固定スナップショットを使い回さない。

初期データと差分は送信元origin・window・runtimeId・requestIdを確認する。通常のJSON原本はnative structured cloneで渡し、DataCloneErrorの場合だけネストしたVue proxyをDTOへ変換して再送する。送信に失敗したcloneは相手へ届かず、全量JSON文字列化と再解析の重複も避ける。原本の再適用では計測選択をIDで引き継ぎ、削除された対象は解除する。

### 図形本体の遅延描画

`shape-renderer.ts` は取得済みの図形をIDごとに保持し、外接矩形と頂点数を登録・形状更新時に計算する。Leaflet生成は、論理表示条件・表示範囲（周囲20%）・投影後の長辺がズーム14未満では8 CSS px以上、14以上では4 CSS px以上を満たす図形に限る。細長い線は幅・高さの両方を要求せず、円は半径を含む範囲を使用する。

`replaceRecords` / `upsert` は登録だけを行い、一括登録後に一度だけ `refresh` する。通常更新は差分を8ms・500操作・新規生成10000頂点を目安に分割し、不要図形の除去後、固定対象・余白なしの画面内・周囲の余白の順で追加する。各区分内の元の順序と対象集合を保ち、移動・ズームの古い世代を破棄する。whenIdleとpendingCountは余白を含む全処理が完了するまで待機状態を維持する。編集用カーソルクラスは各図形のaddイベントで当該図形だけを同期し、全体走査はモード切替などに限定する。単一の巨大図形の内部生成までは分割しない。非表示・非固定のキャッシュだけを256件・50000頂点以内へ削減し、HTML・イベント・ラベルも解放する。

図形の総件数による初期OFFは行わない。通常編集地図と別画面地図は保存済みの図形・図形名表示設定に従い、未保存ならONにする。初期化では保存設定を書き換えない。登録地図・共有地図・印刷の表示状態の引き継ぎは維持する。初期表示にも同じ遅延描画を適用し、原本データの全件取得と保存形式・API・DBは従来どおり。

閲覧runtimeは `shapeRenderer` と原本・図形範囲・論理表示IDの取得、生成・破棄フックを公開する。登録件数・CSV・全体への移動を実描画数で判定せず、色分けは後から生成された図形にも適用する。印刷・PDFも通常地図と同じ縮尺別のサイズ省略を適用し、`getObjectLoadStatus` に未処理の描画を含める。印刷対象・凡例は原本を基準に保持するため、その縮尺で省略される図形も対象に残る。計測選択・編集中の図形を画面外へ移動しただけでは破棄しない。

実ブラウザーの再現計測は [図形描画と測定の性能検証](../../docs/SHAPES_AND_MEASUREMENT.md#図形描画の性能検証) を参照。

### 登録地図専用の色分け・凡例

`answer-coloring.ts`は、分類のID・名前・色と種別付き対象キーの対応だけを受け取り、登録地図内のマーカーと図形へ一時的に反映する。元のアイコンとスタイルを保持し、再適用・解除・破棄時に復元する。通常の地図レコード・DB・保存設定は変更しない。`answer-analysis.ts`の旧互換経路は維持する。

現行の色分け処理はクラスタの`iconCreateFunction`を上書きせず、件数に応じた既存スタイルを維持する。凡例の文字サイズは凡例内のul/liにも継承させ、共通Markdown CSSによる16px固定を凡例専用CSSで上書きする。見出しだけでなく分類ラベル・色見本も設定値へ追従する。

`answer-map-filter`メッセージの任意の`coloring`は、未指定なら従来動作、nullなら解除、オブジェクトなら新しい分類を適用する。対象ID・分類参照・色を検証し、targetsと一括更新する。失敗時は両方を元に戻す。通信元・requestId・更新IDの既存検証も維持する。

印刷スナップショットには有効時だけcoloringを追加し、印刷対象外のキーを除外して深く複製する。専用印刷entryから描画へ明示的に渡す。凡例は印刷内の地図上に置き、分類IDごとの表示と、分類に属する全対象の地図連動を管理する。`answer-visibility.ts`が登録対象と凡例の非表示集合を独立に管理し、検索・レイヤ制限と組み合わせる。文字サイズ変更、見出しのドラッグによる移動、右下のドラッグによる枠サイズ変更に対応し、表示内容・文字・サイズ・位置の変更でPDFを無効化する。

### ブラウザ設定の保存

| 保存キー                                          | 内容                               |
| ------------------------------------------------- | ---------------------------------- |
| `geocode-web:last-map-view`                       | 地図の中心・ズーム                 |
| `geocode-web:selected-tile-server-id`             | 背景地図                           |
| `geocode-web:map-mobile-ui-hidden`                | モバイル地図UIの非表示             |
| `geocode-web:marker-visible`                      | マーカー表示                       |
| `geocode-web:shape-layer-visible`                 | 図形表示                           |
| `geocode-web:shape-name-visible`                  | 図形名表示                         |
| `geocode-web:user-location-visible`               | 現在位置表示                       |
| `geocode-web:tile-overlay-visibility:{accountId}` | アカウント別の重ね合わせタイル表示 |

localStorageを使う。どのページが保存・復元を利用するかはentryとread-only-pageで切り替える。共有地図に通常編集画面の保存値を一律適用しない。

通常・モバイル・別画面の重ね合わせタイルはアカウント別に復元する。最新の有効なタイルIDにreconcileし、不要な保存値を整理する。一時共有・位置共有はこのアカウント別保存を利用せず、共有設定・URLから初期表示を決める。位置共有の `is_check_overlay` は未指定・false・不正値で初期非表示。

保存領域が利用不能でも表示を継続する処理を持つ。背景などアカウントIDを含まないキーと、タイル用アカウント別キーを区別する。

### 全画面地図の共有スナップショット

[read-only-page.ts](src/map/read-only-page.ts) の `getShareSnapshot` は、選択グループ・適用済み属性条件・名前／本文検索・マーカー／図形表示の共通部分を、取得済みレコードの論理表示条件から確定する。クラスター内のマーカーや画面外・縮尺でLeaflet本体が未生成の有効な図形も含め、描画DOMや画面内の個数で対象を減らさない。選択した空グループと0件の地図も保持する。

選択グループのデータ取得中／失敗中、および詳しい検索・色分けの反映中は共有を開始せず、iframe内の共有エラーを表示する。検索画面の未適用の入力は使わない。共有ボタン押下時に複製したデータを親へ渡し、共有設定表示後の地図変更や再通知では対象を差し替えない。

[share-snapshot.ts](src/map/common/share-snapshot.ts) の型・検証をVueと共有する。地図描画モジュールに依存しない境界用の型を定義し、最大10,000対象・UTF-8 JSON 32MiBを超えた場合は切り捨てずエラーにする。

| 型・項目 | 内容 |
| --- | --- |
| `ShareMapSnapshot` | 送信用。`version: 1`、`state`、`tileServers`、`tileOverlays` に、対象を限定した `layers`・`markers`・配列の `shapes` を加える |
| `StoredShareMapSnapshot` | 保存・復元用。`version: 1`、`state`、`tileServers`、`tileOverlays`。対象データは既存の共有JSONB欄へ分けて保存する |
| `state: PrintMapState` | 中心・ズーム、背景地図ID、タイルごとのON/OFF、選択グループ、マーカー／図形／図形名の表示、クラスター設定、検索文字列、共有対象ID、分類名・色・対象別の色分け結果 |

`createShareMapSnapshot` は非選択グループと除外対象のデータを削減し、共有対象IDと色分け割当も削減後の集合へ揃えて深く複製する。除外されたID・本文・メモ・色分け割当を共有に含めない。属性条件を共有先で再評価する方式ではなく、その適用結果を固定する。サーバーでも対象の所有権・所属と管理済みタイル定義を検証する。

保存先の `temporary_urls.map_snapshot` はPC／モバイル一時共有HTMLの `shareSnapshot` へ渡し、bootstrapで検証後、`initializeReadOnlyMapPage` が復元する。保存した中心・ズーム・背景地図・タイルとグループの表示・色分けを優先し、元データの追加取得や属性条件の再検索は行わない。検索解除やグループ切り替えでも除外対象は復活しない。

スナップショット共有画面は通常地図のlocalStorageを読み書きせず、閲覧中の背景地図・表示変更も通常地図の設定へ書き戻さない。タイル定義は保存するが画像自体は配信元から通常取得する。スナップショットなしの共有は、従来の初期表示・URL指定・タイル取得経路を維持する。

### 通常地図・全画面地図・共有地図の色分け凡例

PC通常地図と全画面地図では適用済みの色分けを、PC・モバイルの共有地図では `shareSnapshot.state.coloring` を使う。`rules` の順に、`targets` のうち現在の論理表示条件を満たす対象がある分類の色と名前を表示する。画面範囲やLeafletレイヤの生成状態と分離し、色分けなし・該当分類0件では凡例を隠す。

PC通常地図ではiframeの `editorColoring.apply` で確定した分類と、現在のレイヤ範囲・検索マスク・マーカー／図形の表示条件を使う。検索や表示の切替、レコードの初期化・編集・削除に応じて更新する。全画面地図と共有地図では共有用の対象判定を利用し、適用済みの絞り込み・文字列検索、グループやマーカー／図形の表示切替、データ取得完了に追従する。

表示用の凡例は見出しで移動し、右下のハンドルで枠をリサイズできる。ポインター操作はマウスとタッチに対応し、地図の操作に伝播させない。位置・サイズは画面内に収め、開いているページ内だけで保持する。共有先は標準の位置・サイズを使い、凡例を組み立てるための分類結果は既存の共有形式から取得する。モバイルの共有地図では凡例を地図の説明として扱い、操作UIの表示状態から独立させる。分類チェック・地図との連動・文字サイズの設定は印刷プレビューで扱う。

## 8. テスト・配布

このディレクトリで実行する:

```sh
npm ci
npm run type-check
npm test
npm run build
```

`test` はwatchではなく `vitest run`。`build` は型チェック後にViteを実行する。dev/previewスクリプトはない。distは生成物なので直接編集せず、[統合ビルド](../SPECIFICATION.md) で全ファイルを `/assets/` 用の配置へコピーする。

| 検証場所                                 | 対象                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `tests/`                                 | bootstrap、共通地図、図形・検索・保存・タイル・ライブ地図・フォーム等 |
| `tests/editor-entry-contract.spec.ts`    | 編集entry構成                                                         |
| `tests/read-only-entry-contract.spec.ts` | 閲覧専用entry構成                                                     |
| `tests/share-snapshot.spec.ts`          | 対象・色分け割当の削減、0件、型・対象参照の検証、共有送信先originの制限 |
| `tests/read-only-lazy-objects.spec.ts`  | 保持済みレコードからの共有対象確定、取得中／取得失敗の制御、保存状態の復元、localStorageを変更しないこと |
| `../frontend/tests/template-js/`         | Tera参照、entry結合、実vendorとのスモーク、印刷等                     |

接続テストはPCディレクトリで `npm run test:template-js` を実行する。型チェック抑止箇所を変更した際は、単体テストだけでなくentryとvendorを組み合わせるテストを確認する。ブラウザAPIや実印刷の実機確認とは区別する。

共有処理だけを検証する場合は、このディレクトリで `npm test -- tests/share-snapshot.spec.ts tests/read-only-lazy-objects.spec.ts tests/temporary-image-preview.spec.ts` を実行する。親のVue連携は [PC UIの検証手順](../frontend/SPECIFICATION.md#7-開発配布テスト)、サーバー側の保存・認可・期限・パスワードとHTML埋め込みは [テンプレートの検証手順](../../src/templates/SPECIFICATION.md#6-検証と変更時の注意) を併せて確認する。実装変更後は `npm run build` と統合配置を行い、共有の専用entryだけでなく共有chunkも更新する。

## MJPEGカメラ

`src/map/common/mjpeg-camera.ts` は `![camera](HTTP/HTTPS URL)` の遅延受信・接続解除・手動再接続を担当する。Markdownレンダラー、PC・モバイル編集画面、閲覧専用画面、公開レイヤで共通利用する。`vite.config.ts`の編集画面用共通importにも登録する。接続のライフサイクルと印刷時の扱いはPostgreSQL版と同一。HTTP配信元の許可はSQLite版のJSON設定で行う（[本体仕様](../../SPECIFICATION.md)）。

### 公開フォームの設定変更競合

投稿保存時に検証済みのフォーム設定から変更があった場合は409となる。`marker-form.ts` はフォーム画面の再読み込みと入力内容の再確認を案内し、完了画面へ遷移しない。

## 登録地図の追加絞り込み

- 登録地図は起動時に保存済みの背景タイル選択と、アカウント別の重ね合わせタイルのON/OFFだけを読み込む。読み込み時の保存データ整理も行わず、登録地図内の変更を通常地図へ保存しない。登録対象への自動ズームとマーカー・図形の初期表示は従来どおり。全画面地図も保存済みの背景タイルを復元する。印刷では保存設定より明示的なスナップショットを優先し、公開共有地図はこれらの保存設定を読み込まない。
- PostgreSQL版先行。登録地図専用の `form-answer-map.html` / `form-answer-map.ts` を使用し、通常の `map-anather` と印刷の経路を維持する。SQLite版は変更しない。
- PC・モバイルのAnswerMapModalは同一構成。共通フォームと最大10件のAND条件で初期対象を絞る。日付・数値の範囲は両端を含む。0・false・未入力・項目なしを区別する。値はsubmitted_values、定義はform_snapshotを使用する。
- 初期map APIから取得したquery/as_ofと対象IDをmap-filter JSON APIに渡す。候補は追加条件で狭めず、0件でも編集・解除できる。候補・件数・検索は読み取りトランザクション内で取得する。
- answer-filter.tsはorigin・親window・requestId・更新IDを確認し、初期対象の部分集合だけを受け付ける。対象IDは種別を含む。保持済みレイヤを再利用し、iframeを再読み込みしない。中心・ズーム・名前検索・レイヤ選択を保持する。
- 共通検索のisRecordAllowedは任意の判定関数。未指定の通常地図は従来動作。登録地図では検索解除・レイヤ切替でも追加条件を維持する。表示件数は実際に表示中のレイヤを数え、表示不可の対象と区別する。
- 失敗時は直前の地図を維持し、古い応答・閉じた画面の応答を破棄する。解除は元の一覧条件へ戻す。範囲変更は「表示対象に合わせる」で明示的に行う。「閉じる」はヘッダー右上に配置する。一覧状態・通常地図設定は保存変更しない。
- answer-preview.tsは継承した初期位置の維持・件数・query/targetsのready通知を担当する。継承位置がないか不正な場合だけ対象全体へ合わせる。手動の「表示範囲の移動」は引き続き利用できる。失敗はform-answer-map-error.htmlで通知する。HTMLのJSON値はjson_encode_for_html経由とし、成功・失敗ともno-store。
- 色分けUI・凡例は追加絞り込みへ置き換える。answer-analysis.tsと任意analysis入力は旧呼び出しの互換性維持に限って残す。

## 登録地図の印刷（PostgreSQL版・PC先行）

- 登録地図の「地図を印刷」またはCtrl+P / Command+Pから既存の印刷プレビューを開く。モバイル版は印刷UIを表示しない。用紙・タイトル・印刷・PDF出力・画像読み込み待機は共通処理を使用する。
- 印刷開始時点で、反映済みの登録条件・名前検索・レイヤ表示・マーカー/図形表示をすべて満たす対象を固定する。画面外の対象も保持し、用紙上の範囲はプレビューで調整できる。未反映の条件編集は使用しない。更新中・0表示対象では起動しない。
- 元の地図から中心・ズーム・背景地図・重ね合わせタイル・図形名の表示設定と、対象の保持済みデータを複製する。本文・メモは検索のために再解析しない。DBの再検索・対象の追加取得は行わず、全選択や名前検索解除でも除外対象を復活させない。
- 対象は最大10,000件、転送データはUTF-8 JSONで32MiBまで。超過時は切り捨てず条件を絞るよう案内する。送信元origin/window・地図要求ID・条件更新ID・印刷要求IDを照合する。印刷スナップショットは印刷中に変更しない。
- 認証必須POST /form-answers/map-printはform-answer-map-print.htmlの枠だけを返す。parent_origin・request_idを検証し、Cache-Controlはno-store。対象データは親からpostMessageで受け取る。初回表示・再試行の401はauthenticated-form.tsによる認証更新と1回の再送に対応する。
- 専用entry form-answer-map-print.tsで検証したスナップショットを初期化し、print-preview.tsの共通処理へ渡す。通常の/map-another?print=1の初期化は従来どおり。印刷キーは最前面の登録地図・印刷プレビューへ接続する。
- 閉じた後は元の登録地図の条件・中心・ズーム・レイヤ状態を維持する。通常地図の保存設定、DBスキーマ、SQLite版は変更しない。

## 登録地図のCSV出力（PostgreSQL版・PC先行）

- 「地図を印刷」の隣に「CSV出力」を配置する。反映済みの登録条件・名前検索・レイヤ表示・マーカー／図形表示を満たす対象を固定する。画面外も対象とし、表示できない位置・形状は含めない。未反映の入力は使わず、地図の再読み込みは行わない。モバイル版は既存の登録一覧CSVを維持する。
- 1登録1行。履歴モードでは同じ対象でも条件に一致する登録ごとに出力する。一覧条件と地図追加条件はそれぞれ最大10件のANDで、同一登録に適用する。最新モードは最新登録を選んでから条件を適用し、過去登録で補わない。
- 認証必須のPOST /form-answers/map-csv-check（JSON）とPOST /form-answers/map-csv-download（フォームのqueryへJSON文字列）を追加する。要求はmap-filterと同じquery/as_of・対象ID・common_form_id・conditionsで、options_onlyはfalse。毎回所有権と条件を再検証する。本文・メモを解析せずsubmitted_valuesとform_snapshotを使用する。
- 地図iframeはanswer-map-csv-requestに対して表示中の対象IDだけを返す。親origin/window・地図要求ID・CSV要求ID・反映済み更新IDを照合する。初期対象外・重複ID・古い応答を拒否し、閉じた画面や再試行前の応答は破棄する。
- 出力名はgeocode-answer-map.csv。既存の登録一覧CSVと列順・値／状態列・UTF-8 BOM・CRLF・数式対策を共通化する。最大10,000登録・200種類の登録項目。超過はエラーとし切り捨てない。200登録単位でストリーム出力し、件数・列定義・全行は同一の読み取り専用REPEATABLE READトランザクションで取得する。事前確認と実出力のトランザクションは別で、実出力でも制限を確認する。
- 事前確認はapiClientを使い、ダウンロードはauthenticated-form.tsで期限切れ時に認証を更新して同じフォームを1回再送する。0件・通信失敗でも直前の地図を保持する。通常地図・地図印刷・登録一覧CSVのAPIと出力仕様、DBスキーマ、SQLite版は変更しない。

## 公開フォームの表示時設定の照合

- marker-formのbootstrapへ任意のconfigTokenを追加する。表示時の設定を照合するconfig_tokenとしてsubmissionへ送信し、レイヤ管理の自動反映やパスワード変更後の古い画面からの送信を409で止める。未指定の旧bootstrapは従来どおり送信する。パスワードやそのハッシュはbootstrapへ含めない。

## モバイルの登録地図コントロール

- `form-answer-map`は呼び出し元の表示用パラメータ`map_ui=mobile`がある場合のみ、共通のコントロール表示切替を使用する。画面幅だけでは判定せず、PC版・印刷には表示しない。
- モバイルの切替は「機能を非表示／機能を表示」とし、住所・緯度経度検索、タイル、レイヤ・一括切替、名称表示、計測、重ね合わせ表示を隠す。名称検索・ズーム・切替ボタン自体は残す。非表示時も対象・レイヤの選択状態は維持する。
- 既存の共有用モバイル地図の文言・配置・初期状態は維持する。登録地図は表示状態から開始する。

## 通常地図の分析・保存条件・印刷

`map/common/answer-coloring.ts` と `answer-map-presets.ts` をPC・モバイルVueから再エクスポートし、条件型・検証を共用する。`map-analysis.ts` は通常地図と登録地図の分類優先処理を共用し、通常地図のレイヤースコープを既存map-filterへ接続する。`coloring-editor.ts` はDOM部品で、VueのAnswerColoringPanelは薄いラッパーとなる。詳しい検索は同部品と保存条件ダイアログを組み込む。

「詳しい検索と色分け」は最大1440px・高さ90dvhとし、幅1000px超では左に絞り込み、右に色分けを配置する。それ以下では1列に並べる。「保存した検索条件」と「閉じる」は共通の小型サイズで上端を揃え、横幅は各ラベルに合わせる。「閉じる」は枠線を含む上端・右端から各16px空ける。幅600px以下では上段左に「保存した検索条件」、右に「閉じる」、下段中央に見出しを置く。

色分けはh3の見出しで常時表示し、登録分析のサイドパネルは従来のdetails・矢印・全幅実行ボタンと書式を維持する。専用CSSは `.advanced-map-search.has-analysis` 内に限定する。保存条件の一覧は `map-presets-table.ts` とCSSをVue・テンプレート双方から使用し、同じ6列の表を表示する。呼び出しは下書きの復元だけを行い、一覧を残して完了メッセージを表示する。全画面の別画面地図には専用のリロードボタンを設けない。

既存ProgressSpinnerのSVG定義とアニメーションを `progress-spinner.ts` / CSSへ共通化する。テンプレートではnative dialogの最前面にスピナーを表示し、検索・色分け・条件呼び出しの完了、失敗、中断、タイムアウトで解除する。PCトップの検索は `mapObjectFilter` のrequestIdとruntimeIdが一致する完了通知を待ち、別画面地図は同画面内の適用処理を待つ。

絞り込みボタンは登録地図と同じ「絞り込み実行」とし、select/radioの「いずれか」は複数選択のselectで入力する。保存した廃止済みの値も選択肢に表示し、選択を解除するまで実行を止める。絞り込み・色分けは地図への反映完了後にスピナーを解除し、「絞り込みが完了しました。」「色分けが完了しました。」を通知する。文言は `map-analysis.ts` で共用し、テンプレートの完了通知と保存条件の呼び出し完了通知は `map-message-dialog.ts`、Vueの登録地図は既存MessageModalを使用する。失敗・中断・閉鎖後の古い応答では完了通知を出さない。通知表示中は親画面の操作を止め、Escapeでは通知だけを閉じる。

編集地図は `mapColoringApply` と対応する `mapColoringApplyResult` を使用し、runtimeId/requestIdと送信元を照合する。分類色は保存用shapeStyleから分離したanalysisColorで合成する。マーカー更新・図形生成・破棄時には着色コントローラーを更新する。

`map-print-host.ts` は通常・全画面・登録・一時共有地図の印刷ダイアログを共有する。通常印刷は `PrintMapState` の色分け・対象IDを使用し、登録印刷は `AnswerPrintSnapshot` を使用する。凡例は通常地図の遅延読み込みにも追従する。詳しくは [検索仕様](../../docs/SEARCH_AND_GEOCODING.md) と [印刷仕様](../../docs/MAP_PRINTING.md) を参照。

## AIチャットと一時表示（PostgreSQL版）

手動・AIの保存条件はversion 2に統一する。通常地図・登録地図・AIチャットの一覧から自分のversion 2条件を呼び出せる。通常地図とチャットは「詳しい検索と色分け」へ、登録地図は「地図で分析・検索・出力」へ編集用の下書きを復元する。呼び出し・編集は地図と保存元を変更せず、version 2は専用編集欄でall・text・attribute・AND／OR／NOT・複数フォームを保持し、version 1へ降格しない。色分けは単一フォーム内の分類ANDと先勝ち順序・分類IDを維持する。解決できない項目・選択肢は定義を削除せず警告し、実行を拒否する。精密数値は文字列のまま扱う。

呼び出し後も手動設定と共通の条件行・分類カード・ボタン配置を使う。絞り込みは全幅の実行と下段の解除・保存、色分けはフォーム直下の分類追加・解除と末尾の全幅実行・保存にそろえ、保存ボタン名は「検索条件を保存」とする。OR／NOT・複数フォームに必要な入れ子と組合せ操作を保持し、単純条件もversion 2のまま扱う。

検索モーダルで保存条件を実行すると、地図反映の成功後に同じ種類の適用済み条件を置き換える。絞り込みと色分けは独立し、解除した側の編集下書きも保持する。選択中のレイヤーに読み込み済みの地物を対象とし、直前の条件で隠れた地物も判定に含める。実行と解除はブラウザーで行い、AIを無効にした環境でも利用できる。

項目情報と判定に使う回答値は呼び出し時に準備し、参照項目を変更した際は不足分を取得する。取得失敗時だけ警告と「再試行」を表示する。通常時・読込中に常設の項目情報欄や再読み込み操作を表示しない。再試行は下書きと地図を変更せず、成功後にボタンを消す。項目・型・選択肢の不整合だけの場合は、元の条件を保持して修正を求める。

「条件の種類・組合せを変更」、条件の種類の切替、新しいAND／OR／NOTでまとめる操作、「組合せに条件を追加」は設けない。既存のOR／NOT・複数フォームと値を保持し、値・比較方法・既存のAND／ORの切替・NOTの解除等の編集を維持する。属性条件・分類・分類条件の通常の追加は引き続き可能とする。

「その他の操作」の手動設定への切替は呼び出した編集下書きを破棄し、地図へ適用済みの条件は維持する。

実行ボタンから準備済みの回答データと地物の名称・本文・メモで保存定義を評価し、地図反映完了後に適用済み状態とUndoをそろえる。AIチャットを自動起動せず、呼び出し・編集・実行・名前付き手動保存で追加LLM通信を行わない。自然言語のapply_presetは従来の直接適用を維持する。「検索条件を保存」からの名前付き保存は既存手動APIによる新規IDの作成で、元条件は更新しない。手動保存はwriteEnabledの対象外とし、AIチャットの自動保存は既存の許可・確認・操作IDの経路を維持する。キーのサーバー内復号とブラウザー非露出は既存同様で、保存形式・DBマイグレーションは変更しない。


単独地図のchat・execute・transcribe要求は、bootstrapの `tileVisibilityAccountId` を `X-AI-Account-ID` へ固定して送る。401の認証更新後もこのIDを変えず、サーバーが認証Cookieと一致を検証する。409の `ai_account_changed` では旧会話・録音・undo・AI表示状態を破棄して再読込を求め、能力再取得で再有効化しない。

`src/ai/chat.ts` と `chat.css` はPC・モバイル・単独の別画面地図で共有するチャットと録音UIである。`types.ts` が能力・検索結果・色分け・座標を検証し、`map-state.ts` が手動とAIの色分け・対象マスクを合成する。LLM出力をHTMLとして挿入しない。Vueは既存Axios認証更新を使い、単独地図の `aiFetchTransport` は同一originのCookieと認証更新を使う。

`POST /ai/suggestions` は現在の対象レイヤーの最新登録から最大3件の入力例を取得し、LLMを呼ばない。取得には同じアカウントIDと設定版を使い、候補文・種類・基準日時を検証する。専用の取得状態・中止制御を使い、全画面スピナー・通常チャットの送信・地図操作と分離する。実データ候補は空欄のTabまたは「例を入力」で挿入し、一般例はボタンだけで挿入する。IME・入力済み・修飾キー付きTabを妨げず、自動送信しない。

候補は範囲・アカウント・設定版・更新状態ごとにメモリーへ60秒保持し、期限後は一般例へ戻す。地物の更新版と `suggestion-events.ts` の同一アカウントのフォーム更新通知で候補だけを失効させ、会話・undoを保持する。取得開始は更新通知を短時間でまとめる。閉じる・破棄・設定変更では古い応答を適用しない。単独地図も同一画面の更新通知を監視し、別タブ・外部更新には次回の期限後取得で追随する。取得失敗や候補APIを持たない旧バックエンドでは一般例を利用できる。

能力APIは初期化・画面復帰・送信と操作前に再確認する。chatのactionは同じrevisionとレイヤ範囲を付けてexecuteへ渡し、サーバーで検証・検索を行った結果だけを地図へ反映する。実行成功・失敗とactionを内部履歴に記録し、利用者にはJSONを表示しない。履歴1件は4000文字までとし、操作定義全体を収容できない場合は条件を推測して継続しない旨を記録する。

通常地図は `mapObjectFilter` / `mapColoringApply` / `mapViewApply` の完了応答を待つ。`mapViewRequest` は元の中心とズームを取得し、AI移動のundoに使用する。AIからの読み取り要求にはruntimeIdを返すが、従来のruntimeIdなし要求の応答契約は維持する。送信元・要求ID・runtimeIdを検証し、不正座標と古い要求は適用しない。

別画面地図のAIは認証済み `map-anather` の通常表示に限定する。手動・AIともに同じ種類の絞り込み・色分けを置き換える。共有・印刷は適用中の対象と色を使用する。共有ページ・登録地図・印刷プレビューへAIの入口を追加しない。解除と最大10操作のundoは表示状態に反映する。

音声入力は親チャット画面で `getUserMedia` / `MediaRecorder` を使用し、対応録音形式を検出する。最長60秒・10MiB、`audio` のmultipartで文字起こしへ送信する。認識文は下書きへ戻し、明示送信を待つ。閉鎖・画面非表示・pagehide・破棄では録音と通信を中止して全トラックを解放する。チャット全体240秒、個別の文字起こし180秒までとし、取消・設定無効化・範囲変更後の応答を適用しない。

## フォーム投稿とMarkdown表示の安全性（PostgreSQL版）

- 公開APIの新規投稿では、`text` / `textarea` の通常リンク・Markdownを保持し、危険なURLとHTMLをサーバで除去する。ログインCookieや要求内のフラグで除外しない。型・文字数などを処理前に検証し、処理後も必須・文字数制限を再検証する。登録値と生成Markdownには同じ処理済みの値を使う。
- 内部の新規登録・登録編集は認証と対象所有権を確認してから処理し、保存前の安全化を行わない。項目定義・型・文字数・画像・競合の既存検証は維持する。既存データとJSONインポートの原文、API・DB・JSON形式は変更せず、新しいマイグレーションも不要。
- PC・モバイルの登録詳細、編集地図、閲覧・共有・登録地図・印刷、ライブ地図の公開レイヤは、入力経路を問わず既存のXSSフィルターを適用する。その結果のリンク属性をHTMLパーサーで処理し、`opener`を除去し、別ウィンドウ・名前付きウィンドウのリンクに`noopener noreferrer`を設定する。本文や表の断片、メディア用の安全な属性は保持する。
