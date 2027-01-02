# Ubuntu Desktop 実機検証手順・チェックリスト

対象は **Ubuntu Desktop 24.04 LTS、x86_64（amd64）**。検証用の `.deb` を一般ユーザーで使い、小地域の地図を取り込んで **58枚を事前生成**する。続いて、元の PBF と外部ネットワークがない状態で新しいタイルを生成し、再起動後も表示できることを確認する。

[実装計画](UBUNTU_DESKTOP_SUPPORT_PLAN.md)の U5 のうち、インストールからローカル地図までを対象とする。[実装・検証記録](UBUNTU_DESKTOP_SUPPORT_PROGRESS.md)の自動試験と区別し、実機で確認した項目だけにチェックを入れる。正式サポートは現在 Windows のみ。

| 段階 | 完了の目安 |
| --- | --- |
| A・B　環境と導入 | アプリ一覧から起動し、再ログインできる。3系列の生成が認定済み |
| C・D　取り込みと事前生成 | 管理画面で背景を登録し、58枚の PNG を生成できる |
| E・F　オフライン確認 | 未生成タイルが `MISS → HIT` となり、再起動した本体で地図が見える |
| 追加試験 | 取消・再開、別地図形式、地形、経路、更新を必要に応じて確認 |

## A　実機と試験資料を準備する

### A1　試験環境を分ける

**既存の試験機でログイン修正だけを再検証する場合**は、本体・地図管理・サーバーを終了して検証用の設定・DB・地図を一式退避する。A2・B1 で更新し、B2 を既存アカウントで行う。初回設定をやり直す必要はない。初回起動やモナコの枚数を検証するときは、以下の新規ユーザーで行う。

- [ ] 検証専用の一般ユーザーで、通常のデスクトップセッションにログインした。最初は Wayland / X11 や GPU の設定を変更しない。
- [ ] `~/.geocode-web-single` が未作成で、TCP 3000 が空いている。既存データがあれば削除・上書きせず、別の試験ユーザーを使う。パッケージの導入は端末全体に影響するため、既存版の有無も確認する。
- [ ] 以下を端末の Bash で実行し、結果を末尾に記録した。以降、`sudo` はパッケージ操作だけに使う。

```bash
. /etc/os-release
printf '%s / %s / %s / %s\n' "$PRETTY_NAME" "$(uname -m)" "$(dpkg --print-architecture)" "$XDG_SESSION_TYPE"
uname -r
lspci | grep -Ei 'VGA|3D|Display'
df -h "$HOME" /tmp
ss -ltn 'sport = :3000'
test ! -e "$HOME/.geocode-web-single" && echo "初回設定用の空の環境"
dpkg-query -W geo-code-web-single-bin
```

初回は `dpkg-query` で該当パッケージなしと表示されてよい。既に導入済みなら後述の更新試験として扱う。GPU は「設定」のシステム情報からも記録できる。

### A2　検証用パッケージの照合

1. ビルドした PC の `target/ubuntu-verification/v1.21.0-rust/` にある検証用 ZIP を Ubuntu のホームフォルダーへ展開する。旧試験フォルダーは上書きせず別の場所に保管する。ZIP と同名のフォルダーができた場合は、中の `geocode-u5` をホーム直下に置く。
2. `~/geocode-u5/` に手順書、`GeoCode-Web-SingleBin_1.21.0_amd64.deb`、`checksums.txt`、`検証 地図/monaco-latest.osm.pbf` の4ファイルがあることを確認する。手順書に記入する前に次を実行する。実機にソースや開発環境を用意する必要はない。

```bash
cd "$HOME/geocode-u5"
deb=GeoCode-Web-SingleBin_1.21.0_amd64.deb
sha256sum -c checksums.txt
sha256sum "./$deb"
dpkg-deb -f "./$deb" Package Version Architecture
```

- [ ] 手順書・パッケージ・PBF の3点がすべて `OK`。パッケージ名は `geo-code-web-single-bin`、版は `1.21.0`、アーキテクチャは `amd64`。この Rust 版固定・警告改善候補の SHA-256 は `d3533e9b96b49d597b8438e4c25817d8b5cb2d6f0af89ea5785afadb1b4398ce`。**不一致ならインストールを中止する。**

### A3　自前ビルドで Rust の自動選択を確認する場合のみ

ZIP の導入試験だけなら B1 に進む。開発環境と通常の `dist` を準備した検証用チェックアウトでは、リポジトリのルートで以下を実行する。初回は Rust 1.99.1 の取得に接続が必要な場合がある。`rustup default` は変更しない。

```bash
rustup show active-toolchain
rustc --version
cargo tauri build --bundles deb -- --locked
./target/release/geocode_web_single local-tiles build-info --json
```

- [ ] `rustup show active-toolchain` がルートの `rust-toolchain.toml` を示し、`rustc 1.99.1 (58cf8f9c3 2026-10-13)` が選ばれた。道路・標準・名称付き地図の未認定警告がなく、B1 のターゲット、コンパイラ、理由、認定5項目が一致した。
- [ ] 版が違う場合は `RUSTUP_TOOLCHAIN`、`rustup override list`、`type -a cargo rustc`、Cargo の `RUSTC` と `build.rustc` を確認し、警告の認定値・使用値を記録した。

この確認では自前ビルドをインストールしない。A2・B1 のハッシュと `app_build_id` は ZIP 同梱版専用で、自前ビルドでは変わり得る。B1 は A2 の端末で続ける。

## B　インストールと初回起動

### B1　導入と認定の確認

A2 と同じ端末で実行する。依存パッケージの取得にはインターネット接続を用意する。`curl` と `file` は検証用。検証用 PBF は [Geofabrik のモナコ地域](https://download.geofabrik.de/europe/monaco/)から取得済み（[© OpenStreetMap contributors、ODbL](https://www.openstreetmap.org/copyright)）。再取得は不要。

```bash
sudo apt update
sudo apt install curl file
if [ "$(dpkg-query -W -f='${Version}' geo-code-web-single-bin 2>/dev/null)" = 1.21.0 ]; then
  # 同じ版番号の旧候補も、照合したローカルファイルで更新する。
  sudo dpkg -i "./$deb"
else
  sudo apt install "./$deb"
fi
dpkg-query -W geo-code-web-single-bin libgtk-3-0t64 libwebkit2gtk-4.1-0 libsoup-3.0-0
sha256sum /usr/bin/geocode_web_single
LC_ALL=C ldd /usr/bin/geocode_web_single | grep 'not found'
/usr/bin/geocode_web_single local-tiles build-info --json | tee build-info.json
sha256sum "検証 地図/monaco-latest.osm.pbf"
```

- [ ] `ldd` の `not found` は0行。導入後の実行ファイルの SHA-256 は `cd3ea55ada632ad3e116b32302a2ff4577127eef653e45949a6de77b82a7dffd`。
- [ ] `app_build_id` は `d5b06efa3a53cd12be6d4342906d8a8384ecc633f1ee384ebafd393233ae1954`。`execution.target` は `x86_64-unknown-linux-gnu`、`execution.compiler` は `rustc 1.99.1 (58cf8f9c3 2026-10-13)`。3系列の `reason` はすべて `null`。次の5項目がすべて `true`。違う場合は生成へ進まず、`build-info.json` とパッケージの照合結果を保存する。
  - `execution.verified`、`execution.standard.verified`、`execution.osm.verified`
  - `standard_generation_verified`、`osm_generation_verified`
- [ ] モナコ PBF の SHA-256 は `e43e2a4d0cddb9bf21794cb8f27e12bcc0941a3fa4d57d507b3dfd555cf10f80`。別の地域を使う場合は D・E・F の範囲、タイル座標、予定枚数、検索地点をその地域に合わせる。

### B2　デスクトップでログイン・更新・ログアウトを確認する

**旧検証版で暫定対処をした場合**は、本体と `-s` を終了した状態で、現行設定をバックアップし、`~/.geocode-web-single/geocode-web-single.env.json` の `secure_cookie` だけを元の文字列 `"true"` に戻す。`"false"` のままでは既定設定での修正を確認できない。サーバー用に意図して `"false"` に設定した運用環境は変更せず、別の試験ユーザーを使う。

1. アプリ一覧で「GeoCode-Web-SingleBin」を開く。新規ユーザーは「初回セットアップ」で試験用の管理者名・パスワードを設定する。更新試験を短くするには「アクセストークン（分）」を試験用に `1` にし、リフレッシュトークンは既定のまま「セットアップを完了する」を押す。
2. 本体のログインフォームで認証し、地図画面まで進む。右上の「ログアウト」でフォームに戻り、再ログインする。本体を終了する。
3. 端末で `geocode_web_single` を**引数なし**で起動する。初回設定が再表示されないことを確認する。ログイン済みならログアウトし、同じアカウントで再ログインする。
4. アクセストークンの有効期間を過ぎてから（1分設定なら約90秒後）、地図データの再読み込みなど認証を伴う操作をする。端末ログで `POST /account/refresh` が 200、その後の保護 API も 200 でログインが維持されることを確認する。更新が発生しなければ未確認と記録する。
5. 本体を一度終了し、外部ネットワークを切って起動する。ログインフォームが表示され、ログアウトと再ログインができることを確認する。外部背景の表示はこの時点の判定に含めない。本体を終了し、必要に応じて接続を元に戻す。

- [ ] 初回設定直後または旧版からの更新後、通常再起動後、オフライン時の各結果を記録した。
- [ ] `POST /account/token` 成功後、`GET /external-site-url` と `GET /account/auth` が 200。地図画面からログイン画面に戻されない。ログイン前の 401 とは区別した。
- [ ] 更新とログアウト（`POST /account/token/disable`）が成功し、再ログインできた。
- [ ] 次の確認で `secure_cookie = true` と表示された。設定全文やトークンは共有しない。

```bash
python3 -c 'import json,pathlib; print("secure_cookie =", json.loads((pathlib.Path.home()/".geocode-web-single/geocode-web-single.env.json").read_text())["secure_cookie"])'
```

```bash
ls -ld "$HOME/.geocode-web-single"
ls -l "$HOME/.geocode-web-single/"{geocode-web-single.env.json,geocode-web.sqlite}
geocode_web_single local-tiles config show --json
```

- [ ] アプリ一覧・端末の両方で起動できた。日本語の文字化け、白画面、操作不能がない。
- [ ] 設定 JSON と本体 DB が同じユーザーのホームにあり、設定 JSON は他ユーザーから読み取れない。設定 JSON の中身は報告に添付しない。
- [ ] `tile_catalog_database_path`、`tile_dataset_path`、`tile_cache_path`、`tile_work_path` を確認した。以下は既定の `~/.geocode-web-single/tiles/` 配下の `catalog.sqlite`、`datasets/`、`png/`、`work/` を使う。

## C　管理画面で地図を取り込む

**通常の本体と `-s` を終了してから**、同じユーザーで次を実行する。管理画面だけでは HTTP サーバーは起動しない。

```bash
geocode_web_single local-tiles gui
```

1. 「地図を取り込む」→「PBFファイル」→「ファイルを選択」で B1 の PBF を選ぶ。もう一度ダイアログを開いて取り消し、元のパスが残ることを確認する。
2. 下表の条件で「取り込みを開始」を押す。「処理状況」から「履歴」まで確認する。

| 項目 | 入力値 |
| --- | --- |
| 地図の名前 | `モナコ検証` |
| 地図の内容 | 地名・ランドマーク付きの標準地図（`standard-v2`） |
| 陸域ポリゴン・標高資料 | どちらも空欄。等高線は作成しない |
| 詳細設定 → 必要なノードが欠けている場合 | 処理を停止する |
| 詳細設定 → 面地物を構築できない場合 | 該当する面地物を除外する |

- [ ] 日本語・空白のあるファイルパスを選択でき、取消でも値が保たれた。手入力で回避した場合は選択機能を不合格として記録する。
- [ ] 取り込みが成功し、「データセット」に「モナコ検証」、0より大きい地物数、完成 DB のパスが表示された。履歴のジョブ ID、所要時間、除外件数・診断を記録した。
- [ ] 対象の「利用する描画条件」で通常の名称付き地図を選んだ。未準備なら「描画条件を準備する」で道路・建物・文字を有効、等高線・陰影を無効にし、「描画条件を準備」を押す。
- [ ] 「アプリの背景に登録」を押し、履歴で成功を確認した。「タイルURLをコピー」で表示される**相対 URL 全体**をテキストエディター等に控えた。背景の登録だけでは本体の選択中の地図は変わらない。

## D　範囲を限定して58枚を事前生成する

「データセット」で同じ描画条件を選んだまま「この地図を事前生成」を押す。「タイルを事前生成」の初期値は東京周辺なので、全項目を次のとおり入力し直す。

| 西端の経度 | 南端の緯度 | 東端の経度 | 北端の緯度 | 最小ズーム | 最大ズーム | 生成枚数の上限 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 7.410 | 43.725 | 7.435 | 43.748 | 14 | 16 | 100 |

- [ ] 「予定枚数を確認」で **58枚**（ズーム14が4枚、15が12枚、16が42枚）。違う場合は開始せず、座標の順序とズームを確認する。
- [ ] 「この内容で生成を開始」→「処理状況」→「履歴」で **58 / 58、成功**。新規と再利用の合計も58枚。初回の空の保存先では新規58枚。
- [ ] 同じ条件でもう一度実行し、新規0枚・再利用58枚。ジョブ ID と所要時間をそれぞれ記録した。

**まだ本体の地図を開かない。** 地図の閲覧だけでも未生成の PNG が作られる。処理の終了を確認し、管理画面を閉じる。

## E　元資料なしで新しいタイルを生成・再取得する

### E1　試験するタイルを決める

以下は **端末1** で実行する。C で控えた URL は `/local-tiles/<データセットID>/<描画世代ID>/{z}/{x}/{y}.png` の形式。次の2行を実行し、入力待ちになってから URL をそのまま貼り付けて Enter を押す。

```bash
cd "$HOME/geocode-u5"
read -r -p 'コピーした相対URLを入力 > ' template
```

```bash
IFS=/ read -r _ prefix D R xyz <<< "$template"
printf 'データセットID=%s\n描画世代ID=%s\n' "$D" "$R"
geocode_web_single local-tiles url --dataset "$D" --render "$R" --json
cache="$HOME/.geocode-web-single/tiles/png/$D/$R"
a=16/34119/23896.png
b=17/68238/47792.png
test -s "$cache/$a" && echo 'A 事前生成済み'
test ! -e "$cache/$b" && echo 'B 未生成'
```

- [ ] `relative_url` が控えた URL と一致し、`render_compatible` は `true`。出力に「A 事前生成済み」「B 未生成」の両方がある。この条件を満たしてから E2 へ進む。保存先を変更した場合は `cache` の `png` までを実際の `tile_cache_path` に置き換える。
B が既にある場合は削除せず、同じ地点のズーム18に相当する `b=18/136477/95584.png` 等で未生成を確認してから進む。代替座標を記録する。

### E2　入力資料を退避してサーバーを起動する

端末1で今回取得した **試験用 PBF だけ** を元の場所から移す。保存先に同名ファイルがないことを確認する。完成 DB、管理 DB、設定、PNG は移さない。

```bash
mv -n "検証 地図/monaco-latest.osm.pbf" ./monaco-held.osm.pbf
test ! -e "検証 地図/monaco-latest.osm.pbf" && test -s ./monaco-held.osm.pbf && echo '退避済み'
```

- [ ] 「退避済み」を確認し、実機で Wi-Fi と有線 LAN 等の外部接続を切った。リモート接続中は切断せず、オフライン試験を保留する。

**端末2** を開き、以下を実行して起動したままにする。待受はこの端末内に限定する。

```bash
geocode_web_single -s 127.0.0.1:3000
```

### E3　HTTP 応答と保存ファイルを突き合わせる

**端末1** に戻り、次を実行する。ブラウザーのキャッシュや外部プロキシを使わず、同じ URL を再取得する。

```bash
base="http://127.0.0.1:3000/local-tiles/$D/$R"
get_tile() {
  curl --noproxy '*' -fsS -D "$2.headers" -o "$2.png" "$base/$1" || return 1
  grep -Ei '^(HTTP/|Content-Type:|X-Tile-Cache:)' "$2.headers"
  file "$2.png"
  cmp "$2.png" "$cache/$1" && echo "$2 保存PNGと一致"
}
get_tile "$a" a-hit
get_tile "$b" b-first
get_tile "$b" b-again
cmp b-first.png b-again.png && echo 'B 再取得一致'
```

| チェック | リクエスト | 期待する `X-Tile-Cache` | 実測 |
| --- | --- | --- | --- |
| □ | A 事前生成済み | `HIT` | |
| □ | B 初回 | `MISS`、この時点で PNG が作成される | |
| □ | B 2回目 | `HIT`、初回と同じ内容 | |
| □ | B サーバー再起動後 | `HIT`、初回と同じ内容 | |

- [ ] 端末2で Ctrl+C を押し、終了を待って同じ `-s` コマンドを再実行した。端末1で以下を実行し、表の最終行を確認した。

```bash
get_tile "$b" b-restart
cmp b-first.png b-restart.png && echo 'B 再起動後も一致'
```

- [ ] 全4回が HTTP 200、`image/png`、256 × 256 ピクセルで、各回とも保存 PNG と一致した。端末2で Ctrl+C を押し、サーバーを終了した。

## F　本体でオフライン表示を確認する

1. 元資料を退避し、外部接続を切ったままアプリ一覧から本体を起動する。`-s` は起動しない。
2. 本体を起動したまま、同じ PC のブラウザーで `http://localhost:3000/admin` を開き、試験用の管理者でログインする。「背景地図設定」→「登録済み背景地図」から**「モナコ検証」だけ**を「編集」し、**「海外の地図も表示する」** にチェックを入れて「保存」する。既定では地図の移動範囲が日本周辺に制限される。ブラウザーはログアウトして閉じる。
3. 本体に戻り、ログインして通常の地図を開く。すでに開いている場合は、設定を反映するため本体を再起動する。
4. 地図右上の背景一覧から **「モナコ検証」** を選ぶ。「住所・緯度経度」に **`43.739,7.423`** を入力して「検索」を押す。ここは **緯度、経度** の順。ズーム14を起点に16〜17まで拡大し、周辺へ移動する。
5. 本体を正常終了し、もう一度起動して同じ背景・場所を表示する。試験後は外部接続を元の状態に戻す。

- [ ] ローカル背景名が選択でき、道路・建物・地名等が対象地域で確認できた。未収録の地域や文字の出ない個々のタイルだけで判定しない。
- [ ] 拡大・縮小・移動で描画が続き、白画面や操作不能がない。初期の外部背景がオフラインで読み込めない場合は、ローカル背景の結果と区別した。
- [ ] 再起動後にも登録した背景を選べ、再取り込みなしで同じ地図を表示できた。

## 試験後の片付けと追加試験

- [ ] 本体と `-s` を終了し、外部接続を元に戻した。以下で試験用 PBF を元のフォルダーに戻す。設定、DB、生成済みの PNG は再検証用に保持する。

```bash
cd "$HOME/geocode-u5"
mv -n ./monaco-held.osm.pbf "検証 地図/monaco-latest.osm.pbf"
```

以下は A〜F の合否とは分けて記録する。

- [ ] **ワーカーの継続と再開**　同じ範囲でズーム17だけにし、上限200枚で予定143枚を確認する。開始後に管理画面を閉じて開き直し、「処理状況」または「履歴」で同じジョブを確認する。処理中に「取消」を押し、終了を待って履歴の「再開」で完了させる。先に完了した場合は取消を未確認とする。PBF の取り込みは途中再開できない。
- [ ] **地図形式の比較**　同じ PBF を「道路のみ」「標準地形図（名称なし）」でも別名で取り込む。各データセットで D の条件を使い、同じ場所で道路・建物・文字の違いと、元の背景が残ることを確認する。
- [ ] **日本の地形**　[資料の準備と DEM 検査](../LOCAL_TILES.md)を参照し、同一地域の PBF・分割 WGS84 陸域・対応 DEM を使う。陸域の `.shp` と同じ綴りの小文字 `.prj` 等を揃える。標高フォルダーの選択と取消、取り込み時の「等高線データも作成する」、描画条件の「等高線」「陰影」を確認する。対象地域に合わせて範囲を変更する。
- [ ] **経路**　「経路」から同じ PBF で道路網を別途作る。道路上の接続した2地点を指定し、自動車・徒歩それぞれの経路を確認する。本体への配信を試す場合は [OSRM の接続設定](../OSRM.md)も参照する。
- [ ] **更新**　別の候補がある場合だけ実施する。全プロセス終了後に[設定・本体 DB・管理 DB・完成 DB 等を一式でバックアップ](../LOCAL_TILES.md)し、更新前の背景 URL と保存 PNG のハッシュを記録する。別バージョンは B1 の手順、依存関係が揃った同一バージョンの別ビルドは照合済みのファイルを `sudo dpkg -i "./$deb"` で上書きする。導入後の実行ファイルを再照合し、同じアカウント・背景・URL・保存 PNG と履歴が残ることを確認する。

## 不具合の切り分け

| 症状 | 最初に確認すること |
| --- | --- |
| アプリ一覧にない・起動しない | 端末で `geocode_web_single` を実行し、標準エラー、3000番ポート、未解決ライブラリ、表示方式と GPU を記録する。既定セッションでの結果を残してから、利用できれば別セッションでも比較する |
| ログインできない・フォームが表示されない | B1 の版・実行ファイルのハッシュ、WebKitGTK の版、引数なしの起動か、オンライン・オフラインの差を確認する。端末にはログイン操作直後の API 名と HTTP ステータスだけを記録する。`-s` は同じ待受でも従来の Cookie 設定に従う |
| 取り込み・背景登録を開始できない | 本体、`-s`、別の生成ジョブの終了を確認する。ロックファイルを手で削除しない |
| 地物の取り込みが失敗する | 「履歴」の診断、入力の形式・版、空き容量、書き込み権限を確認する。CLI で同じ面地物の扱いにするには下の指定が必要 |
| 予定枚数が違う・白い地図 | D の経度・緯度の順、F の「海外の地図も表示する」と緯度・経度の順、PBF の範囲、選択した背景名と描画世代を確認する。E の保存 PNG を直接開き、描画と画面表示を切り分ける |
| B 初回も `HIT`、または 200 以外 | 既存 PNG の有無と URL を再確認する。`410` なら旧世代、`503` なら認定状態・生成待ち・上限を確認する。HTTP ステータスと起動端末のログを記録する |

GUI で取り込みができなかった場合は、処理の終了を待ち、同じ条件を端末で試せる。成功済みの地図を再度取り込む必要はない。CLI の既定は不正な面で停止する。下の `--invalid-areas skip-feature` は管理画面の既定に合わせる指定で、除外された面は描画されない。CLI の成功は GUI 試験の結果と分ける。

```bash
cd "$HOME/geocode-u5"
geocode_web_single local-tiles import --input "$PWD/検証 地図/monaco-latest.osm.pbf" \
  --name "モナコ検証" --features standard-v2 --invalid-areas skip-feature --contour-data off --json
geocode_web_single local-tiles datasets list --json
geocode_web_single local-tiles jobs list --json
```

## 実機結果の記入欄

A〜F で該当する確認項目をすべて満たせば、この範囲を合格とする。実施できなかった項目は保留にし、理由を残す。これだけでは Ubuntu の正式サポートや全国規模の性能は判定しない。

| 記録項目 | 実測・結果 |
| --- | --- |
| 日時・担当・新規導入 / 更新 | |
| OS、カーネル、CPU、メモリ、GPU、Wayland / X11、GTK、WebKitGTK | |
| パッケージ版、.deb と実行ファイルの SHA-256、3系列の認定 | |
| B2　初回 / 更新後・再起動・オフライン、認証更新・ログアウト・再ログイン、設定値と HTTP ステータス | |
| PBF の取得日と SHA-256、対象地域、入力資料の種類 | |
| 取り込みジョブ ID、地物数・除外数、所要時間、完成 DB の容量 | |
| データセット ID、描画世代 ID、背景名・相対 URL | |
| 事前生成ジョブ ID、予定・新規・再利用枚数、所要時間、PNG 容量 | |
| A・B・C・D・E・F 各項目の合否、追加試験、総合判定 | |
| 発生手順、期待結果、実際の結果、再現回数、未確認の理由 | |

容量は `du -sh ~/.geocode-web-single/tiles/{datasets,png,work}` で確認できる。既存地図がある場合は試験前後の差も記録する。報告には必要な画面、エラー前後のログ、E のヘッダーと確認用 PNG を添える。パスワード・鍵・Cookie・個人情報・設定 JSON 全体は共有しない。
