import { savedModelFormat } from "../media/model";
import { mountModelPreview } from "./preview";

/** Vue の親画面がない地図では、このページに専用 iframe を1枚だけ置く。 */
export function createStandaloneModelPreview(stopMapPan: () => void, desktop = false) {
  let current: { filename: string; dispose: () => void } | undefined;

  function open(filename: string) {
    if (!savedModelFormat(filename) || current?.filename === filename) return;
    current?.dispose();
    if (document.querySelector("dialog[open]")) return;
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    const release = mountModelPreview(dialog, filename, location.origin, dispose, desktop);
    window.addEventListener("resize", stopMapPan);
    function dispose() {
      window.removeEventListener("resize", stopMapPan);
      release();
      dialog.remove();
      current = undefined;
    }
    current = { filename, dispose };
  }

  return { open, dispose: () => current?.dispose() };
}
