import type {
  MapCacheSession,
  MapCacheTicket,
  MapRecordPersistence,
} from "./map-record-persistence";
import { MapReadPair, type RecordOwnership } from "./map-record-cache";
import { isMapCacheFresh } from "./map-cache-duration";

interface RecordScope<T> {
  recordCache: {
    readonly invalidationEpoch: number;
    checkOwnedLayers(ownedLayers: ReadonlySet<string>): void;
    isReadingScope(layer: string, master: boolean): boolean;
    fetchedAt(layer: string, master: boolean, reusableOnly?: boolean): number | null;
  };
  mutationRevision: number;
  invalidateCache(): void;
  hasLoadedScope(layer: string, master: boolean): boolean;
  getScopeRecords(layer: string, master: boolean): T[];
  canRestoreScope(layer: string, master: boolean): boolean;
  restoreScope(
    layer: string,
    master: boolean,
    records: T[],
    ownedLayers: ReadonlySet<string>,
  ): boolean;
  getScopeFetchedAt(layer: string, master: boolean): number | null;
  setScopeFetchedAt(layer: string, master: boolean, timestamp: number): void;
}

interface ScopeKey {
  accountId: string;
  layer: string;
  master: boolean;
  ownedLayers: string[];
}

// Vue の画面を開き直しても同じ Pinia 原本の世代を追跡する。
const observedScopes = new WeakMap<object, { generation: string; epoch: number }>();

/**
 * 認証済みの表示範囲について、メモリにない地物を端末の保存分から復元する。
 * 保存世代は両方の一覧を取得する前に確認し、別タブの変更を巻き戻さない。
 */
export class MapScopeSnapshot<
  M extends { id: string; layer_id: string },
  S extends { id: string; layer_id: string; user_id?: string },
> {
  private session: MapCacheSession | null = null;

  constructor(
    private db: MapRecordPersistence<M, S>,
    private verifiedSession: (accountId: string) => Promise<MapCacheSession | null>,
    private markers: RecordScope<M>,
    private shapes: RecordScope<S>,
  ) {}

  hasFreshScope(accountId: string, layer: string, master: boolean) {
    const hours = this.db.hours(accountId);
    const now = Date.now();
    return (
      isMapCacheFresh(this.markers.recordCache.fetchedAt(layer, master, true), hours, now) &&
      isMapCacheFresh(this.shapes.recordCache.fetchedAt(layer, master, true), hours, now)
    );
  }

  // 片側だけが期限切れでも両方を再取得し、同じ範囲を待つ別画面とその通信を共有する。
  coordinateRead(
    layer: string,
    master: boolean,
    ownership: RecordOwnership,
    force: boolean,
    signal?: AbortSignal,
  ) {
    ownership.refreshScope = true;
    ownership.cacheResult = this.db.hours(ownership.accountId) > 0;
    if (
      force ||
      (!this.markers.recordCache.isReadingScope(layer, master) &&
        !this.shapes.recordCache.isReadingScope(layer, master))
    )
      ownership.pair = new MapReadPair(force ? signal : undefined);
  }

  async prepare(key: ScopeKey, allowRestore: boolean, current: () => boolean) {
    const { accountId, layer, master, ownedLayers } = key;
    const owned = new Set(ownedLayers);
    this.markers.recordCache.checkOwnedLayers(owned);
    this.shapes.recordCache.checkOwnedLayers(owned);
    const markerRevision = this.markers.mutationRevision;
    const shapeRevision = this.shapes.mutationRevision;
    const session = await this.verifiedSession(accountId);
    if (current()) this.session = session;
    const ticket = session && current() ? await this.db.begin(session) : null;
    let foreignChange = false;
    if (ticket && current()) {
      const memoryLoaded =
        this.markers.hasLoadedScope(layer, master) || this.shapes.hasLoadedScope(layer, master);
      const observed = observedScopes.get(this.markers);
      foreignChange =
        !!observed &&
        (observed.generation !== ticket.generation || observed.epoch !== ticket.memoryEpoch);
      if (!observed || foreignChange || ticket.pendingInvalidation) {
        // 範囲を切り替える途中でも、別タブで変更された原本を後の選択で再利用しない。
        this.markers.invalidateCache();
        this.shapes.invalidateCache();
      }
      observedScopes.set(this.markers, {
        generation: ticket.generation,
        epoch: ticket.memoryEpoch,
      });
      if (
        (observed && observed.generation !== ticket.generation) ||
        (!observed && memoryLoaded) ||
        ticket.pendingInvalidation
      )
        return { ticket, restored: false, forceFetch: true };
    }
    if (
      !ticket ||
      !current() ||
      !allowRestore ||
      this.db.hours(accountId) === 0 ||
      this.markers.hasLoadedScope(layer, master) ||
      this.shapes.hasLoadedScope(layer, master)
    ) {
      return { ticket, restored: false, forceFetch: foreignChange };
    }
    const markerEpoch = this.markers.recordCache.invalidationEpoch;
    const shapeEpoch = this.shapes.recordCache.invalidationEpoch;
    const saved = await this.db.read(ticket, layer, master, ownedLayers);
    if (
      !saved ||
      !isMapCacheFresh(saved.fetchedAt, this.db.hours(accountId)) ||
      !current() ||
      this.markers.hasLoadedScope(layer, master) ||
      this.shapes.hasLoadedScope(layer, master) ||
      markerEpoch !== this.markers.recordCache.invalidationEpoch ||
      shapeEpoch !== this.shapes.recordCache.invalidationEpoch ||
      !this.markers.canRestoreScope(layer, master) ||
      !this.shapes.canRestoreScope(layer, master) ||
      this.markers.mutationRevision !== markerRevision ||
      this.shapes.mutationRevision !== shapeRevision
    ) {
      return { ticket, restored: false, forceFetch: foreignChange };
    }
    const markersRestored = this.markers.restoreScope(layer, master, saved.markers, owned);
    const restored =
      markersRestored && this.shapes.restoreScope(layer, master, saved.shapes, owned);
    if (restored) {
      this.markers.setScopeFetchedAt(layer, master, saved.fetchedAt);
      this.shapes.setScopeFetchedAt(layer, master, saved.fetchedAt);
    }
    return { ticket, restored, forceFetch: !restored };
  }

  fetchedAt(layer: string, master: boolean): number | null {
    const markers = this.markers.getScopeFetchedAt(layer, master);
    const shapes = this.shapes.getScopeFetchedAt(layer, master);
    return markers !== null && shapes !== null ? Math.min(markers, shapes) : null;
  }

  save(ticket: MapCacheTicket, key: ScopeKey, fetchedAt: number, serverRead: boolean) {
    const { layer, master, ownedLayers } = key;
    if (
      this.db.hours(key.accountId) === 0 ||
      this.markers.recordCache.fetchedAt(layer, master, true) === null ||
      this.shapes.recordCache.fetchedAt(layer, master, true) === null
    )
      return Promise.resolve(false);
    return this.db.save(
      ticket,
      layer,
      master,
      ownedLayers,
      this.markers.getScopeRecords(layer, master),
      this.shapes.getScopeRecords(layer, master),
      fetchedAt,
      serverRead,
    );
  }

  async invalidate(accountId: string) {
    if (this.session?.accountId === accountId) {
      // 確定した一括変更は、IndexedDB を再度開くのを待たず失効を記録する。
      await this.db.invalidate(this.session);
    } else {
      const session = await this.verifiedSession(accountId);
      if (session) await this.db.invalidate(session);
    }
  }
}

let handledDocumentReload = false;
export function consumeBrowserReload() {
  if (handledDocumentReload) return false;
  handledDocumentReload =
    (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)
      ?.type === "reload";
  return handledDocumentReload;
}
