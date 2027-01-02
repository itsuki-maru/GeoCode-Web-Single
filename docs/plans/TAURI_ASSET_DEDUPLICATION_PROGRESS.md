# Tauri の重複埋め込み解消　実装・検証記録

[実装計画](TAURI_ASSET_DEDUPLICATION_PLAN.md)に沿い、`support/linux` の `4195dd1`（v1.21.0）を変更前の基準とする。検証開始日は 2027-01-02。

**結果**　E0 で重複を測定し、E1 で変更前の失敗、E2 で修正後の成功を確認した。E3 の自動回帰試験は再試験を含めて成功した。E4 で通常版 MSI は 455,712,768 → 178,188,288 バイト、通常版 deb は 457,338,444 → 180,071,200 バイトになった。実機と完全オフラインでの未確認・未合格項目は末尾に記載した。

## E0　変更前の比較基準

- `git archive 4195dd1` による変更前のコピーを用意。Windows は `target/e-check` 配下、Ubuntu は WSL の専用作業ディレクトリにログ、資材とビルド出力を分離した。元の `dist` や稼働中のアプリ、ユーザーの設定・DB は検証出力に使わない。
- Rust は両方とも 1.99.1（`58cf8f9c3`）。Windows は `x86_64-pc-windows-msvc` と Tauri CLI 2.1.0、WSL Ubuntu 22.04.5 は `x86_64-unknown-linux-gnu` と Tauri CLI 2.13.1。Ubuntu 24.04 の導入試験と WSL でのビルドは区別する。
- `dist` の181ファイル、計 173,870,069 バイトをコピー。相対パス・バイト数・SHA-256 をパス順に並べた UTF-8 JSON（`target/e-check/dist.json`）の SHA-256 は `5776d0324956c3b8c12cccc6c5e0a1c813e92bef9ab521a65ce45eb11cd7dadb`。変更前後の比較に同じ内容を使う。
- 通常は `frontendDist = "dist"` で上書きなし。CI 相当は `GEOCODE_FRONTEND_DIST` と `TAURI_CONFIG`、`--config` を同一の絶対パスに設定。Windows 通常版は調査時の `target/release` の本体・MSI・NSIS と比較用圧縮物を退避し、MSI の File テーブルを確認した。他の配布物の作成には `cargo tauri build [--config <設定ファイル>] --bundles <形式> -- --locked --offline` を使用。形式は Windows で `nsis,msi`、Ubuntu で `deb`。

| 変更前 | 本体（バイト） | MSI または deb（バイト） | NSIS（バイト） | 原本 / Tauri 圧縮物（各資材の件数） |
| --- | ---: | ---: | ---: | ---: |
| Windows 通常 | 531,461,632 | 455,712,768 | 442,408,883 | 1 / 2 |
| Windows CI 相当 | 253,923,840 | 178,192,384 | 162,627,053 | 1 / 0 |
| Ubuntu 通常 | 543,684,360 | 457,338,444 | — | 1 / 2 |
| Ubuntu CI 相当 | 543,683,280 | 457,338,758 | — | 1 / 2 |

**E0 完了。** Ubuntu の本体は `dpkg-deb -x` で取り出した ELF。両 OS で181ファイルの入力が一致した。Windows の両 MSI は File テーブルの1件が本体の実サイズと一致。4条件の `local-tiles build-info --json` で認定5項目が真、3系列の理由なし。同じ OS の通常と CI 相当の `app_build_id` は一致した。両 OS の `node scripts/check-render-compatibility.mjs --offline --target <対象>` も成功した。資材・配布物の測定値は `target/e-check/E0-*.{size,sha256,json,scan}` に保存した。

## E1　変更前に再発検知を確認

- [本体](../../src/main.rs)と[ローカル地図管理](../../src/tile_manager/desktop.rs)の起動処理から、それぞれ非公開の `desktop_context()` を切り出した。引数なしの `generate_context!()` を使う段階で、実際のコンテキストの `assets().iter().next().is_none()` を検査した。
- `cargo test --locked --offline --no-fail-fast --lib --bin geocode_web_single desktop_context_has_no_embedded_frontend -- --test-threads=1` を既定の相対パスで実行。Windows・Ubuntu とも本体1件・地図管理1件が意図どおり上記のアサーションで失敗した（`E1-*-red.log`）。ウィンドウとサーバーの起動は不要。
- [実行ファイルの検査スクリプト](../../scripts/verify-tauri-assets.mjs)を追加。`node scripts/verify-tauri-assets.mjs <本体> <dist> <E0のtauri-codegen-assets> [--expect-copies 2]` で2種類のソース ZIP と Wasm を照合する。比較用の Brotli 圧縮物は展開して原本と一致するものに限定し、本体内で各バイト列を末尾まで比較する。原本は常に各1件、圧縮物は既定で各0件を要求する。
- E0 の表の4条件で件数が一致。変更前の通常版 exe に既定の0件を要求した場合、参照先の不存在・空、破損した圧縮物、原本の欠落・重複を与えた場合は失敗した。読み取り境界をまたぐテストデータでも件数が一致した。

**E1 完了。** 両経路の変更前の失敗を確認してから E2 に進んだ。

## E2　Tauri の標準資材を空にする

- [本体](../../src/main.rs#L328-L339)と[地図管理](../../src/tile_manager/desktop.rs#L448-L454)で `generate_context!(assets = EmbeddedAssets::new(Default::default(), &[], Default::default()))` を指定した。ウィンドウと試験は同じ非公開関数を呼ぶ。`build.rs`、Tauri 設定、依存関係、Axum・RustEmbed、`app-setup`、`tile-manager`、認証、地図データ処理に変更はない。
- `cargo fmt --check` と `cargo check --locked --offline --all-targets` は両 OS で成功。E1 と同じ単体試験を、通常と CI 相当の資材指定で各2件、両 OS 合計8件実行し、すべて成功した（`E2-*-normal.log`、`E2-*-ci.log`）。
- Ubuntu の別コピーで相対パスを使い、本体だけ引数なしに戻すと本体だけが失敗。地図管理だけを戻すと地図管理だけが失敗した（`E2-mut-main.log`、`E2-mut-manager.log`）。検証用に戻したコードは本番のソースと配布物に含めていない。

Ubuntu では `cargo run --locked --offline` と `cargo run --locked --offline -- local-tiles gui` を、通常・CI 相当の各資材指定で実行した。Cargo の runner からデバッグ用バイナリと指定した資材を読み取り専用で Ubuntu 24.04 の一時コンテナに渡し、外部通信なしの Xvfb で確認した。

- 初回設定、本体の HTTP 応答、地図管理の描画、GTK の PBF 選択・取消、地図管理単独で TCP 3000 を使用しないこと、正常終了が両条件で成功。
- 最初は地図管理を設定のない別 HOME で起動し、1回目は描画待ち、2回目は描画確認後の PBF ボタン待ちで時間切れ。既存の [smoke 試験](../../tests/ubuntu-desktop-smoke.py)と同様に同じ HOME で初回設定を完了してから起動した。アプリの変更は行っていない。空の HOME で地図管理を先に起動する場合の PBF 操作は合格に含めない。

Windows の開発版は実ユーザーの設定を読まないよう、通常の `cargo run` の代わりにデバッグ用ライブラリを使った一時ランチャーで確認した。初回設定、WebView2 のログインと再起動、HTTP 応答、終了を確認。検証用の変更点と CSS の事前読み込みは E4 に記載した。

## E3　機能・互換性の回帰試験

[計画の試験コマンド](TAURI_ASSET_DEDUPLICATION_PLAN.md#L77-L90)に従い、Cargo は `--locked --offline`、試験は `--test-threads=1` を指定した。全体試験と配布用のビルドは別のターゲットディレクトリで実行した。

| 試験 | Windows | Ubuntu（WSL） |
| --- | ---: | ---: |
| `cargo test --no-fail-fast` 全体、73スイート | 1,034 成功、0 失敗、16 ignored | 1,012 成功、0 失敗、14 ignored |
| release の7スイート、初回 | 28 成功、12 失敗、2 ignored | 28 成功、12 失敗、2 ignored |
| release の上記7スイート、失敗した2スイート再実行後の集計 | 40 成功、0 失敗、2 ignored | 40 成功、0 失敗、2 ignored |
| `node --test` フロントエンド3ファイル | 18 成功、1 スキップ | 19 成功 |
| `node --test` 地図管理2ファイル | 43 成功 | 43 成功 |
| `node scripts/check-render-compatibility.mjs --offline --target <対象>` | MSVC 成功 | GNU 成功 |

- 全体試験の集計は各スイートの最後の結果を採用し、子プロセスの試験結果を二重に数えていない。公開配信、`desktop_auth_cookies`、`restrict_manager_commands_to_bundled_page`、`preview_resolves_only_active_cached_tiles_in_the_last_snapshot` の実行と成功を両 OS で確認した。
- release は `lib_handlers`、`desktop_auth_cookies`、`media_assets`、`render_golden`、`standard_tile_render`、`carto_tile_render`、`tilegen_core_import_store` の7本。初回の失敗は両 OS とも `lib_handlers` 2件、`media_assets` 10件。[リリース時の設定検査](../../src/config.rs#L233-L243)が従来の15文字の試験用 `SECRET_KEY` を拒否し、後続の初期化も失敗した。[共通試験設定](../../tests/common/mod.rs#L23)・[HTTP 試験設定](../../tests/lib_handlers.rs#L21)の2か所のみ、[既存の認証試験](../../src/auth.rs#L199)と同じ32文字以上の試験専用値に修正。両 OS とも対象2スイートの全19件が成功した。製品の鍵、設定検査、認証処理は変更していない。
- 初回の全体試験は上記の試験用設定修正前に開始した。修正後に両 OS で整形・全ターゲットのチェックと、共通試験設定を取り込む49本および `lib_handlers` の計50スイートを再実行し、それぞれ348件成功、0件失敗、3件 ignored だった。release の ignored は地図の基準画像を更新するための2件。両 OS で40ソース、固定画像・フォント・系列別依存の照合に成功し、認定記録も基準画像も更新していない。
- Windows のスキップはファイルリンク作成権限の制約。Ubuntu の隔離コピーで当初 Leaflet がなく、Windows 版依存を参照した際は Linux 版 Rollup が不足した。PC・モバイルのロックファイルに基づき `npm ci --offline --ignore-scripts` で用意し、リンクの試験を含む全62件が成功した。テンプレート用の別パッケージは Ubuntu の npm キャッシュに `@ffmpeg/types` がなかったため、MOV 変換試験は Windows の隔離コピーで行った。
- `npm --prefix src_frontend/template-scripts run test:mov` は Chrome・ffmpeg・ffprobe を使い、PC／モバイルとも AVC、PCM、HDR の計6変換と異常入力・取消などの検査に成功した。配布アプリを通した確認結果とは区別する。

## E4　配布物の確認

### 容量と重複

E0 と同一の資材、OS ごとのツールチェーン、通常と CI 相当の指定で `cargo tauri build` を実行。差は変更後から変更前を引いた値。Ubuntu のサイズ比較は `dpkg-deb -x` で展開した本体を使用した。

| 条件 | ファイル | E0（バイト） | E4（バイト） | 差（バイト） |
| --- | --- | ---: | ---: | ---: |
| Windows 通常 | exe | 531,461,632 | 253,923,328 | -277,538,304 |
| Windows 通常 | MSI | 455,712,768 | 178,188,288 | -277,524,480 |
| Windows 通常 | NSIS | 442,408,883 | 162,625,984 | -279,782,899 |
| Windows CI 相当 | exe | 253,923,840 | 253,923,840 | 0 |
| Windows CI 相当 | MSI | 178,192,384 | 178,192,384 | 0 |
| Windows CI 相当 | NSIS | 162,627,053 | 162,652,283 | +25,230 |
| Ubuntu 通常 | deb | 457,338,444 | 180,071,200 | -277,267,244 |
| Ubuntu 通常 | ELF（deb 内） | 543,684,360 | 266,126,752 | -277,557,608 |
| Ubuntu CI 相当 | deb | 457,338,758 | 180,071,342 | -277,267,416 |
| Ubuntu CI 相当 | ELF（deb 内） | 543,683,280 | 266,127,624 | -277,555,656 |

<details>
<summary>配布物と実行ファイルの SHA-256</summary>

| 対象 | E0 | E4 |
| --- | --- | --- |
| Windows 通常 exe | `85d1fa660f1f99aec1440b81ae41cc3e58bde5ab2bdb19a878215902e6d730f1` | `6735373b3a420aab67e951087f87ea45b279e37e90bd319090a1159d1fd9e4be` |
| Windows 通常 MSI | `1db5e9508a0810fe6f4a0469205054e404cac1098d086906c533768f4206d735` | `0c9d32bde8452b0cb6011922061941d8f37e3f47e6250b0230a5bf3abfa7a763` |
| Windows 通常 NSIS | `35f04075a3fc67a12ceaeaf54d6229938003f7f3b7981dad0cedf2fba2ae944e` | `25f1e6231b03e334c160cfa69058f70fc17799eb26464900c65d97b7484100f2` |
| Windows CI 相当 exe | `b31db2d155a4c88e178837972fefbbbf587653bbf4068ee029e64c34fdc91db4` | `7fd0a674864ac1b1a5ce2ea3eac375a6780f05b7f671735d652696c51276d91a` |
| Windows CI 相当 MSI | `1dc1b87ba04b294fc905f22d10a21b83ec94094c515b95b4c403ad93f3c281db` | `7544c621a1950a079d65e74029172364fd239cb678f4969d43e0f0d33d9e0116` |
| Windows CI 相当 NSIS | `fcd5814716ceacf732382dcffd97399af5c14958666e81bb7d167c89219df13c` | `f862c82c538b96e7efab3b369944eaea09ce5b189f599a0b9d19560ec7e77b36` |
| Ubuntu 通常 ELF（ビルド直後） | `3bad1605d94d2de82b79708bd05ed7601dc375a00c34a4f9df94361bca414c1e` | `b84ca681d4462ce39add1b604dfbfb8723dbaa5a3f4062484babd3b53a02dd94` |
| Ubuntu 通常 deb | `8cf0e368595657cb18176dd20a28d7ac1fb6c8661fce783783bbd30ce219f37b` | `a783cdf5935ad02d064ed63068a301133edb2a196bb1cb2df47e4ec1ca6194ee` |
| Ubuntu 通常 ELF（deb 内） | `e8b9ad6820fa179cc75b5a784c4157e39b975416481f043e27663b5f37e80904` | `47804cfd27af58d80ba911cc85d4d700f9400e1364cce925515eed1e25036da6` |
| Ubuntu CI 相当 ELF（ビルド直後） | `5a0c16369a7f0441206ed841980af0454934fd1aad967e3262d816218fd42e9b` | `81b5f7c3cdf6a949e30c90909fd7304f532f3902210e965793612d51c3b57d56` |
| Ubuntu CI 相当 deb | `3052efa65261614e93fc92d7e5c4786067a4ce56357969b207f9e589852123d0` | `5a572b5cf0d5fed68f5f404f8d6dd7d5c1b460e6f1256b937fada9a6957fa9f6` |
| Ubuntu CI 相当 ELF（deb 内） | `fcbda3560f8b2e46ac465f48705a044b66e4defb36712941eeb5f24f3ec078e3` | `9779564d8e5c8002323497412212a57f0af2d1cadd65bef2b3e3d5fa52a120fa` |

</details>

- 通常の Windows MSI は **277,524,480 バイト減（約60.9%）**。変更前の圧縮資材180件 × 2組、計277,501,696バイトとほぼ一致した。CI 相当はもともと重複がなく、exe と MSI のサイズは不変。NSIS の差は約25 KB。インストーラー形式と圧縮設定は変更していない。
- 変更後の全4条件で `node scripts/verify-tauri-assets.mjs <本体> <資材> <E0の同一OSの圧縮物>` が成功した。FFmpeg 対応ソース ZIP、Wasm、フロントエンド対応ソース ZIP は **原本が各1件、E0 の Tauri 圧縮物が各0件**。Ubuntu ではパッケージ化前の ELF と展開した ELF を両方確認した。Tauri や資材を更新した際は、その条件で比較用圧縮物を取り直す。
- 変更後も Windows の MSI の File テーブルは本体1件で実サイズと一致した。4条件の `local-tiles build-info --json` で `execution.verified`、`execution.standard.verified`、`execution.osm.verified`、`standard_generation_verified`、`osm_generation_verified` はすべて真、3系列の `reason` は `null`。E0 と比べて `app_build_id` 以外の JSON は一致した。
- `.github/workflows/release.yml` の Windows 配布用 CLI 試験は環境変数 `GEOCODE_TEST_CLI_EXE` に E4 本体を、`GEOCODE_TEST_BASELINE_EXE` に E0 通常版を指定し、既にビルドしたテスト実行ファイルに `--exact` を渡して実行。通常・CI 相当とも4件すべて成功。取り込み、地形と背景地図の登録、再開、入力を除去した後の描画、旧バイナリからの引き継ぎを確認した。

### Ubuntu の導入・更新とデスクトップ

- Ubuntu 24.04 の一時コンテナを `--network none` で実行し、一般ユーザーの空の HOME、Xvfb と WebKitGTK 2.52.6 で確認した。実機のデスクトップ操作とは区別する。実行環境にはビルド元の `dist` やソースツリーを渡していない。
- `dpkg -i` で E0 通常版を導入して初回設定を済ませ、E4 CI 相当の同一バージョンの deb で上書きした。設定 JSON の SHA-256 と DB のデバイス番号・inode が一致した。`desktop-file-validate`、共有ライブラリの解決、`/usr/bin/geocode_web_single` と deb 展開物のバイト一致を確認した。
- [Ubuntu バイナリ検査](../../scripts/verify-ubuntu-binary.sh)をビルド直後とインストール後の実行ファイルに対して WSL 上で実施。各6件合格。旧版からの引き継ぎ、ワーカー再接続、キャンセル・再開の明示実行も含む。
- [仮想画面試験](../../tests/ubuntu-desktop-smoke.py)で初回設定、通常起動、再起動、認証・更新・ログアウト、地図管理でのファイル選択と取消、管理単独で TCP 3000 が空いていること、サーバー単独起動・Ctrl+C 終了に成功した。内蔵サーバーでは Cookie の Secure が無効、`-s` では有効で、HSTS は両方で有効。保存済みの `secure_cookie` は true のまま維持した。
- 更新後の Tauri 本体でログインフォームを操作し、認証と地図読み込みを確認した。モナコの背景地図を表示して Leaflet のズーム14～17を2回確認した。
- GIO から `GeoCode-Web-SingleBin.desktop` を実行する初回・設定済み起動と、`/usr/bin/geocode_web_single` の直接起動を比較した。各回ともこの実行ファイルで Tauri ウィンドウを開き、HTTP 応答を確認し、終了コード0。GIO と `xdg-open` で既定ブラウザーの起動を検出できることを事前に確認し、アプリの起動時は3回ともブラウザー起動0件だった。

### Windows のデスクトップ・サーバー

- 実ユーザーの設定・DB を参照しないよう、E0 は Windows CI 相当、E4 は通常版のビルド済み Rust ライブラリを使い、検証用に本体を再リンクした。設定先・WebView2 プロファイル・識別子を分け、ウィンドウを非表示にし、画面操作用のスクリプトを追加した。各ランチャーの `build-info` が対応する配布用 exe と完全一致することを確認した。インストール済み exe の直接操作とは区別する。CLI と埋め込みの検査には配布用 exe をそのまま用いた。
- **既存の制約を確認。** 外部通信を遮断した WebView2 では、変更前後ともログイン画面の CSS で `vite:preloadError` が発生した。[ログイン画面の CSS](../../src_frontend/frontend/src/views/auth/LoginView.vue#L255) は外部フォントを参照している。ローカル CSS は取得でき、認証 API は動作した。完全オフラインでの通常ログイン画面表示は未合格とした。フォントの扱いは今回の変更範囲に含めていない。
- 別の操作試験では既存のローカル CSS を先に読み込ませた。初回設定、ログインフォーム、トークンの更新・ログアウト、ログアウト後の401、再起動後の Leaflet のズーム14～17、終了後の待受解放を確認した。初回の検証用パス照合では Windows の拡張パス表記の違いにより中断した。検証スクリプトで表記を揃え、設定先が全て一時領域に収まることを確認して再実行した。
- `-s 127.0.0.1:3000` で GUI なしの起動・認証・管理画面を確認した。一時設定の `secure_cookie` が true と false の両条件で Cookie と HSTS が従来どおり切り替わった。サーバーは各回とも Ctrl+C で正常終了し、ポートを解放した。

地図管理は Windows 通常版の配布用 exe とデバッグ用 exe を直接 `local-tiles gui --config <一時設定>` で起動した。両方とも Windows の既知のフォルダーと WebView2 プロファイルを一時領域に分け、専用デスクトップで試験した。初期設定画面、CSS、Leaflet、設定保存後の取り込み画面と準備完了表示、ウィンドウを閉じた際の終了コード0を確認した。

### 共通の HTTP 配信・MOV・地図の検証

- 本体配信に必要な `dist` は実装前後で全181件のパス、サイズ、SHA-256 が一致した。両 OS の E0・E4 で `-s 127.0.0.1:3000` の `/health-check`、PC とモバイルの `/index`、ログイン後の `/admin`、未ログインの `/licanses` を確認した。
- `/licanses` から両ソース ZIP とライセンス資料に到達でき、配信内容とビルド入力、[配布手順](../../.github/workflows/release.yml#L200-L215)に従いコピーした同梱外の別添候補の SHA-256 が一致した。ZIP の添付指定とキャッシュ制御、Wasm の MIME、Worker の MIME と CSP を確認した。5資材のハッシュ・HTTP ヘッダーの比較結果は両 OS、変更前後の全4組で一致した。外部へのアップロードやリリースはしていない。
- Windows の隔離ランチャーと、Ubuntu の deb 導入後に取り出した実行ファイルを WSL で起動したサーバーをそれぞれ使用。Chrome 159 の PC・モバイル表示で、外部通信を遮断しローカル CSS を先に読み込んだ。各回で FFmpeg の JS、Worker、Core、Wasm が HTTP 200。H.264/PCM の MOV を H.264/AAC の MP4 に変換し、JPEG ポスターとともに投稿した。保存した MP4（31,886 バイト）を取得し、320×180 で最後まで再生した。ffmpeg と ffprobe は試験入力の作成・結果検査に使った。
- 最初の Windows 動画試験では画面操作が変換段階で中断したため、検証用の要素選択を表示中のアップロード画面に限定して再実行した。Ubuntu の動画試験は手作りの一時設定だけで起動すると本体 DB がなく停止したため、同じ一時 HOME で初回セットアップから実行した。いずれも製品への追加変更はしていない。
- [モナコの既存手順](UBUNTU_DESKTOP_SUPPORT_PROGRESS.md#L353-L356)と同じ PBF（SHA-256 `e43e2a4d0cddb9bf21794cb8f27e12bcc0941a3fa4d57d507b3dfd555cf10f80`）を `standard-v2` で取り込んだ。58枚を新規生成し、2回目は58枚すべて再利用した。元 PBF を退避し、事前生成分の HIT、追加1枚の MISS → HIT、再起動後の HIT を確認した。
- データセット ID `c4580408f18e213b05ac4e382821a5caced3168798d25539100f4822a0ade035`、描画世代 ID `db270ddf6d5190728c208f0e806c77bd862fd503abed8e0afdfb6b57aef0f3ab`、相対パス別の PNG 59枚の SHA-256 は Windows・Ubuntu の変更前後で全件一致。Ubuntu のキャッシュ内で `find . -name '*.png' -type f -print0 | sort -z | xargs -0 sha256sum` により作成した一覧の SHA-256 は `89a2426b5a487f3b8578edb61f23444fa323d29ff6dd419b84bd18e224718fea`。

## 判定と残件

**重複解消は4条件で確認済み。** 変更前後で比較した配信内容、認証のヘッダー、地図の互換性に差は見つからなかった。今回の製品変更は2か所のコンテキスト生成に限定した。試験の補助としてバイナリ検査と試験用設定の修正を加えた。検証用の一時ランチャーや UI 操作スクリプトは製品に含めていない。

以下は配布前に残る確認事項。

1. 専用 Windows VM で MSI・NSIS の新規インストールと更新を行い、インストール済み exe で既存設定・DB を維持した本体起動、地図管理のファイル選択・取消とプレビューを確認する。今回はインストーラーの作成と解析、実際の exe での CLI・地図管理、隔離ランチャーでの本体試験まで。Windows の通常プロファイルで `cargo run` は実行していない。
2. Ubuntu Desktop 実機のアプリ一覧からの起動、ディスプレイ環境、ファイル選択と地図プレビューを確認する。仮想画面では X11 と実際のデスクトップエントリーを使った。物理端末の Wayland セッションでの試験は未実施。
3. 完全オフラインの Windows のログイン画面について、外部フォントと CSS 読み込みエラーの扱いを別途確認する。通常の読み込み順で画面が開くことを確認するまで、この項目は保留とする。今回の変更の有無によらず再現したため、この実装では CSS や CSP を変更していない。

ソースツリーと `dist` の原本、ユーザーの設定や DB、検証前の配布物を検証用の出力先には使用していない。検証時の出力先は `target/e-check`。容量の大きい一時ビルドキャッシュは検証後に整理し、比較値、SHA-256、結果は本記録に残した。
