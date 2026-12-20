# GeoCode GLB Viewer

Scaniverse のメッシュをローカルで確認するための独立した検証ページです。Three.js、GLTFLoader、操作画面、サンプルの喫茶店を [dist/index.html](dist/index.html) にまとめます。端末の WebGL 2 を使い、GeoCode-Web の起動・ログインやモデルのアップロードは不要です。

## PC で開く

1. ビルド済みの [dist/index.html](dist/index.html) をブラウザで開きます。単一 HTML なので別の PC にコピーしても動作します。ソースだけを取得した場合は下記の「ビルド」を先に実行します。
2. サンプルの表示を確認し、右上の「GLBを開く」から `.glb` を選びます。ブラウザへのドラッグ＆ドロップにも対応しています。
3. 左上にファイル名、容量、表示シーンの三角形数、テクスチャがあればその数が表示されます。× を押すとモデルを解放してサンプルに戻ります。

直接 HTML を開けない場合は、リポジトリ直下で `node src_frontend/template-scripts/prototypes/glb-viewer/serve.mjs` を実行し、[PC の検証ページ](http://127.0.0.1:4189/) を開きます。

## iPad Pro で開く

1. Scaniverse のメッシュを「共有」→「モデルのエクスポート」→「GLB」で書き出し、iPad の「ファイル」に保存します。
2. PC と iPad を同じ信頼できる LAN に接続します。ビルド済みなら PC でリポジトリ直下から次のコマンドを実行します。

   ```powershell
   node src_frontend/template-scripts/prototypes/glb-viewer/serve.mjs --lan
   ```

3. ターミナルに表示された LAN 側の URL を iPad の Safari で開きます。複数表示された場合は iPad と同じネットワークのアドレスを使います。接続できない場合は PC の TCP 4189 番ポートと Wi-Fi の端末間通信設定を確認してください。
4. 「GLBを開く」で iPad に保存したファイルを選びます。配信を終えるには PC で Ctrl+C を押します。

`--lan` は全 IPv4 インターフェイスで待ち受けます。配信対象はビルド済みの HTML だけです。選んだ GLB は閲覧端末内で処理し、PC や外部サービスに送信しません。外部 CDN を使わず、CSP と GLB 内の参照先の検査で外部通信を制限しています。

## 操作

| 操作 | マウス | タッチ |
| --- | --- | --- |
| 回転 | 左ドラッグ | 1 本指で移動 |
| 平行移動 | 右ドラッグ | 2 本指で移動 |
| 拡大・縮小 | ホイール | ピンチ |
| 回転の中心を変更 | モデルをダブルクリック | モデルをダブルタップ |

下部のボタンで拡大・縮小、初期視点に戻す（R キーも可）、自動回転、ワイヤーフレーム、グリッド、背景の明暗を操作できます。右上の「操作ガイド」からボタンの意味を確認できます。全画面表示は対応ブラウザで使えます。

## 対象と制限

- 三角形のメッシュを含み、形状と画像が埋め込まれた単一の GLB 2.0 が対象です。静止状態のモデルを表示します。別ファイルや外部 URL を参照するもの、Draco 圧縮、Meshopt や KTX2 のデコーダーが必須のものは対象外です。
- 検証用に 128 MiB を超えるファイルは読み込み前に確認します。頂点属性やインデックスなどの宣言サイズの合計は 512 MiB までです。実際のメモリ使用量はテクスチャの解像度や三角形数などによって変わり、大きいファイルではタブが終了する場合があります。iPad では小さいスキャンから試してください。
- 読み込みをキャンセルすると、ファイルの読み取りを止めます。すでに解析を開始している場合は、完了時に結果を破棄します。
- Scaniverse の実データで確認する際は、色・向き・初期表示範囲、拡大時の質感、縦横の画面回転、別ファイルに切り替えた後の安定性を確認してください。

## ビルド

Node.js 24 と npm を使用します。リポジトリ直下から検証用ディレクトリへ移動します。依存関係の導入は初回のみです。Three.js と Playwright は親の template-scripts のものを使用します。[検査・描画・操作パネル](../../src/glb-viewer/)は本体と共通です。登録後の取得を模した専用画面の試験手順は[実装計画](../../../../docs/GLB_VIEWER_IMPLEMENTATION_PLAN.md)を参照してください。

```powershell
Set-Location src_frontend/template-scripts/prototypes/glb-viewer
npm --prefix ../.. ci --ignore-scripts
npm ci --ignore-scripts
npm run build
```

このディレクトリで `npm start` または `npm run lan` を実行すると、再ビルド後にそれぞれ PC 内または LAN 向けの配信を開始します。

## テスト

```powershell
npm run type-check
npm test
npm run test:browser
```

ブラウザ試験ではインストール済みの Chrome を使います。PC の単一 HTML と iPad Pro 相当の画面での HTTP 配信を確認し、画面記録を `dist/checks/` に保存します。サンプルと JPEG 埋め込み GLB を描画し、操作による画素変化、縦横切り替え、破損ファイルからの復帰、読み込み中断、連続したファイルの切り替え、外部 HTTP 通信の有無を検査します。

Windows 上の Playwright WebKit でも再実行できます。複数指の操作試験は Chrome で実施し、WebKit ではタップを検証します。

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = "0"
node ../../node_modules/playwright/cli.js install webkit
$env:GLB_WEBKIT = "1"
npm run test:browser
Remove-Item Env:GLB_WEBKIT, Env:PLAYWRIGHT_BROWSERS_PATH
```
