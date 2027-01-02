# オフライン時にログイン・新規登録画面が開かない原因調査

2027-01-02　対象は `support/linux` の `4195dd1`（v1.21.0）と [Tauri 重複解消の E0・E4](TAURI_ASSET_DEDUPLICATION_PROGRESS.md)。調査のみ。アプリのソース、既存の `dist`、利用者の設定は変更していない。

## 結論

PC とモバイルのログイン・新規登録画面で、外部の Google Fonts スタイルシートを `@import` している。これを取得できないと、アプリ自身が CSS を HTTP 200 で返していても、ブラウザーがシート全体の読み込み失敗を通知する場合がある。Vite の動的 import が中断し、入力フォームが表示されない。**4つの Vue ファイルで外部 CSS の読み込みを取り除く**のが最小の恒久対応になる。

この参照は `git grep -l 'fonts.googleapis.com/css?family=Open+Sans' v1.0.0 -- 'src_frontend/*.vue'` でも確認できる。前回の Windows WebView2 試験では重複解消の変更前後とも発生した。Tauri の埋め込み変更や、ログイン後に Cookie が再送されない Ubuntu の過去の問題とは発生箇所が異なる。

## 失敗する経路

1. [PC](../../src_frontend/frontend/src/router/index.ts#L33-L47)と[モバイル](../../src_frontend/frontend-mobile/src/router/index.ts#L33-L47)のルーターが、画面遷移時に Vue コンポーネントを遅延読み込みする。本番ビルドで Vite が生成した処理は `link[rel=stylesheet]` の読み込み完了を待つ。
2. `/assets/LoginView-…css` などの先頭に `@import"https://fonts.googleapis.com/css?family=Open+Sans";` が残る。[通常画面の CSP](../../src/middleware/security.rs#L10)では当該 CSS とフォントのオリジンが既に許可されている。
3. 試験では `fonts.googleapis.com` の CSS 取得失敗後、ローカルの CSS の `link` に `error` が発生した。Vite が `Unable to preload CSS for /assets/…` で拒否し、`vite:preloadError` に続き画面の import が中断した。フォーム送信前に発生するので、ログイン API や Cookie の変更では解消しない。
4. 既存の `link` があると Vite が待機を省略するため、過去の試験でローカル CSS を先に読ませると表示できた。外部依存が残るので、この回避を恒久化しない。

| 画面 | 外部 CSS の指定 | Open Sans の指定 |
| --- | --- | --- |
| PC ログイン | [LoginView.vue](../../src_frontend/frontend/src/views/auth/LoginView.vue#L255) | [381行](../../src_frontend/frontend/src/views/auth/LoginView.vue#L381) |
| PC 新規登録 | [SignupView.vue](../../src_frontend/frontend/src/views/auth/SignupView.vue#L143) | [269行](../../src_frontend/frontend/src/views/auth/SignupView.vue#L269) |
| モバイルログイン | [LoginViewMobile.vue](../../src_frontend/frontend-mobile/src/views/auth/LoginViewMobile.vue#L248) | [375行](../../src_frontend/frontend-mobile/src/views/auth/LoginViewMobile.vue#L375) |
| モバイル新規登録 | [SignupViewMobile.vue](../../src_frontend/frontend-mobile/src/views/auth/SignupViewMobile.vue#L140) | [267行](../../src_frontend/frontend-mobile/src/views/auth/SignupViewMobile.vue#L267) |

[管理画面用ログイン](../../src_frontend/frontend-admin/src/views/auth/LoginViewAdmin.vue)と現在の生成済み `LoginViewAdmin-*.css` には同じ外部参照がない。一般画面から認証を経る経路には一般画面の影響が及ぶ。

## 環境ごとの違い

- Windows の通常起動と両 OS の `-s` は RustEmbed の内容をそのまま返す。利用端末のブラウザーが Google Fonts の CSS を必要とするため、サーバーに接続できる閉域 LAN でも再現し得る。外部との接続可否はクライアント側で確認する。
- Ubuntu の通常起動は [静的ファイル配信](../../src/handler/assets.rs#L34-L52)が `LoginView-*.css` の先頭から圧縮後の特定の文字列を削って返す。[過去の回避処理](UBUNTU_DESKTOP_SUPPORT_PROGRESS.md#L150)が効くのは PC ログインだけ。ファイル名、引用符、空白、先頭位置が変わると一致しない。
- [起動モードの判定](../../src/config/runtime.rs#L27-L56)は Linux x86_64 GNU、固定の待受、設定されたウィンドウ URL の組み合わせ。サーバーモードで同じポートを使ってもこの例外は適用されない。モバイル版は [User-Agent に応じて配信](../../src/lib.rs#L68-L82)される。

## 切り分け試験

実行ファイルは E4 の Ubuntu CI 相当 deb を導入した `/usr/bin/geocode_web_single`（SHA-256 `9779564d8e5c8002323497412212a57f0af2d1cadd65bef2b3e3d5fa52a120fa`）。試験専用 HOME で初期設定を済ませ、新規登録の導線を有効にした。毎回新しいブラウザープロファイルを使用し、外部アクセスだけを遮断した。登録操作はフォームの表示まで。アカウントは追加していない。

| 試験条件 | PC ログイン | PC 新規登録 | モバイルログイン | モバイル新規登録 |
| --- | --- | --- | --- | --- |
| Ubuntu 内蔵版の配信、WebKitGTK | 表示 | CSS エラー | CSS エラー | 未到達 |
| `-s` の配信そのまま、下記4環境 | CSS エラー | 未到達 | CSS エラー | 未到達 |
| `-s` で両ログインの `@import` だけ除去 | 表示 | CSS エラー | 表示 | CSS エラー |
| `-s` で4画面の `@import` を除去 | 表示 | 表示 | 表示 | 表示 |

- Windows は Chrome 159.0.8154.113、Edge 159.0.4402.78、WebView2（Chromium 159、アプリと同じ Wry 0.53.5 を使った非表示の検証用ウィンドウ）。Ubuntu は 24.04 のネットワークなしのコンテナ、Xvfb、WebKitGTK 2.52.6。モバイルは User-Agent を切り替えた。Ubuntu 内蔵版は実際の内蔵サーバーに検証用 WebKitGTK でアクセスした。Windows の `-s` は今回の比較試験では直接起動していない。前回の Windows の配布用ライブラリでの再現、両 OS の配信コードと同一資材から判断した。
- `-s` では実際のサーバーの応答を使い、比較条件に応じてブラウザーのリクエスト制御またはループバック上の検証用プロキシで圧縮後の CSS 先頭の `@import` だけを取り除いた。CSS の事前読み込み、Vite のエラー抑止、CSP の緩和は行っていない。Chrome と Edge では4画面の外部参照を取り除いた条件で実際にログインし、両表示とも `/account/auth` の 200 を確認した。
- Chrome と Edge で `fonts.googleapis.com` の応答を空の `text/css`、HTTP 200 に置き換えると4画面とも表示できた。Chrome で外部 CSS を模擬し `fonts.gstatic.com` のフォント本体だけを取得失敗にしても表示できた。問題を起こす箇所は外部スタイルシートの取り込み。外部 CSS の失敗通知を1.3秒遅らせると、ローカル CSS のエラーも同程度遅れた。
- 4ファイルの `@import` をソース読み込み時にメモリ上だけで除去し、Vite の本番ビルドを出力書き込みなしで実行した。生成された4つの CSS は当該 import と Vue のスコープ識別子を除くと変更前と一致。`font-family: "Open Sans", sans-serif` は `body[data-v-…]` になっており、通常の `body` にはスコープ属性が付かない。Chrome と Edge でログイン入力欄の計算済みフォントは空 CSS の条件でも外部参照除去後も Arial だった。オンラインで実際の Google Fonts を取得した場合の全画面の外観までは比較していない。

## 推奨する恒久対応

1. 上記4ファイルの `@import` を削除する。既存のフォント指定には代替の `sans-serif` がある。指定そのものの整理やフォントファイルの同梱は今回の問題を直す前提にしない。
2. [フロントエンドの資材生成](../../scripts/build-frontend-assets.ps1#L144-L188)で、PC・モバイルのログインと新規登録の CSS がすべて存在し、外部 CSS の import がないことを検査する。0件は失敗にする。古い資材が混在しない新規出力先で画面、対応ソース ZIP、ライセンス資料を再生成し、既定の `dist` と `GEOCODE_FRONTEND_DIST` の両方を確認する。Vue を修正しただけでは既存の埋め込み済み実行ファイルには反映されない。
3. 新しい資材で確認後、Ubuntu の `serve_static_file` の PC ログイン用文字列除去だけを廃止する。旧資材が混在する移行中は先に削除しない。[Cookie の Secure 属性を決めるコード](../../src/auth.rs#L91)も同じモード判定を使うので、`is_webkitgtk_desktop()` やその判定条件は変更しない。Tauri 設定、認証、CSP、待受、利用者の設定・DB は変更不要。
4. [CSS の既存テスト](../../tests/desktop_auth_cookies.rs#L168-L197)を拡張し、両 OS の通常起動と `-s` で4資材の応答が生成物と一致し、外部 import がないことを確認する。従来の Cookie・HSTS の検査は残す。Windows の MSI・NSIS と Ubuntu の deb を再ビルドする。

### 配布前の再確認

- 新しいプロファイルでローカル通信を許可し、外部 DNS を遮断する。外部 CSS のリクエストを空の 200 で代替すると不具合が隠れるので、回帰試験では失敗として扱う。
- Windows WebView2 と Ubuntu WebKitGTK の実アプリ、および両 OS の `-s` に接続したブラウザーで、PC・モバイルのフォーム、ログイン、トークン更新、ログアウト、新規登録画面への遷移を確認する。登録無効時にリンクが出ないことも確認する。
- ローカル CSS の HTTP 200 と `text/css` に加え、外部フォントへの要求がなく、`vite:preloadError` が発生せず、入力・送信できることを合格条件とする。オンラインでの表示と管理画面も確認する。
