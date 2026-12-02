import { isLayerObjects, type LayerObjectLoader } from "./lazy-layer-objects";
import { resolveShareParentOrigin } from "./share-snapshot";

export function createParentLayerLoader(
  accountId: string,
  trustedOrigins: string[],
): (LayerObjectLoader & { sharesCacheSettings: boolean }) | undefined {
  const parent = window.parent;
  if (parent === window || new URLSearchParams(location.search).get("parent_layers") !== "1")
    return;
  const origin = resolveShareParentOrigin(document.referrer, location.origin, trustedOrigins);
  if (!origin) return;

  const load: LayerObjectLoader = (layerId, signal) =>
    new Promise((resolve, reject) => {
      signal.throwIfAborted();
      // 要求ごとに返信先を固定し、iframe が遷移しても次の文書に地物を渡さない。
      const { port1, port2 } = new MessageChannel();
      const close = () => {
        signal.removeEventListener("abort", abort);
        port1.close();
      };
      const abort = () => {
        port1.postMessage("cancel");
        close();
        reject(new DOMException("Layer request aborted", "AbortError"));
      };
      port1.onmessage = ({ data }) => {
        close();
        if (isLayerObjects(data, layerId)) resolve(data);
        else reject(new Error("Parent layer request failed"));
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        parent.postMessage({ type: "readOnlyLoadLayer", accountId, layerId }, origin, [port2]);
      } catch (error) {
        close();
        port2.close();
        reject(error);
      }
    });
  // 親のAPIがパス接頭辞付き、または別originの場合、期限設定は親側で判定する。
  return Object.assign(load, {
    sharesCacheSettings: origin === location.origin && location.pathname === "/map-another",
  });
}
