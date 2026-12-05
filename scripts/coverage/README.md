# SQLite版のカバレッジ

## フロントエンドとPRの変更行

Node.js 24・Python 3.10以上・Gitを使う。初回は4構成で `npm ci` を実行する。リポジトリのルートから次の順で実行する。

```powershell
python -B scripts/coverage/run_frontend.py
npm --prefix src_frontend/template-scripts exec --no -- playwright install --only-shell chromium
npm --prefix src_frontend/template-scripts run test:browser -- --coverage
python -B scripts/coverage/frontend_report.py --base origin/develop
```

LinuxでOS依存も導入する場合はブラウザ準備コマンドに `--with-deps` を加える。ブラウザテストは一時プロファイルのIndexedDBを使い、複数タブでのDB更新待ちの解消や、保存・部分更新中にキャッシュを無効にした場合の復元結果を確認する。

- **標準**はPC・モバイル・管理・テンプレートの所有ソースを集計する。**統合**は同じ分母で、PC・モバイルと実Chromiumが実行した共有TSの行・分岐を補完する。同一行は1回と数え、分岐は元ソース上で一意に対応する選択肢を統合する。
- `--base` はテスト対象の `HEAD` と比較するコミット。PRではマージ結果と比較元の差分から、追加・修正された実行可能行の到達率とファイル別の未到達行を表示する。コメントや削除、名前のみの変更で分母が0なら「対象行なし」と表示する。push・手動実行では全体値を表示する。
- 統合の行率・分岐率が[SQLite版の記録基準](frontend-baseline.json)を下回ると警告する。PRでは比較元の基準を優先する。テスト失敗や計測結果の欠落はCIでエラーとなる。
- 結果は `target/coverage/frontend-pr/summary.md` と `summary.json` に保存する。GitHub Actionsのジョブサマリーで確認でき、`frontend-coverage` artifactから両ファイルを30日間取得できる。

初回は2026年12月6日、SQLite版の `c90e797` に今回のテストを適用し、Ubuntu 24.04・Node.js 24.11.0・Playwright 1.65.2で計測した。基準の更新時はCIと同じLinux・Node.js 24で一式を再計測し、`python -B scripts/coverage/frontend_report.py --record-baseline scripts/coverage/frontend-baseline.json` で対象コミットと計数を記録する。

## バックエンド

前提はRust、`cargo-llvm-cov`、`rustup component add llvm-tools-preview`。フロントエンドのビルド成果物は通常のバックエンドテストと同様に `dist/` に必要です。依存関係が未取得の場合は、下記の `--offline` を外してください。

リポジトリ直下で実行します。

```powershell
python -B scripts/coverage/run_backend.py --offline
python -B scripts/coverage/summarize_backend.py
```

`cargo-llvm-cov` がPATHにない場合は `--llvm-cov C:/path/to/cargo-llvm-cov.exe` を指定します。比較用の改善前計測は、テストを追加する前に `--label baseline` を付けて実行します。

- インメモリSQLiteと、テストが `target/` 内に作る一時DBのみを使用します。開発用の `.env` や通常のSQLiteファイルは使用しません。
- SQLxはオフラインメタデータでコンパイルします。PostgreSQLや外部のRedis・タイルサーバーは不要です。タイルの試験はローカルのテスト用サーバーを起動します。
- 一度に実行するRustテストは1件とし、ファイルを共有する既存テストと環境設定の競合を避けます。単独起動時も各テスト自身が必要な設定を初期化します。
- `--timezone UTC` が既定です。`--timezone Asia/Tokyo` や `--timezone America/Los_Angeles` でも実行できます。SQLiteにはPostgreSQLのセッションタイムゾーン設定はありません。Windowsでは `TZ` の指定だけでOSのタイムゾーンが変更されるわけではありません。
- `src/` を対象とし、Tauri起動処理とソース内の `#[cfg(test)]` もLLVMの生集計に含みます。外部の `tests/`、依存ライブラリ、build.rsは除外します。対象の除外を増やして数値を改善しません。
- 行・関数・regionを計測します。安定版Rustの分岐カバレッジは計測しません。未計測ファイルは100%として扱いません。
- 既存の手動ベンチマーク・ブラウザ確認・PostgreSQL側の成果物が必要なignoredはそのまま残します。テスト失敗やレポート生成失敗は終了コードに反映します。

結果は `target/coverage/current/`（比較用は `baseline/`）のJSON・LCOV・HTML・ログ・実行記録と、`docs/COVERAGE_BACKEND.md` に出力します。ビルド用の `target/coverage-build/` は通常のビルドと分離します。
