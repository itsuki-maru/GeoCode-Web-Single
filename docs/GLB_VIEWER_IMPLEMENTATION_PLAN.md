# GLBビューアの構成と試験手順（SQLite版）

Scaniverseのメッシュモードから単一ファイルとして書き出したGLB 2.0を使用する。SQLiteには元のファイル名と保存名を登録し、実体は画像と同じ保存領域に置く。[登録条件とAPI](FILE_MANAGEMENT.md#3d空間の登録閲覧)を参照。

## 登録後の確認

1. PCかモバイルでマーカーを編集し、`玄関.glb` を追加する。本文に「3D空間を開く（玄関）」が挿入されることを確認し、保存する。
2. 一覧の立方体アイコンと地図上のリンクから開く。Three.jsのGLTFLoaderで形状と埋め込み画像が表示され、回転・拡大できることを確認する。
3. 右上の「閉じる」で元の画面に戻り、写真や[SPZ](SPZ_VIEWER_IMPLEMENTATION_PLAN.md)を続けて開く。
4. 公開の検証用アカウントで[共有地図](TEMPORARY_SHARING.md#共有地図で3d空間を開く)を匿名で開く。所有者を非公開に切り替え、再読み込み後に専用画面と本体のどちらも取得できないことを確認する。

## 専用画面のブラウザ試験

Chromeと `src_frontend/template-scripts` の依存パッケージを用意し、SQLite版のルートで次のいずれかを実行する。1行目は合成データ、2行目は手元のファイルも使う例。

```powershell
npm --prefix src_frontend/template-scripts run test:glb
npm --prefix src_frontend/template-scripts run test:glb -- "C:\scans\room.glb"
```

試験はファイルの取得を模擬する。`target/glb-viewer/evidence/` に保存される画面記録には被写体が写るため、共有時は内容を確認する。
