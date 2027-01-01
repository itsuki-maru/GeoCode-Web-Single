import Panzoom, { type PanzoomObject } from "@panzoom/panzoom";

/** 地図とファイル一覧で、外枠に収めた画像と同じ大きさの表示枠を使う。 */
export function bindMobileImageZoom(image: HTMLImageElement): () => void {
  const viewport = image.parentElement;
  const container = viewport?.parentElement;
  if (!viewport || !container) throw new Error("Image preview container was not found");

  const controller = new AbortController();
  const { signal } = controller;
  let panzoom: PanzoomObject | undefined;
  const fit = () => {
    const { naturalWidth, naturalHeight } = image;
    const { width, height } = container.getBoundingClientRect();
    if (!naturalWidth || !naturalHeight || !width || !height) return;

    // 余白を含めて拡大しないよう、Panzoom の移動範囲を画像の実寸に合わせる。
    const scale = Math.min(width / naturalWidth, height / naturalHeight);
    viewport.style.width = `${naturalWidth * scale}px`;
    viewport.style.height = `${naturalHeight * scale}px`;
    if (panzoom) {
      const { x, y } = panzoom.getPan();
      panzoom.pan(x, y);
      return;
    }

    panzoom = Panzoom(image, { contain: "outside", minScale: 1, maxScale: 10, cursor: "" });
    viewport.addEventListener("wheel", panzoom.zoomWithWheel, { passive: false, signal });
    image.addEventListener("pointerdown", (event) => image.setPointerCapture(event.pointerId), {
      signal,
    });
  };

  const observer = new ResizeObserver(fit);
  observer.observe(container);
  image.addEventListener("load", fit, { once: true, signal });
  if (image.complete) fit();

  return () => {
    observer.disconnect();
    controller.abort();
    panzoom?.destroy();
  };
}
