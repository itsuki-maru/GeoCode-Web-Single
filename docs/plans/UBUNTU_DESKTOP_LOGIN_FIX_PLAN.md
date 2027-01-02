# Ubuntu Desktop のログイン不具合修正計画

対象は Ubuntu Desktop 24.04 LTS（amd64）の検証版。実装の基準は `support/linux` の `ceeca86`（v1.21.0 の main 取り込み後）。[Ubuntu 対応計画](UBUNTU_DESKTOP_SUPPORT_PLAN.md)の U5 で見つかった問題を扱う。**L0～L3 は実施済み。L4 は配布候補と隔離環境での確認まで完了し、Ubuntu Desktop 実機での受入を残す。** 全体試験の初回失敗と再実行を含む結果は[段階別の進捗記録](UBUNTU_DESKTOP_SUPPORT_PROGRESS.md)を参照。

## 1. 目的と根拠

初回設定で保存される `"secure_cookie": "true"` のまま、Ubuntu のアプリ画面でパスワードログイン、地図表示、セッション更新、ログアウト、再ログインができるようにする。Windows 版と全 OS のサーバーモードは現在の設定と動作を維持する。

| 確認環境 | 確認済みの事実 |
| --- | --- |
| Ubuntu 実機、配布した v1.20.0 検証版 | 既定設定ではログインできず、設定 JSON の `secure_cookie` を文字列 `"false"` に変更するとログインできた。実機の HTTP ステータスと WebKitGTK の版は未採取 |
| WSL Ubuntu 22.04.5、WebKitGTK 2.50.4、libsoup 3.0.7 | ダミー Cookie の試験で `localhost` と `127.0.0.1` はどちらも `window.isSecureContext === true`。HTTP で `Secure` 付きの Cookie だけが再送されなかった |
| 同上、v1.20.0 の配布バイナリを `-s` で起動し WebKitGTK から比較 | `POST /account/token` はどちらも 200。`GET /external-site-url`、`GET /account/auth`、`POST /account/refresh` は `"true"` で各 401、`"false"` で各 200 |

[パスワードログイン](../../src_frontend/frontend/src/views/auth/LoginView.vue)は認証後に保護 API を呼ぶ。今回の原因は、HTTP の `localhost` で WebKitGTK が認証 Cookie を次のリクエストに送らず、ログイン状態を維持できないことと判断する。JavaScript のセキュアコンテキスト判定と Cookie の送信条件は別に検証する。[WebKit の報告](https://bugs.webkit.org/show_bug.cgi?id=281149)と[ループバック向け修正の適用範囲](https://github.com/WebKit/WebKit/pull/61338)も参照。後者は Cocoa 版限定のため、Ubuntu での解消は前提にしない。

## 2. 変更範囲

**認証用の `access_token` と `refresh_token` に限り、次の条件がすべて成立するプロセスで `Secure` 属性を付けない。** それ以外では `CONFIG.secure_cookie` をそのまま使用する。

1. 配布対象の Rust ターゲットが `x86_64-unknown-linux-gnu`。Ubuntu の版を実行時に推測しない。同ターゲットでビルドした他の Linux でも条件が揃えば適用される。
2. [起動モード](../../src/launch.rs)が引数なしの `LaunchMode::Desktop`。初回セットアップ完了直後と、設定済みの通常起動の両方を含む。
3. アプリが指定する内蔵サーバーの待受が `127.0.0.1:3000`、メイン画面の URL が `http://localhost:3000/index`。いずれかが変わった場合は例外を適用しない。

| 起動条件 | 設定 `"true"` の認証 Cookie | 設定 `"false"` の認証 Cookie |
| --- | --- | --- |
| 上記3条件を満たすデスクトップ | `Secure` なし（今回の変更） | なし（従来どおり） |
| Windows デスクトップ、その他の対象外環境 | `Secure` あり | なし |
| 全 OS の `-s`、`-s 127.0.0.1:3000`、別ポート・別アドレス指定 | `Secure` あり | なし |
| 起動設定を初期化せずルーターを利用する場合 | 従来の設定元に従い `Secure` あり | なし |

`local-tiles gui` で初期設定しても保存値は既定の `"true"` のままとし、後から本体を起動したときにモードを判定する。CLI、ワーカー、パスキー保守コマンドには例外を設けない。

### 保つべき境界

- 判定には起動時にアプリが決めたモード・待受・URL を使う。リクエストの `Host`、`Origin`、転送ヘッダー、User-Agent、接続元 IP から例外を有効にしない。待受アドレスだけで判定すると同じアドレスの `-s` にも適用されてしまう。
- 適用単位は内蔵サーバーのプロセス。同じ待受に通常ブラウザーから接続した場合も対象になる。Cookie は[ポート別には隔離されない](https://www.rfc-editor.org/rfc/rfc6265.html#section-8.5)。待受をループバックに固定し、`Domain` は付けず、許可オリジンを広げない。外部公開・リバースプロキシでの運用は従来どおり `-s` と HTTPS を使う。
- `HttpOnly`、`SameSite=Strict`、有効期間、Cookie 名、`Path=/`（アクセス用）と `Path=/account/refresh`（更新用）を維持。削除時も同じ属性とパスで `Max-Age=0` を返す。トークン検証・失効、CSP、CORS、Origin 検査は変えない。
- [HSTS](../../src/middleware/security.rs)、[パスキーの設定検証](../../src/passkey/startup.rs)・[一時 Cookie](../../src/passkey/flow.rs)、[公開ライブ地図の閲覧 Cookie](../../src/handler/live_map.rs)は従来の設定に従う。パスキー認証完了後の共通トークン対は修正対象。WebKitGTK でのパスキー機能拡張は今回の対象外。

## 3. 実装順と合格条件

### L0　マージ後の再現と回帰試験の準備

- [x] `ceeca86` を基準に、使い捨ての HOME・DB・テストユーザーで初回設定と再起動を再現する。WebKitGTK から `http://localhost:3000` へ接続し、設定値と認証前後のステータスを比較する。既定値で再現しない場合は OS・WebKitGTK・libsoup の版と応答属性の差を先に調べる。修正前の不具合を検出する試験を用意してから実装する。
- [x] Windows 通常起動と両 OS の `-s` で、認証 Cookie の属性と HSTS の有無を変更前の基準として記録する。設定全文、パスワード、トークン、Cookie 値は記録しない。

### L1　起動時に認証 Cookie の適用範囲を確定

- [x] [src/config/runtime.rs](../../src/config/runtime.rs) の既存 `initialize` をサーバー用に維持し、デスクトップ用の初期化関数を追加する。共通の初期化処理で `RuntimeSettings` に認証 Cookie 専用の判定結果を保持する。未初期化時の例外は無効。`OnceLock` の一度限りの初期化と従来の設定値の検証を維持する。
- [x] [src/main.rs](../../src/main.rs) の `complete_setup` と設定済みデスクトップの起動箇所で同じ関数を使用する。実際の待受・画面作成に使う `SERVER_ADDR`・`WINDOW_URL` を渡す。`run_server_mode` の初期化経路は維持し、`passkey::check_config` と CSP・ルーター初期化の順序を変えない。
- [x] [src/init.rs](../../src/init.rs) の既定値・保存・旧設定の補完、`CONFIG.secure_cookie`、環境変数に変更を加えない。既存設定の `"true"` と `"false"` を保持し、不正値も例外で隠さない。

### L2　認証 Cookie の発行・更新・削除を統一

- [x] [src/auth.rs](../../src/auth.rs) の `build_cookie_strings` と `with_cleared_auth_cookies` で同じ判定関数を呼ぶ。個別ハンドラーや HTTP 応答全体で `Set-Cookie` を書き換えない。
- [x] パスワード、TOTP 完了、パスキー完了、更新、ログアウト、パスワード変更等で共通の発行・削除関数を通る経路を点検する。既存の発行タイミングと、認証失敗時にトークンを発行しない動作を維持する。Vue の認証処理と接続 URL は維持する。
- [x] L0 で追加確認したオフライン時の CSS 読み込み失敗にも対処する。同じ起動条件のときだけ、[静的ファイル配信](../../src/handler/assets.rs)でログイン画面の CSS 先頭にある Google Fonts の読み込みを省略する。Windows と `-s` の配信内容を変えない。

### L3　自動試験

- [x] 条件表を単体試験にする。別ポート、非ループバック、異なる URL・HTTPS、初期化なし、同一待受の `-s` を含める。`SETTINGS`・`CONFIG`・パスキー設定を切り替える結合試験は [既存の子プロセス方式](../../tests/security_headers.rs)で分離する。[共通テスト設定](../../tests/common/mod.rs)の `"false"` だけで合格させない。
- [x] 発行・更新・削除時に **2本の `Set-Cookie` を個別に** 検査する。誤パスワード、TOTP 完了前、ログアウト後の失効も確認する。Windows・`-s` では設定の両値で変更前の属性と一致し、ヘッダーを差し替えても例外が有効にならないことを確認する。
- [x] Ubuntu の通常起動で `"true"` のときも、HSTS・パスキーの一時 Cookie・公開ライブ地図の閲覧 Cookie が変更前の属性を保つことを確認する。初回設定後と再起動後に JSON の `secure_cookie` が変わらず、同じ設定を使う次のプロセスに例外が引き継がれないことを検査する。
- [x] [Ubuntu 起動試験](../../tests/ubuntu-desktop-smoke.py)の一時 HOME と Xvfb を利用する。初回・再起動ともに **実際の WebKitGTK の Cookie 自動送信** で下表を検査する。ログイン画面の操作は本体で確認し、更新を明示的に呼ぶ自動試験には必要に応じて同一オリジンの試験専用 WebKitGTK ビューを使う。手動の Cookie 転送や `/health-check` の成功だけでは合格にしない。
- [x] 同じ HOME・同じ `127.0.0.1:3000` で本体終了後に `-s` を起動し、`"true"` なら `Secure` が付くことを HTTP 応答で確認する。`-s` の HTTP 接続に対し、WebKitGTK でのログイン成功は合格条件にしない。
- [x] 両 OS で `cargo fmt --check`、追加した試験、`account_security`、`password_login_policy`、`handler_sqlite`、`passkeys`、`security_headers` を実行後、`cargo test --locked --no-fail-fast -- --test-threads=1` で回帰を確認する。

| デスクトップの確認順（TOTP 無効の試験アカウント） | 期待結果 |
| --- | --- |
| `POST /account/token` | 200、`success=true`、`totp_required=false` |
| `GET /external-site-url`、`GET /account/auth` | 両方 200。地図が表示され、ログイン画面に戻らない |
| `POST /account/refresh` を明示実行し、再度 `GET /account/auth` | 両方 200。更新用 Cookie も自動送信される |
| `POST /account/token/disable` 後に認証確認と更新を再試行 | ログアウトは 200、認証確認・更新はともに 401。その後に再ログインできる |

### L4　配布候補と実機受入

- [x] 修正を含む `.deb` を再作成し、ビルド識別子と SHA-256 を記録する。[実機手順書](UBUNTU_DESKTOP_MANUAL_VERIFICATION.md)の B2 にログイン・更新・ログアウトの確認を追加し、旧版のパッケージ名・ハッシュを流用しない。
- [ ] Ubuntu Desktop 24.04 amd64 実機で、新規セットアップ直後と再起動後に既定値で確認する。既存ユーザーのアップデートも確認し、再起動時にログイン状態が残っていればログアウトしてから再ログインする。モナコの地図生成・表示まで進める。
- [x] Windows WebView2 で既定のログイン・更新・ログアウトを確認する。Linux／Windows の `-s` と内蔵サーバーの試験結果を分けて[進捗記録](UBUNTU_DESKTOP_SUPPORT_PROGRESS.md)に追記する。WSL・コンテナでの成功と実機の合格も分ける。

## 4. 暫定設定からの復帰と切り戻し

暫定回避のために `"true"` から `"false"` に変更した実機は、**修正版の検証時に** アプリとサーバーを終了し、現行設定を退避して `~/.geocode-web-single/geocode-web-single.env.json` の `secure_cookie` だけを元の文字列 `"true"` に戻す。古い設定ファイル全体を上書きしない。`"false"` のままの成功は修正の証明にならない。HTTP サーバー用に意図して `"false"` としている設定とは区別できないため、自動移行は行わない。

Windows または `-s` の属性差、設定の意図しない変更、ループバック外への例外適用が見つかったら配布を止める。修正を独立したコミットにまとめ、その変更だけを戻して再ビルドする。認証修正に DB・設定形式の移行は設けず、既存 DB・地図データは保持する。
