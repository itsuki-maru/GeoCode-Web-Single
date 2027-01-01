import { requireElement } from "../dom";
import { bindMobileImageZoom } from "../media/mobile-image-zoom";

export function initializeImagePreview(): void {
  const closeButton = requireElement("#close-tab", HTMLElement);
  const dispose = bindMobileImageZoom(requireElement("#preview-image", HTMLImageElement));

  closeButton.addEventListener("click", () => {
    window.parent.postMessage({ type: "callParentImagePreview", message: "" }, "*");
  });

  window.addEventListener("pagehide", function onPageHide(event) {
    if (event.persisted) return;
    window.removeEventListener("pagehide", onPageHide);
    dispose();
  });
}

initializeImagePreview();
