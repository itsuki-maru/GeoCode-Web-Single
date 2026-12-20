# GeoCode SPZ Viewer

Scaniverse の Splat をローカルで閲覧する検証ページです。Three.js と Spark を含む単一 HTML を生成します。選択したファイルをブラウザ内で展開し、閲覧端末の WebGL 2 で描画します。GeoCode-Web 本体の起動やログイン、ファイル登録は不要です。

## PC で開く

ビルド済みなら [dist/index.html](dist/index.html) をブラウザで開きます。「サンプルを見る」で合成した惑星を表示できます。実データは「ファイルを選択」またはドラッグ＆ドロップで開いてください。

ビルドし直す場合は Node.js 24 と npm を使い、リポジトリ直下から次のコマンドを実行します。依存パッケージは初回に導入してください。

```powershell
Set-Location src_frontend/template-scripts/prototypes/spz-viewer
npm --prefix ../.. ci --ignore-scripts
npm ci --ignore-scripts
npm run build
```

描画・ヘッダー検査・操作パネルと Three.js・Spark は [本体の template-scripts](../../src/spz-viewer/) と共通です。以降のコマンドはこのディレクトリ内で実行します。ローカルファイルを直接開けない環境では `npm start` を実行し、[PC 内の検証ページ](http://127.0.0.1:4188/)を開きます。

## iPad Pro で開く

1. Scaniverse の Splat を SPZ 形式で書き出し、iPad の「ファイル」に保存します。
2. PC と iPad を同じ信頼できる LAN に接続し、PC で `npm run lan` を実行します。
3. コンソールに表示される PC の LAN 側の URL を iPad の Safari で開きます。接続できない場合は TCP 4188 番ポートの受信設定や Wi-Fi の端末間通信設定を確認してください。
4. 「ファイルを選択」から iPad の SPZ を開きます。配信を終了するには PC で Ctrl+C を押します。

`npm run lan` は全 IPv4 インターフェイスで待ち受けます。配信する内容はビルド済み HTML だけです。SPZ を PC に送る処理はなく、PC 上のファイルも iPad からは選択できません。ブラウザの通信は CSP で制限し、外部 CDN や解析サービスを使用しません。

## 操作

| 操作 | マウス | タッチ |
|---|---|---|
| 回転 | 左ドラッグ | 1本指でなぞる |
| 平行移動 | 右ドラッグ | 2本指でなぞる |
| 拡大・縮小 | ホイール | ピンチ |
| 回転の中心を変更 | 被写体をダブルクリック | 被写体をダブルタップ |

- 初期視点は点の分布から推定します。遠景を含むスキャンでは中心付近の点を優先します。室内の壁の外側が見える場合は、下部の目のボタンで中心付近から見回せます。左隣のボタンまたは R キーで初期視点に戻ります。
- 自動回転、上下の反転、背景色の切り替えができます。全画面ボタンはブラウザが対応している場合に表示されます。
- 対象は `.spz` です。検証用に200万点を超えるデータでは確認を表示します。メモリの使用量はファイル容量に加えて点数や色の情報量に左右されます。大きいデータではタブが終了する場合があります。

## テスト

```powershell
npm run type-check
npm test
npm run test:browser
```

ブラウザテストはインストール済みの Chrome で単一 HTML とローカル HTTP 配信を検証します。合成した SPZ v2・v3（遠景あり）・v4 を実際に描画し、画素、視点操作、再読み込み、異常系、外部への HTTP 通信がないことを確認します。画面の記録は `dist/checks/` に保存します。

Windows 版 Playwright WebKit で再実行する場合は以下を使用します。

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = "0"
node node_modules/playwright/cli.js install webkit
$env:SPZ_WEBKIT = "1"
npm run test:browser
Remove-Item Env:SPZ_WEBKIT, Env:PLAYWRIGHT_BROWSERS_PATH
```

実機検証では、対象の iPad で小さなデータから始め、実際の室内・屋外スキャンの初期視点、ピンチ操作、画面回転、繰り返し開閉した際の安定性を確認してください。手動検証には [Niantic 公式の SPZ サンプル](https://github.com/nianticlabs/spz/tree/main/samples) も使用できます。
