# 認証画面の外部フォント依存解消　進捗・検証記録

[実装計画](OFFLINE_AUTH_CSS_PLAN.md)に沿い、PostgreSQL 版（PG）と SQLite 版（Single）の結果を区別する。2027-01-02 着手。ビルド・試験は専用の作業コピー、試験用 DB とプロファイルを使用する。利用者のインストール、設定、両ルートの `dist` は置き換えない。

**F0～F3 完了。F4 は配布候補の生成と隔離環境での試験が完了し、[実機確認](#実機での残確認と配布時の注意)が残る。** 外部遮断時に両版の PC・モバイルでログイン・登録画面を確認した。Windows の通常画面とサーバーモードは利用者のプロファイルに触れない検証用ランチャーを使用した。

## F0　比較基準

- PG v1.51.0 は `c6fc9817754898a6013f38ee7a253c94ae9ed49f`。着手時 `main`、利用者が同一 HEAD の `fix/login-import-css` に切り替えたことを編集前に確認。Single v1.21.0 は `support/linux` の `9ed6783430c9eb6b3488b3c485dae9ab7bdac6c8`。両方とも開始時の `git status -sb` に変更なし。`git archive HEAD` で両版を分離した。
- `node src_frontend/scripts/sync-to-sqlite.mjs` のプレビューは追加0・更新1・削除0・変更なし979。`src_frontend/frontend/public/licenses.html` が従来の更新候補。今回の同期対象から除外する。
- 両版の4つの Vue は同一、各 `dist/assets` の4件すべてに Google Fonts の参照あり。以下は変更前の SHA-256。Vue は両版共通。

| 対象 | SHA-256 |
| --- | --- |
| PG `LoginView-CLfPe8Ku.css` | `0fa457f34a9a6e5bb82ff179663fa6e9a2de718ec1a3ca54816d93ba3fa399ab` |
| PG `LoginViewMobile-DVJgAUQR.css` | `46c05bdfc100d32464647423e295756316410e4582f6fec3ab8ede952c1c50e3` |
| PG `SignupView-vTxT4mrf.css` | `055850625585622a87c756e38ec4911cdc0f2f562775997895401735bbb2e4b4` |
| PG `SignupViewMobile-CBquJ5Wj.css` | `412447d7e11df227f0cb75614517fdbaa656de24fad229f3eb1970223179eb58` |
| Single `LoginView-Ba_Xumcl.css` | `ed59872a06c810b584e034bcdf4664f4a531fb6e70de9d5d74222c1a0b50f75e` |
| Single `LoginViewMobile-DPe6cJxZ.css` | `dc3004ee597f6713caa01fa50396d513ab72282a4cf0e82f731d471a912db239` |
| Single `SignupView-D0frG33c.css` | `71e747c7a79c61e399b572baa3cdfeaf42c96ec3fc9d4079f7c16f27d18b7f0f` |
| Single `SignupViewMobile-C3Dl03b0.css` | `67934aac1c5e213b12cdc500fd22ba8d9929bd71542f987da67386990e4a2704` |
| 共通 `LoginView.vue` | `a621ff36f92c33ca91699e106ebab566b1dc2330cdf05b5ed4f4d2871869ac11` |
| 共通 `SignupView.vue` | `5865187b90812752d3864c6a77ef374f50b55c6a753656d70f52ecb1d7f34821` |
| 共通 `LoginViewMobile.vue` | `e46fdb98dbe1bf97042be63c38ac87c0ca8b721babc6b7abb7b7fa700e959e13` |
| 共通 `SignupViewMobile.vue` | `499d48749965f220a23b1e79cf929b6d697745a8a491cbdb0b3841500f2d9e4e` |
| PG 既存 release exe | `74d5b745438dc3b84188eff0968a00cdede50730d670cb9bd78ff5b412132994` |
| Single E4 CI exe | `7fd0a674864ac1b1a5ce2ea3eac375a6780f05b7f671735d652696c51276d91a` |
| Single E4 CI deb 内の本体 | `9779564d8e5c8002323497412212a57f0af2d1cadd65bef2b3e3d5fa52a120fa` |

### Single の変更前

[調査時の実測](OFFLINE_AUTH_CSS_INVESTIGATION.md)のログを再検査。Windows 11 build 26300、Chrome 159.0.8154.113・Edge 159.0.4402.78 の計20条件、Wry 0.53.5 / WebView2 159 の6条件、Ubuntu 24.04 / Xvfb / WebKitGTK 2.52.6 の16表示と Vite 出力4件の期待値が一致。外部遮断時、旧 CSS は HTTP 200 かつ `text/css` でも Windows WebView2 と Ubuntu `-s` で PC・モバイルともログイン表示失敗、登録は未到達。Ubuntu 内蔵は PC ログインのみ表示し登録遷移で失敗。過去ログの Windows `-s` は推定であり直接起動の合格に含めない。

旧 deb の本体ハッシュを再照合し、一時 HOME で `-s 127.0.0.1:32746` を起動。Chrome の新規プロファイルで `/index` にアクセスし、外部だけを遮断。PC・モバイルともログイン CSS は 200 / `text/css`、各1件の `fonts.googleapis.com` 要求と `vite:preloadError` でフォーム未表示、登録未到達を再現した。

### PG の変更前

検証専用 PostgreSQL 17 に現行のマイグレーションを適用し、既存 release exe のコピーを `127.0.0.1:38175` で起動。`/index` は 200、HSTS は `max-age=31536000; includeSubDomains`。4件の CSS とも 200 / `text/css` で上記ハッシュと一致。登録許可、Chrome 159 の PC・モバイルとも、外部遮断時は各1件の Google Fonts 要求と `vite:preloadError` が発生してフォーム未表示、登録は未到達。通常通信時は両方で日本語のログイン・登録ボタンとフォームを確認し、横にはみ出さず、入力欄の計算済みフォントは Arial。外部要求が各1件あり、新試験の外部参照なしの条件では不合格。旧サーバーは終了した。

## F1　先行試験

- PG に `src_frontend/frontend/scripts/verify-auth-css.mjs`、Single は試験コピーのみに同一ファイルを配置。管理画面を除いた4種類を数え、空・重複・欠落・外部参照を拒否する。両版の旧 `dist` を各4件のファイル名と理由付きで拒否（終了1）。
- PG `tests/docker-frontend-build.test.mjs` と Single `tests/build-frontend-assets.test.mjs` の単体試験は計2件合格。親への一時書込みが初回 EPERM のため権限を得て再試験した。ローカルのみ、管理画面除外、1件ずつの再混入、引用符・改行・大文字・コメント・プロトコル相対 URL 等を確認。PG の Docker / CI と PowerShell 組込試験は未実装の段階で想定どおり2件失敗。
- PG `tests/lib_handlers.rs` に HTTP 試験、Single `tests/desktop_auth_cookies.rs` に全モード共通の4資材照合を追加。`cargo test --locked --offline --test desktop_auth_cookies -- --test-threads=1` は Windows・Ubuntu とも旧 `LoginView-Ba_Xumcl.css` の外部参照で各1件失敗（想定どおり）。CSS 専用引数は試験変更時に整理し Cookie の判定は維持した。
- 両版 `node tests/offline-auth-css.browser.mjs <URL>` は既存 Playwright を使用。PC と Pixel 5 相当を別プロファイルで操作し、外部通信を失敗させる。`--no-signup` は登録禁止、`--login` は専用の使い捨てアカウントで送信・更新・失効、`--online` はブラウザー側で外部通信を許可する条件。CSS の事前挿入・置換・エラー抑止は行わない。

## F2　資材再生成・同期

PG の `fix/login-import-css` で Vue 4か所の `@import` と直後の空行のみ削除。PowerShell と Bash、CI、Docker の集約結果に検査を追加した。同期プレビューは追加1（検査）・更新5（Vue 4件と既存 `licenses.html`）・削除0・変更なし975。衝突なし。`--apply` は使わない。

依存準備では Windows の隔離 npm キャッシュ不足と Ubuntu の `@ffmpeg/types` キャッシュ不足を確認。Windows はホストの既存キャッシュ、Ubuntu はロックファイルに従った `npm ci` で解消。既存の FFmpeg 対応ソースを再利用する経路は `GEOCODE_FFMPEG_SOURCE_DIR` を指定した。

### PG 資材と限定同期

- Windows `src_frontend/scripts/frontends-builder.ps1` による新しい `dist` で検査成功。対応ソース ZIP の Vue 4件は変更後の原本と一致し、ライセンスと FFmpeg 対応ソースも確認。API の初期値・未認証応答だけを用意した隔離 HTTP サーバーで本番資材を配信。Chrome の PC・モバイルでログイン → 登録 → ログインが成功し、CSS 4件は 200 / `text/css`、外部通信と preloadError は0件。実バックエンドの結果は別に記録する。
- PG の最初の Windows ビルドはフロント完了後、SQLx が検証 DB に接続できず失敗（10061、派生エラーを含む）。ローカルの検証 DB を再確認し、WSL の待機セッションを維持して Rust 部分を再実行。 再試験で release 本体の生成に成功。
- F0 の元ファイルの SHA-256 と変更行を確認し、PG から Single に Vue 4件と検査スクリプトだけをコピーした。5件のハッシュは両版で一致。再プレビューは追加0・更新1・削除0・変更なし980。`licenses.html` だけが従来どおり候補に残る。各製品のバージョンを維持。両版のビルド経路と試験は個別に編集した。
- Single `scripts/build-frontend-assets.ps1` では `Assert-ViewerAssets` 直後に同じ検査を組み込み、`-ValidateOnly` は従来どおり出力先のみ確認。直接ビルド時の再生成・検査・Tauri と Rust の入力一致を [README](../../README.md) に追記した。

### Single の例外削除前の確認

Windows `./scripts/build-frontend-assets.ps1 -SkipCargoBuild -OutputRoot target/f-check/assets` と Ubuntu `bash src_frontend/scripts/frontends-builder.sh` の検査が成功。両 ZIP とも4件の Vue は改行を正規化して原本と一致。PG 版 PowerShell 出力を含む3経路の CSS は同じハッシュになった。

| 生成物 | SHA-256 |
| --- | --- |
| `LoginView-BLg9yUeL.css` | `0ca7c37095650f16a01d9f8f4152bf6898240540107792ad985d4d8acbaf36ea` |
| `LoginViewMobile-BrCipCMy.css` | `3e50e9b147e0e12b724c9892366a02187a6044cc4c3beffcec2816b2fc97c40b` |
| `SignupView-CuO--a6m.css` | `53e07824b7ddb13dfa21792ead29b5166c61b882c701870576906d280d431343` |
| `SignupViewMobile-BCeGKC7C.css` | `26e59fe5f77b3c7c7c8e024d361c93ee31490630d1ccaacb3c9c9e0105f8d6cd` |
| PG Windows 対応ソース ZIP | `110b5816d76ead74ac8fba3710d0973714e54c19fca539fecae4990b37b55c24` |
| PG CI・Compose 相当の配信ソース ZIP | `a07ebb8cb0eb23019d0001d8c2c97686c63666c6373ec1ba1ce950ec904c706b` |
| Single Windows 対応ソース ZIP | `0f9cf3f785d4f66ce8d256e2bbf5b2eaebf204078abb1bfc057a83297dfa5cb9` |
| Single Ubuntu 対応ソース ZIP | `39f1b4b72b8e7d305017b83f15616eb67413eebefa974d4ea3568caa5c970bf2` |

Ubuntu の `cargo build --release --locked --offline` 本体で、書き換え処理がまだある状態を確認。Ubuntu 24.04 の `docker run --network none`、Xvfb、専用 HOME で設定・再起動し、実アプリの内蔵 HTTP に WebKitGTK から直接アクセスした。PC とモバイル UA のログイン → 登録が計4画面とも成功。外部フォント・preloadError は0件、CSS は 4/4 が 200・`text/css`・原本一致。既存の WebKit ログインと認証ヘッダー試験も成功。ここで F3 の削除条件を満たした。

## F3　配信例外の削除と回帰試験

Single `src/handler/assets.rs` から PC ログイン用 `strip_prefix` 分岐だけを削除。モード判定・Cookie 例外、認証、CSP、HSTS、キャッシュ、配布資材・地図の認定方法、依存関係を変更していない。PG の本番 Rust に変更なし。

### PG

- `bash scripts/ci/frontend.sh` 成功。PC 1,545、モバイル 948、管理 232、テンプレート 1,728、合計 4,453 件合格。CI の資材検査合格。
- `node --test tests/windows-frontend-build.test.mjs tests/docker-frontend-build.test.mjs tests/sync-to-sqlite.test.mjs` は Windows で 35/35 合格。CSS 異常時に前の配布先を維持し、Cargo に進まないことを含む。
- 検証 DB への接続を維持し、`cargo build --locked --offline --release --bin geocode_web` の再試験成功。`cargo test --locked --offline --release --no-fail-fast --test lib_handlers --test account_security --test native_form_auth --test password_login_policy -- --test-threads=1` は初回 28 件合格、1件失敗。追加した CSS 試験は成功。既存の `security_middleware_rejects_foreign_origin_and_adds_headers` が開発専用の `http://localhost:5173` に対して release でも 200 を期待していた。`src/middleware/security.rs` は `debug_assertions` が有効なときだけ特別に許可し、release は拒否する。試験側だけを更新し、release で 403、同一オリジンでは 200、`SAMEORIGIN` と `frame-ancestors 'self'` を要求。開発時は従来の許可条件を検査する。 修正後の `lib_handlers` は debug・release とも 11/11 合格。release の認証3スイートと合わせて29件合格。

### Single

- 両 OS の `cargo fmt --check`・`cargo check --locked --offline --all-targets` 成功。Ubuntu CI 相当の `scripts/build-frontend-assets.ps1 -SkipCargoBuild` による新規生成も成功し、Bash 経路と同じ CSS とソース ZIP を確認。
- `node --test tests/frontend-compat.test.mjs tests/build-frontend-assets.test.mjs tests/frontend-vendor-assets.test.mjs` は Windows 19 合格・0失敗・1スキップ（ファイルリンク作成権限）、Ubuntu 20/20 合格。
- `npm --prefix src_frontend/<frontend または frontend-mobile> run test:run` は両 OS の初回で PC 1,541 合格・4失敗、モバイル 944 合格・4失敗。いずれも `edit-form-input.spec.ts`。作業コピーで `VITE_IP_ADDRESS` を指定しなかったため、`/marker/update/one` の先頭に `undefined` が付いた。CI に合わせ接続先を空文字、`VITE_ASSET_PATH=/assets/` として再試験。Ubuntu は PC 1,545/1,545、モバイル 948/948 合格。

Windows の隔離コピーにも CI と同じ値を `.env.test.local` で明示し、PC 1,545/1,545、モバイル 948/948 合格。環境設定は作業コピー内に限定した。

### Single の Rust 試験

`cargo test --locked --offline --no-fail-fast -- --test-threads=1` の全体試験では開発用の既定 `dist`、別の release 試験では CI 相当の検査済み資材を使用した。配布物は全体試験の debug 出力と分離した。親テスト内で再実行される子プロセスは重複集計していない。

| OS | 全体の合格 | 失敗 | 既定の ignore | release 合格 | release 失敗・除外 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Windows x64 | 1,034 | 0 | 16 | 11 | 0 |
| Ubuntu amd64 | 1,012 | 0 | 14 | 11 | 0 |

`cargo test --locked --offline --release --no-fail-fast --test desktop_auth_cookies --test security_headers --test lib_handlers -- --test-threads=1` は両 OS で各11件合格、失敗・除外0。`desktop_auth_cookies` の子プロセスは親1件として集計。両 OS で desktop・server・router と `secure_cookie=true/false` の組み合わせ各6条件を実行し、4件の CSS 配信、Cookie の発行・更新・失効と各属性、HSTS、パスキー設定、設定 JSON の不変性を確認した。両 OS の本体と地図管理で `desktop_context_has_no_embedded_frontend` にも合格した。

## F4　配布物と実画面

### PG のサーバー

- Windows release 本体の SHA-256 は `764dc67f0c6b4506f750ed7e5fd40c852169519ce261900d718481a5cdb33f25`。既存の起動オプションで `127.0.0.1:38175` に限定し、空のテスト用ディレクトリから起動。変更前と同一の HSTS、4件の CSS はすべて 200 / `text/css`、埋め込み入力と一致した。
- `docker build --target assets` と `--target runtime` 成功。初回は公開ビルド引数なしで起動したため `/undefined/app-init` が 308、ログインは表示されたが登録リンク検査に失敗した。`docker-compose.yml` と同じ `--build-arg VITE_IP_ADDRESS= --build-arg VITE_ASSET_PATH=/assets/` で両ステージを再ビルド。`assets` 内の検査に合格し、最終イメージ `sha256:2d0d64695b96bb81f0bc2c8531e8fdd5417d466e3ed5c9d04df5c39c53a89b42` を専用ネットワークと別の PostgreSQL 17 で起動した。`/app-init` は 200、登録リンクが表示された。最初の問題は Vite が API 用の値を受け取っていない場合の挙動で、両ビルドで CSS は読めていた。接続設定の既定値は今回変更していない。
- Chrome の外部遮断条件で release と Compose 相当の最終イメージ、Edge の通常通信条件で release を確認。PC・モバイルともログイン → 登録 → ログインの後に送信、`/account/auth` 200 → 更新 200 → 再認証 200 → ログアウト 200 → 401。外部フォント・preloadError は0件、日本語のボタン表示と横幅、入力操作に問題なし。release は登録禁止でも両表示のリンク非表示と認証を確認。`/admin`、Secure・HttpOnly、`/licanses` のソース ZIP 2件とライセンスを両サーバーで確認し、ダウンロードしたフロント対応ソース内の Vue 4件も照合した。

### Single の配布候補

`GEOCODE_FRONTEND_DIST` と Tauri の `build.frontendDist` に同じ検査済みの絶対パスを指定。`cargo tauri build --config <検証用設定> --bundles nsis,msi` または `--bundles deb` で生成した。比較元は [E4 の CI 相当](TAURI_ASSET_DEDUPLICATION_PROGRESS.md)。数値はバイト。配布作業・実機へのインストールは行っていない。

| 対象 | E4 | 今回 | 今回の SHA-256 |
| --- | ---: | ---: | --- |
| Windows exe | 253,923,840 | 253,923,328 | `6d451fd775bd25d5bff1d8c579d43d8c8e29b1c6a994ca251afaa2cb785f6eeb` |
| MSI | 178,192,384 | 178,192,384 | `7928e8e7be6b8913f85051f14c601ea01fd7c50042f20ec446ab6c9a8974282f` |
| NSIS | 162,652,283 | 162,654,359 | `2f5736e3c8f393dda89067ebe85b5249d157c043bed237866e59b2da25e935e1` |
| deb | 180,071,342 | 180,077,484 | `a33e6b28ef57dfc4dfd3c8de2a8ea7cd68d9cb91c88faa03f02080e8ac4ddf0a` |
| deb 内の本体 | 266,127,624 | 266,126,616 | `991642773fae1b60f0e8b3243139b6f7f16d46887f27aec01d4e7a25290b7f90` |

両本体の `local-tiles build-info --json` で3系列とも認定済みを確認。MSI の File テーブルの exe サイズも一致した。旧 ZIP の圧縮データを使うバイナリ検査は行っていない。

### Single Windows

- 同じ release ライブラリと埋め込み入力を使い、設定先を一時領域にした検証用ランチャーを非表示デスクトップ上で使用。実 WebView2 の新規プロファイルで初回設定 → 登録禁止でログイン → 登録許可の再起動 → 登録画面からログインに戻って送信 → 地図表示を確認。3回の起動でフォント要求、CSS 読み込みエラー、preloadError はすべて0件。送信と認証更新が 200、ログアウト後は 401。事前の CSS 挿入なし。モナコは z14～17 の描画、タイル再利用と再起動を確認。
- `-s 127.0.0.1:3000` は Windows の Known Folder が試験用 HOME を指さなかったので、配布 exe に実データを読ませず同じ隔離ランチャーで確認。PC・モバイル、4 CSS の MIME・本文一致、`/admin`、`/licanses`、Worker・Wasm、Cookie / HSTS の設定別の挙動と Ctrl+C 正常終了を確認。Chrome の外部遮断時に登録許可・禁止、Edge の通常通信時に登録許可を確認。計6条件でフォームと認証・更新・失効を確認した。
- 地図管理は LocalAppData が専用領域に収まることを確認したうえで配布 exe を直接起動。最初は検証用の WebView2 接続で失敗した。ページ生成後の待機を加えた再試験で初期設定、Leaflet、インポート画面と終了コード0を確認した。

### Single Ubuntu

- `docker run --network none`、Ubuntu 24.04 amd64、Xvfb、GTK 3.24.41、WebKitGTK 2.52.6 で E4 の deb → 今回の同一バージョンの deb を `dpkg -i` で導入した。新規 HOME と設定済み HOME で [デスクトップ試験](../../tests/ubuntu-desktop-smoke.py)と [WebKitGTK 試験](../../tests/ubuntu-webkit-login.py)に合格。Tauri のログインは送信後 `/account/auth` が 401 から 200 になり、地図に遷移。設定ファイルのハッシュと DB のファイル識別子を保持。`.desktop` 経由・直接起動・再起動でブラウザー起動は0回。内蔵の Cookie は Secure なし、HSTS あり、同じ保存設定の `-s` では両方あり。
- 更新試験のモナコ工程は初回に検証用 `auth.py` が未配置、補完後は E4 の古いソース ZIP ハッシュを参照し停止。新しい埋め込み入力からマニフェストを生成（WSL の Python に合わせて `hashlib.sha256` を使用）し、初めから再実行して全工程合格。ライセンス、対応ソース、管理画面、モナコの事前生成58件・再利用58件、未生成分を含む PNG 59件が E4 と同一、2回のセッションで z14～17 の表示に成功。
- deb 内本体の内蔵サーバーに WebKitGTK から接続して登録許可時の4画面を再確認。CSS は 4/4 で 200 / `text/css` かつ埋め込み原本と一致、フォント要求・preloadError は0件。
- 導入した `/usr/bin/geocode_web_single` と同じハッシュの本体を一時 HOME で `-s 127.0.0.1:3000` 起動。Chrome の外部遮断時の登録許可・禁止と Edge の通常通信時の登録許可で、PC とモバイルの計6条件に合格。送信、認証、更新、再認証、失効は各 200、失効後 401。加えて外部接続とホストへの公開がない Docker 内部ネットワークでサーバーとクライアントを分けた。別コンテナの WebKitGTK で PC・モバイルのログイン → 登録を確認し、外部要求・preloadError は0件。別ホストからの試験は画面表示のみ。

### 最終照合

- 両版の `git diff --check`、追加した JavaScript の構文検査、Vue 4件の削除範囲を確認。Vue・検査・ブラウザー試験・PowerShell / Bash の共通8ファイルは両版でバイト一致した。最終同期プレビューも F0 からの `licenses.html` 1件のみ。両版のルートにある既存の認証 CSS は F0 とハッシュ一致。
- Playwright の成功ログ20件（PG 8、Single Ubuntu 6、Single Windows 6）を再集計し、全件の外部スタイル要求・preloadError が0、更新は 200、失効後は 401 であることを確認した。ログの集計に実機未確認分は含めていない。
- 専用の DB・コンテナを停止し、一時プロファイルとビルド用作業コピーを片付けた。検証候補は Single の `target/f-check/F4-win-ci/` と `target/f-check/F4-linux-ci/`、検査済みの Windows 用資材は `target/f-check/assets/` に残した。`target/` は Git 管理外である。

## 実機での残確認と配布時の注意

- Windows の MSI・NSIS をクリーンな VM または専用端末で新規導入・更新し、本体を通常起動後に `-s 127.0.0.1:3000` でも直接試す。実ユーザーのプロファイルでのインストールや起動は今回行っていない。
- Ubuntu Desktop の物理端末でアプリ一覧から起動し、登録許可時のリンク・ログイン後の地図・再起動を確認する。自動試験でのモバイルは User-Agent 切り替えまたは Playwright の端末エミュレーション。実スマートフォンでの操作・日本語の折り返しも確認する。
- **既存の両ルートの `dist` は変更前のまま。** 直接 `cargo build` や `cargo tauri build` する前に各版の資材を再生成する。特に旧 CSS と F3 後の Ubuntu 本体の組み合わせは避ける。Single は [README の隔離手順](../../README.md)を使用し、PG は CI または Compose の公開ビルド引数で生成して Rust 側も再ビルドする。
- 配布時は [切り戻し方針](OFFLINE_AUTH_CSS_PLAN.md)どおり、両版のソース・資材・実行ファイルの対応を保つ。いずれかの画面に外部要求・読み込みエラーや認証回帰があれば配布を見合わせる。
