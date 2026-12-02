import type { MarkerRecord, ShapeRecord } from "../types";

export interface LayerObjects {
  markers: Record<string, MarkerRecord>;
  shapes: ShapeRecord[];
  fetchedAt?: number;
}

export type LayerObjectLoader = (layerId: string, signal: AbortSignal) => Promise<LayerObjects>;

export function isLayerObjects(value: unknown, layerId: string): value is LayerObjects {
  if (!value || typeof value !== "object") return false;
  const { markers, shapes } = value as Partial<LayerObjects>;
  return (
    !!markers &&
    typeof markers === "object" &&
    !Array.isArray(markers) &&
    Array.isArray(shapes) &&
    Object.entries(markers).every(
      ([id, record]) => record?.id === id && record.layer_id === layerId,
    ) &&
    shapes.every((record) => typeof record?.id === "string" && record.layer_id === layerId)
  );
}

export async function fetchLayerObjects(
  id: string,
  signal: AbortSignal,
  fetchData: typeof fetch = fetch,
): Promise<LayerObjects> {
  const read = async (url: string) => {
    const response = await fetchData(url, {
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (!response.ok) throw new Error(`Layer request failed: ${response.status}`);
    return response.json();
  };
  // マスターグループも含め、実際のグループ ID で絞り込む。
  const [markers, shapes] = await Promise.all([
    read(`/marker/read/all?${new URLSearchParams({ layer: id, is_master: "false" })}`),
    read(`/shapes?${new URLSearchParams({ layer_id: id, is_master: "false" })}`),
  ]);
  const data = { markers, shapes };
  if (!isLayerObjects(data, id)) throw new Error("Invalid layer data");
  return data;
}

export type LayerLoadState = "idle" | "loading" | "loaded" | "error";

interface Options {
  layerIds: string[];
  getSelectedLayerIds(): string[];
  apply(layerId: string, data: LayerObjects): void;
  onChange(): void;
  fetchData?: typeof fetch;
  loadLayer?: LayerObjectLoader;
  canReuse?: (fetchedAt: number | undefined) => boolean;
  discard?: (layerId: string) => void;
  concurrency?: number;
  timeoutMs?: number;
}

// 同じレイヤの並行取得をまとめ、チェック解除後に再利用できるデータだけを保持する。
export function createLazyLayerObjects({
  layerIds,
  getSelectedLayerIds,
  apply,
  onChange,
  fetchData = (...args) => fetch(...args),
  loadLayer = (id, signal) => fetchLayerObjects(id, signal, fetchData),
  canReuse = () => true,
  discard,
  concurrency = 4,
  timeoutMs = 30000,
}: Options) {
  interface Entry {
    state: LayerLoadState;
    promise?: Promise<void>;
    fetchedAt?: number;
  }
  const entries = new Map<string, Entry>();
  const queue: Array<() => void> = [];
  const controllers = new Set<AbortController>();
  let active = 0;
  let disposed = false;
  const notify = () => {
    if (!disposed) onChange();
  };
  const state = (id: string): LayerLoadState => entries.get(id)?.state ?? "idle";
  const pump = () => {
    while (!disposed && active < Math.max(1, concurrency) && queue.length) queue.shift()!();
  };
  const load = (id: string): Promise<void> => {
    if (disposed || !layerIds.includes(id)) return Promise.resolve();
    const existing = entries.get(id);
    if (existing?.promise) return existing.promise;
    if (existing?.state === "loaded" && canReuse(existing.fetchedAt)) return Promise.resolve();
    const entry: Entry = { state: "loading" };
    entries.set(id, entry);
    entry.promise = new Promise<void>((resolve) => {
      queue.push(() => {
        if (disposed) {
          resolve();
          return;
        }
        active += 1;
        const controller = new AbortController();
        controllers.add(controller);
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        void (async () => {
          try {
            const data = await loadLayer(id, controller.signal);
            if (disposed || controller.signal.aborted) throw new Error("Layer request aborted");
            if (!getSelectedLayerIds().includes(id) && !canReuse(data.fetchedAt)) {
              entries.delete(id);
            } else {
              apply(id, data);
              entry.fetchedAt = data.fetchedAt;
              entry.state = "loaded";
            }
          } catch {
            entry.state = "error";
          } finally {
            controller.abort();
            clearTimeout(timer);
            controllers.delete(controller);
            active -= 1;
            delete entry.promise;
            notify();
            resolve();
            pump();
          }
        })();
      });
    });
    if (existing?.state === "loaded") discard?.(id);
    notify();
    pump();
    return entry.promise!;
  };
  const getStatus = () => {
    const selected = getSelectedLayerIds();
    return {
      loading: selected.some((id) => state(id) === "loading"),
      failed: selected.some((id) => state(id) === "error"),
    };
  };
  return {
    load,
    release: (id: string) => {
      const entry = entries.get(id);
      if (entry?.state === "loaded" && !canReuse(entry.fetchedAt)) {
        entries.delete(id);
        discard?.(id);
      }
    },
    state,
    getStatus,
    retrySelected: () =>
      Promise.all(
        getSelectedLayerIds()
          .filter((id) => state(id) === "error")
          .map(load),
      ),
    dispose: () => {
      disposed = true;
      controllers.forEach((controller) => controller.abort());
      // 待機中の処理も、新たなリクエストを送らずに完了させる。
      queue.splice(0).forEach((start) => {
        start();
      });
      entries.clear();
    },
  };
}
