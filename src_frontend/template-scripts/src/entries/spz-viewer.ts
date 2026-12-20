import "../spz-viewer/spz-viewer.css";
import { installControls, resetControls } from "../spz-viewer/controls";
import { fetchSpz } from "../spz-viewer/source";
import { openViewer } from "../spz-viewer/viewer";
import { installViewerPage } from "../viewer/page";

const element = (id: string) => document.getElementById(id)!;
let view: Awaited<ReturnType<typeof openViewer>> | undefined;

installControls(() => view);

installViewerPage(
  "spz",
  document.body.dataset.spzFilename ?? "",
  async ({ filename, signal, fail, close }) => {
    signal.addEventListener(
      "abort",
      () => {
        view = undefined;
        resetControls();
      },
      { once: true },
    );
    const source = await fetchSpz(filename, signal);
    if (signal.aborted) return;
    const { numSplats } = source;
    if (
      numSplats > 2_000_000 &&
      !confirm(
        `${numSplats.toLocaleString("ja-JP")} 点の大きなデータです。端末によってはメモリ不足でページが閉じる場合があります。開きますか？`,
      )
    ) {
      close();
      return;
    }
    element("stage").textContent = "3D空間を読み込み中";
    const current = await openViewer(element("viewport"), source, signal, fail);
    if (signal.aborted) return;
    view = current;
  },
);
