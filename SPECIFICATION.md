# GeoCode-Web-SingleBin 仕様書

## 1. 概要

本プロジェクトは、Rust/Axum 製の API サーバーと Vue 3 製のフロントエンドを 1 つの配布物にまとめたマッピングアプリケーションである。通常は Tauri アプリとして動作し、初回セットアップ後にローカル HTTP サーバーを内蔵起動して UI を表示する。加えて `-s` オプションによるサーバー単体モードも備える。

主な目的は以下のとおり。

- オフラインまたはローカルネットワーク内で動作する個人向け/小規模チーム向け地図メモ環境を提供する
- 地図上のマーカーに Markdown ベースの説明を紐付け、簡易 Wiki として扱えるようにする
- レイヤに紐付いたポリゴン/ポリライン/矩形を描画し、地図上の範囲や経路を表現できるようにする
- 画像・PDF・動画・3D空間（GLB・SPZ）をアップロードし、マーカー詳細へ埋め込めるようにする
- レイヤ単位で情報を整理し、JSON によるエクスポート/インポートで持ち運び可能にする
- 必要な範囲だけを一時共有 URL として外部共有し、必要に応じて共有パスワードで保護できるようにする
- Windows 向けにセットアップ済みの単一配布物として提供し、導入を簡素化する

### GeoCode-Web との差異吸収

PostgreSQL から SQLite を使用することによる差分吸収は **全てバックエンドで行う**。これにより **フロントエンドは全て同一のものをコピーして使用可能な状態とする**。つまり、 SingleBin のフロントエンドにて発生したエラーはバックエンドで修正する。これは `src/templates` も同様。

**具体例**

- PostgreSQL の JSONB が使えないため、本体は `serde_json::Value` を使用するところ、 String 型となる場合は、テキストから JSON へのパースはフロントではなく、バックエンドで行ってから返却するといったもの。

この方針はPostgreSQL版と共通の機能に適用する。ローカルOSMタイルの生成・配信はSQLite版固有の機能で、PostgreSQL版への実装は予定しない。表示には共通の`src_frontend/`・`src/templates/`と通常のXYZ背景を使用する。

タイル生成の管理は同じ本体exeの`local-tiles` CLIと、`local-tiles gui`で開く独立したTauri管理画面から行う。管理画面では通常アプリ・HTTPサーバー・タイル配信を起動しない。共通Webフロントに生成管理画面を追加せず、管理HTTP APIも設けない。操作方法は[ローカル地図](docs/LOCAL_TILES.md)を参照する。

同じ管理画面の「経路」タブからOSM PBFを指定すると、非表示ワーカーが普通乗用車・徒歩の両方に対応する道路網を専用SQLiteに構築する。完成世代に対する経路検索は管理画面からTauri IPCで実行し、経路線・距離・静的な所要時間を表示する。背景にはローカルの事前生成済みPNGを利用できる。構築の進捗・取消・履歴はタイル管理画面に統合する。

## 2. システム構成

### 2.1 バックエンド

- 言語: Rust 2024
- Web: Axum
- DB: SQLite
- テンプレート: Tera
- 認証: JWT(access/refresh) + HttpOnly Cookie
- 二段階認証: TOTP
- パスキー認証: WebAuthn（任意）
- 静的ファイル配布: `rust-embed`

### 2.2 フロントエンド

- Vue 3 + Vue Router + Pinia
- Vite ビルド
- `marked` によるプレビュー強化
- `ace-builds` (Ace Editor) によるコード編集
- Service Worker 登録あり

### 2.3 デスクトップラッパー

- Tauri 2
- 通常起動時は `http://localhost:3000/index` を WebView で開く
- 外部リンクは Tauri コマンド経由で既定ブラウザに委譲する

## 3. 起動モード

### 3.1 Tauri 通常起動

- 設定ファイル `~/.geocode-web-single/geocode-web-single.env.json` がない場合、初回セットアップ画面を表示する
- セットアップ完了後、設定を保存し、SQLite と初期データを作成し、Axum サーバーを起動する
- 設定ファイルがある場合はその内容でサーバーを起動し、メイン画面を開く
- メインウィンドウ破棄時には Axum サーバーへシャットダウン信号を送る

### 3.2 サーバー単体モード

- `geocode_web_single -s <ADDR>` で起動する
- `<ADDR>` はホストのみ（"0.0.0.0"）またはホスト:ポート（"0.0.0.0:9090"）形式を受け付ける
- ポートが省略された場合は `3000` を使用する
- 例: `-s 0.0.0.0` -> `0.0.0.0:3000`
- 例: `-s 0.0.0.0:9090` -> `0.0.0.0:9090`
- 事前に GUI 起動で設定ファイルを作成済みであることが前提
- Ctrl+C でグレースフルシャットダウンする

## 4. 初回セットアップ

初回セットアップ画面では次を入力する。

- アプリタイトル
- 管理者ユーザー名
- 管理者パスワード
- アカウントロック回数
- 待機制限開始回数
- 待機時間(分)
- アクセストークン有効期限(分)
- リフレッシュトークン有効期限(分)

管理者ユーザー名とパスワードは、デスクトップ版の導入容易性を優先して、どちらも `geocodeweb` を初期値とする。管理者パスワードは8文字以上とし、セットアップ画面で任意の値へ変更できる。

セットアップ完了時に以下を自動生成する。

- 設定 JSON
- SQLite DB ファイル `~/.geocode-web-single/geocode-web.sqlite`
- 画像保存ディレクトリ `~/.geocode-web-single/images`
- ランダムな `SECRET_KEY`

## 5. 設定と保存先

### 5.1 主な設定値

起動時に設定 JSON と起動元の環境変数から次の実効設定を決定する。

- `APP_TITLE`
- `DATABASE_URL`
- `CREATEDATABASE_PATH`
- `SECRET_KEY`
- `IMAGE_FILES_PATH`
- `UPLOAD_FILE_PATH`
- `FAILED_ACCOUNT_LOCK`
- `NEXT_CHALLENGE_MINUTES`
- `CHALLENGE_LIMIT_TIME_FAILEDCOUNT`
- `ADMIN_USERNAME`
- `ADMIN_PASSWORD`
- `ACCESS_TOKEN_EXP_MINUTUES`
- `REFRESH_TOKEN_EXP_MINUTUES`
- `CACHE_CONTROL`
- `SECURE_COOKIE`
- `SERVICE_NAME`
- `RUST_LOG`
- `ALLOW_USER_CREATE_ACCOUNT`
- `ALLOW_USER_UPDATE_PASSWORD`
- `ALLOW_ORIGINS`
- `VECTOR_TILE_ALLOWED_ORIGINS`
- `TILE_PROXY_ALLOWED_ORIGINS`
- `TILE_SETTINGS_ENCRYPTION_KEY`
- `GOOGLE_MAPS_ENCRYPTION_KEY`（起動時に指定すると設定JSONのGoogle Maps用暗号鍵より優先）
- `OSRM_ALLOWED_ORIGINS`（設定JSONの `osrm_allowed_origins` から反映する、呼び出し側の接続許可オリジン）
- `OSRM_ENCRYPTION_KEY`（OSRM暗号鍵の任意の実行時優先指定）
- `REDIS_URL`
- `REDIS_CONNECT_TIMEOUT_SECONDS`
- `TILE_CACHE_TTL_SECONDS`
- `TILE_CACHE_NAMESPACE`
- `MARKER_FORM_STORAGE_QUOTA_BYTES`（未設定時は1 GiB）
- `LIVE_LOCATION_UPLOAD_INTERVAL_SECONDS`（未設定時は5秒）
- `LIVE_LOCATION_STALE_SECONDS`（未設定時は20秒）
- `LIVE_LOCATION_OFFLINE_SECONDS`（未設定時は120秒）
- `LIVE_MAP_SNAPSHOT_CACHE_SECONDS`（未設定時は2秒）
- `LIVE_MAP_VIEWER_SESSION_MINUTES`（未設定時は720分）
- `LIVE_MAP_PASSWORD_ATTEMPT_LIMIT`（未設定時は5回）
- `LIVE_MAP_PASSWORD_WINDOW_MINUTES`（未設定時は10分）

AIの配備鍵は設定JSONの `ai_encryption_key` に保存し、通常起動・サーバー単体モードとも未設定・`null` なら補完する。既存の環境変数 `AI_ENCRYPTION_KEY` があれば同じ値を採用し、なければ暗号学的乱数で32バイトを生成してBase64で保存する。実行時は環境変数を優先するが、既存JSON鍵は上書きしない。不正な明示鍵や、全鍵不在で本体DBに暗号化APIキーがある場合は再生成せず拒否する。読み取り専用のタイルCLIでは鍵の生成・保存をしない。`AI_ALLOWED_ORIGINS` は引き続き起動プロセスの環境変数で、配布アプリは `.env` を自動読込しない。[AIの導入](docs/AI_ASSISTANT.md#管理者による導入)を参照する。

OSRMの暗号鍵は32バイトをBase64で表した値とし、設定JSONの `osrm_encryption_key` に保存する。通常起動・サーバー単体モードでは、項目が未指定または `null` の場合に既存の `OSRM_ENCRYPTION_KEY` から補完する。両方が未設定で暗号化済みのOSRM APIキーが存在しない場合は、暗号学的乱数で鍵を生成して設定JSONへ保存する。実行時には環境変数を優先し、保存済みのJSON鍵を保持する。不正な明示鍵や、暗号化済みのAPIキーがある状態で鍵が失われた場合は起動エラーとする。読み取り専用のローカル地図CLIは鍵の生成・保存を行わない。

OSRMの接続例外は、設定JSONの `osrm_allowed_origins` を通常起動・サーバー単体起動時に反映する。新規セットアップ時は空文字列とする。既存の設定JSONに項目が欠けている場合のみ、初回の通常起動またはサーバー単体起動で、起動元の `OSRM_ALLOWED_ORIGINS` に含まれる有効なオリジンをJSONへ移行する。JSONの空文字列と明示的な `null` は接続例外0件を意味する。ローカル経路を配信するSingle版の受信用キーは、配信プロセスの環境変数 `LOCAL_ROUTING_HTTP_API_KEY` に指定する。[OSRMの接続設定](docs/OSRM.md#接続設定)

設定 JSON は `src/model/common.rs` の `ApplicationInitSetup` に対応する。起動時の読み込みは `src/init.rs` の `read_env_json` が行う。初回設定後・通常起動・サーバー単体起動では `src/config/runtime.rs` が実効設定を保持し、プロセス全体の環境変数は変更しない。

Redisは現在位置共有機能の必須構成ではない。接続がない場合はSQLiteを直接参照し、接続できる場合だけ公開位置スナップショットの短時間キャッシュに使用する。`LIVE_MAP_SNAPSHOT_CACHE_SECONDS=0` では新規キャッシュ保存を無効化する。

### 5.2 設定 JSON の必須項目と任意項目

設定 JSON の項目は、欠落時に起動を止める必須項目と、既定値で補完できる任意項目に分ける。

必須項目:

- `app_title`
- `access_token_exp_minutes`
- `refresh_token_exp_minutes`
- `secret_key`
- `admin_username`
- `admin_passwotd`
- `failed_account_lock`
- `next_challenge_minutes`
- `challenge_limit_time_failed_count`

任意項目:

- `sqlite_database_path`
- `database_url`
- `image_file_path`
- `upload_file_path`
- `max_upload_file_size_mb`（1ファイルの上限。MiB単位の整数またはその文字列。既定・最低は100）
- `cache_control`
- `secure_cookie`
- `service_name`
- `rust_log`
- `allow_user_create_account`
- `allow_user_update_password`
- `allow_origins`
- `vector_tile_allowed_origins`（既定空、HTTPSオリジンをカンマ区切りで指定）
- `tile_proxy_allowed_origins`（既定空、HTTP・LANの中継先を許可する場合に指定）
- `tile_settings_encryption_key`（項目省略・`null`の場合は生成して設定JSONへ保存。不正な文字列は起動時に拒否）
- `google_maps_encryption_key`（Google Maps専用の32バイトの暗号鍵をBase64で指定。環境変数`GOOGLE_MAPS_ENCRYPTION_KEY`が優先され、両方とも未指定の場合は`tile_settings_encryption_key`を使用）
- `ai_encryption_key`（項目省略・`null`の場合は既存の環境変数から継承、または安全を確認して生成・保存。不正な明示鍵は起動時に拒否）
- `osrm_allowed_origins`（既定は空文字列。OSRMへのHTTP・内部ネットワーク接続を許可するオリジンをカンマ区切りで指定）
- `osrm_encryption_key`（項目省略・`null`の場合は既存の環境変数から継承、または暗号化済みのOSRM APIキーがないことを確認して生成・保存）
- `local_routing_http` の `enabled` と `dataset` で、完成済み道路網の表示名を指定して車・徒歩のOSRM互換窓口を有効にできる。既定は無効。`local-tiles gui` の「経路」から配信設定と任意の許可オリジン1件（入力の初期値は `http://127.0.0.1:3000`）を同時に保存できる。Single本体の次回起動で反映し、同名の新しい完成世代は次の検索から利用する。[ローカル道路網の公開設定](docs/OSRM.md#作成済みのローカル道路網を使う)
- `redis_url`
- `redis_connect_timeout_seconds`
- `tile_cache_ttl_seconds`
- `tile_cache_namespace`
- `marker_form_storage_quota_bytes`
- `live_location_upload_interval_seconds`
- `live_location_stale_seconds`
- `live_location_offline_seconds`
- `live_map_snapshot_cache_seconds`
- `live_map_viewer_session_minutes`
- `live_map_password_attempt_limit`
- `live_map_password_window_minutes`

任意項目が欠落している場合、`read_env_json` は現在の既定値で補完し、元ファイルを `geocode-web-single.env.json.bak` としてバックアップしたうえで、補完済みの `geocode-web-single.env.json` を保存する。バックアップファイルが既に存在する場合は上書きしない。

JSON として不正な場合、または必須項目が欠落している場合は、自動補完せず起動エラーとする。これにより、管理者認証情報やトークン署名鍵など、推測生成すると既存環境を壊す項目を保護する。

### 5.3 設定項目追加時の更新箇所

新しい設定項目を追加する場合は、必須項目か任意項目かを先に決める。

任意項目として追加する場合:

- `src/model/common.rs`
  - `ApplicationInitSetup` にフィールドを追加する
- `src/init.rs`
  - `ApplicationInitSetupPartial` に `Option<T>` としてフィールドを追加する
  - `EnvDefaults` と `env_defaults` に既定値を追加する
  - `env_json_requires_migration` の移行対象一覧にフィールド名を追加する
  - `complete_env` で既存値優先、欠落時は既定値を使うように追加する
  - `build_env_from_form` で初回セットアップ時の値を設定する
  - `read_env_json` 系のテストに、欠落時補完または既存値維持の確認を追加する
- `src/config/runtime.rs`
  - 設定 JSON の値、未指定時の扱い、起動元の環境変数との優先順位を定義する
- `src/config.rs`
  - `Config` にフィールドを追加し、実効設定から読み込む
  - 任意機能の場合は `ok()` や `unwrap_or` などで安全な既定値を持たせる
- `SPECIFICATION.md`
  - `5.1 主な設定値` と `5.2 設定 JSON の必須項目と任意項目` を更新する

必須項目として追加する場合:

- 任意項目の更新箇所に加えて、`src/init.rs` の `complete_env` で `required!` 対象に追加する
- `env_json_requires_migration` には追加しない。必須項目は欠落時に補完せず、起動エラーとして扱う
- 初回セットアップ画面から入力させる値であれば、`setup/index.html` と `SetupForm`、`build_env_from_form` を更新する
- 既存環境を起動不能にする変更になるため、可能な限り任意項目として安全な既定値を用意できないか検討する

### 5.4 ファイル保存先

- 設定: `~/.geocode-web-single/geocode-web-single.env.json`
- 設定バックアップ: `~/.geocode-web-single/geocode-web-single.env.json.bak`
- DB: `~/.geocode-web-single/geocode-web.sqlite`
- アップロードファイル: `~/.geocode-web-single/images/<先頭5文字>/<uuid_filename>`

## 6. データモデル

### 6.1 `user_model`

- ユーザー ID
- ログインユーザー名
- bcrypt ハッシュ済みパスワード
- 管理者フラグ `is_superuser`
- ログイン失敗回数
- 次回ログイン許可時刻
- ロック状態
- プライバシーモード
- TOTP 一時認証状態
- TOTP 本番シークレット / 仮シークレット
- パスワードログインの許可状態・変更の版番号・最後に受理したTOTPの時間ステップ
- 現在位置共有許可フラグ `can_share_live_location`（既定値は `false`）

起動時マイグレーション35とSQLxは同じ `20261214090000_add_passkey_auth.sql` を使用する。既存ユーザーはパスワードログイン許可で移行する。`account_passkey` には利用者ごとの公開鍵情報、`passkey_challenge` には操作別の一時状態、`passkey_rate_limit` と `auth_attempt_reservation` には試行回数と照合中の予約を保存する。利用者IDは従来のTEXTを保持し、資格情報IDはBLOB、WebAuthnの状態はJSON文字列、期限はUnix秒で扱う。

### 6.2 `layer_model` / `marker_info_model`

地図上の情報は「レイヤ」と「マーカー」で管理する。

- `layer_model`
  - レイヤ ID
  - 所有者ユーザー ID
  - レイヤ名
  - マスターレイヤ判定 `is_master`
  - 作成日時 / 更新日時
- `marker_info_model`
  - マーカー ID
  - 所有者ユーザー ID
  - 所属レイヤ ID
  - マーカー名
  - 緯度 / 経度
  - Markdown 形式の詳細本文 `detail`
  - 作成日時 / 更新日時

### 6.3 `image_model`

- 画像 ID
- 所有者ユーザー ID
- 元ファイル名
- UUID ベース保存名
- 作成日時

実ファイルはアップロードディレクトリへ保存する。画像サムネイルや動画 poster は DB には保持せず、同じ UUID stem を持つファイルとして `thumb` サブディレクトリに保存する。

3D空間にも同じテーブルを使用する。元の名前を保持し、保存名には小文字の `.glb` または `.spz` を付ける。モデル本体はそのまま保存し、サムネイルは作成しない。

### 6.4 `shape_model`

地図上の図形はレイヤに紐付けて管理する。

- 図形 ID
- 所有者ユーザー ID
- 所属レイヤ ID
- 図形種別 `shape_type`
  - `polygon`
  - `polyline`
  - `rectangle`
  - `circle`
- 図形名 `name`
  - 任意
  - 80 文字以内
- GeoJSON 本文 `geojson`
  - SQLite では TEXT として保存し、バックエンドで `serde_json::Value` との相互変換を行う
- 作成日時 / 更新日時

### 6.5 `temporary_urls`

- 一時 URL ID
- 発行ユーザー ID
- 公開 URL パス
- 有効期限
- 共有パスワードハッシュ
- 共有対象レイヤ一覧(JSON)
- 共有対象マーカー一覧(JSON)
- 共有対象図形一覧(JSON)
- 重ね合わせタイルの共有可否（`include_tile_overlays`）
- 任意の表示スナップショット（`map_snapshot TEXT`、通常共有は`NULL`）
- 作成日時
- 通常共有とPC全画面地図の共有は、同じ所有者がそれぞれ複数発行できる。共有IDごとにラベル（`label TEXT`、既存行は`NULL`）を持つ

レイヤ・マーカー・図形は既存のJSON TEXT欄へ保存し、`map_snapshot`には`{version,state,tileServers,tileOverlays}`のJSON文字列を保存する。`version`は全背景がラスタなら`1`、保存する一覧にベクタを含む場合は`2`を使用し、背景ごとの`kind`・`style_url`を保持する。表示状態には中心・ズーム・背景地図ID、タイルのON／OFF、グループ・対象ID、色分け結果、検索文字列、マーカー／図形／図形名表示、クラスタ設定を含める。レコード本体を重複保存しない。

起動時マイグレーション23でnullableな`map_snapshot TEXT`を自動追加する。SQLx用の`migrations/20261105120000_add_map_snapshot_to_temporary_urls.sql`も同じ列を定義する。表示状態を持つURLは全画面地図、持たないURLは地図トップから更新する。起動時マイグレーション33でラベル列を追加し、既存URLと共有内容を保持する。実行時マイグレーションとSQLx用の移行定義を整合させ、通常利用DBをテスト準備先にしない。

### 6.6 `application_settings`

起動後に DB 上で参照されるログイン制限設定。

- `login_attempts_limit`
- `next_challenge_minutes`
- `challenge_limit_start`

### 6.7 `live_location_session`

- `user_id`: TEXT、主キー
- `session_id`: TEXT、共有開始ごとに更新するUUID
- `latitude` / `longitude`
- `accuracy_m` / `heading_deg` / `speed_mps`
- `sequence_no`: 同一セッション内の更新順序
- `observed_at`: ブラウザ側の観測時刻
- `received_at`: サーバー側の最終受信時刻
- `started_at`

1アカウントにつき最新位置を1件だけ保持し、履歴は保存しない。新しい共有開始時は同じ `user_id` の行を更新し、以前の `session_id` からの更新を無効にする。

### 6.8 `live_map`

- `id`: TEXT、主キーとなるUUID
- `public_id`: 公開URLに使用する一意なUUID
- `name` / `created_by`
- `use_tile_overlays`: 重ね合わせタイルを使用するか（既定値true）
- `layers_configured_by`: 公開レイヤを設定した管理者のUUID（TEXT、未設定はnull）
- `password_hash`: 任意の共有パスワードのbcryptハッシュ
- `access_version`: 認証Cookieとキャッシュを無効化する世代番号
- `created_at` / `updated_at` / `expires_at` / `revoked_at`

`revoked_at IS NULL` の行はアプリケーション全体で1件に制限する。期限切れの行は新しい共有マップ作成時に失効させる。

### 6.9 `live_map_member`

- `id`: TEXT、主キーとなるUUID
- `map_id` / `user_id`
- `display_name`: 公開マップ上の表示名
- `marker_color`: `#RRGGBB` 形式の表示色
- `group_id`: 所属グループのUUID（TEXT）。未所属はNULL
- `sort_order`

同じマップへ同じユーザーを重複登録できない。`live_map_member_group` はマップごとにグループのID・名前・表示順を保持する。所属には同じマップのグループを指定できる。グループを削除すると、所属メンバーは共有対象に残り、`group_id` はNULLになる。既存DBの更新時は全員を未所属として引き継ぐ。

### 6.10 `live_map_password_rate_limit`

- `map_id` / `client_key`: 複合主キー
- `window_started_at` / `attempt_count`

接続元IPアドレスとUser-Agentから生成したキーにより、共有パスワードの試行回数を接続元単位で保持する。

### 6.11 `ai_settings` / `ai_operation_model`

起動時マイグレーション26・27が、SQLx用と同じSQLファイルから追加する。通常利用のDBへの手動適用は不要。`ai_settings` は1行の接続設定JSON（TEXT）、設定版UUID（TEXT）、暗号化したLLM・音声キー（BLOB）、更新者とUTC日時を保存する。`ai_operation_model` は操作ID、所有者、設定版、確認対象・要求ハッシュ・期限・確定結果を保持する。

ユーザーIDは既存の文字列形式を保持し、APIの設定版・新規操作IDはUUIDを維持する。設定保存・永続操作は `BEGIN IMMEDIATE` で書き込み権を確保し、設定競合と同じ操作IDの二重確定を防ぐ。APIキーの暗号化はAES-256-GCMと接続先に結び付けたAADを使い、復元にはDBと、暗号化に使った `ai_encryption_key` または `AI_ENCRYPTION_KEY` が必要。自動生成への変更で暗号文形式・AAD・DBマイグレーションは変更しない。詳細は [AIアシスタント](docs/AI_ASSISTANT.md) を参照する。

## 7. 認証とセキュリティ

### 7.1 認証方式

- アクセストークンとリフレッシュトークンを JWT で発行する
- 両トークンは HttpOnly Cookie で返却する
- `SameSite=Strict`
- `Secure` は設定に依存する
- リフレッシュトークン Cookie の Path は `/account/refresh`

### 7.2 ミドルウェア

- `CookieValidator`: アクセストークン必須 API 用
- `RefreshCookieValidator`: リフレッシュトークン必須 API 用
- `FlexibleCookieValidator`: トークンがなくても匿名相当で通す静的画像配信用

### 7.3 ログイン制御

- 認証失敗回数は DB 設定に従ってカウントされる
- `challenge_limit_start` 回以上失敗すると一定時間再試行待ちになる
- `login_attempts_limit - 1` 到達時にアカウントはロックされる
- ログイン成功時は失敗回数をリセットする

### 7.4 TOTP

- パスワード認証成功後、TOTP 有効ユーザーは追加トークン入力を求められる
- パスワード照合後の `challenge_id` は3分間有効で、再発行時や認証世代の更新時に失効する
- TOTP 有効化は QR コード提示 -> 6 桁コード検証 -> 本番シークレット昇格の流れ
- 同一の時間ステップのコードを複数回受理しない。ログイン用TOTPと設定変更の再認証は、利用者ごとに別々に10分間で5回まで失敗を記録する。上限時はHTTP 429と `Retry-After` を返す

#### パスキーとログイン方法

- 通常起動とサーバー単体モードで設定JSONを読み、パスキーの4項目について起動プロセスの同名大文字の環境変数を優先する。`passkey_enabled` が未指定または文字列 `"false"` なら無効。有効時は `passkey_rp_id` と `passkey_origin` を必須とし、HTTPSでは `secure_cookie` を有効にする。HTTPはlocalhostのみ許可する。`passkey_trusted_proxy` は接続元IPが一致する場合に限り `X-Real-IP` を利用するための任意設定
- `--check-passkey-config` は本体DBへの接続なしで設定を検査する。`--expire-passkey-challenges ORIGIN` は指定したオリジンの有効なチャレンジだけを失効する。通常起動では他のプロセスが発行した有効なチャレンジを維持する
- `/app-init` の `passkey_enabled` と `passkey_origin` を参照し、ユーザー名を指定してログインする。端末の本人確認が必須で、成功時は追加のTOTP入力を省略する。登録は利用者・RPごとに5件まで。チャレンジは3分間有効で、Cookie、オリジン、操作内容、認証世代と照合して一度だけ使用する
- 本人はパスキーで再認証し、管理者は本人以外の対象者について再認証してパスワードログイン設定を変更する。禁止には使用確認済みのパスキーが必要。全紛失時は管理者が先にパスワードログインを許可し、改めて全パスキーを失効させる。機能停止中もこの管理者復旧は可能。管理者のパスワード再設定だけでは禁止状態は変わらない
- 署名やパスワードを照合する間は書き込み権を解放する。確定処理は `BEGIN IMMEDIATE` で直列化し、認証世代や対象の版を再確認する。詳細は[アカウント認証](docs/ACCOUNT_AUTHENTICATION.md)と[管理者機能](docs/ADMINISTRATION.md)を参照する

### 7.5 ファイル配信制御

- ファイルは所有者本人が閲覧でき、所有者がプライバシーモード OFF の場合はURLを知る他者も閲覧できる
- 静的アセット配信では簡易ファイル名サニタイズを行う
- アップロード許可拡張子は `png/jpg/jpeg/gif/webp/pdf/mp4/glb/spz`
- `POST /images/upload` の主ファイルは設定JSONの `max_upload_file_size_mb` まで、リクエスト全体は動画ポスターとmultipartの付加分を含めてその上限＋6 MiBまで。超過時はHTTP 413を返す。他のAPIの上限は変更しない
- 画像は再エンコードされ、EXIF 等を除去して保存される
- 画像アップロード時はサムネイルを生成する
- PC・モバイルでMOVを選択した場合は、ブラウザー内のFFmpeg.wasmでMP4に変換する。WebAssemblyの実行許可は変換専用Workerに限り、サーバーへは変換済みのMP4を送る
- MP4 アップロード時はフロントエンドで poster 画像を生成し、サーバーは `thumb/<uuid>.jpg` として保存する
- `/static/images/{image_name}?thumb=true` は画像のサムネイルまたは動画 poster を優先し、存在しない場合は元ファイルへフォールバックする。3D空間では404を返す
- GLB・SPZは専用画面と本体で保存名、所有者の公開設定、実体の有無を確認する。部分取得・条件付き取得も同じ認可を行い、`Cache-Control: private, no-store` を付ける。各形式の描画に必要なCSPはその専用画面だけに適用する

### 7.6 一時共有 URL の保護

- 共有 URL には任意の共有パスワードを設定できる
- 共有パスワードは前後の空白除去後のUTF-8バイト長で4～64バイト
- パスワードは bcrypt ハッシュとして `temporary_urls.password_hash` に保存する
- パスワード保護された共有 URL への GET は入力画面を返し、POST で検証成功した場合に共有マップを描画する
- スナップショット共有では対象の所有者・存在・所属、ID集合、座標・GeoJSON・色・件数・容量をサーバーでも検証し、未知の付随情報を共有へ持ち込まない
- アイコンの参照と背景・タイル定義を管理済みの設定と照合する。削除・所属変更・定義変更で検証できない場合は保存せず、地図を開き直す
- 地図・パスワード・期限切れ／Not FoundのHTMLは`Cache-Control: no-store`とし、JSONは`json_encode_for_html`で埋め込む。配布済みの内容を停止操作だけで回収する機能ではない

### 7.7 現在位置共有マップの保護

- 公開URLはログイン不要とし、必要な場合だけ共有パスワードを設定する
- パスワードは4文字以上、64バイト以内とし、bcryptハッシュだけを保存する
- 認証成功時は署名済みHttpOnly Cookieを発行する。既定の有効期間は12時間で、マップの有効期限を超えない
- パスワード変更・解除、URL再発行、マップ失効では `access_version` を更新し、既存の認証Cookieとキャッシュを無効化する
- 同一接続元のパスワード試行を既定で10分間に5回までに制限する
- 公開ページと位置APIは `Cache-Control: no-store` と `Referrer-Policy: no-referrer` を返す

## 8. 権限モデル

- 管理者: 初期作成される `is_superuser = true` ユーザー
- 一般ユーザー: 通常アカウント

権限の基本ルール:

- すべてのレイヤ・マーカー・画像は所有ユーザー単位で分離され、本人のみ更新・削除できる
- 図形も所有ユーザー単位で分離され、本人のみ作成・更新・削除できる
- マスターレイヤは各ユーザー作成時に自動生成され、名称変更と削除は不可
- 管理系 API は `is_superuser = true` のユーザーのみ利用できる
- 一般ユーザーは自分自身のアカウント設定変更、レイヤ操作、マーカー操作、図形操作、画像操作、共有 URL 発行のみ可能
- 画像の参照は匿名でも到達できるが、実際の返却可否は所有者本人または所有者のプライバシーモード設定で決まる
- 一時共有 URL のレイヤ・マーカー・図形は保存済みデータを表示する。通常共有のタイルは共有が有効な場合に作成者の最新登録を取得し、PC全画面地図の共有では保存済みの背景・タイル定義と表示状態を使用する

## 9. 主な機能

### 9.1 アカウント

- ログイン
- ログアウト相当: 期限 0 のトークンで Cookie を上書き
- サインアップ
  - `ALLOW_USER_CREATE_ACCOUNT` が true の場合のみ公開
  - 初回セットアップ既定値は false
- パスワード変更
  - `ALLOW_USER_UPDATE_PASSWORD=true` の場合のみ有効
- 自分のユーザー名/ID 取得
- プライバシーモード切替
- TOTP 有効化/無効化

### 9.2 レイヤ管理

- マスターレイヤ ID 取得
- レイヤ一覧取得
- レイヤ追加
- レイヤ名変更
- レイヤ削除
  - ただしマスターレイヤは削除不可

### 9.3 マーカー管理

- マーカー作成
- マーカー一覧取得
- マーカー位置更新
- マーカー名/本文/所属レイヤ更新
- マーカー削除
- マーカー検索
  - マスターレイヤ選択時は全レイヤ横断
  - 個別レイヤ選択時は当該レイヤ内のみ

### 9.4 地図表示・図形描画・データ入出力

通常のPC・モバイル編集地図は、取得したマーカーと図形をブラウザーのIndexedDBに保存する。マスターで取得した本人の全レイヤの地物は、個別レイヤへの切替後も保持する。次回の通常起動では認証済みアカウントと所有レイヤを確認し、選択レイヤの保存分を復元する。未取得時と明示的な再読み込み（地図内ボタン・F5）では、対象範囲のマーカー一覧と図形一覧を各1回取得する。PC版は画面左下の地図iframe外に、その範囲を最後に全件取得した日時を「最終取得 12/1 22:18」の形式で表示する。

通常地図・別画面地図は、起動時とレイヤの再選択時に、表示範囲を最後にサーバーから取得した日時を確認する。有効期間に達すると、その範囲のマーカーと図形を再取得する。「プライバシー設定の変更」で時間を指定でき、既定値は6時間。0時間では選択のたびにサーバーから取得し、地物を新たに永続保存しない。設定はブラウザのlocalStorageで接続先・ユーザーごとに保存し、未設定値や不正値は6時間に戻す。

PCの別画面地図は、選択したレイヤの地物を編集地図と共用する。別画面で取得したレイヤを編集地図で選んだ場合も、空レイヤを含めて再利用する。別画面のマスターチェックはマスターに直接所属する地物を表示する。`/map-another` を直接開いた場合も、同一オリジンの認証済み利用者の保存分を利用する。

PC版のツールバーは1行で表示する。ボタンの幅と間隔は画面幅によらず一定とし、左のボタン列が収まらない場合は横スクロールで操作する。右の検索・レイヤ選択欄も収まらない場合は、その欄を個別に横スクロールできる。

埋め込み地図 `/map?data_source=parent` は親画面から原本を受け取り、適用後に操作可能になる。直接 `/map` を開く場合はサーバーが地物を埋め込む。認証失効後に別アカウントでログインした場合は、新しいアカウントの地物だけを地図へ渡す。

作成・更新・削除・復元は保存結果を原本・一覧・地図へ差分同期し、通常操作後に全一覧を取得し直さない。保存通信は親画面で継続し、保存中のiframe破棄でも結果を保持する。空結果・進行中取得を再利用し、検索結果を原本と分離する。ログアウト・アカウント変更でキャッシュを破棄し、手動再読み込み・インポート・レイヤ一括削除で強制同期する。

PC・モバイルでマーカーまたは図形の更新に失敗した場合は、「対象はすでに削除された可能性があります。地図を再読み込みしてください。」と案内する。

- 地図 HTML 表示
  - マーカー指定時は該当地点へフォーカスしズームを上げる
- 別画面用地図 HTML 表示
  - レイヤ一覧を表示し、チェックしたレイヤのマーカー・図形を読み込む
- 図形表示
  - マスターレイヤ表示時は全レイヤの図形を取得する
  - 個別レイヤ表示時は当該レイヤの図形のみ取得する
  - レイヤ表示/非表示に合わせて図形グループも同期する
- 図形描画
  - ポリゴン / ポリライン / 矩形 / 円を作成できる
  - 作成時に任意の図形名を付けられる
  - 図形名は地図上の常時ラベルとして表示する
  - 図形名、所属レイヤ、図形種別、GeoJSON を後から更新できる
  - ポリゴン / ポリライン / 矩形では頂点の追加・削除・移動、円では中心位置の移動ができる
  - 矩形へ頂点を追加または削除した場合は、図形種別を `polygon` へ更新する
  - 図形を削除でき、削除直後は取り消しできる
  - 作成・更新時はバックエンドでも図形種別と GeoJSON の整合性を検証し、不正な図形は保存しない
- タイルサーバー設定の DB 読み込み
  - 初期データとして国土地理院の通常地図/航空写真を投入
- レイヤ単位または全件(JSON)エクスポート
- JSON出力はversion 3のみ（20MiBまで）とし、バージョン選択は設けない。共通フォームと全版・対象別設定・全回答履歴を含め、画像実体を除いて別利用者へ再現できる。空・同名レイヤ、管理と手動コピー、投稿時定義、数値精度、同日時の最新回答を保持する。公開は無効・URLは新規・パスワードなしで取り込む
- 受け取り側も最新のGeoCode-Webを使用する。version 2出力は提供しない（`?version=2`などは400エラー）。旧配列・version 1/2・バージョンなし従来パッケージの読み込み（5MiBまで）を維持する。取り込み要求全体は21MiBまで。詳細は`docs/DATA_IMPORT_EXPORT.md`。JSON形式は変えず、再試行の重複防止に使う完了記録を起動時マイグレーション21で追加する
- Tauri内でCSV・JSON・PDFを保存できない事象は未対応。直接原因は未確定であり、当面は同じSQLite版を通常ブラウザで開いてダウンロードする
  - 2026-10-21に試行した独自のWebView2保存処理は採用せず、取り消した。共通UI・認証更新・再送信は従来の処理を維持する
  - JSON APIの`save_local=true`によるDownloads（取得できない場合はDocuments）への直接保存機能は既存のまま。現在の共通UIはこのオプションを使用しない
- JSON インポート
  - レイヤ名をもとに新規レイヤを作成し、マーカーと図形を一括登録する
  - v2 形式では `markers` と `shapes` を含むパッケージとして扱う
  - インポートされる各図形にも作成 API と同じ GeoJSON 検証を適用する
  - 不正な図形が1件でも含まれる場合は `400 Bad Request` とし、レイヤ、マーカー、図形を含むトランザクション全体をロールバックする
  - 旧形式のマーカー配列のみの JSON も読み込める

### 9.4.1 背景地図とタイルサーバ設定

- 起動時マイグレーション24で`tileserver_model`へ`kind`（既定`raster`）と`style_url`を追加する。既存のID・画像URL・日時・保存済み共有JSONを保持し、ID `1`を代替表示用のラスタとして確保する。
- 通常・モバイル・別画面・共有・回答・ライブ地図は共通の背景定義取得と描画処理を使用する。ラスタは`url`の画像タイル、ベクタは`style_url`のスタイルに従ってMapLibreで描画する。ベクタ行も互換用の`url`を保持する。
- `GET/POST /admin/background-maps`、`PUT/DELETE /admin/background-maps/{id}`、`PUT /admin/background-maps/fallbacks`は管理者専用。表示名・識別名・画像URL・出典は255文字以内、スタイルURLはHTTPSまたは同一サイト絶対パスかつUTF-8で4096バイト以内。ズームは0〜22の整数で、未設定時は最小5・最大18として表示する。
- 背景ごとに有効状態と共有URL・ライブマップでの利用可否を設定する。通常地図の代替背景は有効な汎用ラスタのID `1`を優先し、共有URL・ライブマップはそれぞれ利用可能な汎用ラスタを指定できる。管理操作は各用途の代替背景を保持し、使用中の代替背景の無効化・削除を拒否する。保存・削除の結果は共通メッセージモーダルに表示する。
- Google・ベクタ背景への切替は描画準備が完了してから確定する。初期選択や表示中の背景が利用できなくなった場合は、その用途の代替背景に切り替える。印刷は表示元と同じ候補を使う。
- 閲覧時は発行済みのスナップショットからも、無効・削除済み・共有不可の背景を除外する。保存時の選択が利用できない場合は共有用の代替背景を指定する。閲覧時の調整は共有の保存内容に書き戻さない。
- 起動時マイグレーション28でGoogleの背景種別と接続設定を追加し、29で背景の利用可否と公開先別の代替設定を追加する。既存の背景を有効・共有可・ライブ利用可として移行する。管理画面とローカル地図登録は`BEGIN IMMEDIATE`で確保した同じ書き込み接続上で採番し、削除済みの背景IDを再利用しない。
- 「Google Maps設定」でMap Tiles APIのキーと言語・地域・利用上限を保存できる。キーはSQLiteに暗号化して保存する。暗号鍵は環境変数`GOOGLE_MAPS_ENCRYPTION_KEY`、設定JSONの`google_maps_encryption_key`、同JSONの`tile_settings_encryption_key`の順に使用する。中継は閲覧先と登録背景IDを確認し、タイル・出典取得のたびに利用可否を再検証する。
- 起動時マイグレーション30で、Google Routes APIの有効化と利用上限を追加する。Map Tiles API用に暗号化して保存済みのキーを共用する。経路検索の既定値は無効、プロセスあたり60回/分。ログイン後の通常地図とPCの全画面地図で、利用可能なGoogle背景を選んだときに経路を検索できる。座標・経路は保存せず、PC印刷プレビューへ一時的に引き継ぐ。詳細は[Google背景地図と経路検索](docs/GOOGLE_MAPS.md)を参照する。
- 起動時マイグレーション31・32で、OSRMの設定版、車・徒歩別の接続先URLと任意の暗号化APIキーを保存する。ログイン後の通常地図とPCの全画面地図で、有効な非Google背景を選ぶと設定済みの移動手段を利用できる。中継はプロセスあたり60回/分、アカウントあたり10回/分、同時8件。座標・結果を保存せず、印刷には元の背景とOpenStreetMapの出典を引き継ぐ。[OSRMによる経路検索](docs/OSRM.md)
- 起動時マイグレーション25で`tile_server_settings`を追加し、ラスタ中継先・暗号化したAPIキー・ベクタ配信元の許可を管理する。中継先の接続確認・保存、設定版による更新競合検出、設定版ごとのタイルキャッシュを使用する。
- ラスタ中継先とAPIキーは管理画面からDBに保存する。未登録・無効時の中継要求は404とし、旧JSON項目と旧環境変数の中継先・キーは利用しない。ベクタ配信元は管理設定が未登録の場合や「接続許可先を環境変数に戻す」を選んだ場合、実行時設定JSONの`vector_tile_allowed_origins`を使う。
- 実行時設定JSONへ`tile_proxy_allowed_origins`と`tile_settings_encryption_key`も追加する。暗号鍵は初回セットアップ時に生成し、既存JSONで項目省略・`null`の場合も生成・保存する。空文字列を含む不正な鍵は起動時に拒否する。管理設定を復元するため、SQLite DBと設定JSONを合わせて保管する。Tauri・サーバー単体の全起動経路でDBの管理設定を読み込み、運転中も5秒間隔で再取得する。詳細は[タイル配信プロキシ](docs/TILE_PROXY.md#管理画面からの設定)を参照する。
- ベクタ背景の印刷ではWebGLキャンバスを画像化し、印刷後に復元する。PDFは背景も含めた用紙全体を画像として保存する。

### 9.5 画像・PDF・動画・3D空間の管理

- アップロード
  - PC・モバイルは `GET /app-init` の数値 `max_upload_file_size_mb` を選択時の検査と上限表示に使用する。未取得時は100 MiB。起動時に設定JSONの実効値を内部環境変数 `MAX_UPLOAD_FILE_SIZE_MB` に反映し、起動元の同名の値は引き継がない
  - 画像はフロントエンドで縮小処理し、サーバー側で再エンコードする
  - MP4 は可能な場合フロントエンドで poster を生成し、動画本体と一緒に送信する
  - ローカルで作成済みの GLB・SPZ は `upload_file` と種別 `asset_kind`（`glb` または `spz`）を各1件送る。サーバーで[形式と規模を検査](docs/FILE_MANAGEMENT.md)し、ブラウザ側で描画する
- 一覧取得
- クライアント側検索
- プレビュー
  - 画像
  - PDF
  - MP4
  - 3D空間（GLB は Three.js と GLTFLoader、SPZ は Three.js と Spark）
- 削除
  - 実ファイル、画像サムネイル、動画 poster を削除対象にする
- Markdown 埋め込み文字列の自動生成
  - 画像: `![alt](url)`
  - PDF: `[name](url)`
  - 動画: `?[name](url)` 形式
  - 3D空間は `[3D空間を開く（名前）](/images/glb/<UUID>.glb)` などの専用リンクを作る。アップロード時と一覧からの挿入時には、拡張子を除いた元の名前を使う
- Markdown 表示
  - 画像リンクは `?thumb=true` を付けたサムネイル表示に変換する
  - 動画リンクは `poster="{url}?thumb=true"` と `preload="none"` を持つ `<video>` に変換する
  - details 内の画像/動画は展開時に遅延読み込みする
  - 通常地図と共有地図のポップアップでは、3Dリンクを選択したときに専用画面を開く。右上の「閉じる」で描画資源を解放し、地図に戻る

### 9.6 一時共有 URL

- 通常共有とPC全画面地図のスナップショット共有は、同じユーザーがラベルを付けて複数発行できる
- 通常共有は共有するレイヤを選択し、所属するマーカーと、共有を許可した図形をDBから取得して保存する
- 有効期限は分単位で指定し、フロント実装では10分以上の整数を要求する
- 任意のパスワードは前後空白除去後のUTF-8で4～64バイト。未入力は保護なし
- 新規発行はラベル必須。更新では選択した1件のURLを維持して、ラベル・内容・期限・パスワードを変更する。既存の空ラベルは「未設定」と表示する
- 両画面の共有一覧で有効なURLのラベル、有効期限、パスワード保護有無を確認できる。作成元の画面が異なる行は更新ボタンを無効にする
- 発行済み URL は削除して共有停止できる
- 作成・更新・停止を`BEGIN IMMEDIATE`の書き込みトランザクションで処理し、所有者と共有IDで対象を限定する
- 共有ページは保存したJSONから描画し、元データの編集を自動反映しない
- 期限切れ URL はアクセス時に削除され、Not Found 画面を返す
- パスワード保護された共有ページは、パスワード入力画面を経由して表示する

#### PC全画面地図の状態共有

- 全画面地図は外周に余白・枠・角丸を設けず、画面全体に表示する。「閉じる」は地図コントロールと重ならないよう左下に固定し、高さが足りない場合だけ左側の操作欄を縦にスクロールできるようにする
- `/map-another`の「現在の地図を共有する」で、保持済みデータと表示状態を押下時に複製する。モバイルには作成導線を追加せず、共有先の閲覧はPC・モバイル両方に対応する
- 対象は選択グループ・適用済み属性条件・名前／本文検索・マーカー／図形表示の共通部分。画面外・クラスター内・未描画の有効な図形も含み、除外対象の本文・ID・色の割当・非選択グループを送信・保存しない
- 選択した空グループや0件の結果も空のまま保存する。設定モーダルでは件数・地図の概要を確認し、ラベル・期限・パスワードを設定する。対象の選び直しは行わない
- 選択グループの取得中／失敗中、検索や色分けの反映中は共有を開始しない。未適用の条件編集を使用しない
- 中心・ズーム・背景地図の定義と選択、重ね合わせタイルの定義と個別表示、グループ、色分け結果、検索文字列、マーカー／図形／図形名表示、クラスタ設定を保存する。測定ラベルの表示・選択は保存対象外
- 元データの追加取得や属性条件の再評価を行わず、閲覧端末のローカル設定やURLの初期位置指定で保存状態を置き換えない。検索解除でも除外対象は復活しない
- タイル画像やナウキャスト時刻は固定せず、閲覧時に配信元から取得する。非表示タイル・未選択背景を初期化時に一時追加しない
- 上限はマーカー・図形の合計10,000件、スナップショットのUTF-8 JSONで32MiB。HTTP本文全体は33MiBまでとし、超過時は切り捨てない
- iframeは同一origin、またはサーバーがRust開発ビルドで明示する`http://localhost:5173`にだけ送る。親は表示中iframeのwindow・origin・形式を確認し、任意のURL指定で送信先を追加しない

保存型・API・SQLiteの移行と検証手順は[一時共有URL](docs/TEMPORARY_SHARING.md)を参照する。

#### 全画面地図・共有地図の色分け凡例

- PCの全画面地図とPC・モバイルの共有地図に、現在の表示対象に使われている分類の色と名前を表示する。色分けの解除や該当分類が0件の場合は凡例を隠す
- 属性絞り込み、名前／本文検索、選択グループ、マーカー／図形の表示切替に追従する。画面外・クラスター内・未描画の有効な図形も表示対象の判定に含める
- 見出しをドラッグすると移動し、右下のハンドルで幅と高さを調整できる。マウス・タッチで操作でき、枠は地図の表示領域内に収める
- 位置とサイズは開いている画面内の一時状態とする。共有地図を開くと標準の位置とサイズを使い、保存済みの色分け結果から凡例を組み立てる
- モバイルの共有地図では、操作UIが初期状態で非表示の場合も、凡例の表示条件を満たせば地図の説明として表示する

#### 9.6.1 一時共有リンクの重ね合わせタイル共有設定

以下は`map_snapshot IS NULL`の通常共有に適用する。PC全画面地図の共有では保存済みの定義・個別表示状態を優先し、`include_tile_overlays`や`is_overlay_tile`では上書きしない。

- PC・モバイルの共有設定に「重ねるタイルレイヤも共有する」を設ける。初期値はオフで、新規発行・既存リンク更新時に `include_tile_overlays` を保存する。APIで未指定の場合はfalse
- `temporary_urls.include_tile_overlays` はBOOLEAN NOT NULL DEFAULT 0。起動時のDB移行バージョン12で追加し、既存リンクのみ1へ更新する。移行の再実行では設定を変更しない
- 共有が無効ならタイル情報を渡さずチェック項目も追加しない。有効なら作成者の最新の有効な登録タイルをページ読込時に取得する
- `is_overlay_tile=true` は全タイルを初期表示、`false` はチェックを外して追加する。未指定・不正値は表示する。true/falseは大文字小文字を区別しない
- `is_checked` とは独立して制御する。パスワード入力、認証失敗後の再入力、認証後も指定を維持する。閲覧者のチェック状態は保存しない

### 9.7 管理者機能

- 管理画面の「地図表示設定」でクラスタ解除の最小ズームを0〜22の整数で指定できる。管理者専用の `GET /admin/map-display-settings` と `PUT /admin/map-display-settings` は `{ "clusteringMinZoom": 15 }` の形式で取得・更新する。
- 保存先は `application_settings` の `clustering_min_zoom`。未登録時は15を使い、地図を読み込むときに設定を取得する。
- 管理画面 HTML 配信
- ユーザー一覧取得
- 一般ユーザー作成
- ユーザーパスワード再設定
- アカウントロック解除
- Google Maps設定とOSRM設定による経路検索の管理

### 9.8 マーカー入力フォーム

- 所有者はマーカー単位で公開フォームを作成でき、未設定時および初期値は無効とする
- 未設定フォームの既定名にはマーカー名だけを使用する
- フォーム定義は任意HTMLではなく、許可された入力型からなるJSONとして保持する
- 公開URLにはマーカーIDとは別のランダムUUIDを使用し、所有者はURLを再発行できる
- パスワードは任意設定とし、bcryptハッシュのみを保存する
- 匿名投稿はサーバー側でフォーム定義、必須、文字数、選択肢、日付、画像を再検証する
- テキスト登録値のMarkdown構文は保持し、フォーム名・項目名・選択肢は文字としてエスケープする。サーバー生成Markdownのみを原子的に`detail`末尾へ連結する
- 日付は`YYYY-MM-DD`として検証し、Markdownにも同形式で保存する
- 投稿値と生成Markdownは`marker_form_submission_model`にも記録する
- 画像はブラウザで縮小したBlobをmultipart/form-dataで受け付ける。JPEGへ再エンコードして既存画像領域へ保存し、DB本文へ画像バイナリを保存しない
- 設定テーブルと投稿履歴テーブルは対象マーカー削除時にCASCADE削除される

### 9.9 現在位置共有

- `can_share_live_location` が有効なアカウントだけが、自身の位置共有を開始できる
- 利用者の明示操作後、画面が表示されている間だけ既定5秒間隔で送信する
- 管理者は共有許可の切替、共有マップの作成・更新・失効・URL再発行を行える
- 共有マップには1～100アカウントを登録でき、未失効の共有マップはアプリケーション全体で1件だけとする
- 管理画面の「グループを管理」でグループを作成・改名・削除し、共有対象のアカウントを各1グループに割り当てられる。所属の変更後も同じ共有URLを使用する
- 公開マップでは `tileserver_model` の背景地図を選べる。グループのチェックで所属メンバーのマーカーと一覧の行を一括表示・非表示にできる。閲覧中の選択は位置更新や改名後も維持する
- 未所属のメンバーは個別に切り替えられ、非表示でも一覧から選ぶと最新位置へ移動して再表示する。グループが0件なら全員に従来の個別操作を使用できる
- 対象一覧から最新位置へ移動でき、閲覧者自身の現在位置表示と対象名の一括表示も利用できる
- 最終受信から20秒を超える位置は更新遅延、120秒を超える位置はオフラインとして座標を公開しない
- RedisがなくてもSQLiteから公開位置を取得する。Redisがある場合だけ短時間のスナップショットキャッシュを利用する

### 9.10 気象庁ナウキャスト

既存の管理者画面「タイル追加設定」で、高解像度降水ナウキャストの最新解析画像を登録できる。

SQLiteの既存タイル定義・選択情報を利用し、DB項目やマイグレーションは追加しない。雨雲の取得・自動更新にはインターネット接続が必要となる。

#### 登録例

| 項目          | 値                                                       |
| ------------- | -------------------------------------------------------- |
| 表示名        | 雨雲の動き（気象庁）                                     |
| 画像タイルURL | 下記参照                                                 |
| 出典          | `<a href="https://www.jma.go.jp/bosai/nowc/">気象庁</a>` |
| 最小ズーム    | 4                                                        |
| 最大ズーム    | 18（10より上は拡大表示）                                 |
| 不透明度      | 0.7                                                      |
| 表示順・有効  | 既存のタイルと同様に設定                                 |

```text
https://www.jma.go.jp/bosai/jmatile/data/nowc/latest/none/latest/surf/hrpns/{z}/{x}/{y}.png
```

`latest` は GeoCode-Web 専用の識別記法である。この URL 自体を気象庁に送信せず、前後の空白を除いた完全一致で判定する。クエリ、別ホスト、別要素、日時固定の URL は通常の XYZ タイルとして扱う。

登録後は既存のタイル選択・公開設定を利用する。編集用・閲覧専用・ライブ地図が同じ実装を利用する。

#### 表示と更新

- `targetTimes_N1.json` から `hrpns` があり、`basetime = validtime` の最新解析を選択。配信時刻は UTC、地図上の対象時刻は日本時間。
- 表示中は通常300秒（5分）間隔で確認し、対象時刻が変わった場合のみ画像 URL を更新。同一ページの取得は共有。取得周期は配信タイミングと同期していないため、新しいデータの反映まで最大約5分かかる場合がある。
- 非表示、タブ非表示、削除、地図破棄で定期取得を止める。最後の利用者がいなくなると時刻取得通信も中止。再表示時に再確認。
- 通信は15秒で打ち切り、失敗時は2分、4分、最大5分間隔で再試行。
- 対象時刻から15分以上経過した画像は非表示にする。これは本アプリの鮮度基準であり、気象庁の配信保証ではない。通信とは別に、表示中は最大約1分の間隔で画像の古さを確認。
- 取得失敗・対象時刻・画像の部分的な取得失敗は `nowcast-status` に表示する。表示チェックは維持するため、復旧後は自動的に再表示する。
- 配信ズーム4・6・8・10に合わせてタイルの格子全体を調整。奇数ズームと10より上は拡大表示。管理者の最大ズームは表示上限として維持。

#### ステータスの画面別表示

ステータスには表示名、対象時刻・取得状況、気象庁の雨雲・凡例へのリンクを表示する。「透明部分には欠測・対象外を含みます。」という説明文は表示しない。

| 画面                        | 配置・表示切替                                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `map.html`                  | 左下のモード説明より上に配置する。図形ツールはステータスより手前に表示する                                                         |
| `map-mobile.html`           | レイヤー一覧コントロールの直下に、余白を設けた独立した枠として配置する。一覧とは結合せず、「地図だけを表示／機能を表示」に連動する |
| `map-anather.html`          | 左下の「閉じる」ボタンより上に配置し、画面の高さに応じた余白を設ける                                                               |
| `temporary-map.html`        | 左下に表示する                                                                                                                     |
| `temporary-map-mobile.html` | 左下に配置し、「地図だけを表示／機能を表示」に連動する                                                                             |
| `live-map.html`             | PCでは左下に表示し、幅700px以下では非表示にする                                                                                    |

ステータスだけを非表示にしても雨雲タイルの表示状態や更新は変更しない。UI非表示中に雨雲レイヤーを再追加した場合も、ステータスは現在のUI表示状態を引き継ぐ。

#### 対応範囲

降水強度の最新解析 PNG (`hrpns`) のみ対応。予報時刻の選択、過去画像再生、雷・竜巻は対象外とする。凡例は地図上の気象庁リンクから確認できる。

欠測域を示す別の GeoJSON (`hrpns_nd`) は重ねていない。透明部分には無降水だけでなく欠測・対象外が含まれる。詳細は気象庁の表示を確認する。

#### 保守

`src_frontend/template-scripts/src/map/common/nowcast-time.ts` が判定と時刻取得、`nowcast-layer.ts` が描画・状態表示を担当。`tile-overlays.ts` が登録・削除を管理。

気象庁への JSON 取得には `src/middleware/security.rs` の CSP `connect-src` 許可を使用。リバースプロキシで別途 CSP を設定している場合も `https://www.jma.go.jp` の接続許可が必要。タイル画像は既存の `img-src https:` を使用。

気象庁サイトが使用する公開ファイルに依存。URL、時刻一覧の形式、配信ズーム、CORS の変更時には再確認する。Leaflet のタイル格子調整には `_clampZoom` を利用しているため、Leaflet 更新時は実ライブラリによるズームテストを実行する。

##### 検証コマンド

```shell
cd src_frontend/template-scripts
npm test
npm run build
```

```shell
cd src_frontend/frontend
npm run test:template-js
```

```shell
cargo test --lib middleware::security::tests
```

##### 参照

- [気象庁情報カタログ](https://ds.data.jma.go.jp/suishin/cgi-bin/catalogue/make_product_page.cgi?id=Nowcast)
- [時刻一覧](https://www.jma.go.jp/bosai/jmatile/data/nowc/targetTimes_N1.json)
- [雨雲の動き](https://www.jma.go.jp/bosai/nowc/)
- [気象庁ホームページの利用条件](https://www.jma.go.jp/jma/kishou/info/coment.html)

### 9.11 PC全画面地図・一時共有地図の印刷・PDF出力

- PCの全画面地図と一時共有地図で「地図を印刷」または `Ctrl+P`（Macは `Command+P`）を押すと、画面中央に共通の印刷プレビューを開く。右上の「閉じる」は通常地図と同じスタイルを使用する。モバイル版の共有地図には専用の印刷操作を設けない。
- プレビューを開く時点で、ブラウザが保持する地物のうち、反映済みの絞り込み・名前／本文検索・グループ選択・マーカー／図形の表示条件を満たす対象を固定する。画面外や未描画でも条件を満たす地物は候補に含め、出力範囲は用紙上のプレビューで調整する。
- 一時共有地図では、共有時に保存され閲覧時に配信されたマーカー・図形だけを候補とする。スナップショット共有の作成時に絞り込みで除外した地物や共有対象外の地物は、地図の移動や表示設定の変更によって印刷・PDF出力に追加されない。
- 中心・ズーム・背景地図・重ね合わせタイル・表示項目・色分け結果を引き継ぐ。プレビューで用紙、タイトル、地図範囲、表示項目、凡例を調整し、ブラウザ印刷またはブラウザ内で生成する1ページPDFを利用できる。
- 地物が0件の場合も背景地図と表示中のタイルを出力できる。対象の上限はマーカー・図形の合計10,000件、UTF-8 JSONで32MiB。全画面地図では選択グループのデータ取得中・失敗時や、絞り込み・色分けの反映中も起動を止める。
- 同一オリジンの `/assets/read-only-map-print.html` に印刷データを渡し、送信元ウィンドウ・オリジン・要求ID・形式を検証する。印刷専用APIやDB移行は不要。地物・フォーム本文を追加取得せず、共有URLへの再アクセスやパスワードの再入力も不要。タイルや添付画像は必要に応じて配信元から取得する。

利用と検証は[地図印刷・PDF出力](docs/MAP_PRINTING.md)を参照する。

### 9.12 AIアシスタント

PC・モバイル・別画面地図で自然言語検索・色分け・座標移動・操作案内を提供する。対象はログイン中の利用者が所有するレイヤーとフォーム。AI・音声入力・作成保存は初期無効とし、管理者が有効化する。検索・表示操作は元データを変更せず、レイヤー作成・共通フォーム作成・条件保存は確認準備と利用者の確定を分ける。共通フォームは用途と分析要件からフォーム名・説明・項目を提案し、利用者が項目の型・必須・選択肢を確認して保存する。確定時にフォーム本体・初版・操作結果を同じトランザクションで保存する。

手動・AIともにversion 2で保存する。通常地図・登録地図・チャットの一覧は自分のversion 2条件を表示する。既存のversion 1はDBに残す。「呼び出し」は検索モーダルの下書きへ復元し、地図・適用済み状態・保存元を変更しない。検索式はall・文字列・属性・AND／OR／NOT・複数フォームを扱う。色分けは単一フォームの分類ANDと先勝ち順序・IDを保持する。欠けた項目定義も条件を捨てず警告して実行を拒否し、数値の精密文字列を維持する。

編集後は実行ボタンで再検索し、反映完了後に適用済み定義とUndoを同時に更新する。AIチャットの自動起動や追加LLM通信は行わず、自然言語のapply_presetによる直接適用は維持する。Filter／Colorの直接実行も保存条件と同じ厳格なフォーム・型・選択肢・数値検証を通す。SQLiteの所有者文字列・UUID・厳密十進数比較・読み取りトランザクションを維持し、DBマイグレーションを追加しない。

呼び出し後も手動設定と共通の条件行・分類カード・ボタン配置を使う。絞り込みは全幅の実行と下段の解除・保存、色分けはフォーム直下の分類追加・解除と末尾の全幅実行・保存にそろえ、保存ボタン名は「検索条件を保存」とする。OR／NOT・複数フォームに必要な入れ子と組合せ操作を保持し、単純条件もversion 2のまま扱う。

検索モーダルで保存条件を実行すると、地図反映の成功後に同じ種類の適用済み条件を置き換える。絞り込みと色分けは独立し、解除した側の編集下書きも保持する。実行と解除には認証済み地図APIを使い、AIを無効にした環境でも利用できる。

項目情報は呼び出し時・実行直前に自動取得し、取得失敗時だけ警告と「再試行」を表示する。通常時・読込中に常設の項目情報欄や再読み込み操作を表示しない。再試行は下書きと地図を変更せず、成功後にボタンを消す。項目・型・選択肢の不整合だけの場合は、元の条件を保持して修正を求める。

「条件の種類・組合せを変更」、条件の種類の切替、新しいAND／OR／NOTでまとめる操作、「組合せに条件を追加」は設けない。既存のOR／NOT・複数フォームと値を保持し、値・比較方法・既存のAND／ORの切替・NOTの解除等の編集を維持する。属性条件・分類・分類条件の通常の追加は引き続き可能とする。

「その他の操作」の手動設定への切替は呼び出した編集下書きを破棄し、地図へ適用済みの条件は維持する。

手動の「検索条件を保存」からの名前付き保存は既存の保存APIで新しいIDを作成し、元条件を自動上書きしない。version 2の手動保存もAIのwriteEnabledには依存せず、AIチャットの自動保存は既存の許可設定・確認・操作ID付き準備／確定を維持する。設定・キーのサーバー内読込みと復号も既存同様で、キーをブラウザーへ配布しない。AI用暗号鍵のJSON自動生成・環境変数優先・復元の手順は変更しない。

実データの最新登録から最大3件の入力例を定型生成し、空欄のTabまたは「例を入力」で文章だけを挿入する。候補APIはLLM・外部通信・APIキー復号を行わず、通常チャットと独立した要求枠を使う。SQLiteでは `query_only`、5秒期限とSQL中断、定義の件数・容量予算、既存の十進数比較を使い、接続設定を復元する。候補のキャッシュ・対象変更・遅延応答破棄は共通フロントの契約を維持する。

全AI APIは認証を要求し、管理APIはスーパーユーザー権限を検証する。利用者の操作APIでは `X-AI-Account-ID` とCookieの文字列IDを照合し、不一致・未指定は409で拒否する。外部接続先のSSRF・DNS検証、キーの非配布、独立した音声認識を維持する。録音はHTTPSまたはlocalhostと端末のマイク許可を必要とする。

移植元はPostgreSQL版の `7f604ee^..f793ada` のAI本体・入力例・共通UIを対象とし、PostgreSQL専用CI修正は含めない。SQLite版のバージョン1.14.0とTauri・ローカル地図の構成を維持する。API契約、上限、処理フロー、検証手順は [AIアシスタント](docs/AI_ASSISTANT.md)、実モデルの日本語解釈の評価は [受入評価](docs/AI_EVALUATION.md) を参照する。

## 10. 画面仕様

### 10.1 主画面一覧

- 初回セットアップ画面
- 一般ユーザーログイン画面
- 一般ユーザーサインアップ画面（設定有効時のみ導線あり）
- TOTP 入力モーダル
- 地図メイン画面
  - 地図 iframe
  - マーカー一覧テーブル
  - レイヤ切替、検索、各種機能モーダル起動
  - 図形描画ツールパネル
- PC版の地図印刷プレビューモーダル（左側に印刷設定、右側に用紙プレビュー、右上に「閉じる」）
- マーカー編集モーダル
- レイヤ作成/一覧/名称変更/削除確認モーダル
  - 新規レイヤ作成の「閉じる」は、重ね合わせタイル選択時もPC・モバイルともに右上に配置する
- 画像アップロード/一覧/プレビュー/削除確認モーダル
- JSON インポートモーダル
- 一時共有 URL 設定/表示モーダル
- パスワード保護された一時共有 URL のパスワード入力画面
- ユーザー設定モーダル
  - プライバシーモード切替
  - TOTP 有効化/無効化
  - 設定有効時のみパスワード変更を表示
- 管理者ログイン画面
- 管理ユーザー一覧画面
  - 一般ユーザー作成
  - パスワードリセット
  - アカウントロック解除
  - 現在位置共有許可の切替
- 管理者の現在位置共有マップ管理画面
- 現在位置共有マップ公開画面
- 現在位置共有マップの共有パスワード入力画面

### 10.2 初回セットアップ画面

- Tauri カスタムプロトコル `app-setup://index` で配信
- サーバー未起動状態でも表示可能

### 10.3 モバイル向け表示

- `User-Agent` に `Mobile` を含む場合、`/index` は `index-mobile.html` を返す
- `/map` および `/onetime/{url_id}` でも同様にモバイル専用テンプレートへ切り替える
- モバイル UI は地図を全画面寄りに表示し、機能群はフローティングボタンと全画面モーダル中心で操作する
- デスクトップ版の左右 2 カラム構成に対し、モバイル版はツール表示と一覧表示を重ね合わせる構成を採る
- HTTPS または localhost では共有 URL やファイルリンクをクリップボードへ直接コピーできる
- 現在位置共有マップは地図を全画面表示し、共有対象一覧を地図下部の横スワイプ式カードとして重ねる
- 現在位置共有マップではタイトルを非表示とし、対象が4件以上の場合はレイヤ一覧を「すべて表示」「折り畳む」で切り替える

## 11. API 概要

### 11.1 認証不要

- `GET /`
- `GET /index`
- `GET /health-check`
- `GET /app-init`
- `GET /favicon.ico`
- `GET /assets/{uri}`
- `POST /account/token`
- `POST /account/totp/token`
- `POST /account/passkeys/login/start`、`POST /account/passkeys/login/finish`
- `GET /onetime/{url_id}`
- `POST /onetime/{url_id}` (共有パスワード検証)
- `GET /images/html/{image_name}`
- `GET /licanses`
- `POST /account/signup` (`ALLOW_USER_CREATE_ACCOUNT=true` の場合のみ)
- `GET /live/{public_id}`
- `POST /live/{public_id}/authenticate`
- `GET /live-api/maps/{public_id}/positions`

### 11.2 アクセストークン必須

- `GET /map`
- `GET /map-another`
- `GET /account/auth`
- `GET /images/eneble-images`
- `GET /images/eneble-images/{limit}`
- `POST /images/upload`
- `DELETE /images/delete/{image_id}`
- `POST /layer`
- `GET /layer/masterid`
- `GET /layer/read/all`
- `DELETE /layer/delete/{layer_id}`
- `PUT /layer/update/{layer_id}`
- `POST /marker`
- `GET /marker/read/all`
- `DELETE /marker/delete/{marker_id}`
- `PUT /marker/update-marker-latlng`
- `PUT /marker/update/{marker_id}`
- `GET /marker/read/query`
- `GET /shapes`
- `POST /shape`
- `PUT /shape/{shape_id}`
- `DELETE /shape/{shape_id}`
- `GET /file/export/{layer_id}`
- `POST /file/import`
- `GET /admin`
- `GET /admin/users`
- `PUT /admin/users/{user_id}/password-login`
- `POST /admin/users/{user_id}/passkeys/revoke-all`
- `POST /admin/user/password-reset/{update_user_id}`
- `POST /admin/user/unlock/{unlock_user_id}`
- `POST /admin/user/create`
- `POST /onetimeurl/generate`
- `GET /onetimeurl/list`
- `GET /onetimeurl/current`
- `DELETE /onetimeurl/delete/{id_url}`
- `POST /live-location/session`
- `PUT /live-location/session/{session_id}`
- `DELETE /live-location/session/{session_id}`
- `POST /live-location/session/{session_id}/stop`
- `GET /admin/live-locations`
- `PUT /admin/users/{user_id}/live-location-permission`
- `GET /admin/live-map-layers`: 操作中の管理者が所有する非masterレイヤ候補
- `GET /admin/live-maps`
- `POST /admin/live-maps`
- `PUT /admin/live-maps/{map_id}`
- `DELETE /admin/live-maps/{map_id}`
- `POST /admin/live-maps/{map_id}/rotate-url`
- `GET /account/info`
- `GET /account/passkeys`
- `POST /account/passkeys/register/start`、`POST /account/passkeys/register/finish`
- `POST /account/passkeys/remove`、`POST /account/passkeys/reauth/start`
- `PUT /account/password-login`
- `POST /account/passkeys/password-update`（`ALLOW_USER_UPDATE_PASSWORD=true` の場合のみ）
- `POST /account/password-update`
  - `ALLOW_USER_UPDATE_PASSWORD=true` の場合のみルート登録
- `PUT /account/privacy`
- `POST /account/totp/setup`
- `POST /account/totp/verify`
- `POST /account/totp/disable`
- `GET /account/token/disable`

### 11.3 リフレッシュトークン必須

- `POST /account/refresh`

### 11.4 匿名許容

- `GET /images/glb/{image_name}`、`GET /images/spz/{image_name}`（本体と同じ閲覧制御）
- `GET /static/images/{image_name}`
  - ただし実際の返却可否は所有者のプライバシーモードで判定

### 11.5 図形 API の GeoJSON 検証

`POST /shape`、`PUT /shape/{shape_id}`、`POST /file/import` では、DB へ書き込む前に以下を検証する。

- 共通
  - ルートの `type` は `Feature`
  - `geometry` と `coordinates` が存在する
  - `shape_type` と `geometry.type` が一致する
  - 座標は数値で、経度は -180～180、緯度は -90～90 の範囲
- `polygon`
  - `geometry.type` は `Polygon`
  - 各リングは閉じており、閉じ座標を除いて異なる3頂点以上
- `polyline`
  - `geometry.type` は `LineString`
  - 2頂点以上
- `rectangle`
  - `geometry.type` は `Polygon`
  - 1つのリングに異なる4頂点と閉じ座標の合計5座標
- `circle`
  - `geometry.type` は `Point`
  - `properties.radius` は正の有限値

更新 API の `shape_type` と `geojson` は任意項目である。いずれかが指定された場合、指定されなかった側は DB の既存値を使用し、更新後の組み合わせとして検証する。検証に失敗した場合は `400 Bad Request` を返し、更新 SQL は実行しない。

### 11.6 現在位置共有 API

位置ペイロードは緯度、経度、精度、進行方向、速度、観測時刻、連番を持つ。緯度・経度の範囲、非負の精度・速度、0～360度の進行方向、非負の連番、サーバー時刻との差が24時間以内の観測時刻を検証する。同一セッションでは連番が増加する更新だけを受け付け、受信間隔を1秒以上に制限する。

ユーザー向けAPIは位置共有セッションの開始、更新、停止を提供する。`GET /account/auth` の `can_share_live_location` でログイン中アカウントの共有可否を返す。

管理者向けAPIは、共有許可済みユーザーと最新位置の取得、共有許可の変更、固定URLを持つ共有マップの作成・取得・更新・失効・URL再発行を提供する。

共有マップの作成・更新で `groups` 配列（`id`、`name`）を指定すると、グループと各メンバーの `group_id` を一括保存する。更新時に `groups` を省略すると既存の所属を保持し、空配列ではすべてのグループを解除する。公開位置APIも `groups` と `positions[].group_id` を返す。

公開位置APIはマップ情報、サーバー時刻、更新間隔、共有対象の最新状態を返す。Redis接続を取得できた場合は `access_version` を含むキーへ短時間キャッシュし、接続がない場合やRedis操作に失敗した場合はSQLiteから取得して応答を継続する。

### 11.7 一時共有URL API

`POST /onetimeurl/generate`は`minutes`、`layers`、`update_url`、ラベル`label`、更新対象の`target_id`、任意の`share_password`・`include_shapes`・`include_tile_overlays`・`snapshot`を受け取る。`snapshot`未指定または`null`は従来の通常共有で、空の`layers`は拒否する。スナップショットは`{version,state,layers,markers,shapes,tileServers,tileOverlays}`とし、背景候補が汎用ラスタのみなら`1`、ベクタを含む場合は`2`、Googleを含む場合は`3`とする。レイヤ・マーカーはIDをキーとするオブジェクト、図形は配列とする。外側の`layers`も同じグループID集合にする。

成功応答は`{id,url,expiration,background_replaced}`。スナップショット作成時に選択背景を共有用の代替背景に切り替えた場合は`background_replaced`を`true`にする。`GET /onetimeurl/list`は所有者の有効なURLを発行順の新しいものから返し、各行は`{id,url,label,expiration,is_password_protected,is_snapshot}`を持つ。`/current`は互換用に先頭の1件を返す。更新には所有者の有効な共有IDが必要で、対象がなければ404、方式が異なれば409を返す。`DELETE /onetimeurl/delete/{id_url}`は所有者の指定IDを停止する。公開閲覧とパスワード認証は`GET/POST /onetime/{url_id}`を使用する。

保存型・表示状態のキー・認可・SQLiteの移行手順は[一時共有URL](docs/TEMPORARY_SHARING.md)を参照する。

### 11.8 AIアシスタントAPI

`/admin/ai-settings` の取得・保存・接続確認、`/ai/capabilities`、`/ai/suggestions`、`/ai/chat`、旧 `/ai/execute`、protocol 2の `/ai/assist/execute`、`/ai/operations/prepare`・`commit`・`{id}`、`/ai/transcribe` を提供する。応答は `Cache-Control: no-store` とし、認証・所有者・設定版・許可操作をサーバーで再検証する。要求・応答形式と権限の一覧は [AIのAPI仕様](docs/AI_ASSISTANT.md#apiと権限) を参照する。

## 12. エラー応答

API エラーは原則 JSON で返る。

```json
{
  "error": "..."
}
```

主なステータス:

- `400 Bad Request`
- `401 Unauthorized`
- `404 Not Found`
- `409 Conflict`
- `415 Unsupported Media Type`
- `500 Internal Server Error`

## 13. 既知の実装上の挙動

- ユーザー自己登録は設定値で制御され、初回セットアップ既定では無効
- 画像プライバシーはファイル単位ではなくユーザー単位
- 一時URLは保存済みのタイトル／本文／共有対象の図形を保持し、元データの編集を自動反映しない。通常共有はDB取得時、全画面地図の共有は共有ボタン押下時の内容を使用する
- 通常共有では図形共有の選択、全画面地図の共有では押下時の表示条件で共有対象を確定する
- JSON エクスポートは v2 パッケージ形式だが、旧形式のマーカー配列もインポートできる
- フロントエンドは JST 前提の表示補正を複数箇所で行う
- `SECURE_COOKIE=true` が既定のため、HTTP 運用時は設定変更が必要
- ブラウザの位置情報APIはHTTPSまたはlocalhostで利用する。通常のTauri起動は同一PC向けであり、別端末へ公開する場合はサーバー単体モードとHTTPS対応のリバースプロキシを使用する
- Redisは任意であり、未設定・未接続でも現在位置共有を含む主要機能はSQLiteだけで動作する

## 14. 配布物

- Tauri バンドル対象: Windows NSIS
- 組み込み静的ファイル: `dist/`
- 組み込みテンプレート: `dist/templates/`

## 15. GitHub Release Workflow

本リポジトリには Windows 向けリリースビルド用の GitHub Actions workflow として `.github/workflows/release.yml` を持つ。

### 15.1 トリガー

- `v*` タグ push
- `workflow_dispatch`

### 15.2 ビルド時前提

- 実行環境は `windows-latest`
- ビルド前に workflow がルートへ CI 用 `.env` を生成する
- `.env` には少なくとも次の値を設定する
  - `DATABASE_URL`
  - `CREATEDATABASE_PATH`
  - `VITE_IP_ADDRESS`
  - `VITE_ASSET_PATH`
- `sqlx` のコンパイル時クエリ検証を通すため、workflow 内で `sqlx-cli` を導入し、`sqlx database create` と `sqlx migrate run` を実行して CI 用 SQLite DB を作成する

### 15.3 ビルド処理

- `npm ci` を `frontend`、`frontend-mobile`、`frontend-admin`、`template-scripts` で実行する
- `frontend` と `template-scripts` のテスト、全4プロジェクトの型検査・ビルドを実行する
- `scripts/build-frontend-assets.ps1 -SkipCargoBuild -OutputRoot target/frontend-dist` で、既存distを変更せず隔離したフロントエンド成果物を生成する
- `GEOCODE_FRONTEND_DIST`とTauriの`build.frontendDist`を同じ隔離資材へ設定し、`cargo tauri build --config target/tauri-frontend-config.json`でWindowsインストーラを生成する
- `target/release/bundle` 配下の `.exe` / `.msi` を成果物として収集する
- アプリ内の「OSS Licenses」（`/licanses`）から取得できるフロントエンドとFFmpeg.wasmの対応ソースZIP 2点、ライセンス文書を同じビルドから収集し、`LICENSE` と `THIRD_PARTY_NOTICES.md` とともに添付する

### 15.4 リリース処理

- 収集済み成果物をまとめてダウンロードする
- SHA-256 チェックサム `checksums.txt` を生成する
- GitHub Release を draft で作成し、成果物とチェックサムを添付する

## 16. ライブマップのタイル・レイヤ公開

SQLite版はPostgreSQL版と同じテンプレート・フロントエンドを使用し、以下の仕様を提供する。

### 16.1 重ね合わせタイルの使用可否・初期表示

- 管理画面の作成・編集設定に「重ねるタイルレイヤを使用する」を設け、`live_map.use_tile_overlays` に保存する。既定値とAPI未指定時はtrue。管理画面を開き直すと保存値を復元する
- `20260912120000_add_use_tile_overlays_to_live_map.sql` で既存マップもtrueとして移行する。URL再発行では値を維持する
- falseの場合は公開ページへタイル情報を渡さず専用コントロールを設置しない。クエリパラメータで使用可否を上書きできない
- trueの場合のみマップ作成者の最新の有効な登録タイルを参照する。他の管理者による編集でも作成者は変わらない
- 使用可否は保存後に有効となり、公開ページの再読み込み時に反映する。保存済み設定がfalseの場合、管理画面の「重ね合わせタイルを初期表示する」を無効化し、生成URLの `is_check_overlay` はfalseとする

以下は使用設定がtrueの場合の初期表示制御。

ライブマップはマップ作成者である管理者の登録済み・有効なタイルを専用コントロールに表示する。初期チェック状態は `is_check_overlay` クエリパラメータで指定する。

| 値                                   | 初期状態                         |
| ------------------------------------ | -------------------------------- |
| `true`（大文字・小文字を区別しない） | 全タイルをチェックして表示       |
| `false`、未指定、その他の値          | 全タイルのチェックを外して非表示 |

- 非表示時もコントロールに項目を残し、閲覧者が個別にチェックして表示できる。非表示のタイル画像は読み込みを開始しない
- 管理画面の共有URL欄に「重ね合わせタイルを初期表示する」を設ける。初期値はオフで、URL表示・コピー・別タブで開く操作に `is_check_overlay=true/false` を反映する
- このURL設定はDB・ローカルストレージへ保存しない。共有アカウントの表示状態には影響しない
- パスワード入力画面の送信先、認証失敗時の再入力、認証成功後のリダイレクトに指定を引き継ぐ。位置取得中に認証が切れて公開ページへ戻る場合も初期指定を維持する

### 16.2 モバイルのコントロール表示切り替え

- 幅700px以下では「地図だけを表示」ボタンを表示し、押すと「機能を表示」に切り替わる。初期状態はコントロール表示とする
- 非表示対象はタイルサーバ切り替え、共有アカウントのチェック、重ね合わせタイルのチェック、公開レイヤ（マーカー・図形）のチェックとする
- 「現在位置へ移動」「名前を表示／名前を隠す」、下部の横スワイプ式アカウントカード、復帰用ボタン、ズーム、出典表示は残す
- コントロールの外観だけを隠し、背景地図・各レイヤのチェック・折りたたみ状態を維持する。位置更新、名前表示、カードからの位置移動も継続する
- PC幅では対象コントロールを表示して切り替えボタンを隠す。同じページでモバイル幅に戻すと直前の選択状態を反映する
- 表示切り替え状態はURL・ローカルストレージへ保存しない。`is_check_overlay` によるタイル自体の初期表示とは独立する
- 左下の「地図だけを表示／機能を表示」と「現在位置へ移動」は横並びに配置し、出典との重なりを避けるため下端から `8px + env(safe-area-inset-bottom)` 上げる。下部カードは下端から `56px + env(safe-area-inset-bottom)` の位置に置く

### 16.3 管理者のレイヤ（マーカー・図形）の公開

- 管理画面の「レイヤ（マーカー・図形）を追加」から、操作中の管理者が所有するレイヤを「レイヤ名」「追加」のテーブルで選択する。`master` は候補に含めず、APIでも拒否する
- モーダルの「選択を適用」は編集中の設定に反映するだけで、共有マップの作成・更新時に保存する。キャンセルはモーダル内の変更を破棄する。全解除して適用・保存すると公開レイヤをなくせる
- `GET /admin/live-map-layers` は操作中の管理者の候補だけを返す。一般ユーザーは利用不可
- 共有マップ作成・更新APIの `layer_ids` が未指定（またはnull）の場合は既存の公開設定を維持する。配列指定時は所有者・存在・master以外であること・重複がないことを検証し、設定更新と同じトランザクションで全件置換する。空配列は全解除
- `live_map.layers_configured_by` に選択した管理者を記録し、`live_map_layer(map_id, layer_id)` に選択を保存する。組み合わせを主キーとし、地図・レイヤ削除時に関連行を削除する。設定者削除時は設定者をnullとする
- `20260913000000_add_live_map_layers.sql` で追加する。既存・新規マップの初期値は公開レイヤなし。URL再発行でも選択を維持する
- 別の管理者は自分のレイヤで設定を上書きできる。他の管理者の選択内容は管理APIの `layer_ids` に含めず、`layers_configured_by_other` でその旨を通知する。選択に触れず通常設定だけ保存した場合は上書きしない
- 重ね合わせタイルの参照元である `created_by` は変更しない
- 公開ページ読込時に、設定者が所有する選択済みの非masterレイヤと、その最新のマーカー・図形を一貫したDBスナップショットから取得する。master直下・未選択レイヤのオブジェクトは公開しない。パスワード・有効期限・失効の既存制御を適用する
- 公開レイヤはアカウント・タイルとは独立したコントロールで初期表示する。マーカーアイコン、名称、Markdownメモ、図形の形状・色・線種・矢印を閲覧専用で表示する。添付ファイルは既存のアクセス制御を利用する
- 表示中の公開レイヤのマーカーを共通のクラスタグループに集約する。レイヤのチェック切り替えで対象を更新し、図形と共有アカウントの現在位置はクラスタに含めない
- 位置情報の定期更新とは分離し、ページ再読込で最新設定・内容を反映する。専用クエリパラメータやローカルストレージ保存は設けない
- モバイルの「地図だけを表示」では公開レイヤのコントロールも隠す。レイヤ自体の表示やアカウントカードの動作は維持する

### 16.4 SQLiteでの保存・移行

- `src/db/pool.rs` のマイグレーション13で `use_tile_overlays`、14で `layers_configured_by` と `live_map_layer` を追加する。CLI用SQLファイルにも同じ定義を用意する
- IDはTEXTのUUID、真偽値はSQLiteの整数表現で保存する。`live_map_layer` の主キーは `(map_id, layer_id)`、地図・レイヤ削除時はCASCADE、設定者削除時はSET NULLとする
- 作成・更新は `BEGIN IMMEDIATE` で書き込み権を確保してから選択を検証・置換する。公開ページの取得は読み取りトランザクション内で統一したスナップショットを読む
- 有効期限は `julianday` で比較し、SQLite形式とRFC 3339形式の両方を同じ日時として判定する
- 公開マーカーはクラスタ化し、画像をクリックしてもプレビューを開かない。PC・モバイルのポップアップ本文幅と余白は通常地図に揃える

以上が、現行実装に基づく GeoCode-Web-SingleBin の仕様である。

## MJPEGカメラとHTTP画像の配信元制御

PostgreSQL版と同じ `mjpeg-camera.ts` を使用し、`![camera](HTTP/HTTPS URL)` を専用のカメラ表示として扱う。PC・モバイル編集地図、閲覧専用地図、公開地図で利用する。ポップアップを開くまで接続せず、閉じる・折りたたむ・ページを非表示にする場合は受信を解除する。手動再接続に対応し、通常画像の拡大プレビューと二重接続しない。印刷・PDFでは案内文に置換する。`/snapshot`は静止画で自動更新しない。

設定JSON `~/.geocode-web-single/geocode-web-single.env.json` の文字列 `http_image_allowed_origins` を、起動時に内部環境変数 `HTTP_IMAGE_ALLOWED_ORIGINS` へ反映する。JSONの空文字列も反映し、起動元に残った環境変数を引き継がない。初回セットアップ・既存設定の補完では空文字列を使用する。既存JSONの移行は従来のバックアップ規則に従い、既存値を保持する。設定値の検証は補完内容の保存前に行う。

許可値はカンマ区切りの `http://IPv4[:ポート]` に限定する。ポート省略・明示80は同一の配信元に正規化する。ポートは1〜65535で、空白除去・重複排除を行う。ホスト名、IPv6、認証情報、パス、クエリー、フラグメント、ワイルドカード、空要素等は拒否する。不正値では通常起動・サーバー単体起動とも待受を開始しない。

CSPは `img-src 'self' data: blob: https:` に検証済みのHTTP配信元だけを追加する。未設定ではHTTP配信元を追加許可しない。画像全般に適用するが、他のCSP指示・CORS・Origin検証は変更しない。JSON反映後にCSPを生成してプロセス内で再利用するため、変更後はアプリ再起動と地図の再読み込みが必要。初回セットアップ完了後も同じ初期化順序を使用する。

TauriのWebViewと外部ブラウザのLANアクセス許可・混在コンテンツ制限は別途適用される。映像は閲覧端末から直接取得し、GeoCode-Webサーバーは中継・録画しない。SQLiteのスキーマ変更は不要。設定例と実機確認手順は[README](README.md)の「Raspberry PiなどのMJPEGカメラ表示」を参照する。

## 共通フォーム（第1段階）

### 保存と所有範囲

- `common_form_model` はユーザー単位の共通フォームを保持する。`id`（TEXT形式のUUID）、`user_id`（所有者FK）、`version`（初期値1）、`deleted`（初期値false）、`form_title`、`form_description`、`form_schema`（JSONを格納したTEXT）、`create_at`、`update_at` を持つ。ユーザー削除時はCASCADE削除。
- `common_form_revision_model` は `(form_id, version)` を主キーとして各版の `form_schema` を保持し、適用元の所有者・版・項目型の検証に使用する。共通フォーム削除は論理削除とし、既存設定・回答の由来を維持する。
- 他ユーザーの共通フォームは一覧・取得・作成先の指定・更新・削除・適用ができない。共有レイヤの閲覧権限では共通フォームを管理できない。
- 共通フォームの入力型・文字数・最大30項目・画像最大3項目などの検証は対象別フォームと共用する。共通フォームの保存には1件以上の入力項目が必要。

### API（認証必須）

| メソッド | パス                 | 動作                                                 |
| -------- | -------------------- | ---------------------------------------------------- |
| GET      | `/common-forms`      | 自分の未削除フォームを更新日時降順で取得             |
| POST     | `/common-forms`      | 新規作成、第1版として保存                            |
| GET      | `/common-forms/{id}` | 自分の未削除フォームを取得                           |
| PUT      | `/common-forms/{id}` | 編集保存。取得時の `version` が現在と異なる場合は409 |
| DELETE   | `/common-forms/{id}` | 論理削除。成功時204                                  |

- 作成・更新は `form_title`、`form_description`、`form_schema` と既存のフォーム設定リクエスト形式を使用する（`enabled: true`、`password_mode: "keep"`）。更新時は `version` も必須。公開設定・パスワードは共通フォームに保存しない。
- 取得レスポンスは `id`、`version`、`form_title`、`form_description`、`form_schema`。更新保存ごとに版番号を増やす。
- 対象別フォーム設定APIは任意の `source_form: {id, version}` を受け付け、応答でも返す。適用元の所有者と版を検証する。削除済みの共通フォームは新規に適用できないが、既に同じ適用元を持つ対象は引き続き編集・保存できる。

### コピー適用と画面

- PCでは上部の `left-btn-header-zone`、モバイルでは上部ツールバーに「共通フォーム」ボタンを表示する。
- 管理モーダルに「作成」「一覧」の切替を設け、一覧から編集・削除する。
- マーカー・図形の「入力フォーム」で共通フォームを選択し、置換の確認後に読み込む。未保存の編集内容がある場合は破棄することを確認する。
- 読み込みはフォーム名・説明・項目定義・適用元情報のみを置き換える。公開状態・URL・パスワードを維持し、対象別の保存操作で確定する。
- コピー後は対象側で個別編集できる。共通フォームの編集・削除は適用済みの対象と回答履歴に波及しない。
- 一括適用、回答一覧・検索・CSV出力、地図の回答条件による絞り込み・色分けは対象外。

### 項目IDと投稿時の定義

- コピー、表示名修正、並べ替え、必須設定変更では項目IDを維持する。新規項目はランダムID。種類の変更時は画面で新しいIDを付け、サーバーでも既存IDの型変更を拒否する。
- 意味が変わる場合は既存項目を削除し、新しい項目として追加する。意味の違いは自動判定しない。共通フォームでは過去の版も確認し、削除済みIDの再利用と過去と異なる型の利用を拒否する。
- 投稿値はMarkdownへの追記とともに既存の回答履歴へ保存する。`form_snapshot` には実際に回答検証に用いた `{form_title, form_description, form_schema}` を保存し、公開URL・パスワードを含めない。
- 対象側で個別編集した定義もスナップショットに反映する。`source_form` は由来であり、回答時の定義そのものを示すものではない。
- 投稿保存時に`BEGIN IMMEDIATE` で書き込み権を確保し、検証時の定義・適用元・公開ID・パスワードと一致するか再確認する。無効化・削除は404、設定変更は409として保存を中止する。公開フォーム画面では再読み込みを案内する。
- 既存履歴は構造化回答と生成Markdownを維持するが、投稿時定義を完全には復元できない。将来の集計ではこの違いと既存の文字列数値を考慮する。

## 回答履歴・最新回答・条件検索・CSV（第2段階）

### 対象と画面

- 所有するマーカー・図形の `submitted_values` を検索する。本文・メモのMarkdownは再解析しない。共有レイヤの閲覧権限では他人の回答を取得できない。
- PC・モバイルの共通フォーム管理の作成タブに「フォームからの回答一覧」ボタンを設け、作成ボタンの隣に配置する。一覧タブでは各フォームに「回答一覧」を表示する。削除済みフォームも回答一覧の検索候補に含む。PCの対象別入力フォーム設定からは「回答履歴を開く」で対象を指定して開く。モバイルにはこのショートカットを表示しない。
- `FormAnswersModal.vue` は検索条件、回答一覧、ページ移動、表示項目選択、回答詳細、CSV出力を提供する。PCは表、700px以下ではカード形式。見出し・閉じるボタンを残して内容をスクロールする。
- 絞り込み欄は初期状態で閉じ、回答一覧を自動表示する。「表示モード」は「すべての回答」「対象ごとの最新回答」。基本条件は「共通フォームを選択」（全件・個別フォームのみ・削除済みを含む所有フォーム）、適用元の版、対象種別、レイヤの順に配置する。対象名・回答日時の入力欄と「詳しい条件」の展開は設けない。
- 「条件を追加」「条件をクリア」「絞り込む」はPC・モバイルとも横一列に配置し、検索後も絞り込み欄の開閉状態を維持する。
- 対象IDの直接入力は提供しない。対象別の設定から開いた場合は対象ID・種別を内部で保持し、対象種別は変更不可とする。条件クリアは呼び出し元のフォーム・対象範囲を保持する。
- 条件の編集では一覧を更新せず、「絞り込む」または上部の「変更を反映」で適用する。未反映の変更を明示し、ページ移動とCSVは反映済みの条件・基準日時を使う。フォーム・種別変更時の項目候補のみ自動取得する。条件クリア後も明示的に適用する。表示モードはクリアで変更しない。
- 項目条件には共通フォームまたは対象ID・種別の指定が必要。共通フォーム未使用の回答は対象ごとの個別フォームとして扱い、同じ項目名だけを理由に他のフォームへ結合しない。
- 初期表示項目は候補の先頭5件。表示項目は変更でき、回答詳細では投稿時の項目名・順序・値をすべて確認できる。画像は既存画像領域のURLだけを画像として表示する。文字列や旧回答をHTMLとして解釈しない。
- 条件・表示項目・一覧見出し・詳細の通常表示には項目IDを表示しない。同名の別項目は種類と候補内の番号で区別し、ID・型による識別は維持する。対象ID・回答ID・項目IDは詳細の「管理用情報」に折りたたむ。
- PCは地図トップの `table-area` と同じ濃色見出し・交互背景・ホバー配色を使用し、表の見出しを固定して一覧内をスクロールする。長い回答は省略表示する。700px以下はカード形式で選択した回答項目の先頭3件を表示し、全回答は「詳細を見る」で確認する。検索条件の選択肢はチェックボックスで複数選択する。操作ボタンは既存のグレー背景に合わせる。CSVの補足と検索基準日時はCSVボタン横の22pxの「?」で開閉する。ダウンロード開始の成功メッセージは表示せず、失敗時のみエラーを表示する。
- 検索欄は1000pxを超える幅で基本条件4列、701〜1000pxでは2列、700px以下では1列とする。モーダルは広い画面で左右32pxずつの余白を残して広げる。「変更を反映」・「更新」・「絞り込む」は背景色・枠線を `#2165bb` とする。表の詳細列はボタン数に合わせた幅にし、ボタンを上下左右中央に配置する。回答詳細は長い文字列を折り返し、横スクロールせず縦に閲覧できるようにする。
- モバイル版の700px以下では表示モード・絞り込み・更新を横一列、基本条件を2列（共通フォームを選択・適用元の版／対象種別・レイヤ）とする。回答カードはラベルと値を横並びにし、値へ約7割の幅を割り当てる。長い回答は2行まで表示し、詳細で全文を確認する。

### 最新回答と検索順序

- 履歴は回答ごとに1行。最新回答は `(対象種別, 対象ID, 共通フォームID)` ごとに最新の1行。共通フォームIDがない個別フォームは対象ごとに1グループ。回答のない対象は含めない。
- 版が違っても同じ共通フォームIDなら同じグループ。別フォームの新しい回答が他フォームの回答を置き換えることはない。
- 検索基準日時以前の回答から最新を選び、その後に版・投稿期間・回答条件を適用する。「以前の回答だけが一致する対象」を最新回答の検索に混ぜない。期間内の最新を選ぶモードは提供しない。
- 順序は `create_at DESC, id DESC, target_type DESC`。同時刻・同じ回答IDがマーカーと図形に存在しても重複なくページ移動できる。
- 投稿期間は開始を含み終了を含まない。画面の日時入力は端末のタイムゾーンからUTCへ変換する。保存日時は既存どおりUTCとして扱う。
- 1ページ50件（APIは1〜100件）。次ページは前の結果のカーソルと基準日時を引き継ぐ。基準日時後に投稿された回答は、その検索の後続ページ・CSVへ含めない。過去の対象削除・所属変更・遅延コミットまで検索開始時点へ固定するものではなく、再検索で最新状態を取得する。

### 項目条件と過去データ

- 項目は `(項目ID, 型)` で識別。最大10条件をANDで適用する。ORの入れ子は提供しない。選択項目の複数値指定のみ、そのいずれかと一致する条件となる。
- テキスト・複数行・定義不明の旧項目は部分一致（大文字小文字を区別、`%`・`_`は通常の文字）と完全一致。数値は等しい・以上・以下・範囲、日付は指定日・以後・以前・範囲。セレクト・ラジオは複数候補のいずれか、チェックボックスは真偽を指定できる。
- 全項目で「回答あり」「未入力」「項目なし」を指定できる。画像はこの3条件のみ。回答ありは項目が存在し、値が欠落・JSON null・空文字のいずれでもない状態。数値0・falseは回答あり。未入力は項目が存在するが値が空。項目なしは当時の定義にそのID・型がない状態。
- 候補は共通フォームの各版、対象の現在の設定、所有回答のスナップショットから取得する。共通フォームでは新しい版を優先して表示名を選び、選択肢は過去分も統合する。対象で個別追加した項目も候補に含む。
- 検索項目・表示項目候補・一覧の列は項目ID順ではなくフォームの入力順とする。共通フォームは新しい版、対象のみの検索では対象の現在設定の配列順を優先し、過去の定義だけにある項目を後ろへ追加する。回答スナップショットでも新しい回答の配列順を保持する。定義のない旧回答は入力順を復元しない。CSVの列順は従来のままとする。
- `form_snapshot` のない旧回答は「投稿時の定義情報なし」とし、画面では「項目名不明の項目 N」を代替名とする。元のキーは詳細の管理用情報およびCSVで確認できる。型は `unknown` とし、現在の定義から推測した数値・日付条件は適用しない。旧回答の値は変更しない。
- 共通フォーム削除後も回答の適用元から検索できる。対象名・レイヤ名・共通フォーム名は現在の情報、回答詳細のフォーム名・説明・項目名は投稿時の情報。対象削除に伴う既存のCASCADE削除は維持する。

### API（認証必須）

| メソッド | パス                      | 動作                                                                   |
| -------- | ------------------------- | ---------------------------------------------------------------------- |
| POST     | `/form-answers/options`   | 所有フォーム・レイヤ・版・項目の候補                                   |
| POST     | `/form-answers/search`    | 履歴／最新回答の条件検索                                               |
| POST     | `/form-answers/csv`       | 同じ条件でCSVをストリーム出力（JSONリクエスト）                        |
| POST     | `/form-answers/csv-check` | CSVの条件・件数・列数を事前検証                                        |
| POST     | `/form-answers/download`  | ネイティブダウンロード用。URLエンコード形式の `query` に検索JSONを指定 |

- JSON条件は `mode`（`history`/`latest`）、`common_form_id`、`individual_only`、`version`、`target_type`（`marker`/`shape`）、`target_id`、`layer_id`、`target_name`、`from`、`until`、`as_of`、`limit`、`cursor`、`conditions`。日時はタイムゾーン付きISO 8601、対象IDを使う場合は対象種別も必須。
- `conditions` は `{field_id,field_type,op,value,upper}`。演算子は `eq`、`contains`、`gte`、`lte`、`between`、`in`、`filled`、`empty`、`missing`。型と演算子・値の組み合わせをサーバーで検証し、SQLはバインド変数を使用する。
- 応答は `rows`、`total`、`as_of`、`next_cursor`。カーソルは `{at,id,target_type}`。行には回答ID・日時・対象の現在情報・保存済み回答・投稿時定義・適用元情報を含め、Markdown・認証情報は含めない。
- 一覧の件数と行取得は同一のSQLiteの読み取りトランザクションで行う。CSVの件数・列定義・全行も同じトランザクションで読み取り、一貫させる。

### CSV仕様と上限

- 表示中の検索条件・モード・基準日時に一致する全ページを出力。未確定の条件編集や表示列選択はCSVの検索条件・列を変更しない。
- UTF-8 BOM付き、CRLF、全セルを引用符で囲み引用符を二重化する。文字列の先頭（空白・制御文字等を除く）が `= + - @` の場合はアポストロフィを付け、表計算ソフトでの数式解釈を抑止する。JSON数値と真偽値にはこの加工を行わない。
- 固定列は回答ID、投稿日時（UTC）、対象種別・ID・現在名、レイヤID・現在名、共通フォームID・現在名、適用元の版、投稿時定義の有無、投稿時フォーム名。
- 回答列は検索結果の定義をID・型で統合し、`項目名 [ID:型]` と対応する状態列を出力する。状態列は「回答あり」「未入力」「項目なし」。旧回答のキーは `unknown` の別列。
- 画像は既存の画像参照URL（サイト内相対パス）を出力し、画像本体は含めない。
- 最大10,000回答、回答項目は最大200種（状態列込みで最大412列）。項目候補・CSV列の取得では最大10,000種類の定義を扱い、超過時は絞り込みを案内する。黙って切り捨てない。
- サーバーは200回答単位でCSVを生成する。画面は事前検証後に通常のフォーム送信でダウンロードし、全CSVをJavaScriptのBlobへ蓄積しない。事前検証後の通信切断・セッション失効など、開始後の失敗はブラウザのダウンロード状態で確認する。

### DBと範囲

- 既存の回答履歴テーブルを継続利用する。`20261020150000_form_answer_search.sql` で両テーブルに `(source_form->>'id', 対象ID, create_at DESC, id DESC)` の式索引を追加する。項目条件は所有者・フォーム・対象で候補を絞ったうえで評価する。
- 第3段階の地図絞り込み・色分け・凡例、回答の編集・削除、合計・平均等の集計画面はこの段階には含めない。

## 回答条件からの地図確認（第3段階・初期実装）

- PC・モバイルの回答一覧に「地図で確認」を配置する。CSVと同じく一覧へ反映済みの条件・表示モード・検索基準日時を使用し、未反映の編集とページのlimit/cursorで対象を限定しない。読み込み中・検索失敗・0回答・重複を除いた対象が10,000件を超える場合は開けない。検索APIは全ページの `target_count` を返し、上限超過時は条件の絞り込みを案内する。旧APIが対象数を返さない場合は回答件数で判定する。
- 全ページの該当回答から `(対象種別, 対象ID)` の重複を除き、所有するマーカー・図形を表示する。同じUUIDでもマーカーと図形は別対象。履歴では一致する回答がある対象、最新回答では対象・フォームごとの最新回答が一致する対象となる。
- `POST /form-answers/map` は認証必須。フォーム形式の `query`（AnswerQueryのJSON）、`parent_origin`、`request_id` を受け取り、`map-anather.html` に該当オブジェクトと所属レイヤだけを渡す。件数・重複除去・地図データの取得はSQLiteの同一読み取りトランザクションで処理し、レスポンスは `Cache-Control: no-store` とする。
- 上限は10,000対象。超過時は切り捨てず条件の絞り込みを案内する。対象なし・不正条件・取得失敗は `form-answer-map-error.html` によるエラー通知と再試行を提供する。60秒間応答がない場合は通信・ログイン状態の確認を案内する。
- `AnswerMapModal.vue` は回答一覧に重ねて「地図で分析・検索・出力」を開き、地図をiframeに表示する。PC・モバイルとも外周に余白・枠・角丸を設けず、画面全体を使う。回答数・対象数を上部に表示し、読み込み中も右上の「閉じる」で元の一覧に戻れる。一覧の検索条件・ページ・スクロール位置を保持する。
  - 「閉じる」はヘッダーの上端・右端から各16px空け、端末のセーフエリアを優先する。見出しと「閉じる」の縦方向の中心を揃える。
  - PC版は黒いヘッダーを使い、通常の1行表示では高さ68pxとする。幅700px以下では見出しと「閉じる」を上段に置く。モバイル版は白いヘッダーを使い、横向きやタブレットでも絞り込み欄を地図の上に配置する。
- 回答確認用bootstrapの `answerPreview` を読み取り専用地図が認識し、レイヤ単位の追加取得を停止する。レイヤ切替・全選択・名前検索でも該当対象外を取得しない。初期状態は該当レイヤをすべて表示し、マーカーのクラスタと図形の既存スタイルを利用する。
- 初期表示は実際のマーカー座標・図形の範囲（円の半径も含む）に合わせる。不正なマーカー座標・復元できない図形は除き、表示できなかった対象数を通知する。
- 位置・形状・名前・本文・レイヤは現在の情報。過去の位置を復元する機能ではなく、回答のas_ofは新規回答の混入を防ぐ基準として引き継ぐ。地図上のポップアップは既存の対象情報を利用する。
- 地図操作によって通常地図の表示位置・表示設定・タイル表示設定を保存・上書きしない。iframeの通知は送信元origin・contentWindow・要求IDを検証し、閉じた画面や再試行前の通知を受け付けない。
- 通常の `/map-another` と印刷は既存動作を維持する。今回の範囲に回答値による色分け・凡例・共有URL・地図上での回答編集は含まない。DBマイグレーションは追加しない。

## SQLite版の互換性と検証

- `src_frontend/` と `src/templates/` はPostgreSQL版と共通とし、バージョン情報のみSQLite版の `1.7.3` を維持する。JSONの復元、ID・真偽値・日時の形式の差はバックエンドで吸収する。
- 共通フォーム・版履歴のIDはTEXT、JSON定義・適用元・投稿時定義はTEXT、削除フラグは整数で保存する。APIではJSONオブジェクト・配列・真偽値として返す。
- 起動時のマイグレーション16で共通フォームと履歴列、17で検索索引を追加する。`migrations/20261020120000_common_forms.sql` と `20261020150000_form_answer_search.sql` はCLI/CIにも使用する。既存回答は `source_form`・`form_snapshot` がNULLのまま残る。
- 共通フォームの更新と投稿保存は `BEGIN IMMEDIATE` を使用する。版の競合は409とし、投稿保存時は公開状態・URL・パスワード・定義・適用元を再確認する。
- 回答検索・CSV・地図は同じ検索ビルダーを使用する。JSON型を区別し、数値比較はSQLite REALへの変換を避けて十進数の文字列を比較する。無効な既存数値は数値条件へ一致させない。
- 検索接続に日時・数値・対象名の比較規則を登録する。日時はUTCへ変換してマイクロ秒以下の桁とオフセットを保ち、検索順・カーソル・期間条件を揃える。対象名は大文字小文字を区別せず、本文の回答条件は区別する。
- 一覧の件数と行、CSVの件数・列・全チャンク、地図の件数・対象・レイヤはそれぞれ同一読み取りトランザクションで取得する。CSVは200回答単位で生成する。
- `src/handler/` のSQLは `r#"..."#` の複数行表記に統一する。機能追加に関係しないSQLはトークン列を維持し、SQLxの型情報は一時DBで再検証する。
- 検証対象は新規DBと既存DBからの再実行可能な移行、既存回答の保持、所有権、コピー適用、項目ID、投稿時定義、同時編集・投稿の競合、最新回答の条件適用順、JSON型・数値精度・日時、列順、CSVの上限・分割・スナップショット、地図の重複除去・上限とする。
- 同時更新テストは複数接続の一時ファイルDB（WAL）で行う。検証では利用中の `geocode-web.sqlite` を更新しない。PC・モバイル・管理画面の型チェックとビルド、フロントエンドとテンプレートのテスト、Rustの既存・追加テストも実施する。

## 回答地図での追加絞り込み（SQLite版）

- 回答地図は専用の `form-answer-map.html` と `template-form-answer-map.js` を使用する。通常の `map-anather.html`・印刷は従来の経路を維持する。
- 初期集合は回答一覧へ反映済みの条件・表示モード・検索基準日時で確定する。ページのlimit/cursorでは限定しない。追加条件で初期集合の外へ対象を増やさない。
- 共通フォーム1件を選び、最大10件のAND条件を設定する。日付・数値の以上／以下／両端を含む範囲、文字列、選択肢、真偽値、入力済み・未入力・項目なしを扱う。元の一覧条件とは別に最大10件。数値は文字列で送り、SQLiteのanswer_numeric照合順序で十進数として比較し、REALへ変換しない。
- `POST /form-answers/map-filter` は認証必須のJSON API。回答地図では `{query, targets, common_form_id, conditions, options_only}` を受け取る。queryは初期表示のas_of付き条件、targetsは `marker:UUID` / `shape:UUID` の初期対象ID。ページ上限では切り捨てず、2万対象でも取得する。毎回所有権と元条件を再検証する。レスポンスは `{as_of, forms, forms_overflow, fields, targets, answer_count, target_count}`、Cache-Controlはno-store。
- options_onlyはフォーム・項目候補だけを取得する。候補は追加条件に左右されない。現在のフォーム版の順を優先し、過去だけの項目を末尾へ追加する。フォーム・項目は各最大200。画像は入力済み・未入力・項目なしのみ対応し、不明な型は対象外。
- 履歴では元条件と追加条件のすべてに同じ回答が一致した対象を残す。最新回答では最新を選んだ後に両方の条件を適用し、過去の回答で補わない。項目の存在・型はform_snapshot、値はsubmitted_valuesを使い、本文・メモを再解析しない。0とfalseは未入力にしない。
- 検索・候補・件数は同一の同一読み取りトランザクションで取得する。位置・形状・本文は初期表示時に読み込んだ現在情報を利用する。
- 条件適用はJSON取得後に検証済みの対象IDをpostMessageで送り、iframe内に保持するレイヤの表示だけを更新する。地図・iframeは再読み込みしない。中心・ズーム・レイヤ選択・名前検索を保持し、名前検索解除やレイヤ再選択でも除外対象を復活させない。
- 一致対象数・回答数と実際の表示対象数を区別する。追加条件の0件は正常な結果。通信失敗時は直前の地図を維持し、古い応答や閉じた画面の応答は破棄する。通知はorigin・contentWindow・requestId・更新IDを検証する。
- 「追加条件を解除」で元の一覧条件の集合に戻す。「表示対象に合わせる」は明示操作時だけ範囲を変更する。通常地図の表示設定・保存済みスタイルは変更しない。
- 分類の優先順位・色の適用・凡例はPostgreSQL版と共通のフロントエンドを使用する。保存した検索式と分類は読み込み済み地物に対してブラウザーで評価する。CSVでは map-filter と共通の処理で検索式全体を各登録に適用する。

## 通常地図の絞り込み・色分け（SQLite版）

- 地図トップ・別画面地図は同じmap-filterへ `scope:{kind:"layers",layer_ids:null|[]}` を渡す。nullは全所有レイヤー、空配列は対象なし、ID配列は指定した所有レイヤーだけを対象とする。UUID形式を検証し、他人のレイヤーと存在しないレイヤーは404にする。
- 通常地図のqueryはlatestのみ。初回はas_ofを省略でき、サーバーが確定した値をレスポンスで返す。後続の分類要求で同じas_ofを指定し、その後に追加された回答を混ぜない。各要求は独立した読み取りトランザクションであり、複数要求をまたぐDBスナップショットではない。
- targetsは省略でき、通常地図で省略・空配列の場合はレイヤー範囲全体を評価する。変更対象を渡す部分再判定は最大512件で、レイヤー範囲との積集合を使う。候補項目は部分再判定の対象IDに限定せず、選択したレイヤー範囲から取得する。scopeなしの従来の回答地図では対象ID方式と空集合の意味を維持する。
- レイヤー・対象IDはJSON配列としてバインドし、json_eachを使ってSQLiteの範囲条件を組み立てる。既存の所有権条件、answer_numeric・answer_time照合順序、読み取りトランザクションを共用する。
- CSVは対象ID・as_of付き要求を使い、scope付き要求はチェック・ダウンロードの双方で拒否する。画像の3条件はversion 2の保存条件でも使用できる。

## 回答地図・CSVの認証更新

- PC・モバイル共通。地図初回表示・再試行とCSV実ダウンロードは、authenticated-form.tsを介してネイティブフォーム送信する。CSVをBlobへ蓄積せず、既存のストリーム出力を維持する。
- map/downloadのPOSTへnative_request_id・native_parent_originをクエリで付ける。CookieValidatorは従来どおり認証し、期限切れの401だけをnative-form-auth-error通知HTMLへ変換する。通知指定なしは従来の401 JSON。成功応答・その他のエラー・検索条件・本文形式は変更しない。
- 親はorigin・iframeのcontentWindow・要求IDを検証し、apiClient経由のGET /account/authで既存のリフレッシュ・再試行処理を実行する。成功後、同じフォーム内容を最大1回だけ再送する。認証更新失敗や再送後の401はエラーを表示する。
- 古い通知・重複通知は無視し、画面を閉じた場合や別の送信を始めた場合は待機処理を解除する。地図はready/error時にも解除し、CSVの通知待機は最大120秒。追加絞り込み・回答一覧・CSV事前確認は従来どおりapiClientを使用する。
- 既存の認証Cookie属性・リフレッシュAPI・DBスキーマは変更しない。

## 回答地図の印刷（SQLite版のPC）

- 回答地図の「地図を印刷」またはCtrl+P / Command+Pから既存の印刷プレビューを開く。モバイル版は印刷UIを表示しない。用紙・タイトル・印刷・PDF出力・画像読み込み待機は共通処理を使用する。
- 印刷開始時点で、反映済みの回答条件・名前検索・レイヤ表示・マーカー/図形表示をすべて満たす対象を固定する。画面外の対象も保持し、用紙上の範囲はプレビューで調整できる。未反映の条件編集は使用しない。更新中・0表示対象では起動しない。
- 元の地図から中心・ズーム・背景地図・重ね合わせタイル・図形名の表示設定と、対象の保持済みデータを複製する。本文・メモは検索のために再解析しない。DBの再検索・対象の追加取得は行わず、全選択や名前検索解除でも除外対象を復活させない。
- 対象は最大10,000件、転送データはUTF-8 JSONで32MiBまで。超過時は切り捨てず条件を絞るよう案内する。送信元origin/window・地図要求ID・条件更新ID・印刷要求IDを照合する。印刷スナップショットは印刷中に変更しない。
- 認証必須POST /form-answers/map-printはform-answer-map-print.htmlの枠だけを返す。parent_origin・request_idを検証し、Cache-Controlはno-store。対象データは親からpostMessageで受け取る。初回表示・再試行の401はauthenticated-form.tsによる認証更新と1回の再送に対応する。
- 専用entry form-answer-map-print.tsで検証したスナップショットを初期化し、print-preview.tsの共通処理へ渡す。通常の/map-another?print=1の初期化は従来どおり。印刷キーは最前面の回答地図・印刷プレビューへ接続する。
- 閉じた後は元の回答地図の条件・中心・ズーム・レイヤ状態を維持する。通常地図の保存設定、DBスキーマ、

## 回答地図のCSV出力（SQLite版のPC）

- 「地図を印刷」の隣に「CSV出力」を配置する。反映済みの回答条件・名前検索・レイヤ表示・マーカー／図形表示を満たす対象を固定する。画面外も対象とし、表示できない位置・形状は含めない。未反映の入力は使わず、地図の再読み込みは行わない。モバイル版は既存の回答一覧CSVを維持する。
- 1回答1行。履歴モードでは同じ対象でも条件に一致する回答ごとに出力する。一覧条件と地図追加条件はそれぞれ最大10件のANDで、同一回答に適用する。最新モードは最新回答を選んでから条件を適用し、過去回答で補わない。
- 認証必須のPOST /form-answers/map-csv-check（JSON）とPOST /form-answers/map-csv-download（フォームのqueryへJSON文字列）を追加する。要求はmap-filterと同じquery/as_of・対象ID・common_form_id・conditionsで、options_onlyはfalse。毎回所有権と条件を再検証する。本文・メモを解析せずsubmitted_valuesとform_snapshotを使用する。
- 地図iframeはanswer-map-csv-requestに対して表示中の対象IDだけを返す。親origin/window・地図要求ID・CSV要求ID・反映済み更新IDを照合する。初期対象外・重複ID・古い応答を拒否し、閉じた画面や再試行前の応答は破棄する。
- 出力名はgeocode-answer-map.csv。既存の回答一覧CSVと列順・値／状態列・UTF-8 BOM・CRLF・数式対策を共通化する。最大10,000回答・200種類の回答項目。超過はエラーとし切り捨てない。200回答単位でストリーム出力し、件数・列定義・全行は同一の同一読み取りトランザクションで取得する。事前確認と実出力のトランザクションは別で、実出力でも制限を確認する。
- 事前確認はapiClientを使い、ダウンロードはauthenticated-form.tsで期限切れ時に認証を更新して同じフォームを1回再送する。0件・通信失敗でも直前の地図を保持する。通常地図・地図印刷・回答一覧CSVのAPIと出力仕様、DBスキーマ、

## 所有者によるフォームからの更新（SQLite版）

- PC・モバイルの地図トップのName列から開く編集モーダル下部に、「入力フォーム設定」「フォームで回答を登録」「＋更新」を配置する。保存済みフォームに入力項目がある場合だけ「フォームで回答を登録」を表示する。公開の有効・無効や公開用パスワードとは独立し、ログインした所有者が入力できる。
- 入力モーダルはマーカー・図形で共通。通常編集に未保存の変更がある場合は既存メッセージモーダルで確認し、保存成功後だけフォームを開く。キャンセル・保存失敗時は通常編集を保持する。背景クリックではフォーム入力を閉じない。
- 認証必須GET /marker/{id}/form/input、GET /shape/{id}/form/inputは現在のフォーム定義・設定照合トークン・引継ぎ値を返す。対象と適用元共通フォームID（個別フォームは対象単位）で最新の1回答だけを選び、form_snapshotの項目IDと型が現在定義に一致する値だけを引き継ぐ。過去回答の合成、本文・メモの再解析、定義がない回答の推測はしない。削除された選択肢は引き継がない。画像は新しい回答ごとに選択し、過去の画像は保持する。数値はブラウザへ文字列として返し、0・falseを未入力にしない。
- 認証必須POST /marker/{id}/form/submissions、POST /shape/{id}/form/submissionsは公開フォームと同じmultipart形式（submission JSONとimage__項目ID）を使用する。submissionにはconfig_tokenとvaluesを含める。apiClientで認証更新・再送信し、画像の縮小・サイズ上限・サーバー検証を既存処理と共通化する。要求上限は6MiB。公開URL・公開パスワードは使用せず、対象所有権を毎回確認する。
- 過去回答を変更せず、submitted_values・form_snapshot・source_form付きの新しい履歴を追加し、マーカー本文／図形メモへ既存方式のMarkdownを追記する。履歴・画像・本文／メモは同一トランザクションで保存し、設定変更は表示時のトークンと保存時のBEGIN IMMEDIATEトランザクションで検出して409を返す。所有者の画像容量制限・図形メモの上限も維持する。
- 保存APIは同じトランザクションで更新した対象情報を返す。ストア・編集欄・テーブル・地図の既存オブジェクト更新通知へ反映し、後続の通常編集で追記を消さない。保存成功後はフォーム入力モーダルと元の編集モーダルを両方閉じる。通常の成功経路では地図全体を再読込しない。フォームから名前・位置・レイヤ・形状・スタイルは変更しない。
- 送信中の二重操作を防ぎ、0件や通信失敗でも通常編集を使える。フォーム取得の古い応答・閉じた画面の応答は破棄する。設定競合時は入力を保持して再読み込みを案内する。読み取り・保存応答はno-store。
- 通常編集・公開フォームのAPIと入力仕様、回答一覧・分析検索・CSV・地図印刷の動作を維持する。DBマイグレーションは不要。

## レイヤ管理の共通フォーム（SQLite版）

- レイヤ設定に「共通フォームを設定」を追加する。未設定からの適用は既存・新規のマーカーと図形を対象とし、適用先にあるフォーム定義とパスワードを置き換える。公開URLと公開可否は既存対象で維持し、新規対象は公開無効を初期値とする。対象件数・置換・パスワードへの影響をメッセージモーダルで確認する。
- レイヤの適用元はlayer_model.common_form_id/common_form_version、競合確認はform_binding_revisionで保持する。対象のmanaged_layer_idで管理状態を明示する。source_formだけから管理状態を推測しない。masterの場合も実際にmasterへ所属する対象だけに適用し、集約表示される他レイヤへ波及させない。
- 共通フォームのタイトル・説明・項目変更はレイヤ管理中の対象だけへ自動反映する。従来の手動コピーの定義と適用元の版は変更しない。共通フォームの保存時に管理中レイヤ数・対象数を確認し、保存する版と件数をサーバーで再検証する。空レイヤへの設定も将来の作成へ有効。使用中の共通フォームの削除は拒否する。
- 管理中の入力フォーム設定では所定の案内を表示し、定義・適用元・個別パスワードの変更をUIとAPIの双方で拒否する。URLコピー・URL再発行・公開可否の変更だけを許可し、所有者の「フォームで回答を登録」は継続利用できる。
- 未設定への解除はフォーム設定を空にし、公開を無効にしてURLを失効させる。回答履歴・本文/メモ・画像は保持し、解除前の個別フォームを復元しない。別の管理レイヤへ移動すると移動先のフォームで置き換え、未設定レイヤへ移動すると適用済み定義を個別設定として保持する。同じレイヤ内の通常編集では再適用しない。
- 共通フォームのパスワードはハッシュのみ保存し、設定済みかどうかだけを返す。作成・編集で設定/再設定/解除できる。明示的なパスワード変更は手動コピー適用先も含めて現在同じsource_form.idを持つ対象へ反映し、手動コピーの項目定義は変えない。版・件数を確認して一括反映する。初回移行で既存対象のパスワードを変更しない。
- GET /layer/{id}/form（認証必須）は現在の適用元・版・revision・マーカー/図形件数を同一読み取りで返す。既存PUT /layer/update/{id}はupdate_common_form=trueのときだけcommon_form_id（nullで解除）・common_form_version・form_binding_revision・form_target_countを検証し、名前/アイコンと同じトランザクションで保存する。従来の引数だけならフォーム設定は変更しない。
- 共通フォームの保存はexpected_managed_countを、パスワード変更時はexpected_applied_countも検証する。影響する対象があるのに確認件数がない要求・古い版/件数は409。新規作成・移動・インポート・投稿・設定変更・削除はBEGIN IMMEDIATEで書き込みを直列化する。一括適用中の追加も整合させ、途中の失敗は全体をロールバックする。地図表示の10,000件制限で適用対象を切り捨てない。
- 回答のsubmitted_values/form_snapshot/source_formは変更しない。必須化・項目追加/削除・選択肢変更は将来の回答だけに適用し、型変更時の新ID・削除済みIDの再使用拒否も維持する。フォームを開いた後に設定が変わった場合は照合トークンにより409を返す。公開フォームの新しいHTML/スクリプトも照合トークンを送るが、トークンがない従来の投稿形式は継続して受け付ける。
- マイグレーションは20261021120000_layer_common_forms.sql。SQLite版は起動時マイグレーションのバージョン18で適用する。CLI用SQLと同一の定義を使用する。既存レイヤは未設定、既存対象は個別管理のまま導入し、既存URL・回答・パスワードに変更を加えない。

- SQLiteのID・JSONはTEXTで保存しAPIでは適切なJSON・真偽値を返す。数値検索はREALに変換せず独自の十進数比較、日時比較はUTC正規化を使用する。共通UIとテンプレートはバージョン情報以外をPostgreSQL版と同一にする。

## レイヤ単位の自由記述制限

- レイヤ設定に「内容やメモの自由記述を制限する」を配置。初期値はOFF。切り替えは `PUT /layer/{layer_id}/input-policy` に `restrict_free_text` の真偽値だけを送信し、他の未保存設定とは独立して即時保存する。
- 成功時はON「マーカー内容・図形メモ作成の自由記述を制限しました。」、OFF「マーカー内容・図形メモの自由記述を許可しました。」を表示する。保存中は重複操作を防ぎ、失敗時はチェックを元へ戻す。
- 制限中は名前・所属レイヤの変更と図形の頂点編集が可能。本文・図形メモは読み取り専用で、空欄のプレースホルダーを「入力が制限されています。」とする。既存内容がある場合も制限の説明を常設する。Markdown・ファイル挿入、マーカー位置・円の中心や半径・スタイル変更を制限する。
- 地図上の編集とAPIにも同じ検証を適用。移動元・移動先のいずれかが制限中なら保護対象の同時変更を拒否する。マーカーは名前があれば本文が空でも更新可能。
- 本文・メモが空の新規作成、内部・外部フォームからの回答、削除は従来どおり。既存本文・回答履歴を保持し、masterの制限を他の所属レイヤに波及させない。
- version 3の `layers[].restrict_free_text` で設定を移行する。項目のない旧データはfalse。JSONの復元では既存本文・メモも取り込む。

## フォーム回答編集・ポップアップ表示切替・頂点編集（PostgreSQL版と共通）

- 回答一覧・詳細から既存回答を編集する。投稿時のフォーム定義を使用し、回答ID・投稿日時・並び順を維持する。保存時はrevisionを照合し、競合は409として再読み込みを案内する。
- 自由入力と各フォーム回答の本文参照を管理し、分析用データとマーカー本文・図形メモを同一トランザクションで更新する。通常のオブジェクト編集は自由入力だけを変更し、フォーム由来の内容は回答一覧から編集する。安全に区別できない旧データは明示的な対応確認を経て編集する。投稿時の定義がない回答は表示を維持し、編集を許可しない。
- 画像は維持・差し替え・解除を選択できる。既存の画像容量・図形メモ長上限を維持し、保存失敗時は回答・本文・画像登録をロールバックする。数値の桁落ちを防ぐ。
- ポップアップ上部の小さい選択欄で「通常表示」（初期値）・「自由入力の内容」・「フォームからの回答」を切り替える。対象はmap.html、map-mobile.html、map-anather.html、form-answer-map.html、form-answer-map-print.htmlのみ。マーカー・図形、PC・モバイルで共通とし、共有・ライブ・一時公開マップは変更しない。表示切替ではDBに書き込まない。
- 回答地図は同じ読み取りスナップショットから表示用の本文区分も取得する。印刷には確定済みの本文区分を複製し、対象の追加取得を行わない。モバイル回答地図のポップアップ幅は通常のモバイル地図と揃える。
- 自由記述制限ONでも、線・多角形・長方形の頂点追加・削除・移動を許可する。PUT /shape/{id}/geometryは元の形状を照合し、座標だけを更新する。本文・メモ・フォーム回答・スタイル・名前・所属レイヤは最新の保存値を保持し、競合時は409。円の中心・半径変更とマーカーの位置変更の制限は従来どおり。
- SQLiteは読み取り後の書き込み昇格を避けるため、書き込みをBEGIN IMMEDIATEで直列化する。既存の認証更新・1回の再送信は共通UIの処理を維持する。
- 20261023000000_answer_editing.sql（ランタイム移行20）はrevision・edited_at・form_body_partsを追加する。既存本文・メモ・回答を変更せず、起動時の通常のマイグレーション対象とする。
- version 3は任意のbody_parts・edited_atを移行する。回答IDはファイル内参照へ変換し、取り込み時に新IDへ再対応付けする。旧version 3（追加項目なし）・version 2・旧形式の読み込み、version 3のみの出力、20MiB上限、画像参照のみの方針を維持する。

## JSON取り込み要求の再試行と成功後の同期（PostgreSQL版と共通）

- `POST /file/import` は任意の `Idempotency-Key` UUIDヘッダを受け付ける。同一利用者・同一要求ID・同一JSONバイト列の再送は、初回が確定済みなら登録を繰り返さず200を返す。同一要求IDで異なる内容は409、不正・重複ヘッダは400。新しい要求IDなら同じJSONも独立したコピーとして取り込む。ヘッダなしの旧クライアントと、version 3・旧形式のJSON互換性を維持する。
- 任意の `X-Import-Account` UUIDヘッダに期待する利用者IDを指定できる。認証利用者と不一致なら登録前に409とし、別タブのログイン切り替えによる別アカウントへの誤登録を防ぐ。不正・重複ヘッダは400。CORS・成功応答・エラーはPostgreSQL版と同じにする。
- 完了記録 `json_import_receipt_model` は利用者IDと要求IDをTEXTのUUID、JSONファイルのSHA-256を32バイトのBLOB、完了日時をUTCのTEXTで保存する。主キーは `(user_id, request_id)`。JSON本体は保存せず、自動期限削除はしない。利用者の外部キーは `ON DELETE CASCADE` とする。対象データの編集・削除では完了記録を削除せず、確定済み要求の再送で対象を再作成しない。
- 既存の `BEGIN IMMEDIATE` の内側で完了記録を再確認し、新規データと完了記録を同一トランザクションで確定する。途中失敗は両方を取り消し、同じ要求IDで再試行できる。照合するSHA-256は元のファイルバイト列から作り、ファイル名・multipart境界・JSON再シリアライズを含めない。
- `migrations/20261023120000_json_import_receipts.sql` を `src/db/pool.rs` のランタイム移行21に登録する。起動時の通常の移行とCLI/CIで同じSQLを使い、既存のレイヤ・対象・フォーム・回答を保持して完了記録テーブルだけを追加する。SQLを先に適用済みの場合も、既存の完了記録を保持して起動時の移行21を記録できる。
- 共通PC画面は利用者IDとファイル内容に対応する未解決の要求IDをsessionStorageへ保持する。モーダル開閉・選択変更・同じタブの再読み込みでも再利用し、API成功後の意図的な再取り込みでは新しい要求IDを使う。フロントエンドとテンプレートはアプリのバージョン情報を除きPostgreSQL版と同一とし、DB表現の差はバックエンドで吸収する。
- 取り込み成功後は現在の選択レイヤを維持し、検索を解除してレイヤ一覧・マーカー・図形・地図iframeを更新する。同じ地図URLも強制再読み込みする。表示更新の失敗は取り込み失敗と分けて案内し、更新だけの再試行ではPOSTを送らない。送信・再取得・iframe読込の進捗を区別する。
- 検証は `SQLX_OFFLINE=true` と既存 `.sqlx/` を用い、メモリDBまたは `target/` 内の一時SQLiteファイルで行う。利用中のDB・`.env`・設定JSONは変更しない。ランタイム移行21とCLI用SQLの整合性、移行の再実行、既存データ保持、直列・並列再試行、応答消失、異内容・アカウント不一致、旧形式とヘッダなし互換を確認する。

## 回答地図の検索条件保存（PostgreSQL版と共通UI）

- 認証必須の GET/POST `/form-answers/map-presets` と DELETE `/form-answers/map-presets/{id}` を提供する。所有者は認証情報から決定し、入力の `user_id` は受け付けない。一覧と削除は所有者で絞り、他人のIDと存在しないIDの削除は同じ404。更新・共有は提供しない。応答形式・HTTPステータス・エラー時を含む `no-store` はPostgreSQL版とそろえる。
- 名前はtrim後1〜100 Unicode文字。同名は新しいIDで登録する。保存・一覧・適用・削除はversion 2を対象とする。条件の型・演算子・日付・真偽値・選択肢・数値境界を検証する。画像は入力済み・未入力・項目なしのみ許可する。
- 絞り込みの検索式や分類名・色・順序を、サーバーで取得した表示用フォーム名・項目名とともに保存する。基準日時・一覧条件・対象ID・結果・地図位置・印刷設定は保存しない。数値JSONは `arbitrary_precision` を保って文字列化し、検索語中の空白は保持する。
- `POST /form-answers/map-presets/data` は指定した所有地物の登録について、参照項目・基準日時・次ページのカーソルを返す。画像は入力状態のみ返し、数値は元の精度を保つ。`POST /form-answers/map-presets/text-fold` はSQLiteのLIKEと同じASCIIの大小文字規則で照合用断片を小文字化する。`POST /form-answers/map-presets/evaluate` は認証と所有権を確認してサーバー側で条件を評価する。3つのAPIはAIの有効化やLLM通信を必要としない。
- SQLiteのIDはUUID文字列のTEXT、JSONはobject型CHECK付きTEXT、日時はUTCのTEXTで保存する。作成は既存の `BEGIN IMMEDIATE` で定義確認とINSERTを一括確定し、一覧の件数とページは同じ読み取りスナップショットから取得する。数値比較は既存の十進数比較を共用する。
- フォームの所有者を確認し、現行定義・改訂履歴・所有回答のスナップショットから項目と選択肢を検証する。論理削除済みフォームと、物理削除後も所有回答に残る過去定義を扱う。表示用情報は保存時点で固定する。
- `migrations/20261025120000_answer_map_saved_conditions.sql` を起動時マイグレーション22へ登録する。既存テーブルを書き換えず保存テーブルと所有者索引を追加し、アカウント削除時はCASCADEする。CLI先行適用、既存DBからの更新、再適用と再起動でも保存データを保持する。
- 呼び出し時の入力だけの復元、失敗時の入力保持、キャンセル、既存地図の非再読み込みを共通UIとSQLite APIで確認する。Rust検証は独立したメモリDB・一時ファイルDBを使い、認証・所有者隔離・精度・履歴・ページング・永続化と既存回答検索・地図・CSVの回帰を確認する。
- 任意の実画面検証は `cargo test --test map_presets_browser -- --ignored --nocapture` で独立SQLite APIを起動し、`node scripts/check-map-presets-sqlite.mjs --playwright-path=...` でPC・モバイルを操作する。ブラウザ用サーバーはテスト内のみで起動し、検証完了または5分の上限で停止する。通常のテスト実行では起動しない。


## フォーム登録機能の更新（SQLite版・2026-11-08）

PostgreSQL版の `6d8123a..abd2578`（フォーム改善からセキュリティ・Dockerビルド修正まで）を、SQLite版の `361be1a` へ移植する。移植元・移植先とも開始時点の未コミット変更はない。フロントエンドは既存同期スクリプトを使用し、SQLite版の1.13.0とTauri・ビルド構成を維持する。同期した共通仕様の「PostgreSQL版」向けの新しいフォームUI・Markdown・安全性の節は、本移植でSQLite版にも適用する。

- 画面・通知・CSV見出しの「回答」を「登録」に統一する。APIパス、JSONキー、DB識別子は維持する。個別・共通フォームは最大30項目、31項目は拒否する。画像項目などの別の上限は変えない。
- `text` / `textarea` はMarkdown構文、字下げ・改行を保持する。フォーム名・項目名・選択肢は文字として扱う。検索・CSVは保存済みの登録値を使い、一覧は文字プレビュー、詳細・本文・メモは安全化したMarkdownで表示する。既存本文の一括再生成は行わない。
- 公開APIはログインCookieや要求内のフラグにかかわらず、テキスト項目の危険なURL・HTMLをサーバで除去する。型・長さを処理前に、必須・長さを処理後にも検証し、登録値と生成Markdownに同じ値を使う。認証・所有権を確認する内部の新規登録・編集は保存前の安全化を行わず、既存の入力・画像・競合検証を維持する。
- JSONインポートと既存データは原文を維持する。PC・モバイルの登録詳細、編集地図、閲覧・共有・登録地図・印刷、ライブ地図は入力経路を問わず表示時のXSSフィルターを通す。リンクの`opener`を除去し、別ウィンドウ・名前付きウィンドウに`noopener noreferrer`を設定する。表の断片や安全なメディア属性を保持する。
- 認証必須の `DELETE /form-answers/{kind}/{answer_id}` は `revision` と任意の `reconcile: {free_text, token}` を受け取る。現在の対象所有者だけに許可し、他所有者・存在しない登録は404、古い版・確認トークンは409とする。`BEGIN IMMEDIATE` 内で版・本文の対応を検証し、対象登録と対応本文だけを同一トランザクションで削除する。自由記述・他登録・地図オブジェクト・設定・画像ファイルを保持する。曖昧な旧本文は自由記述の確認を必要とし、投稿時定義がない旧登録も対応確認後に削除できる。
- 登録一覧APIは `deletion_supported: true` を返す。削除の確認画面で「閉じる」は取消、「削除」は実行する。成功時は「削除しました。」を表示し、一覧・件数・地図を更新する。削除ボタンは赤背景・白文字、登録一覧の行ホバーは専用の淡色とする。
- PC・モバイルのマーカー・図形編集と登録入力のレイアウトを整理する。フッターとヘッダーを保ち、中央を縦スクロールさせ、長いURL・選択肢・日付入力などの横方向のはみ出しを防ぐ。項目追加ボタンは上下に配置し、共通フォームの作成成功・失敗はメッセージモーダルで通知する。
- SQLiteのTEXT ID、JSON・日時・厳密数値比較、既存の書き込みトランザクションを維持する。DB・JSON形式を変更せず、新しいマイグレーションとSQLxメタデータの追加は不要。

## ローカルOSMタイルの取り込みと生成

OSM-Tile-Generatorの生成核を`src/tilegen/`へ移植し、本体の`src/local_tiles/`が保存・実行管理を担当する。独立SDKへのpath依存や外部生成CLIは使用しない。PBF取り込み、完成DB登録、事前生成、取消・状態照会は同じ本体exeの`local-tiles` CLIまたは`local-tiles gui`の専用Tauri管理画面から行う。管理画面では通常アプリ・HTTPサーバー・タイル配信を起動せず、生成処理は同じexeの独立した非表示ワーカーで実行する。配信は通常アプリまたはサーバー単体モードのXYZエンドポイントで扱う。共通WebフロントとテンプレートはPostgreSQL版と共通にし、生成管理画面・管理HTTP APIを追加しない。詳細な操作・設定は[ローカル地図](docs/LOCAL_TILES.md)を参照する。

- XYZ、Web Mercator、256px不透明PNG、z0〜22。旧schema/geometry=1/1の`roads-v1`と道路取り込みの既定動作・画素・IDを維持する。旧道路のz0〜5は背景のみ。
- `import --features standard-v1`はschema/geometry=2/2の別完成DBを作り、建物・中庭・土地被覆・水域・島・水路・鉄道を格納する。PBFはRelation→Way→Nodeの3走査とディスクstagingで処理し、欠損面を直線で補完しない。標準地図の描画契約v3は道路のv2から分離する。
- 面Relationは、内部が交差せず面の内部を分断しない輪郭同士の点接触を許容する。同じ外周に属する穴同士の共有辺は既存頂点で分割して相殺し、単純な輪郭へ統合する。外周を含む共有辺、自己交差、roleの矛盾、欠損memberは補修しない。接点はLODでも保持し、縮約が接触関係・穴の所属を変えた場合は元の形状を使う。点数・検査量の上限と取消検査を維持する。
- 接触対応後の取り込み契約は`standard-areas-dem-contours-v4-valid-ring-contacts`とし、再取り込みで別dataset IDを作る。既存完成DB・PNGを変更せず、描画契約は固定画像の回帰確認を条件に維持する。
- 新完成DBは国土地理院FGD-GMLの標高チャンク・必要階層・20m等高線と、処理済みWGS84陸域面を内包できる。Horn方式の陰影とズーム別の等高線を本体内で合成する。DEMの欠損・水底を0mの陸地とせず、海陸処理範囲外を海と断定しない。地名・標高数値ラベル、3D建物、一般GeoTIFFは対象外。
- 元PBF・DEM・陸域データは取り込み時だけ使用する。標高だけの更新も別完成DBへの再取り込みとし、既存完成DB・PNG・履歴へ追記・変換しない。管理DBのschema1・本体マイグレーション・共通フロントは変更しない。
- `geocode-web-single.env.json`の`tile_catalog_database_path`・`tile_dataset_path`・`tile_cache_path`・`tile_work_path`で、管理DBファイル・完成DB・PNG・作業領域を独立して絶対パス指定する。既定は`~/.geocode-web-single/tiles/catalog.sqlite`と`tiles/{datasets,png,work}`。旧JSONは既定補完し、変更は全起動経路で再起動時に反映する。自動移動・既存画像保存先の変更は行わない。SQLite内部一時ファイルはOS標準tempを使用する。
- 完成DBは不変・読み取り専用として使い、更新は別ファイルで完成させる。外部参照DBの登録は複製しない。PNGの公開直前ファイルはPNG側、完成直前DBはDB側と同じファイルシステムに置いて公開する。
- 専用catalogの`local_tile_datasets`・`local_tile_render_profiles`・`local_tile_jobs`に、DB登録・描画世代・ジョブ状態を保持する。取り込みは途中再開せず、事前生成は世代・範囲・ズームが一致するmanifestと完成PNGを検査して再開する。取り込み受付はUUIDの`request_id`により、同じ要求の再送で同じジョブを返す。
- 専用Tauri管理画面のPBF取り込みでは、面地物の構築失敗時は既定で`skip-feature`を送り、該当する面全体を除外して残りを続行する。「詳細設定」で`error`（処理を停止する）も明示選択できる。全国用PowerShellスクリプトと除外方針を揃える。PBF破損・保存失敗・取消等の全体停止条件と、引数省略時のCLI既定`error`は維持する。
- ビルド来歴、取り込み互換性、描画互換性を分離する。新規dataset IDはPBF内容・取り込み契約・条件、render IDは保存済みdataset ID・描画契約から算出し、コメント・CLI・認証・製品版・非描画依存の更新では変えない。実スタイル値と明示的な互換性版、実形式・寸法・色解釈を固定形式でhash化する。全ソースhashは診断専用で、生成可否は共通のprofile互換性判定を使う。
- catalog schema v1と旧完成DBのmetadataは変更しない。profileの`info_json`へ道路の契約v2または標準地図の契約v3を保存し、既存`build_id`は初回登録時の来歴として保持する。旧方式の初回切替だけ明示的に新世代を準備し、旧ID・PNG・manifest・背景・共有・履歴は保持する。同じ描画契約なら、異なるビルド来歴でもPNG・URL・事前生成再開を継続できる。
- 実行構成は`res/tile-render-execution.json`で認定する。未認定のcompiler・CPU機能・flags・関連依存構成では新規生成等を503で停止し、照会と保存PNGは維持する。描画ソースのトークン指紋・関連推移依存・固定RGBA/PNGをCIで検査し、ソース指紋は描画世代へ混ぜない。
- `GET /local-tiles/{dataset_id}/{render_id}/{z}/{x}/{y}.png`は匿名配信経路。キャッシュhitでは生成せず、missは同一keyのjobを共有する。成功は`image/png`・`X-Tile-Cache`と版付き長期cacheを返す。失敗は`no-store`とし、正常背景画像で代替保存しない。
- 専用workerと有限queueを使い、sessionはworker専用で再利用し、contextはjobごとに作る。オンデマンドと事前生成で描画枠を共有し、個々のHTTP待機期限と共有生成job期限を分ける。実処理終了まで枠を保持し、全起動経路の終了時に取消とworker回収を行う。
- 事前生成は`local_tile_workers`・タイルqueue容量・購読上限の最小値を投入窓とする有界並列処理とし、完了順で件数を集計する。`local_tile_workers`の既定値は4とし、新規設定・未指定時の補完・環境変数の未指定時で共通の値を使う。既存JSONの明示値は維持する。取消・失敗時は投入を止め、非共有の未開始タイルをキューから除去し、稼働中の実描画を回収してから事前生成枠を解放する。共有HTTPの生成は継続し、最初の失敗原因と回収後の最終件数を保持する。並列数によるDB・描画世代・PNGの変更は行わない。
- 同じ保存先へのwriterはプロセス間lockにより単一ownerとする。取り込みと事前生成は各1実行、待機枠は共通。実行元不在を確認できたジョブだけを起動時に中断として復旧する。
- 管理GUIの「データの保存先」で、本体DBとタイル一式を独立して切り替えられる。内容の異なる対応DB、別ドライブへコピーしたカタログも選択できる。通常の起動・切り替えでは、旧DBとの内容照合、永続的なファイルID、移設記録を要求しない。
- 標準のタイル構成はフォルダー単位で選択できる。個別に移動した完成DBはデータセットIDに基づいて参照先を更新する。保存先が未接続のときは設定を保持して再選択を案内し、新しいDBは初期設定または明示した作成操作でのみ用意する。
- CLIの `local-tiles catalog rebind inspect/prepare/plan/apply` は設定JSONを手動更新する場合に利用できる。カタログの対応先2項目をトランザクションで更新し、catalog schema v1・登録・履歴を保持する。
- CLIは既存JSONと本体DBだけを使用し、共通migration・初期ユーザー作成を実行しない。照会はowner・profile・job状態を変えず、writerは既存ownerと競合したら停止する。別CLIの取消だけは条件付き制御更新とし、実行元がtokenへ反映する。PNG容量は`cache scan`で明示集計する。
- 背景は通常の同一オリジンラスタ定義として明示追加し、既存背景を自動置換しない。出典を共通地図・共有・印刷へ引き継ぐ。既存外部`/tile/`プロキシ、Redis、revision、z0〜19の契約を維持する。
- 描画互換性を確認できない旧世代は保存済みPNGだけを配信し、missは410とする。利用停止済みも410。ビルド来歴だけが違う互換世代は同じURLへ生成できる。背景・保存済み共有が参照するデータセットの停止・清掃は拒否し、完成DBと元PBFをキャッシュ清掃で削除しない。
- 完成DBと本体のローカル資材があれば、元PBFや外部タイルサーバーなしで表示・生成できる。外部背景・住所検索・気象タイル等は別の通信機能。ローカル生成から外部fallbackや自動取得を行わない。正式サポートはWindows 64bitを維持する。

共通HTMLのmanifest参照はSQLiteバックエンドで同梱/assets/manifest*.jsonへ正規化する。フロント内へSQLite判定を加えず、リンク・画像・ユーザー内容は一括置換しない。
