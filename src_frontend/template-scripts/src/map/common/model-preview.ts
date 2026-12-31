import { modelViewerMessageType } from "../../media/model";
import { createStandaloneModelPreview } from "../../viewer/standalone-preview";

interface PreviewMap {
  stop(): unknown;
  once(event: "unload", handler: () => void): unknown;
}

/** 埋め込み地図は Vue 側で開き、一時共有・単独表示では地図のページ内で開く。 */
export function createMapModelPreview(
  map: PreviewMap,
  parentOrigin?: () => string | null,
  desktop = false,
) {
  if (parentOrigin && window.parent !== window) {
    return (filename: string) => {
      const origin = parentOrigin();
      const type = modelViewerMessageType(filename);
      if (!origin || origin === "*" || !type) return;
      window.parent.postMessage({ type, filename }, origin);
    };
  }
  const preview = createStandaloneModelPreview(() => map.stop(), desktop);
  map.once("unload", preview.dispose);
  return preview.open;
}
