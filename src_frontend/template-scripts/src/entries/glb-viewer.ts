import "../glb-viewer/glb-viewer.css";
import { installControls, installGestures, resetDisplay } from "../glb-viewer/controls";
import { loadModel } from "../glb-viewer/model";
import { createScene } from "../glb-viewer/scene";
import { fetchGlb } from "../glb-viewer/source";
import { installViewerPage } from "../viewer/page";

const viewport = document.getElementById("viewport")!;
const stage = document.getElementById("stage")!;
let view: ReturnType<typeof createScene> | undefined;
installControls(() => view);

installViewerPage(
  "glb",
  document.body.dataset.glbFilename ?? "",
  async ({ filename, signal, fail }) => {
    const canvas = document.createElement("canvas");
    canvas.id = "view";
    canvas.tabIndex = 0;
    canvas.setAttribute("aria-label", "3Dモデル。ドラッグで回転、ピンチまたはホイールでズーム");
    viewport.append(canvas);
    signal.addEventListener(
      "abort",
      () => {
        view?.dispose();
        view = undefined;
        canvas.remove();
        resetDisplay();
      },
      { once: true },
    );

    // 表示環境を先に確認し、WebGL 2 非対応時は本体を取得しない。
    const scene = createScene(canvas, fail);
    view = scene;
    installGestures(canvas, scene);
    stage.textContent = "GLBを取得中";
    const data = await fetchGlb(filename, Number(document.body.dataset.glbSize), signal);
    signal.throwIfAborted();
    stage.textContent = "3Dモデルを読み込み中";
    const model = await loadModel(data, false);
    try {
      // parseAsync 中に終了した場合も、返ってきた画像と形状を解放する。
      signal.throwIfAborted();
      scene.display(model);
    } catch (error) {
      model.dispose();
      throw error;
    }
  },
);
