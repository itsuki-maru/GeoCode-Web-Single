# GeoCode-Web フロントエンドのソース

この版のPC・モバイル・管理画面、共通処理、HTMLテンプレートのビルド入力です。
自作部分は同梱の `LICENSE`（MIT）に従って利用できます。第三者のコードは各ライセンスに従ってください。
FFmpeg.wasm のコアは GPL-2.0-or-later です。GPL の適用を受ける結合物は全体をその条件で改変・再配布できます。
同梱の `template-third-party-licenses.txt` と `src_frontend/frontend/public/licenses.html` に各ライセンスと著作権表示を収録しています。

## ビルド方法

Node.js 22.22 以降、npm、Bash と GNU coreutils を使用します。展開先の直下で次のコマンドを実行します。
npm パッケージの取得にはネットワーク接続が必要です。FFmpeg.wasm のソースは同じ配布場所にある
`mov-ffmpeg-sources-0.13.0.zip` を展開し、下記の環境変数にその中の `sources` ディレクトリの絶対パスを指定すると再利用できます。
環境変数を省略すると、ビルド時に固定した配布元から取得し、サイズと SHA-256 を照合します。

```bash
set -eu
# export GEOCODE_FFMPEG_SOURCE_DIR=/path/to/extracted/sources
export VITE_IP_ADDRESS="" VITE_ASSET_PATH=/assets/
for project in frontend frontend-mobile frontend-admin template-scripts; do
  (cd "src_frontend/$project" && npm ci && npm run build)
done
bash src_frontend/scripts/assemble-frontends.sh
```

成果物は `dist/` に生成されます。集約スクリプトは作業ディレクトリ内の既存の `dist/` と `src_frontend/main/dist/` を作り直します。
HTMLテンプレートの描画とAPIの利用には別途サーバーが必要です。このZIPにサーバー実装・環境設定は含まれません。

## MOV 変換

`src_frontend/template-scripts/src/media/mov.ts` が選択時に変換処理を読み込み、
`src/entries/mov-ffmpeg.ts` が専用 Worker を介して MP4 を生成します。
`build-mov-assets.ts` で npm の単一スレッド版 ESM コアを変更せずコピーし、同じフォルダーの
`build-sources.ts` で対応ソースを検証・収録しています。コアそのものの再ビルド方法は FFmpeg.wasm の ZIP 内の README を参照してください。
