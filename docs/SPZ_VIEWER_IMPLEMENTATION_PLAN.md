# SPZビューアの構成と試験手順（SQLite版）

Scaniverseのスプラットモードで生成したSPZを使用する。サーバーは圧縮形式と属性を検査して保存し、ブラウザのThree.jsとSparkで描画する。[登録条件とAPI](FILE_MANAGEMENT.md#3d空間の登録閲覧)を参照。

## 登録後の確認

1. PCかモバイルでマーカーを編集し、`室内.spz` を追加する。ファイル一覧から再挿入しても「3D空間を開く（室内）」が使われることを確認する。
2. 保存したマーカーから開き、視点を動かして描画を確認する。200万点を超えるデータでは、読み込みの続行と中止をそれぞれ確認する。
3. 右上の「閉じる」で地図に戻り、[GLB](GLB_VIEWER_IMPLEMENTATION_PLAN.md)とSPZを交互に開く。PCとiPad Proでマウスとタッチ操作を確認する。
4. [共有地図](TEMPORARY_SHARING.md#共有地図で3d空間を開く)では、公開中の検証データだけを匿名で閲覧できることを確認する。ファイルを削除したら、元のリンクから再取得できないことも確認する。

## 専用画面と地図のブラウザ試験

Chromeと `src_frontend/template-scripts` の依存パッケージを用意し、SQLite版のルートで次のいずれかを実行する。1行目は合成データ、2行目は手元のファイルも使う例。

```powershell
npm --prefix src_frontend/template-scripts run test:spz
npm --prefix src_frontend/template-scripts run test:spz -- "C:\scans\room.spz"
```

試験は地図とファイルの取得を模擬する。`target/spz-viewer/evidence/` に保存される画面記録には被写体が写るため、共有時は内容を確認する。
