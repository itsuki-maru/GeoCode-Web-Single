# P1　Macでビルドし、iPad単体で保存と再起動を確かめる

**合格の目安は、Macから外したiPadで、通信を切ったまま初回設定から1件の保存まで進み、アプリを完全終了した後も同じ記録を開けることです。** 検証対象はGeoCode-Web-Single 1.20.0の移植作業版です。Windowsでの模擬試験は完了していますが、この手順によるmacOSビルド・署名・実機動作は未確認です。

P1では座標グリッドを使います。地域地図、道路網、実際の調査データ、GPS許可、外部共有、ライブマップは不要です。開発ツールの取得、署名、端末準備にはインターネットを使います。

## 1. MacとiPadを準備する

- Mac、データ通信対応USBケーブル、パスコードを解除できる試験用iPad、Apple Accountを用意します。MacのmacOSとiPadOSが両方とも対応範囲にあるXcodeを[Appleの対応表](https://developer.apple.com/xcode/system-requirements)で選びます。以下はApple Silicon Macと標準のターミナルを想定します。
- App Store等から**フル版のXcode**をインストールし、一度起動します。使用許諾と追加コンポーネントの導入を済ませ、Xcodeの設定でiOSプラットフォームを利用可能にします。シミュレータのランタイムは必要に応じて追加します。[TauriのiOS前提条件](https://v2.tauri.app/start/prerequisites/#ios)
- Xcode → Settings → Apple Accounts（版によりAccounts）でサインインします。自分の端末での短期試験には無料のPersonal Teamも使えます。無料枠のプロファイルは発行から7日で失効するため、期限後は再ビルド・再インストールが必要です。[Appleの開発者アカウント](https://developer.apple.com/help/account/basics/about-your-developer-account/)
- iPadをUSBで接続してロックを解除し、自分のMacを「信頼」します。Xcode → Window → Devices and Simulators → DevicesでiPadを選び、ペアリングと準備完了を待ちます。
- iPadで「設定」→「プライバシーとセキュリティ」→「デベロッパモード」をオンにし、再起動後も有効化を承認します。項目が出ないときはXcodeでペアリングを開始してから確認します。[Appleのデベロッパモード手順](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)

ターミナルでSDKの選択を確認します。

```bash
sw_vers
uname -m
xcode-select -p
xcodebuild -version
xcrun --sdk iphoneos --show-sdk-path
xcrun devicectl list devices
```

`xcode-select -p` が `/Library/Developer/CommandLineTools` を指す場合は、Xcode → Settings → Locations → Command Line Toolsで使うXcodeを選び直します。実機の名前と `Identifier` を手元に控えます。端末識別子は共有用の記録には載せません。

## 2. Windowsの移植作業版をMacに置く

**今回のソースZIPを使う場合**は `GeoCode-iPad-P1-source.zip` をMacの「ダウンロード」にコピーします。検証ごとに新しいフォルダーへ展開します。以降は同じターミナルで1ブロックずつ実行し、エラーがあればその段階で止めます。

```bash
shasum -a 256 "$HOME/Downloads/GeoCode-iPad-P1-source.zip"
mkdir -p "$HOME/Developer"
P1_PARENT="$(mktemp -d "$HOME/Developer/geocode-p1.XXXXXXXX")"
ditto -x -k "$HOME/Downloads/GeoCode-iPad-P1-source.zip" "$P1_PARENT"
cd "$P1_PARENT/GeoCode-Web-Single"
pwd
ls Cargo.toml Cargo.lock tauri.conf.json tauri.ios.conf.json Info.ios.plist \
   src/app/shell.rs setup/ipad.html scripts/ipad-p1-mac.sh
```

- 先頭の `shasum` の結果を記録し、転送元の `.sha256` と一致することを確認します。自動展開された場合は、展開先の `GeoCode-Web-Single` を開いてください。
- `pwd` の出力を保存しておきます。ターミナルを開き直した場合は同じフォルダーに戻ります。全コマンドの作業場所は `Cargo.toml` のあるルートです。ここには `src-tauri` ディレクトリはありません。
- Gitを使う場合は、未追跡ファイルを含む移植変更が反映されたコミットを取得して、同じ `ls` を確認してください。作業開始時の `31fca72` だけでは不足します。Windowsの `.env`、利用者DB、画像、`node_modules`、`target`、`dist` を移す必要はありません。
- `GeoCode-iPad-sample.zip` は後続の地図・記録試験用です。ソースやインストーラーは含まれません。

## 3. 開発ツールを導入する

未導入なら[Homebrew](https://brew.sh/ja/)と[Rustup](https://rustup.rs/)を公式手順で導入し、インストーラーが案内したPATH設定を反映します。既に利用中のツールはバージョンを確認し、不足分を導入します。

```bash
brew install node@24 cocoapods powershell
export PATH="$HOME/.cargo/bin:$(brew --prefix node@24)/bin:$PATH"
node --version
npm --version
pwsh --version
pod --version
rustup --version
```

Node.jsは24系、PowerShellは7系を使います。ターミナルを開き直したら上記の `export PATH=...` も再実行します。[Node.js 24](https://formulae.brew.sh/formula/node@24)・[PowerShell](https://formulae.brew.sh/formula/powershell)

RustとSQLxは[このリポジトリのmacOS検査設定](../.github/workflows/ipad-check.yml)に合わせます。Tauri CLIは2系を使用し、アプリの依存は `Cargo.lock` のまま検証します。

```bash
rustup toolchain install 1.99.1 --profile minimal
export RUSTUP_TOOLCHAIN=1.99.1
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
cargo install sqlx-cli --version 0.9.1 --locked --no-default-features --features sqlite
cargo install tauri-cli --version "^2.0.0" --locked
rustc --version
rustup target list --installed
sqlx --version
cargo tauri --version
cargo tauri ios --help
```

`aarch64-apple-ios` が実機用です。残りはApple Silicon用とIntel用のシミュレータです。指定バージョンが取得できないときはRustupの配布先・社内ミラーとCIの指定を確認し、別バージョンで試す場合は差分を記録します。[Tauri CLIの導入とiOSコマンド](https://v2.tauri.app/reference/cli/)

## 4. 検証専用DBと画面を準備する

検証用のBundle IDを1つ決めます。次の `yourname` は自分固有の英数字に置き換えてください。再起動試験が終わるまで同じIDと署名チームを使います。

```bash
P1_ID="com.yourname.geocode.ipad.p1"
bash scripts/ipad-p1-mac.sh prepare "$P1_ID"
```

[補助スクリプト](../scripts/ipad-p1-mac.sh)は `target/ipad-p1/` 内にビルド専用の新しいSQLiteを作り、SQLxのマイグレーションを実行します。続いて[既存の資材生成処理](../scripts/build-frontend-assets.ps1)でPC・モバイル・管理・地図の4構成に `npm ci`、型検査、ビルドを行います。対象4構成の `node_modules` は作り直されます。

「P1 の準備完了」と表示されたら次を確認します。

```bash
cat target/ipad-p1/ios-p1.json
ls target/ipad-p1/frontend/index-mobile.html \
   target/ipad-p1/frontend/templates/map-mobile.html \
   target/ipad-p1/frontend/assets/template-map-mobile.js
```

`ios-p1.json` には指定したIDと資材の絶対パスが入ります。[iOS設定](../tauri.ios.conf.json)に対してこのローカル設定を上書き適用します。Rustの `GEOCODE_FRONTEND_DIST` とTauriの `build.frontendDist` は同じ場所です。ビルド用DBはiPadに入れません。iPad側は初回設定で専用DBを作ります。

## 5. Xcodeプロジェクトを生成する

```bash
bash scripts/ipad-p1-mac.sh init
ls gen/apple
bash scripts/ipad-p1-mac.sh check
```

- `init` は初回だけ、内部で `cargo tauri ios init --config ...` を実行します。チーム選択が出たら手順1で登録したチームを選びます。既に `gen/apple` がある場合は生成を飛ばし、プロジェクトのIDを確認します。再生成で既存の署名設定を消さないでください。
- `check` はiPhoneOS SDKを指定し `cargo check --locked --lib --target aarch64-apple-ios` を実行します。実機向けにRustライブラリが通ることを確認します。Windows用の `src/main.rs` は対象外です。未認定構成での地図の新規生成停止は想定内です。
- 任意で `bash scripts/ipad-p1-mac.sh check-sim` を実行できます。これらの検査だけでは最終リンク・署名・起動の合否は分かりません。

```bash
bash scripts/ipad-p1-mac.sh open
```

Xcodeが開いたら、**このターミナルはビルドが終わるまで開いたまま**にします。補助処理は対応CLIで `cargo tauri ios run --open --release`、旧版では開発サーバーを無効にした `ios dev --open` を使います。どちらにも同じローカル設定を渡します。[TauriとXcodeの連携](https://v2.tauri.app/develop/#using-xcode-or-android-studio)

## 6. 開発署名でビルドし、初回起動前にインストールする

1. Xcodeでアプリのプロジェクト → TARGETS → iOSアプリを選び、Signing & Capabilitiesで **Automatically manage signing** を有効にします。Teamを選び、Bundle Identifierが手順4と同一であること、今回のRelease構成で実機開発用の署名が成立していることを確認します。署名エラーがある場合は先に解消します。[TauriのiOS署名](https://v2.tauri.app/distribute/sign/ios/)
2. General → Supported DestinationsでiPadが対象に含まれ、Deployment Targetが試験機のOS以下であることを確認します。上部の実行先には接続した**実機の名前**を選びます。
3. Product → Scheme → Edit Scheme → Run → Info で Build Configuration を **Release** にします。初回起動をオフラインで確認するため、ここでは **Product → Build（⌘B）** を使います。Run（⌘R）は自動で起動するので、動作調査用に残します。[Appleのスキーム設定](https://developer.apple.com/documentation/xcode/customizing-the-build-schemes-for-a-project)
4. Build Succeeded後、XcodeのProducts内のアプリを右クリック → Show in Finder。今回生成した `Release-iphoneos` 配下の `.app` を確認します。シミュレータ用の `Release-iphonesimulator` は使えません。
5. 別のターミナルを開き、次の2変数を自分の値に置き換えます。アプリのパスはFinderからターミナルにドラッグして入力できます。

```bash
xcrun devicectl list devices
IPAD="一覧に表示された試験機のIdentifier"
APP="/実際のパス/Release-iphoneos/アプリ名.app"
codesign --verify --strict --verbose=2 "$APP"
plutil -extract CFBundleIdentifier raw -o - "$APP/Info.plist"
plutil -extract UIDeviceFamily json -o - "$APP/Info.plist"
plutil -extract NSAppTransportSecurity json -o - "$APP/Info.plist"
xcrun devicectl device install app --device "$IPAD" "$APP"
```

署名エラーがなく、Bundle IDが一致し、端末ファミリに `2`（iPad）が含まれることを確認します。HTTP例外は[Info.ios.plist](../Info.ios.plist)の `127.0.0.1` を確認します。インストール完了後、ホーム画面にGeoCode-Webのアイコンが出たら**まだ開かず**、Xcodeを閉じ、最初のターミナルのTauri CLIを終了してUSBを抜きます。[Appleの実機インストールコマンド](https://developer.apple.com/documentation/xcode/interacting-with-devices-using-the-command-line)

> **開発署名の初回確認**　Appleの一部の開発・Ad Hoc署名は初回起動時にオンラインで証明書を確認します。オフラインでOSが起動を拒否したら、その表示を記録します。利用可能ならAppleのオフライン用プロファイルを使います。通常の署名で一度だけオンライン確認を行う場合は、初回設定を行わずに終了し、通信を切って以降の試験を続けます。この場合の記録は「署名確認後のオフライン動作」で、インストール直後の完全オフライン起動は未確認です。[Appleのプロビジョニング要件](https://developer.apple.com/help/account/provisioning-profiles/provisioning-profile-updates/)

## 7. iPad単体でP1を判定する

空の試験環境で行います。既存の試験記録がある場合は消去せず、別の作業コピーと新しいBundle IDで始めてください。初回設定の復旧コード、パスワード、Cookieは画面収録・報告書に残さないでください。

| 手順 | 操作 | 期待結果 |
|---|---|---|
| ① 切断 | USBを外し、iPadで機内モードをオンにします。「設定」でWi-Fi、モバイル通信がオフであることを確認し、有線LAN等も外します | Macや外部サーバーに接続できない状態 |
| ② 初回起動 | ホーム画面からGeoCode-Webをタップします | 「管理者アカウントの作成」が表示される |
| ③ 初回設定 | 例としてユーザー名 `fielduser`、検証専用の8文字以上・72バイト以内のパスワードを2回入力。「作成して復旧コードを表示」を押します。復旧コードを別の安全な場所に控え、「復旧コードを保管しました」→「ログイン画面へ」 | ログイン画面が開く。復旧コードは再表示されない |
| ④ ログイン | 今作ったアカウントでログインします | 薄い方眼の「座標グリッド」、ズーム操作、モード切替が表示される。道路・地名がないのは正常 |
| ⑤ 1件作成 | 「入力モード」にして地図中央付近を1回だけタップします。左下の三本線のメニューから一覧を開き、作成した行の名前をタップします | 1件のマーカーが表示され、編集画面を開ける |
| ⑥ 保存と照合 | 名称を `P1-001`、本文を `機内モードで保存` にして「変更を保存」。一覧をリロードし、行に表示された緯度・経度を控えます。閲覧モードでピンを開きます | 件数1、名称・本文・座標が一致。ピンがタップ位置にある |
| ⑦ 完全終了 | アプリスイッチャーでGeoCode-Webのカードを上へ払って終了します。通信を切ったまま、ホーム画面から再度開きます | 「このiPadの記録を開く」が出る。新規管理者の作成に戻らない |
| ⑧ 再ログイン | 「ログイン画面へ」から同じアカウントでログインし、一覧とピンを開きます | `P1-001` は1件のみ。本文・表示された緯度と経度が⑥と同じ。再ログインは仕様 |

**判定**　①〜⑧を順に満たしたらP1の基本動作は合格です。初回の署名確認に通信を使った場合は「初回から完全オフライン」の判定を保留します。エラー時は最初につまずいた番号を記録してください。既存の記録があるのに②へ戻る場合は初回設定をやり直さず調査します。

追加でiPad本体を再起動して⑧を繰り返し、位置情報の許可を拒否しても手動編集できることを確認できます。地図・道路網・添付付き記録の試験は、P1の1件照合が終わってから[試作の使い方](IPAD_OFFLINE_TRIAL.md)へ進みます。

## 8. つまずいた箇所から調べる

| 症状 | 対応 |
|---|---|
| iPadが実行先に出ない | USBケーブル、ロック解除、信頼、ペアリング、デベロッパモード、iPadOSに対応するXcodeとSDKを確認。Xcodeで端末準備が終わるのを待ちます |
| `No profiles`、チームが見つからない | XcodeでApple Account、Team、対象構成の自動署名、Bundle IDの重複を確認。必要時は自分のTeam IDを `export APPLE_DEVELOPMENT_TEAM="自分のTeam ID"` で指定してからコマンドを再実行します。[Tauriの設定](https://v2.tauri.app/reference/config/#developmentteam) |
| `gen/apple` 作成で停止 | `pod --version`、`xcode-select -p`、`cargo tauri ios init --help` を確認。途中生成されたフォルダーは保存し、新しい作業コピーで再現します。アイコンが不足する場合は[アイコン生成手順](https://v2.tauri.app/develop/icons/)を参照します |
| `DATABASE_URL`、`query_as!`、`frontend assets must be built before Rust` | 手順4を同じIDで再実行。手順5の `check` だけ通る場合は下記のXcodeの環境変数を確認します |
| Rustは通るがXcodeでリンクに失敗 | 実機用 `iphoneos` と `arm64`、Rustの `aarch64-apple-ios`、[Cargo.toml](../Cargo.toml)の `staticlib`、[iOS起動口](../src/app/shell.rs)を確認。XcodeのReport Navigator（⌘9）で最初のエラー、ライブラリ名、未解決シンボルを控えます |
| ②で白画面、③で先に進まない | [初回設定HTML](../setup/ipad.html)と `ipad-setup://localhost/index.html`、Tauriの `ipad_start` 呼び出し、端末内セッション設定エラーを確認します。明示されたエラー文を記録します |
| ③で「端末内のセッションを確認できません」、または403 | 起動専用の `app_session` Cookie、HostとOrigin、`127.0.0.1` の待受・ATS設定を調べます。Safariで同じURLを開いてもアプリ専用Cookieがないため確認できません |
| ④でログイン直後に戻る、401 | ログイン成功後の認証Cookieが後続の `/account/auth` と `/map` に送られるかを確認。現設定では利用者認証用CookieがSecureです。[WebKitはSafari 27.0でループバック上のSecure Cookie対応を案内](https://webkit.org/blog/18325/webkit-features-for-safari-27-0/)しています。対象iPadのWKWebViewでの成否は実測し、Windowsの認証やATSを一括で緩めないでください |
| ④で地図だけ空白 | 地図iframeの `/map`、`/assets/template-map-mobile.js`、`/offline-tiles/grid/…png` を切り分けます。画面幅に合わせて拡大縮小できるグリッドが描かれれば表示試験は成功です |
| ⑦で新規作成画面に戻る、⑧で0件 | Bundle ID変更・アプリの削除・未保存を確認。アプリ専用データ領域の `ipad-prototype/geocode-web.sqlite` の状態を調べ、上書きや再初期化は避けます |

### Xcodeだけビルド環境が引き継がれない場合

最初に、ターミナルから `open` を実行し、Tauri CLIを終了していないことを確認します。必要な場合だけ、生成されたXcodeのアプリターゲット → Build Phasesで、RustをコンパイルするスクリプトのTauri呼び出し直前に次を追加します。プロジェクトが `gen/apple` にある場合の例です。実行時のScheme環境変数とは別です。

```bash
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
. "$SRCROOT/../../target/ipad-p1/build-env.sh"
```

`build-env.sh` は手順4が作成します。Macの作業コピーを移動したときはパスを再生成してください。ビルドの詳細調査でMacに接続し直し、⌘Rで動かした結果は、手順7の切断試験と分けて記録します。Macの「コンソール」で接続済みのiPadを選び、該当アプリのログを絞り込む方法もあります。

## 9. 記録用テンプレート

```text
実施日時・作業版（コミットまたはZIPのSHA-256）
Mac機種 / macOS / Xcode / Rust / Tauri CLI
iPad機種 / iPadOS / 開始時の空き容量
署名種別（Personal Team・有料チームなど） / Release / 実機
初回署名確認時の通信　なし・あり・不明
①切断　②起動　③設定　④認証と地図　⑤作成　⑥保存　⑦終了と再起動　⑧再読込
保存前後の件数 / 名称 / 本文 / 表示緯度・経度
初回起動から設定画面までの秒数 / ログインから地図表示までの秒数
判定　基本動作（合格・不合格・未実施） / 初回完全オフライン（合格・保留・不合格）
失敗した番号・操作・エラー文・再現性・次の確認事項
```

記録の共有時はApple Account、復旧コード、パスワード、トークン、端末識別子、実際の位置情報を除いてください。後続の確認項目は[移植計画](plans/IPAD_OFFLINE_PORT_PLAN.md#7-検証とリリース判定)と[Windowsでの検証結果](plans/IPAD_OFFLINE_PORT_PROGRESS.md)にあります。
