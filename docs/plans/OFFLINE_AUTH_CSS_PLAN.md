# ログイン・新規登録画面の外部フォント依存解消計画

**F0～F4 の実施記録は [進捗・検証結果](OFFLINE_AUTH_CSS_PROGRESS.md) を参照。** F4 の物理端末・Windows インストーラによる確認は残っている。 対象は PostgreSQL 版（`GeoCode-Web`）と SQLite 版（`GeoCode-Web-Single`）。SQLite 版では Windows x64、Ubuntu Desktop 24.04 amd64、両 OS のサーバーモード（`-s`）を含む。[原因調査](OFFLINE_AUTH_CSS_INVESTIGATION.md)と [Tauri の重複埋め込み解消後の検証結果](TAURI_ASSET_DEDUPLICATION_PROGRESS.md)を基にする。

## 1. 目的と変更範囲

外部ネットワークに接続できない環境でも、PC・モバイルのログインと新規登録の4画面を、通常の読み込み順で表示できるようにする。閉域 LAN ではサーバーに接続できる状態で、クライアント側の外部通信を遮断して確認する。

現状はローカル CSS が HTTP 200 でも、内部の `@import` で Google Fonts の CSS を取得できないと `link` の `error`、`vite:preloadError` が発生し、画面の遅延読み込みが中断する。Ubuntu の内蔵版では [配信時の文字列除去](../../src/handler/assets.rs#L34-L52)が PC ログインだけに適用される。ここを先に削除すると、旧資材を使用した Ubuntu 版でログイン画面が開かなくなる。

### 両版の関係と改修方針

**PostgreSQL 版を先に修正し、検証した共通フロントの変更を SQLite 版へ同期する。** 両版は別々の Git リポジトリで、配布用の実行ファイルも別々に作る。以下のファイルリンクは SQLite 版を指し、PostgreSQL 版のパスは同版のルートを基準に記す。

- 計画追記時の PostgreSQL 版は `develop` の `c6fc9817`（v1.51.0）。下記4ファイルの SHA-256 は SQLite 版とそれぞれ一致し、PostgreSQL 版の既存 `dist/assets` にある4画面の CSS にも外部参照が残っていた。両版で生成済みファイル名のハッシュは異なる。
- PostgreSQL 版は `src/lib.rs` の RustEmbed が `dist` を埋め込み、`src/handler/assets.rs` の `serve_static_file` が CSS をそのまま返す。外部通信を遮断したクライアントで同じ障害が起こり得る。PostgreSQL 版での実際の再現と修正後の確認は F0・F4 で行う。PostgreSQL 版の Rust 配信処理に Ubuntu 専用の分岐は追加しない。

| 対象 | 変更内容 |
| --- | --- |
| PC の [ログイン](../../src_frontend/frontend/src/views/auth/LoginView.vue)・[新規登録](../../src_frontend/frontend/src/views/auth/SignupView.vue) | `@import url(https://fonts.googleapis.com/css?family=Open+Sans);` を各1行削除 |
| モバイルの [ログイン](../../src_frontend/frontend-mobile/src/views/auth/LoginViewMobile.vue)・[新規登録](../../src_frontend/frontend-mobile/src/views/auth/SignupViewMobile.vue) | 同じ2行を削除。PC 側の修正だけではモバイル用 CSS に残る |
| 資材生成と試験 | 4画面の生成済み CSS を検査し、古い資材の混在・参照の再導入を検出する。配布用の実データで HTTP 応答と画面遷移を試験する |
| SQLite 版の [静的ファイル配信](../../src/handler/assets.rs#L34-L52) | 新しい資材での動作確認後、Ubuntu の PC ログイン専用の CSS 書き換えだけを削除し、全モードで同じ資材をそのまま返す |

以下は維持する。

- 既存の `font-family: "Open Sans", sans-serif` とレイアウト。端末にあるフォントと既存の代替指定を使う。フォント同梱、追加インストール、新しい外部取得は行わない。[管理画面のログイン](../../src_frontend/frontend-admin/src/views/auth/LoginViewAdmin.vue)に同じ参照はなく、変更対象外。
- 両版とも認証・登録 API、パスキー、CSP、HSTS、待受、URL、ユーザー設定、DB スキーマとデータを維持する。PostgreSQL 版は既存のサーバー起動方法・配備構成を使う。
- SQLite 版の [起動モード判定](../../src/config/runtime.rs#L27-L56)と [Ubuntu の Cookie 例外](../../src/auth.rs#L91)を維持する。CSS のために `is_webkitgtk_desktop()` の条件を変えない。
- 既存の Tauri 設定、RustEmbed、地図描画の認定と固定フォント、依存関係、製品バージョン。`build.rs` は[描画互換性の照合対象](../../scripts/render-compatibility/src/main.rs#L114-L130)のため、検査は資材生成工程と試験に置く。

## 2. 実装順と合格条件

### F0　変更前の比較基準を確定する

- [x] 両リポジトリそれぞれの着手時の HEAD、未コミット差分、使用した資材とバイナリの SHA-256、OS・WebView・ブラウザーの版を記録する。SQLite 版の調査時は `support/linux` の `4195dd1` に Tauri 重複解消の作業差分を含む。作業ツリーの既存変更を保持し、変更前後に同じ条件を使う。
- [x] 元の `dist`、既存のインストール、利用者の設定・DB を上書きしない。比較用コピー、専用の出力先、使い捨ての設定・アカウントと新規ブラウザープロファイルを用意する。外部通信を遮断し、ローカルの HTTP 通信は許可する。
- [x] PostgreSQL 版のルートで `node src_frontend/scripts/sync-to-sqlite.mjs` を適用オプションなしで実行し、修正前の差分と衝突を記録する。計画追記時のプレビューでは `src_frontend/frontend/public/licenses.html` に既存の更新候補が1件あった。今回の差分から分離する。
- [x] PostgreSQL 版では専用のテスト DB と変更前の配布相当サーバーを用意し、PC・モバイルで `/index` を開く。閉域 LAN 相当で CSS の応答、外部要求、フォームの表示可否を記録し、SQLite 版の結果から推定した項目と分ける。
- [x] [調査記録の再現条件](OFFLINE_AUTH_CSS_INVESTIGATION.md)と照合する。SQLite 版の旧資材では Windows と `-s` のログイン失敗、Ubuntu 内蔵版の PC ログイン成功と登録画面への遷移失敗を区別する。新規登録は一時設定で許可し、ログインで停止した場合は「未到達」と記録する。オンライン時の日本語表示と認証ヘッダーも比較用に保存する。

### F1　検査と回帰試験を先に用意する

- [x] 追加依存のない Node.js の検査 `node src_frontend/frontend/scripts/verify-auth-css.mjs <資材ルート>` を PostgreSQL 版の [同期対象](../../src_frontend/scripts/README.md#L57-L67)内に用意する。F1 では SQLite 版の試験用コピーにも同じスクリプトを置き、F2 で本反映する。`assets/` の `LoginView-*.css`、`SignupView-*.css`、`LoginViewMobile-*.css`、`SignupViewMobile-*.css` を区別し、各1件の空でないファイルを要求する。ハッシュ値は固定せず、`LoginViewAdmin` は含めない。欠落・複数世代の混在・空ファイル・外部 CSS や外部フォント URL をファイル名と理由付きで報告し、失敗終了する。
- [x] PostgreSQL 版の `tests/windows-frontend-build.test.mjs`・`tests/docker-frontend-build.test.mjs` と SQLite 版の [既存のビルド試験](../../tests/build-frontend-assets.test.mjs)に、正しい4件、旧 CSS、1画面だけの再混入、欠落・重複、引用符・空白・改行・`url(...)` の表記差の試験を追加する。検証用コピーにも検査スクリプトと4画面分の CSS を用意する。先頭の特定文字列に依存しない。検査単体で変更前の資材を拒否し、正常例を受け入れることを確認する。
- [x] PostgreSQL 版では `tests/lib_handlers.rs` の `public_get` を利用し、4資材の HTTP 200、`text/css`、本文と `dist/assets` の一致、外部参照なしを検査する。
- [x] SQLite 版の [HTTP・Cookie 試験](../../tests/desktop_auth_cookies.rs#L168-L211)の CSS 検査を4画面に拡張する。選択した入力ファイルと `/assets/…` の応答について、外部依存なし、HTTP 200、`text/css`、本文のバイト一致を検査する。旧資材では Ubuntu の配信時書き換えが不具合を隠さないよう、入力自体も検査する。
- [x] 本番ビルドの `/index` から通常の操作で進むブラウザー試験を、既存の Playwright を利用して用意する。PC・モバイルの各フォーム、送信と登録画面への遷移、外部フォントへの要求、`vite:preloadError` を記録する。外部アクセスは実際に失敗させる。[別用途の試験にある空 CSS の返却](../../src_frontend/frontend/scripts/measure-map-record-persistence.mjs#L597-L629)、CSS の先読み、応答の書き換え、エラー抑止は使わない。変更前の失敗を確認して F2 に進む。

### F2　外部参照を削除し、資材を再生成する

- [x] PostgreSQL 版で4つの Vue ファイルの `@import` だけを削除する。生成済み CSS は直接編集しない。下表の PostgreSQL 版の経路で新しい資材を生成し、4画面の検査とオフライン表示を確認する。
- [x] [同期手順](../../src_frontend/scripts/README.md#L29-L74)に従って PostgreSQL 版から再度プレビューし、F0 と比較する。対象は Vue 4ファイルと共通検査スクリプト。予定した差分だけで衝突がない場合は `node src_frontend/scripts/sync-to-sqlite.mjs --apply` を使用する。無関係な差分がある場合は一括適用せず、対象ファイルの変更箇所だけを SQLite 版に反映する。`--delete` は使わない。
- [x] 反映後に両版の対象ファイルを照合し、再プレビューで対象差分が解消したこと、既存の無関係な差分と各版固有の製品バージョンが保たれていることを確認する。各ルートの `scripts/`・`tests/`、`src_frontend/scripts/`、Rust、Dockerfile、生成済み `dist` は同期対象外。ビルドへの組み込みと試験は両版で個別に実施し、資材は各版のソースから作る。SQLite 版の Ubuntu 向け配信時書き換えはまだ残す。
- [x] 次の集約箇所から F1 の共通検査を呼ぶ。実行ディレクトリに依存しないパスを使い、失敗時は後続のビルド・配布を止める。

| 経路 | 検査する場所 |
| --- | --- |
| PostgreSQL 版の CI・Docker | `scripts/ci/frontend.sh` と `Dockerfile` の `assets` ステージは `assemble-frontends.sh` を直接呼ぶ。両方で集約直後の `dist` を検査する。Docker には検査スクリプトも明示的に `COPY` し、検査済みの資材だけを Rust のビルドに渡す |
| SQLite 版の [標準の隔離ビルド](../../scripts/build-frontend-assets.ps1#L171-L194)、[Windows 配布](../../.github/workflows/release.yml#L139-L161)、[Ubuntu 準備処理](../../.github/actions/prepare-ubuntu/action.yml#L48-L58) | `Assert-ViewerAssets` と同じ段階で `$output` を検査。`-SkipCargoBuild` でも実行し、出力先だけを検証する `-ValidateOnly` の意味は維持 |
| 両版の [ルート dist 用 PowerShell](../../src_frontend/scripts/frontends-builder.ps1#L98-L113) | `$mainOutput` を既存の配布先の置換前に検査 |
| 両版の [Bash](../../src_frontend/scripts/frontends-builder.sh)・SQLite 版の [Docker](../../Dockerfile#L23-L30) | 集約後にルートの `dist` を検査。[ソース ZIP に収録される](../../src_frontend/template-scripts/build-sources.ts#L130-L144) `assemble-frontends.sh` 単独に未収録のスクリプト依存を持ち込まない |

- [x] 両版の既定の `dist` は別の作業コピーで新規生成する。SQLite 版の CI 相当は新規の `target/` 配下で [README の隔離手順](../../README.md#L500-L526)を使い、`GEOCODE_FRONTEND_DIST` と Tauri の `build.frontendDist` を同じ絶対パスに揃える。両版で対応ソース ZIP とライセンス資料も再生成し、ZIP 内の4ファイルを照合する。
- [x] **SQLite 版で既存資材で直接 `cargo tauri build` する場合に注意。** [Rust 側](../../build.rs#L219-L258)は選択された資材を使用し、Vue の修正を自動反映しない。直接ビルドでは上記の集約時検査も通らないため、実際の埋め込み先を事前に検査し、古い場合は再生成する手順を README に明記する。配布候補は検査済みの入力から作る。
- [x] 既定・CI 相当の双方で4資材の検査に成功し、Ubuntu 内蔵版が書き換えなしの原本を返すこと、外部通信なしの WebKitGTK で PC ログイン・新規登録の両方を表示できることを確認する。**この確認を終えるまでは F3 の例外削除に進まない。**

### F3　SQLite 版の CSS 配信例外を外し、両版の回帰を確認する

- [x] `serve_static_file` の `LoginView-` と `strip_prefix` による分岐だけを削除する。パス検査、MIME、CSP、キャッシュ制御、ダウンロード指定、Worker・Wasm の処理は維持する。テストで CSS のために渡していた例外引数を整理し、Cookie の期待値を決める `desktop_exception` は維持する。
- [x] PostgreSQL 版の隔離コピーで `bash scripts/ci/frontend.sh`、`node --test tests/windows-frontend-build.test.mjs tests/docker-frontend-build.test.mjs tests/sync-to-sqlite.test.mjs` を実施する。既存の PostgreSQL・SQLx 試験環境で `cargo test --locked --release --test lib_handlers -- --test-threads=1` と認証関連試験を実行する。Docker は `assets` ステージと最終イメージの両方を検査する。
- [x] SQLite 版は両 OS で以下を実行する。開発時のファイル参照と配布用の埋め込みを区別する。全体試験と配布用ビルドの出力先は分離する。

```sh
node --test tests/frontend-compat.test.mjs tests/build-frontend-assets.test.mjs tests/frontend-vendor-assets.test.mjs
npm --prefix src_frontend/frontend run test:run
npm --prefix src_frontend/frontend-mobile run test:run
cargo fmt --check
cargo check --locked --all-targets
cargo test --locked --no-fail-fast -- --test-threads=1
cargo test --locked --release --test desktop_auth_cookies --test security_headers --test lib_handlers -- --test-threads=1
```

- [x] SQLite 版の `desktop`・`server`・`router` の各モードで `secure_cookie=true/false` の計6条件を確認する。4資材の本文と MIME は全条件で同じ。Cookie の Secure 属性は Ubuntu 内蔵版だけ従来の例外を適用し、Windows と両 OS の `-s` は保存設定に従う。HSTS は従来どおり保存設定に従う。発行・更新・失効、HttpOnly、SameSite、パス、パスキー設定、設定 JSON が変わらないことを確認する。

### F4　配布物と実画面を確認する

隔離環境の結果と実機での残項目は [F4 の検証記録](OFFLINE_AUTH_CSS_PROGRESS.md)を参照。以下のチェックは実機確認を含む。

新規プロファイルと設定済みプロファイルの両方を使う。ビルド元の `dist` に依存しない環境で、外部通信遮断時とオンライン時を比較する。

| 対象 | 確認内容 |
| --- | --- |
| PostgreSQL 版サーバー | 修正済み `dist` を埋め込んだ release 本体と Docker イメージを専用の PostgreSQL に接続し、実際の配信経路で PC・モバイルの両方を確認。認証・登録設定、管理画面、`/licanses` の対応ソースも確認する。SQLite 版の `-s` とは別に判定 |
| SQLite 版 Windows 通常起動 | MSI・NSIS を専用 VM 等で導入・更新し、実際の WebView2 で初回設定、通常起動、ログイン、地図表示、再起動を確認。CSS の事前挿入なしで前回の未合格項目を再試験 |
| SQLite 版 Ubuntu 通常起動 | deb の導入・更新後に [仮想画面試験](../../tests/ubuntu-desktop-smoke.py)と [WebKitGTK 試験](../../tests/ubuntu-webkit-login.py)を実施。実機でもアプリ一覧から起動し、PC のログイン成功後に認証が維持されること、新規登録画面が開くことを確認 |
| SQLite 版 Windows・Ubuntu の `-s` | 両 OS の配布用本体をそれぞれ直接起動。`-s 127.0.0.1:3000` で内蔵版と区別し、閉域 LAN 相当でも確認。PC・モバイルの配信切替、管理画面、GUI 非起動、正常終了を確認。Windows の直接起動を Ubuntu 上の結果だけで代替しない |

- [ ] 4画面のローカル CSS が HTTP 200、`text/css` で、Google Fonts への要求と `vite:preloadError` は0件。フォームが操作可能で、登録許可時はリンクから新規登録へ遷移し、無効時はリンクが表示されない。自動試験のモバイル表示と実端末での結果は区別する。
- [ ] 認証を利用できる既存の接続条件で、ログイン後の `/account/auth` 200、更新、ログアウト後の 401 を確認する。`-s` の HTTP 接続でブラウザーが Secure Cookie を返さないケースは、表示試験と分けて変更前と比較する。試験のために利用者の設定や Cookie 保護を緩めない。
- [ ] オンライン時も外部フォント要求がなく、日本語・英数字、入力欄、ボタン、狭い画面での折り返しに問題がないことを確認する。管理画面、`/licanses` の対応ソース ZIP・ライセンス、SQLite 版の地図管理の起動も確認する。SQLite 版では [本体](../../src/main.rs)・[地図管理](../../src/tile_manager/desktop.rs)の標準資材0件の試験と配布物サイズを照合する。前回の [実行ファイル検査](../../scripts/verify-tauri-assets.mjs)も行う場合、Vue 修正で変わるソース ZIP に旧版の圧縮物を流用せず、同じ新資材から比較用圧縮物を採取する。

## 3. 記録・切り戻し

実装開始時に `docs/plans/OFFLINE_AUTH_CSS_PROGRESS.md` を作成する。F0～F4 ごとに PostgreSQL 版と SQLite 版を分け、同期前後の差分、使用したソースと資材、実行コマンド、対象モード、成功・失敗・スキップ件数、原因と再試験結果、実機での未確認事項を記録する。実機、仮想画面、検証用ランチャーの結果は分け、認証情報や Cookie 値は記録しない。

4画面の欠落・外部参照、認証や表示の回帰、旧資材の混在があれば配布を見合わせる。SQLite 版の配信分岐の削除後に問題が出た場合は、新資材を維持してまず分岐を戻し、再試験する。全面的に切り戻す場合は F0 のソース・検査・資材・配布物を対応する組み合わせに戻す。SQLite 版の旧資材と例外削除後の本体を組み合わせない。利用者設定・DB・地図の変更は不要。

配布・切り戻しはリポジトリ単位で管理する。PostgreSQL 版は対応する実行ファイルまたはイメージ、SQLite 版は対応する配布物に戻し、片方の切り戻しで他方の作業ツリーを一括同期しない。次回の共通フロント同期時にも4画面の検査を実行する。
