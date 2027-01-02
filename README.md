# GeoCode-Web

地図上にマーカー（テキスト、写真、動画、PDF）や図形などの情報を配置し、管理できる**マッピングアプリケーション**です。「**場所に紐付いた情報管理**」を実現します。

![1-1_geocode-web.png](https://project.geocode-web.com/userguide/images/1-1_geocode-web.png)

- 画像・PDF・動画の添付
- ポリゴン/ライン/矩形の図形描画
- レイヤ（グループ）による情報整理
- 浸水想定区域などの重ね合わせタイルの表示
- 期限付き共有 URL の発行
- 管理者が設定したLLMによる自然言語検索・色分け、実データの入力例とTab入力
- OSM PBFの道路・建物・土地被覆と、DEMによる陰影・等高線のローカルタイル生成・配信

Rust/Axum 製 API サーバーと Vue 3 製フロントエンドを Tauri 2 でラップし、SQLite データベースとともに Windows 向けアプリケーションとして配布します。

> PostgreSQLを使用するGeoCode-Webを、Windows上でSQLiteとともに単一アプリとして動かす構成です。ローカルタイルの生成・配信はSQLite版固有の機能で、PostgreSQL版への実装予定はありません。OSM PBFの地物と、事前に取得した標高・陸域データからタイルを生成し、別のタイルサーバーなしでオフラインの地図表示が可能です。国土地理院等の外部背景や住所検索などの外部機能には、それぞれ接続が必要です。

**現時点では Windows のみサポートしています。** 配布形式は Windows NSIS インストーラ（`.exe`）、MSI インストーラ（`.msi`）、および cargo が生成する単体実行ファイル（`.exe`）です。

## ドキュメント

- ユーザーガイド: [USER-GUIDE.md](https://project.geocode-web.com/USER-GUIDE.md)
- 仕様書: [SPECIFICATION.md](SPECIFICATION.md)
- 機能別の案内: [ドキュメント索引](docs/README.md)
- AIアシスタント: [設定・利用・SQLiteでの導入](docs/AI_ASSISTANT.md)、[日本語指示の受入評価](docs/AI_EVALUATION.md)
- ローカル地図: [専用管理画面・CLI・PBF取り込み・オフライン利用](docs/LOCAL_TILES.md)
- 気象庁ナウキャストの登録: [仕様書 9.10](SPECIFICATION.md#910-気象庁ナウキャスト)
- 変更履歴: [CHANGELOG.md](CHANGELOG.md), [release_notes.md](release_notes.md)
- コントリビューションガイド: [CONTRIBUTING.md](CONTRIBUTING.md)
- セキュリティポリシー: [SECURITY_POLICY.md](SECURITY_POLICY.md)
- プライバシーポリシー: [PRIVACY_POLICY.md](PRIVACY_POLICY.md)
- 行動規範: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

## 機能

### 地図・マーカー

- 地図上へのマーカー追加・移動・編集・削除
- マーカー詳細を **Markdown** で記述し、簡易 Wiki として利用可能（Ace Editor による編集）
- 指定マーカーへのフォーカス・ズームイン
- 国土地理院の通常地図・航空写真を初期タイルとして利用可能
- マーカー検索
  - マスターレイヤでは全件横断検索
  - 個別レイヤではそのレイヤ内のみ検索
- レイヤに紐付いた図形描画
  - ポリゴン / ポリライン / 矩形を作成可能
  - 図形名の表示・編集と所属レイヤ変更に対応
  - 図形の削除と削除直後の取り消しに対応
  - マスターレイヤでは全レイヤの図形を表示し、個別レイヤでは当該レイヤの図形のみ表示

![8-2_geocode-web.gif](https://project.geocode-web.com/userguide/images/8-2_geocode-web.gif)

### AIアシスタント

PC・モバイル・別画面地図で、自然言語による検索・色分け・座標移動・操作案内を利用できます。表示中の所有レイヤーの実データに合う入力例を示し、空欄でTabまたは「例を入力」を押すと文章を挿入します。挿入だけでは送信しません。管理者が作成・保存を許可した場合は、名称・内容の確認後にレイヤー作成や検索・色分け条件の保存を行えます。

保存条件の一覧は「呼び出し」で検索画面へ復元し、複合式や色分けを確認・編集してから実行できます。呼び出しだけでは地図や保存元を変更せず、「名前を付けて保存」で新しい条件を作成します。手動編集・実行・保存で追加LLM通信は行いません。

AI・音声入力・作成保存は初期無効です。管理者が接続先とモデルを設定し、APIキーはバックエンドで暗号化して保存します。起動時マイグレーション26・27を自動適用するため、利用中DBへの手動適用は不要です。AI用暗号鍵は未設定時に自動生成して設定JSONの `ai_encryption_key` へ保存します。従来の環境変数 `AI_ENCRYPTION_KEY` は優先設定として維持し、JSON鍵がなければ同じ値を保存します。HTTP・LAN接続等の例外許可には、引き続き環境変数 `AI_ALLOWED_ORIGINS` を使います。導入・鍵の保管と復元・料金・送信情報・音声の制約は [AIアシスタント](docs/AI_ASSISTANT.md) を参照してください。

### レイヤ（グループ）管理

- ユーザーごとに `master` レイヤを自動作成（名称変更・削除不可）
- 任意レイヤの追加・名称変更・削除
- レイヤ単位または全件の JSON エクスポート / インポート
  - version 3（20MiBまで）で、空レイヤ・マーカー・図形・共通フォームと全版・全回答履歴を出力。画像は参照のみ
  - version 1/2・バージョンなし従来パッケージ・旧マーカー配列も読み込み可能（5MiBまで）
  - PostgreSQL版と同じ要求IDによる重複防止に対応。同じ要求の再試行ではコピーを増やさず、成功確認後の意図的な再取り込みは独立コピーを作成
  - 取り込み成功後はレイヤ一覧・マーカー・図形・地図を更新。表示更新に失敗した場合は取り込みを繰り返さず、表示だけを再取得
  - Tauri内のJSON保存は既存の未対応事項。同じSQLite版を通常ブラウザで開いてダウンロードする
  - 詳細は [JSONデータ入出力](docs/DATA_IMPORT_EXPORT.md) を参照

### ラスタ・ベクタ背景とタイルサーバ設定

管理画面の「背景地図設定」で、ラスタ／ベクタの種別、画像URL、スタイルURL、出典、ズーム範囲を登録・編集できる。通常・モバイル・共有・回答・ライブ地図が共通の背景生成・切替処理を使用し、切替失敗時は利用可能な現在の背景を維持する。初期表示や表示中ベクタの障害時は、ラスタとして確保した背景ID `1`へ代替する。

起動時マイグレーション24・25で背景定義とタイルサーバ設定を拡張する。既存ラスタ、保存済み共有v1／v2、表示状態を保存しない従来共有を読み取る。共有v2は種別とスタイルURLを保持する。ベクタ背景の印刷・PDFは現在のキャンバスを画像化して出力する。

「タイルサーバ設定」では、ラスタ中継先とAPIキー、ベクタ配信元の接続許可を管理する。キーの暗号鍵は実行時設定JSONへ自動生成・保存する。旧設定JSONや環境変数で中継を利用している場合は、更新前の版で管理画面から設定をDBに保存する。[設定方法](docs/TILE_PROXY.md#管理画面からの設定)・[旧設定からの移行](docs/TILE_PROXY.md#旧設定からの移行)

### 経路検索

ログイン後のPC・モバイルの通常地図とPCの全画面地図では、マーカーまたは図形のポップアップから現在地を起点に経路を検索できる。利用するサービスは選択中の背景で決まり、Google背景ではGoogle Routes API、その他の背景では接続先を登録したOSRMを使う。[Google背景地図と経路検索](docs/GOOGLE_MAPS.md)・[OSRMの接続・利用手順](docs/OSRM.md)

同じSingle版が配信する経路を使う場合は、`local-tiles gui` の「経路」→「GeoCode-Webへの経路配信」で道路網と許可オリジン（既定は `http://127.0.0.1:3000`）を保存し、Single本体を再起動する。旧版で環境変数 `OSRM_ALLOWED_ORIGINS` を指定していた場合は、更新後の初回だけ同じ環境で通常起動すると、許可先が設定JSONへ移行する。管理画面の「OSRM設定」には車用・徒歩用の絶対URLを登録する。OSRMのAPIキーを保護する暗号鍵は、通常起動時に設定JSONの `osrm_encryption_key` へ補完する。既存の `OSRM_ENCRYPTION_KEY` がある場合は、その値を実行時に優先する。[OSRMの接続設定](docs/OSRM.md#接続設定)

### 重ね合わせタイル

背景地図や、マーカー・図形を整理するレイヤ（グループ）とは別に、浸水想定区域などの画像タイルを地図へ重ねて表示できる。

- 管理画面の **タイル追加設定** で、表示名、HTTPSの画像タイルURL（`https://example.com/{z}/{x}/{y}.png` 形式）、出典、ズーム範囲、不透明度、表示順、有効状態を登録・編集・削除できる
- 利用者は **新規レイヤ追加 → 重ね合わせタイル** の表でチェックを入れて、自分のアカウントへ登録する。チェックを外すと登録解除となり、変更は自動保存される
- 登録したタイルは、地図上のマーカー・図形などの表示切り替えコントロールに追加され、個別に表示・非表示を切り替えられる。複数タイルの同時表示に対応する
- 通常地図・モバイル地図・別画面の表示チェック状態は、同じブラウザ内でアカウントごとに保存・復元する。削除・無効化・登録解除されたタイルの保存値は、最新一覧の読み込み時に削除する
- 管理者による無効化は利用者の登録を保持し、削除は全アカウントの該当タイル登録も削除する
- 出典にはテキストまたはリンクHTMLを指定でき、HTTP・HTTPSリンクは別タブで開く
- 画像の読み込み失敗は対象地域にデータがない場合もあるため、URL誤りとは断定せずデバッグログに記録する。404などの応答はブラウザのネットワーク表示で確認できる

一時共有画面とライブマップにも対応する。各画面への反映と初期表示は、後述の「公開・共有」を参照。

SQLiteでは起動時のマイグレーション11で専用テーブルを自動追加する。既存の背景地図タイル設定とは別に管理し、背景地図の設定はそのまま利用できる。

### 地図印刷・PDF出力（PC）

通常地図ではツールバーの印刷ボタン、全画面地図・回答地図・一時共有地図では地図上の「地図を印刷」でプレビューを開く。`Ctrl+P`（Macは `Command+P`）でも開ける。用紙・タイトル・出力範囲を調整し、「印刷」または「PDF出力」を選ぶ。

全画面地図と一時共有地図は、プレビューを開いた時点の表示条件と色分けを引き継ぐ。一時共有地図で出力できる地物は、共有時に保存したスナップショットの範囲に限る。共有時の絞り込みで除外した地物や、共有対象外の地物は出力に含まれない。[地図印刷・PDF出力の利用手順](docs/MAP_PRINTING.md)

### ファイル管理

アップロード対応形式: **PNG / JPG / JPEG / GIF / WebP / PDF / MP4 / SPZ / GLB**

- アップロード・一覧表示・プレビュー・削除
- 1ファイルの上限は既定・最低ともに **100 MiB**。300 MiB に変更するには、`~/.geocode-web-single/geocode-web-single.env.json` の `"max_upload_file_size_mb"` に `"300"` を設定し、アプリまたはサーバーを再起動する。[設定と制限の詳細](docs/FILE_MANAGEMENT.md#アップロード上限の変更)
- 画像は**再エンコードして保存**（EXIF 等のメタデータを除去）
- 画像サムネイルを生成し、Markdown 表示時は `?thumb=true` で軽量表示
- PC・モバイルで [MOVを選択](docs/FILE_MANAGEMENT.md#mov動画を登録する)すると端末内でMP4に変換。変換前後とも容量上限を適用
- MP4 はアップロード時に可能な場合 poster 画像を生成し、動画タグの `poster` として利用
- Markdown 内の動画は `preload="none"` で描画し、ポップアップ内の画像・動画は details 展開時に遅延読み込み
- **Markdown 埋め込み文字列を自動生成**
  - 画像: `![alt](url)`
  - PDF: `[name](url)`
  - 動画: `?[name](url)`
- ファイルは `~/.geocode-web-single/images/<先頭5文字>/<uuid>` に保存
- サムネイル / poster は `~/.geocode-web-single/images/<先頭5文字>/thumb/` に保存

![99-2_image.png](https://project.geocode-web.com/userguide/images/99-2_image.png)

### 公開・共有

**期限付き共有 URL**

- レイヤを選ぶ通常共有と、PC全画面地図の状態共有に対応。どちらもラベルを付けて複数発行できる
- 共有ページは保存済みのレイヤ（グループ）・マーカー・図形情報を表示するスナップショット方式
- 通常共有の図形は「図形も共有する」を選択した場合に含める
- 任意の共有パスワードを設定できる（未入力ならパスワード保護なし）
- 既存リンクの内容更新と、共有停止（無効化）に対応
- 現在有効な共有リンクの URL、有効期限、パスワード保護有無を確認できる
- デスクトップ / モバイルのどちらでも専用レイアウトで閲覧できる
- フロントエンドでは有効期限を 10 分以上で指定する
- 通常共有の重ね合わせタイルは、共有を有効にした場合に作成者の最新設定をページ読込時に取得する。PC全画面地図の共有では背景・タイル定義と表示状態を固定する。画像自体はどちらも閲覧時に取得する

PCの全画面地図で絞り込み・色分け・グループ選択・タイル・中心・ズーム・背景地図を調整し、**現在の地図を共有する**を押すと、その時点の保持済みデータと表示状態を共有できる。共有マップ一覧で「新規発行」または全画面地図から作成した行の「更新」を選び、対象件数と地図の概要を確認してラベル・期限・任意のパスワードを設定する。

対象は選択グループ・適用済みの絞り込み・名前／本文検索・マーカー／図形表示をすべて満たすデータだけとし、除外対象の本文・ID・色の割当も含めない。画面外や未描画の図形も含め、0件の結果は空のまま保存する。共有先で検索を解除しても除外対象は現れない。上限はマーカー・図形の合計10,000件、スナップショットのUTF-8 JSONで32MiB。取得中・取得失敗中・検索／色分け反映中は共有を開始しない。

地図トップとPCの全画面地図の両方から、ラベルを付けて複数の共有URLを発行できる。更新・失効・期限切れはURLごとに管理する。起動時マイグレーション33でラベル列を追加し、既存URLは同じリンクで閲覧できる。既存の空ラベルは一覧で「未設定」と表示する。詳細な操作・API・検証手順は[一時共有URL](docs/TEMPORARY_SHARING.md)を参照する。

通常共有で重ね合わせタイルを含める場合は、PC・モバイルの共有設定で **重ねるタイルレイヤも共有する** にチェックを入れる（初期値はオフ）。新規発行・リンク更新の両方に適用される。オフの場合はタイルとチェック項目を共有画面に追加しない。オンの場合は作成者の最新の有効な登録タイルをページ読み込み時に反映する。

通常共有でタイル共有を有効にしたリンクでは `?is_overlay_tile=true` でタイルを初期表示し、`false` でチェックを外して追加する。未指定・不正値は表示する。`is_checked` とは独立し、パスワード認証後も指定を維持する。閲覧者のチェック状態は保存しない。

起動時のDB移行バージョン12で既存リンクのタイル共有をオンとして引き継ぐ。移行後の新規リンクはオフを既定値とする。

**共有 URL の表示設定例**

通常共有のURLにはクエリパラメータを付与して初期表示を指定できる。全画面地図の共有は保存した中心・ズーム・グループ・タイル表示を優先し、URLで上書きしない。モバイルの操作UI表示指定は別に扱う。

```text
/onetime/{共有URLのID}?is_checked=false
/onetime/{共有URLのID}?lat=35.681236&lng=139.767125&zoom=14
/onetime/{共有URLのID}?is_checked=false&lat=35.681236&lng=139.767125&zoom=14
```

- `is_checked=false` を指定すると、共有レイヤを初期表示で非表示にする。未指定時は従来どおり表示する
- `lat` と `lng` には地図の初期中心座標を指定する。未指定時や範囲外の値の場合は従来どおり `lat=39.2`, `lng=138.5` を使用する
- `zoom` には初期ズームレベルを指定する。未指定時や範囲外の値の場合は従来どおり `zoom=6` を使用する
- パスワード保護された共有 URL でも、認証後に同じクエリパラメータが引き継がれる

**現在位置共有マップ**

- 管理者が位置共有を許可したアカウントだけに「現在位置を共有」ボタンを表示する
- 利用者が明示的に共有を開始すると、アプリを表示している間だけ現在位置を定期送信する。画面非表示時や終了時は送信を停止する
- アカウントごとの最新位置を SQLite に保存する。`LIVE_LOCATION_HISTORY_ENABLED=true` の場合のみ、受理した位置を履歴として追加保存する
- 管理者は許可済みアカウントから1～100件を選び、アプリケーション全体で1件の現在位置共有マップを作成できる
- 管理画面の「グループを管理」でグループを作成し、各アカウントの所属を選べる。閲覧者は同じ共有URLで、グループごとにマーカーと一覧の行をまとめて表示・非表示にできる。未所属のアカウントは従来どおり個別に切り替えられる
- マップを作成した管理者が自分のアカウントに登録した、有効な重ね合わせタイルの最新設定をページ読み込み時に反映する。共有アカウントとは独立したチェックコントロールで表示を切り替える
- 管理画面で固定の共有URLを常時確認でき、必要な場合だけ共有パスワードを設定できる。URL再発行後は以前のURLが失効する
- 公開マップはログイン不要で閲覧でき、背景地図、対象ごとの表示、対象名、閲覧者自身の現在位置表示を切り替えられる
- 最終受信から20秒を超えると更新遅延、120秒を超えるとオフラインになり、オフラインの座標は公開しない
- 不正、存在しない、期限切れ、失効済みの公開URLは共通の404ページを返す

位置情報APIは HTTPS または localhost でのみ利用できる。通常のTauri起動は同じPC上での利用を想定しているため、別端末から共有マップを閲覧させる場合はサーバー単体モードとHTTPS対応のリバースプロキシを使用する。

Redisは任意である。未設定または接続できない場合も、公開位置情報はSQLiteから直接取得され、現在位置共有機能は動作する。Redisを設定した場合だけ、不特定多数の同時閲覧によるDB負荷を抑える短時間キャッシュとして利用する。

主なURL:

```text
POST        /live-location/session
PUT/DELETE  /live-location/session/{session_id}
POST        /live-location/session/{session_id}/stop
GET         /live/{public_id}
POST        /live/{public_id}/authenticate
GET         /live-api/maps/{public_id}/positions
```

**ライブマップの重ね合わせタイルの初期表示**

重ね合わせタイルは初期状態で非表示。共有URLに次のパラメータを付けると、登録済みのタイルをすべて表示する。

```text
/live/{public_id}?is_check_overlay=true
```

`false`、未指定、不正な値は非表示となる。非表示で開いた場合も閲覧者は個別に表示できるが、閲覧者のチェック状態は次回の読み込みへ引き継がれない。
管理画面の **重ね合わせタイルを初期表示する** で、コピー・開くURLを切り替えられる。この選択はDBに保存せず、管理画面を読み込み直すとオフに戻る。パスワード認証後もURLの指定を引き継ぐ。

**ライブマップのモバイル表示**

画面幅700px以下では、**地図だけを表示** ボタンで、背景地図のタイルサーバ切り替え、共有アカウントのチェック、重ね合わせタイルのチェックの3つのコントロールを隠せる。
**現在位置へ移動**、**名前を表示／名前を隠す**、下部の横スワイプ式アカウントカードは残る。コントロールを隠しても、地図上の表示対象やチェック状態は変わらない。
**機能を表示** で元に戻せる。PC表示ではコントロールを表示し、同じページでモバイル表示へ戻ると直前の選択を反映する。ページを読み込み直すとコントロールを表示した状態に戻る。

**位置情報の履歴保存**

`LIVE_LOCATION_HISTORY_ENABLED=true` の場合のみ、共有開始時と正常に受理した位置更新を SQLite の `live_location_history` に追加保存します。未設定・`false` は従来どおり最新位置のみ保存します。不正な値は起動エラーになります。

通常のデスクトップ起動では `~/.geocode-web-single/geocode-web-single.env.json` の `"live_location_history_enabled"` を文字列 `"true"` に変更し、アプリを再起動してください。通常起動ではこのJSON設定が優先されます。古い設定には `"false"` が補完されます。

- 履歴テーブルは起動時のDB移行で追加されます。既存位置の履歴への補完は行いません。
- マップ掲載の有無によらず、許可されたアカウントから受理した位置を記録します。
- 最新位置と履歴は同じトランザクションで保存し、履歴保存失敗時は最新位置も取り消します。
- 共有停止、権限取り消し、マップ失効、設定無効化では履歴を削除しません。アカウント削除時は対応する履歴も削除します。
- 保存期限・自動削除・履歴閲覧画面・常時表示の案内はありません。削除は外部で管理してください。
- UUIDはTEXT、座標はREAL、連番はINTEGER、時刻はTEXTで保存します。時刻は既存の最新位置からコピーし、受信時刻はUTCの `YYYY-MM-DD HH:MM:SS`（秒精度）です。観測時刻はSQLxのDateTime表現で保存されます。

**プライバシーモード**

- ユーザー単位で画像の外部公開を制御する
- プライバシーモード ON の場合、自分以外からの画像アクセスを遮断する

### マーカー入力フォーム

- マーカーごとに、第三者からの追記を許可する公開フォームを設定可能（既定は無効）
- マーカー編集画面の「入力フォーム」から、フォーム名・説明・入力項目・必須指定を編集可能
- 対応項目: 1行／複数行テキスト、数値、日付、セレクト、ラジオ、チェックボックス、画像
- 公開URLはマーカーごとのランダムIDで発行し、URL再発行により以前のURLを失効可能
- 任意のフォームパスワードをbcryptで保護可能
- 第三者の投稿APIは既存本文・マーカー名・位置を受け取らず、検証済み回答から生成したMarkdownだけを末尾へ追記
- 画像はブラウザで最大1600pxのJPEG Blobへ縮小し、回答JSONとともにmultipart/form-dataで送信。サーバーで実体検証・再エンコードし、本文には画像URLのみを保存
- 公開投稿は1フォームあたり毎分30件、リクエスト6MB、縮小後画像1件1.5MB、画像項目3件まで

主なURL:

```text
GET/PUT /marker/{marker_id}/form
POST    /marker/{marker_id}/form/rotate-url
GET     /forms/{public_id}
POST    /forms/{public_id}
```

### 認証・セキュリティ

**認証方式**

- アクセストークン + リフレッシュトークンを JWT で発行
- 両トークンは **HttpOnly Cookie** で保持（`SameSite=Strict`）
- リフレッシュトークンは専用パス `/account/refresh` に限定

**パスキー認証（任意）**

初期状態では無効です。デスクトップ版の通常の接続先で利用する場合は、セットアップ後に `~/.geocode-web-single/geocode-web-single.env.json` の既存項目を残して以下の3項目を設定し、アプリを再起動してください。

```json
{
  "passkey_enabled": "true",
  "passkey_rp_id": "localhost",
  "passkey_origin": "http://localhost:3000"
}
```

- 「パスキーとログイン方法」から追加し、次回はユーザー名を入力または復元して「パスキーでログイン」を選びます。端末で本人確認が成功すると、追加のTOTP入力は不要です。
- パスワードログインを禁止する前に、登録したパスキーで一度ログインし、復旧を担当できる別の管理者がいることを確認してください。
- 起動プロセスの `PASSKEY_ENABLED`、`PASSKEY_RP_ID`、`PASSKEY_ORIGIN`、`PASSKEY_TRUSTED_PROXY` が指定されている場合は、それぞれ設定JSONより優先します。配布アプリは開発用の `.env` を読み込みません。
- サーバー単体モードで外部から使う場合は、HTTPSの接続先と同じホスト名を指定します。設定の確認と紛失時の復旧手順は[アカウント認証](docs/ACCOUNT_AUTHENTICATION.md)を参照してください。

**TOTP 二段階認証**

1. QR コードをアプリで読み取る
2. 6 桁のコードを入力して検証する
3. 検証成功でシークレットが本番昇格される
4. 以降のログインはパスワード認証後に TOTP コード入力が必要（一次認証の有効期限は 3 分）

**ログイン失敗制御**

- 失敗回数が閾値を超えると一定時間の再試行待ち状態になる
- 上限回数に達するとアカウントがロックされる（管理者が解除可能）
- ログイン成功時に失敗カウントをリセットする

- **アカウント管理**
  - ユーザーの作成やパスワードのリセットの処理は管理者が行う仕様。
    - 環境変数 `VITE_ALLOW_USER_CREATE_ACCOUNT` を true とすることで、ユーザーは任意にアカウントを作成可能
    - 環境変数 `ALLOW_USER_UPDATE_PASSWORD` を true とすることで、ユーザーは自身のパスワードを変更可能
  - スーパーユーザーがアカウント（初回起動時に作成）で`/admin`にアクセス。

### 管理者機能

- ユーザー一覧取得
- 一般ユーザー作成（または設定による自己サインアップ）
- パスワード再設定
- アカウントごとのパスワードログイン許可・禁止と、紛失時のパスキー一括失効
- アカウントロック解除
- 現在位置共有の許可・取り消し、ライブマップの作成・更新・失効
- 重ね合わせタイルの登録・編集・削除、有効・無効の切り替え
- AI接続・音声認識と、AIによるレイヤー作成・共通フォーム作成・条件保存の許可設定

### 権限モデル

| ロール       | 内容                                                  |
| ------------ | ----------------------------------------------------- |
| 管理者       | 初回セットアップで作成。管理系 API すべてにアクセス可 |
| 一般ユーザー | 管理者が作成、またはサインアップ（設定で制御）        |

レイヤ（グループ）・マーカー・図形・画像は所有ユーザー単位で分離され、本人のみ更新・削除できる。重ね合わせタイルの定義は管理者が共通管理し、利用するタイルの登録・解除はアカウントごとに行う。

### モバイル対応

User-Agent に `Mobile` が含まれるアクセスにはモバイル向け UI (`index-mobile.html`) を返す。ツール群はフローティングボタンと全画面モーダル中心の操作に最適化されており、一時共有 URL のプレビューも同様にモバイル用レイアウトを使い分ける。

![99-1_image.jpg](https://project.geocode-web.com/userguide/images/99-1_mobile.jpg)

## 技術スタック

```txt
バックエンド  : Rust 2024 + Axum + SQLx + SQLite
フロントエンド: Vue 3 + Vue Router + Pinia + Vite
デスクトップ  : Tauri 2
テンプレート  : Tera
認証          : JWT + HttpOnly Cookie + TOTP
アセット埋込  : rust-embed
エディタ      : Ace Editor
表示拡張      : marked
配布          : GitHub Actions + NSIS / MSI Installer
```

## セットアップ

インストーラで導入後、アプリを起動する。初回起動時はセットアップ画面が表示され、管理者アカウントや各種設定を入力する。

管理者ユーザー名とパスワードの初期値は、どちらも `geocodeweb`。ローカル環境を他の利用者と共有する場合や、サーバー単体モードで外部から接続可能にする場合は、セットアップ時に別のパスワードへ変更すること。

<img src="https://geocode-web-single.pages.dev/08_geocode-web_init_setup.png" width="400px">

初回セットアップで設定できる項目:

| 項目                               | 内容                                     |
| ---------------------------------- | ---------------------------------------- |
| アプリタイトル                     | ウィンドウタイトルや UI に表示される名称 |
| 管理者ユーザー名 / パスワード      | 初期管理者アカウント                     |
| アカウントロック回数               | この回数の失敗でアカウントをロックする   |
| 待機制限開始回数                   | この回数以上の失敗で再試行待ち状態にする |
| 待機時間（分）                     | 再試行待ち状態の継続時間                 |
| アクセストークン有効期限（分）     |                                          |
| リフレッシュトークン有効期限（分） |                                          |

設定完了後、以下が自動生成されてそのまま Wiki が使い始められる。

```txt
~/.geocode-web-single/
  ├── geocode-web-single.env.json   # 設定ファイル
  ├── geocode-web.sqlite            # SQLite DB
  ├── images/                       # アップロードファイル保存先
  └── tiles/                        # ローカル地図の利用時に作成
      ├── catalog.sqlite            # 登録・描画世代・ジョブ履歴の専用DB
      ├── datasets/                 # 取り込みで作る完成DB
      ├── png/                      # 保存PNGと事前生成記録
      └── work/                     # 取り込み作業領域
```

同じexeの`local-tiles` CLIまたは`local-tiles gui`で開く専用Tauri管理画面で、PBF取り込み、完成DB登録、背景追加、事前生成を行う。管理画面では通常アプリ・HTTPサーバー・タイル配信を起動しない。起動・操作方法は[ローカル地図](docs/LOCAL_TILES.md#サーバを起動せず管理画面を開く)を参照する。

同じ管理画面の「経路」では、元のOSM PBFから道路網を作成し、車・徒歩の経路線、距離、概算所要時間をオフラインで確認できる。作成済みの道路網はSingle版のHTTP窓口から配信でき、Single版・PostgreSQL版の通常地図の「OSRM設定」に登録できる。[道路網の作成](docs/LOCAL_TILES.md#車徒歩の経路を調べる)・[通常地図からの接続](docs/OSRM.md#作成済みのローカル道路網を使う)

`import --features standard-v2`では、建物・土地被覆・水域に加えて地名・主要なランドマーク名を持つ別完成DBを作る。`datasets prepare --style osm-like-v1`で道路・建物・文字・等高線・陰影・名称の言語を選び、同じDBから通常地図と地形付き地図を異なる描画世代として利用できる。通常地図は道路・建物・文字がon、等高線・陰影がoff、日本語優先となる。背景には`background add --render RENDER_ID --name 表示名`で別名を付けられる。

取り込みの既定は従来の道路形式で、文字のない`standard-v1`も継続利用できる。既存DBへ名称だけを追加することはできないため、名称表示には元PBFから新しい`standard-v2` DBを作る。既存のDB・PNG・背景・履歴は保持する。`--elevation-input`の国土地理院FGD-GMLから陰影・等高線、`--landmask-input`の処理済みWGS84陸域から海陸を生成する。新形式の`--contour-data off`は等高線をDBへ収録しない指定、準備時の`--contours off`は収録済み等高線を表示しない指定となる。元データの準備と四国の実行例は[ローカル地図](docs/LOCAL_TILES.md)を参照する。表示はPostgreSQL版と共通の`src_frontend`・`src/templates`、背景設定と通常のXYZ URLを使い、文字を含む生成処理は本体内で動く。同梱フォントと生成認定は`local-tiles build-info --json`の`font`・`osm_generation_verified`で確認できる。

国土地理院DEMの構成は`local-tiles elevation inspect --input PATH --json`で事前検査できる。JGD2000・JGD2011が混在する資料は、検査と取り込みへ`--elevation-datum-policy allow-jgd2000-2011`を付けて原座標・原標高で併用する。測地系や標高の補正は行わず、元CRSと採用状況を完成DBへ記録する。

全国の地名・ランドマーク名付き地図を初めて導入する場合は、[初回セットアップからの手順書](docs/JAPAN_LOCAL_TILES_SETUP.md)と[PowerShellスクリプト](scripts/setup-japan-local-tiles.ps1)を利用できる。全国PBF・陸域資料の取得、事前確認、名称付き再取り込み、背景登録に対応し、DEMを省略した通常地図から始められる。

`local-tiles gui` の「データの保存先」で、本体DBと `tiles` フォルダーを個別に切り替えられる。外付けドライブに移す場合は、アプリと生成処理を終了してファイルを移動し、このタブで新しい場所を選ぶ。管理DB・完成DB・PNG・作業領域の個別指定もできる。[データの保存先を変更する](docs/LOCAL_TILES.md#データの保存先を変更する)

## 起動方法

### 通常起動（Tauri デスクトップアプリ）

インストーラで導入後、アプリを起動する。

### サーバー単体モード

GUI を使わずコマンドラインで Axum サーバーを起動する。事前に Tauri GUI でセットアップを完了しておく必要がある。

```bash
# ホストのみ指定（ポートは 3000 を使用）
geocode_web_single -s 0.0.0.0

# ホスト:ポート形式でポートを指定
geocode_web_single -s 0.0.0.0:9090
```

Ctrl+C でグレースフルシャットダウンする。

> **HTTP 環境で運用する場合**
> デフォルトでは `SECURE_COOKIE=true` のため、HTTPS なしの環境では Cookie が機能しない。
> `~/.geocode-web-single/geocode-web-single.env.json` の `"secure_cookie"` を `"false"` に変更すること。

## 開発環境のセットアップ

### 前提ツール

- Rust 1.99.1（ローカル地図の認定構成。更新時は描画・取り込み回帰と認定記録を確認）
- Node.js 24.x（LTS）
- npm
- PowerShell 7 以上
- `sqlx-cli` 0.9.1（`cargo install sqlx-cli --version 0.9.1 --locked --no-default-features --features sqlite`）
- `tauri-cli`
- Windows では WebView2 が利用可能であること

リポジトリのルートで rustup 経由の Cargo を使うと、[rust-toolchain.toml](rust-toolchain.toml) により Rust 1.99.1 が選ばれる。Windows・Ubuntu ともに同じ版を使い、PC 全体の既定版は変更しない。オフラインで作業する場合は接続できるうちにツールチェーンと開発用の整形ツールを用意する。

```sh
rustup toolchain install 1.99.1 --profile minimal
rustup component add rustfmt --toolchain 1.99.1
rustup show active-toolchain
rustc --version
```

ローカル地図のビルド警告に「コンパイラの構成が未認定」と表示されたら、警告の認定値と使用値を比較する。[Rust の選択と認定結果の確認](CONTRIBUTING.md#rust-の選択と認定結果の確認)に従い、ビルドした実行ファイルを `local-tiles build-info --json` で確認する。配布済みアプリの利用に Rust は不要。

開発ツール用に `.env.example` を `.env` としてコピーする。配布アプリの実行時設定は `~/.geocode-web-single/geocode-web-single.env.json` を使用する。OSRMの接続例外はこのJSONの `osrm_allowed_origins` に、AIの接続例外は起動プロセスの環境変数 `AI_ALLOWED_ORIGINS` に指定する。[AIの導入](docs/AI_ASSISTANT.md#管理者による導入)・[OSRMの接続設定](docs/OSRM.md#接続設定)

```powershell
Copy-Item .env.example .env
```

### 1. 環境変数の設定（`.env`）

```
DATABASE_URL=sqlite:/path/to/GeoCode-Web-SingleBin/geocode-web.sqlite
CREATEDATABASE_PATH=/path/to/GeoCode-Web-SingleBin/geocode-web.sqlite
LIVE_LOCATION_UPLOAD_INTERVAL_SECONDS=5
LIVE_LOCATION_STALE_SECONDS=20
LIVE_LOCATION_OFFLINE_SECONDS=120
LIVE_MAP_SNAPSHOT_CACHE_SECONDS=2
LIVE_MAP_VIEWER_SESSION_MINUTES=720
LIVE_MAP_PASSWORD_ATTEMPT_LIMIT=5
LIVE_MAP_PASSWORD_WINDOW_MINUTES=10

# 開発時（フロントエンド開発サーバー使用時）
# VITE_IP_ADDRESS=http://localhost:3000
# VITE_ASSET_PATH=/

# フロントエンドビルド時
VITE_IP_ADDRESS=
VITE_ASSET_PATH=/assets/
```

現在位置共有関連の値はすべて任意で、上記が既定値となる。`LIVE_MAP_SNAPSHOT_CACHE_SECONDS` はRedisを利用できる場合の公開位置キャッシュ時間であり、Redisがない場合は無視される。`0` を指定すると新しい位置スナップショットをキャッシュしない。

### 2. SQLite データベースの作成

次はSQLxの開発・コンパイル検証用DBを用意する手順である。通常利用のDBはアプリ起動時に自動更新するため、この手順の対象にしない。

```bash
sqlx database create
sqlx migrate run
```

### Windows での開発タスク（just）

上記の開発用DBを準備したら、PowerShell 7 で `just` をインストールします。導入済みの場合はそのまま使えます。

```powershell
winget install --id Casey.Just --exact
```

新しいターミナルで `GeoCode-Web-Single` を開き、初回は手順3の `npm ci` を4構成分実行してください。以降は次のコマンドで開発用の単体実行ファイルを作成できます。

| コマンド | 実行内容 |
| --- | --- |
| `just verify` | フロントエンド4構成を整形・テストし、型検査と埋め込み資材の生成後に Rust の整形・テストとリリースビルドを実行します。 |
| `just dev` | `verify` の成功後に Tauri デスクトップアプリを通常起動します。初回はセットアップ画面が開きます。 |
| `just ui frontend-admin` | 管理画面だけを整形・テストします。`frontend`、`frontend-mobile`、`template-scripts` も指定できます。 |
| `just frontends` | フロントエンド4構成を整形・テストします。 |
| `just assets` | フロントエンド4構成の型を検査し、埋め込み資材を `target/frontend-dist` に生成します。 |
| `just backend` | 埋め込み資材を生成し、Rust を整形・テストします。 |
| `just build` | 埋め込み資材を生成し、単体実行ファイルをビルドします。既定の出力先は `target/release/geocode_web_single.exe` です。 |
| `just --list` | タスク一覧を表示します。 |

整形はソースファイルを更新します。いずれかの工程が失敗すると後続のタスクは停止します。`just verify` では埋め込み資材を一度だけ生成し、Rust と Tauri で共有します。

Windows の仮想メモリ不足を防ぐため、Cargo の並列ビルドは `-j 2` で最大2ジョブに制限しています。Rust のテストは [開発ガイド](CONTRIBUTING.md) に従い1スレッドで実行します。ディスク使用量を抑えるため、テスト用のデバッグ情報と増分ビルドは既定で無効です。`CARGO_PROFILE_TEST_DEBUG` と `CARGO_PROFILE_TEST_INCREMENTAL` で上書きできます。

### 3. フロントエンドのビルド

```powershell
npm ci --prefix src_frontend/frontend
npm ci --prefix src_frontend/frontend-mobile
npm ci --prefix src_frontend/frontend-admin
npm ci --prefix src_frontend/template-scripts
./scripts/build-frontend-assets.ps1 -SkipCargoBuild -OutputRoot target/frontend-dist
$env:GEOCODE_FRONTEND_DIST = (Resolve-Path target/frontend-dist).Path
$env:TAURI_CONFIG = @{ build = @{ frontendDist = $env:GEOCODE_FRONTEND_DIST } } | ConvertTo-Json -Compress
```

SQLite版のビルド制御はルートの`scripts/build-frontend-assets.ps1`で行います。選択した`target/`配下だけで資材を作り、実行中アプリのルート`dist/`や各フロントの既存`dist/`は変更しません。既存の未管理ディレクトリは上書きせず、新しい`-OutputRoot`を指定する方式です。`GEOCODE_FRONTEND_DIST`はRust側、`TAURI_CONFIG`はTauri側へ同じ資材を渡す設定です。

PC・モバイル・管理・テンプレートの4構成をVitestで検証し、地図キャッシュの保存・復元はChromiumのIndexedDBでも確認します。PRでは共有コードと変更行のカバレッジを表示します。[フロントエンドのテスト・計測手順](scripts/coverage/README.md#フロントエンドとprの変更行)

バックエンドのテストとカバレッジは、開発用DBを使わずに実行できます。[計測手順](scripts/coverage/README.md)、[計測結果](docs/COVERAGE_BACKEND.md)、[テスト改善の反映内容](docs/BACKEND_TEST_PORT.md)を参照してください。

### 4. sqlx オフラインクエリの準備

```bash
cargo sqlx prepare
```

### 5. Tauri アプリのビルド

`cargo tauri build` を直接実行しても Vue の変更は既存の資材に反映されません。古い資材にはログイン・新規登録画面の外部フォント参照が残り、オフラインで画面が開かない場合があります。ソース更新後は上記の隔離ビルドで資材を再生成し、Rust の `GEOCODE_FRONTEND_DIST` と Tauri の `build.frontendDist` に同じ絶対パスを指定してください。

既存資材を確認する場合は、プロジェクトのルートから実際に埋め込むディレクトリを指定します。既定の `dist` を使う場合は `node src_frontend/frontend/scripts/verify-auth-css.mjs dist` を実行します。検査に失敗した場合はビルドを止め、資材を再生成してください。

```powershell
node src_frontend/frontend/scripts/verify-auth-css.mjs "$env:GEOCODE_FRONTEND_DIST"
if ($LASTEXITCODE -ne 0) { throw "認証画面の CSS を確認してください。" }
@{ build = @{ frontendDist = $env:GEOCODE_FRONTEND_DIST } } |
    ConvertTo-Json | Set-Content target/tauri-frontend-config.json -Encoding utf8
cargo tauri build --config target/tauri-frontend-config.json
```

Windows では Tauri の NSIS インストーラ（`.exe`）と MSI インストーラ（`.msi`）に加えて、`target/release/` 直下に cargo が生成する単体実行ファイル（`.exe`）も出力される。

## GitHub Release ワークフロー

GitHub Actions では [.github/workflows/release.yml](.github/workflows/release.yml) により、Windows 向けリリースビルドを行う。

- トリガーは `v*` タグ push、または `workflow_dispatch`
- 実行環境は `windows-latest`
- ルートに CI 用の `.env` を生成し、`sqlx-cli` で SQLite スキーマを作成する
- `scripts/build-frontend-assets.ps1 -SkipCargoBuild -OutputRoot target/frontend-dist` で共通フロントを隔離ビルドし、埋込資材を集約する
- `cargo tauri build` で Windows NSIS インストーラ、MSI インストーラ、単体実行ファイルを生成する
- インストーラ（`.exe` / `.msi`）と単体の `.exe` に加え、同じビルドの対応ソース（`mov-ffmpeg-sources-0.13.0.zip`・`geocode-frontend-sources.zip`）とライセンス文書（`template-third-party-licenses.txt`・`LICENSE`・`THIRD_PARTY_NOTICES.md`）を GitHub Release の draft に添付する
- 公開前に添付ファイルが揃っていることと、各ファイルの SHA-256 が `checksums.txt` と一致することを確認する

## CI / PR 運用

Pull Request と保護ブランチへの push では [.github/workflows/ci.yml](.github/workflows/ci.yml) により、フロントエンドと地図テンプレート用TypeScriptの型チェック・テスト・ビルド、Tauri/Rust に埋め込む成果物生成、`cargo fmt --check`、`cargo test --locked` を実行する。

通常の作業ブランチからの PR は `develop` に集約し、リリース時に `develop` から `main` へマージする。`main` 上の `v*` タグ、または手動実行により [.github/workflows/release.yml](.github/workflows/release.yml) で draft Release を作成する。

このリポジトリは、SQLite のようにソースコードを公開して誰でも閲覧・クローンできる一方で、Pull Request による参加はメンテナーが許可したユーザー、Collaborator、または Organization member に限定する。詳細なCI/CD計画とGitHub側の設定項目は [.github/CICD_PLAN.md](.github/CICD_PLAN.md) を参照すること。

## OSS 公開とサポート方針

GeoCode-Web-Single は、ソースコードを OSS として公開しつつ、一般利用者には Windows 向けリリース成果物をフリーソフトのように利用できる形で配布します。

- 通常の不具合報告、機能要望、改善提案は GitHub Issue で受け付けます
- 大きな変更に入る前は、Issue で方針を相談してください
- Pull Request は許可済みユーザーからのみ受け付けます。詳しくは [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください
- セキュリティ上の問題は公開 Issue に書かず、[SECURITY_POLICY.md](SECURITY_POLICY.md) の案内に従ってください
- 現時点の主なサポート対象は Windows 版とデフォルトブランチ上の最新版です

### 公開前・配布前の確認

リリース前には、少なくとも以下を確認してください。

- `.env`、SQLite データベース、ローカル設定ファイル、個人情報を含むファイルがコミットや配布物に含まれていないこと
- スクリーンショット、サンプルデータ、ユーザーガイド画像に個人情報や公開できない地物情報が含まれていないこと
- 同梱している JavaScript、CSS、画像、アイコン、フォントなどの第三者コンポーネントが [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) に記載されていること
- リリース成果物に含めるファイルが、それぞれのライセンス条件を満たしていること

### 免責事項

このソフトウェアは現状有姿で提供されます。作者およびコントリビューターは、利用、運用、データ損失、設定不備、セキュリティ設定、外部公開設定、その他このソフトウェアに関連して発生した損害について、法令で認められる範囲で責任を負いません。

利用者は、自身の環境、ネットワーク、認証設定、バックアップ、公開範囲を確認したうえで利用してください。サポート、修正、過去バージョンへのバックポート、特定環境での動作は保証しません。

## Docker によるバイナリビルド（サーバー単体モード用）

Linux バイナリをクロスビルドする場合に使用する。

```bash
docker build -t geocode-web-single .
docker run --name geocode-web-app geocode-web-single
docker cp geocode-web-app:/web/target/release/geocode_web_single .
```

## Nginx プロキシサーバーを Docker で用意

```bash
docker run --name proxy-nginx --network=host -p 80:80 \
  -v $(pwd)/utils/nginx/nginx.conf.template:/etc/nginx/nginx.conf:ro \
  -d nginx
```

## License

GeoCode-Web-Single（SQLite版）のアプリケーション本体と、PostgreSQL版と共通のフロントエンド（`src_frontend/`・`src/templates/`）の自作部分は [MIT License](LICENSE) で公開しています。PostgreSQL版の独自バックエンドに対する利用条件はSQLite版には適用されません。

第三者コンポーネントにはそれぞれのライセンスが適用されます。MOV動画の変換に使うFFmpeg.wasmのコアはGPL-2.0-or-laterです。GPLが及ぶ結合物全体については、そのGPLの条件に従ってください。詳しくは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。

ログイン画面の「OSS Licenses」（`/licanses`）から、配布版に対応する共通フロントエンドとFFmpeg.wasmのソースをそれぞれZIP形式で取得できます。Windows版ではアプリの起動中にダウンロードするか、同じバージョンのGitHub Releaseの添付ファイルをご利用ください。

フロントエンドの初回ビルドではFFmpeg.wasmなどのソース約127 MBを追加取得します。対応ソースZIPを展開した `sources/` を指定して再利用する方法は[対応ソースの配布](src_frontend/template-scripts/SPECIFICATION.md#対応ソースの配布)を参照してください。

### 住所・緯度経度検索

通常のデスクトップ起動では `~/.geocode-web-single/geocode-web-single.env.json` の次の項目を設定し、再起動する。JSON設定が環境変数より優先される。古いJSONには各項目を `null` として補完し、既定のCSISを使用する。初回セットアップ画面への入力項目追加はない。

```json
{
  "geocoder_provider": "csis",
  "geocoder_url": null,
  "geocoder_api_key": null
}
```

上記は既存JSONへ設定する項目の抜粋。ABRを使用する場合は `geocoder_provider` を `abr`、`geocoder_url` を自前のエンドポイントに変更する。サーバー単体モード（`-s`）も同じJSONを使用する。以下の環境変数はJSONから内部設定へ渡す際の名前で、JSONの値が優先される。住所検索には外部サービス（または自前のABR）への接続が必要。

地図の検索欄に住所、または `緯度,経度` を入力して検索ボタン・Enterで移動できる。座標検索は外部通信を行わない。住所検索はアプリのサーバーを経由し、検索欄の下に候補のプルダウンを表示する。1件の場合も選択後に移動し、その地点にマーカーを表示する。住所検索のマーカーは1つだけ表示し、候補を選び直すと置き換える。ポップアップは自動では開かず、マーカーのクリックで確認できる。候補は入力の変更・再検索時にクリアするが、表示済みのマーカーは次の候補を選択するまで残る。住所検索のマーカーはデータベースには保存しない。座標検索では従来どおりマーカーを表示し、ポップアップを開く。該当する座標がない場合はモード説明欄に赤字で「検索結果に一致する座標はありません。」と表示する。通信失敗は別のメッセージで通知する。

環境変数を設定しなければ、CSISシンプルジオコーディングをキーなしで使用する。接続先を変更した場合はアプリを再起動する。Redisは住所検索の必須条件ではない。

| 環境変数 | 内容 | 未設定・空の場合 |
| --- | --- | --- |
| `GEOCODER_PROVIDER` | `gsi`（国土地理院形式）、`abr`（ABR形式）、`csis`（CSIS形式） | `csis` |
| `GEOCODER_URL` | 検索エンドポイントの完全なHTTP(S) URL | `gsi` は `https://msearch.gsi.go.jp/address-search/AddressSearch`、`csis` は `https://geocode.csis.u-tokyo.ac.jp/cgi-bin/simple_geocode.cgi`、`abr` は必須 |
| `GEOCODER_API_KEY` | 上流へ `X-API-Key` ヘッダーで送るキー | 認証なし |

自前のABRサーバーを指定する内部環境変数の対応例（通常起動では前述のJSONに設定）:

```dotenv
GEOCODER_PROVIDER=abr
GEOCODER_URL=http://abr:3000/geocode
# 認証プロキシ等がX-API-Keyを要求する場合のみ指定
# GEOCODER_API_KEY=YOUR_SERVER_SIDE_KEY
```

ABRは[公式OpenAPI 3.0.22仕様](https://github.com/digital-go-jp/abr-geocoder/blob/main/abrg/openapi/openapi.yml)の `/geocode` に対応する。`address` と `limit=5` を送り、`features[].geometry.coordinates`（経度・緯度）、`properties.matched_address`、`properties.match_level` を使用する。V2形式やGoogle APIは未対応。ABR自体のAPIキー認証を前提とせず、必要に応じて前段の認証プロキシで `X-API-Key` を検証する。

CSISを明示的に指定する例（未設定時もCSISを使用。公式サービスではURLとAPIキーの設定は不要）:

```dotenv
GEOCODER_PROVIDER=csis
```

国土地理院を使用する場合は `GEOCODER_PROVIDER=gsi` を指定する。提供元を切り替える際、以前の `GEOCODER_URL` が残っている場合は削除するか、新しい提供元のURLに変更する。

CSISは[シンプルジオコーディング](https://geocode.csis.u-tokyo.ac.jp/home/simple-geocoding/)のXML形式に対応する。`addr`、`charset=UTF8`、`series=ADDRESS` を送り、候補の住所と世界測地系の代表点を取得する。[参加規約](https://geocode.csis.u-tokyo.ac.jp/home/simple-geocoding/simple-geocoding-tems-of-use/)に従い、CSIS設定時はPC・モバイル・共有地図の右下の出典欄に「CSISシンプルジオコーディング実験を利用」を公式サイトへのリンク付きで表示する。タイル切り替え後も表記を維持する。実験サービスのため予告なく停止・終了する場合がある。

アプリの `/geocode` は `results` 配列（各要素に `address`・`latitude`・`longitude`）を返す。国土地理院・CSISは取得した候補、ABRは最大5件から座標が有効な候補を提供元の順序で返す。0件の場合は空配列となる。

国土地理院形式は `q` パラメーターとGeoJSON Featureの配列を使用する。APIの候補順を維持し、独自のランドマーク検索は行わない（提供元から施設候補が含まれる場合がある）。町字などの代表点へ移動する場合があり、建物単位の精度は保証しない。[国土地理院の公式案内](https://github.com/gsi-cyberjapan/gsimaps/issues/29)では、継続提供や仕様の保証がないことが説明されている。

APIキーはブラウザーに渡さず、接続先は管理者の環境変数のみで指定する。上流リダイレクトには追従せず、失敗時に別の提供元へ自動転送しない。住所は最大100文字、上流通信の待機時間は10秒。ログイン画面と共有地図の閲覧権限に応じて検索を許可する。提供元の追加は `src/geocoding/` 配下に接続処理を追加して行う。

### カメラ共有

Androidからライブマップへ映像を共有できます。既定では無効です。SQLite版の設定と運用手順は [カメラ共有](docs/CAMERA_SHARING.md) を参照してください。


## Raspberry PiなどのMJPEGカメラ表示

マーカー詳細に `![camera](https://camera.example.com/stream)` を記載すると、ポップアップ内で映像を表示します。配信元はMJPEGを返すURLを指定してください。通常画像のプレビューを経由せず、ポップアップを閉じると受信を解除します。印刷時は映像を表示しません。

LAN内のHTTPカメラを利用する場合は、`~/.geocode-web-single/geocode-web-single.env.json` に次の項目を設定します（既存JSONの他の項目は保持してください）。

```json
"http_image_allowed_origins": "http://192.168.1.20,http://192.168.1.21:8080"
```

対応するマーカーの記載例は `![camera](http://192.168.1.20/stream)` です。PiのCaddyが80番で公開する構成では、camera-streamerの内部ポート8080を指定しません。

- 設定はJSONが優先されます。`.env`へ追記する必要はありません。通常起動・サーバー単体モードともに同じ設定を使います。
- HTTPS画像は設定なしで許可します。未設定の古いJSONには空文字列を補完し、HTTP配信元を追加許可しません。同一配信元の許可は維持します。
- カンマ区切りの `http://IPv4[:ポート]` 形式です。ポートは1〜65535で、省略時は80番です。`:80`を指定しても同じ設定になります。前後の空白は除去し、重複はまとめます。
- ホスト名・IPv6・認証情報・パス（末尾の `/` を含む）・クエリー・フラグメント・ワイルドカード・空のリスト要素は拒否します。不正な設定では起動を停止します。
- 許可はカメラだけでなく画像全般に適用します。`allow_origins`とは別の設定です。
- 変更後はアプリ（サーバー単体モードではサーバー）を再起動し、地図ページを再読み込みしてください。IP変更時はJSONとマーカーのURLを更新します。
- ブラウザやWebViewのローカルネットワークアクセス許可・混在コンテンツ制限は別途適用されます。信頼する配信元へのアクセスを許可して確認し、表示できない環境ではカメラ側のHTTPS配信を使用してください。

実機確認では、配信URLを直接開けることに加え、ポップアップ開閉で接続が開始・停止すること、許可先を外すとCSPでブロックされることを確認してください。Tauri内の表示と外部ブラウザはそれぞれ確認が必要です。


### レイヤ共通フォーム・回答地図機能の更新

共通UIはPostgreSQL版と揃えています。回答地図の追加絞り込み・PCの地図印刷/CSV、所有者によるフォーム更新、レイヤ共通フォームを利用できます。レイヤ共通フォームはDBバージョン18で追加され、起動時には後続のマイグレーションも順に適用します。更新前にアプリを停止してDBをバックアップしてください。移行時に既存回答・公開URL・パスワードは変更しません。

### JSON取り込み要求の重複防止の更新

起動時のDBマイグレーション21で、取り込みの完了記録を保存する `json_import_receipt_model` を追加します。CLI/CI用の `migrations/20261023120000_json_import_receipts.sql` と同じSQLをランタイム移行にも登録しています。既存の地図・フォーム・回答はそのまま保持します。更新前にアプリを停止してDBをバックアップし、新しいバックエンドと共通フロントエンドを組み合わせて使用してください。

完了記録には要求ID・JSONファイルのSHA-256・完了日時を利用者単位で保存し、JSON本体は保存しません。記録は自動期限削除せず、アカウント削除時に削除します。取り込んだデータを後から編集・削除しても、同じ要求の再試行で取り込みは再実行しません。詳細と、利用中DBや `.env` を変更しないテスト手順は [JSONデータ入出力](docs/DATA_IMPORT_EXPORT.md) を参照してください。

### 回答地図の検索条件保存の更新

共通フロントエンドから、地図の絞り込み条件と色分け条件をアカウント単位で保存・呼び出し・削除できます。呼び出しは入力欄を復元し、実行ボタンで地図へ反映します。更新・共有は提供しません。

起動時マイグレーション22で `answer_map_saved_condition_model` を追加します。CLI/CIと同じ `migrations/20261025120000_answer_map_saved_conditions.sql` を使い、既存DBと保存済みデータを保持して更新・再起動できます。利用中DBへの手動適用は不要です。詳細は [フォーム回答](docs/FORM_ANSWERS.md#検索条件を保存呼び出すpostgresql版sqlite版) を参照してください。
