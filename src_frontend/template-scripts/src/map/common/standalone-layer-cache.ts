import type { AnotherMapBootstrap, MarkerRecord, ShapeRecord } from "../types";
import { fetchLayerObjects, type LayerObjects } from "./lazy-layer-objects";
import { createMapCacheAccount } from "./map-cache-account";
import { getMapCacheHours } from "./map-cache-duration";
import type { MapCacheSession } from "./map-record-persistence";

type OwnedMarker = MarkerRecord & { layer_id: string; user_id?: string };

function layerObjects(saved: {
  markers: OwnedMarker[];
  shapes: ShapeRecord[];
  fetchedAt: number;
}): LayerObjects {
  return {
    markers: Object.fromEntries(saved.markers.map((record) => [record.id, record])),
    shapes: saved.shapes,
    fetchedAt: saved.fetchedAt,
  };
}

/** 認証済み /map-another が返した所有者・レイヤを使い、選択したグループだけを読む。 */
export function createStandaloneLayerLoader(
  bootstrap: Pick<AnotherMapBootstrap, "tileVisibilityAccountId" | "layers">,
) {
  const accountId = bootstrap.tileVisibilityAccountId ?? "";
  if (!accountId) throw Error("地図の利用者を確認できませんでした。");
  const ownedLayers = new Set(
    Object.entries(bootstrap.layers)
      .filter(([id, layer]) => id === layer.id && layer.user_id === accountId)
      .map(([id]) => id),
  );
  const account = createMapCacheAccount<OwnedMarker, ShapeRecord>("/");
  const verify = new AbortController();
  let session: Promise<MapCacheSession | null> | undefined;
  let diskDisabledAtOpen = false;
  let attached = false;
  let networkOnlyOwner: string | null | undefined;
  const reload =
    (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)
      ?.type === "reload";
  const refreshed = new Set<string>();
  let disposed = false;
  const unwatch = account.watchMapAccount(() => {
    dispose();
    window.location.reload();
  });

  function dispose() {
    if (disposed) return;
    disposed = true;
    verify.abort();
    unwatch();
    account.revokeMapAccount(false);
  }

  function assertCurrent(signal: AbortSignal) {
    signal.throwIfAborted();
    if (
      disposed ||
      (attached && !account.isCurrentMapAccount(accountId)) ||
      (networkOnlyOwner !== undefined && account.rememberedOwner() !== networkOnlyOwner)
    )
      throw Error("地図の利用者が変更されました。");
  }

  async function prepareSession() {
    let expected = account.rememberedOwner();
    if (expected !== accountId) {
      // HTML取得後に別タブでログインした場合、遅れて動き始めた画面に所有権を戻さない。
      const response = await fetch("/account/auth", {
        credentials: "same-origin",
        cache: "no-store",
        signal: verify.signal,
      });
      if (!response.ok || (await response.json())?.id !== accountId)
        throw Error("地図の利用者が変更されました。地図を開き直してください。");
      assertCurrent(verify.signal);
      const current = account.rememberedOwner();
      if (current !== expected && current !== accountId)
        throw Error("利用者が切り替わりました。再試行してください。");
      if (current && current !== accountId) {
        // 現在のCookieでは表示できるが、他の利用者の保存領域を操作しない。
        networkOnlyOwner = current;
        return null;
      }
      expected = current;
    }
    if (getMapCacheHours("/", accountId) === 0) {
      networkOnlyOwner = expected;
      diskDisabledAtOpen = true;
      return null;
    }
    // IDB の所有者を置き換えず、開いている間のログアウト・別タブの切替も確認する。
    const owner = await account.mapPersistence.session(accountId, false);
    assertCurrent(verify.signal);
    const current = account.rememberedOwner();
    if (current !== expected && current !== accountId)
      throw Error("利用者が切り替わりました。再試行してください。");
    if (!owner) {
      networkOnlyOwner = current;
      return null;
    }
    account.selectMapAccount(accountId);
    attached = true;
    networkOnlyOwner = undefined;
    return owner;
  }

  async function load(layerId: string, signal: AbortSignal): Promise<LayerObjects> {
    assertCurrent(signal);
    if (!ownedLayers.has(layerId)) throw Error("この地図にないレイヤです。");
    if (diskDisabledAtOpen && getMapCacheHours("/", accountId) > 0) {
      diskDisabledAtOpen = false;
      session = undefined;
    }
    const owner = await (session ??= prepareSession().catch((error) => {
      session = undefined;
      throw error;
    }));
    const db = account.mapPersistence;
    const ticket = owner && getMapCacheHours("/", accountId) > 0 ? await db.begin(owner) : null;
    assertCurrent(signal);
    if (ticket && (!reload || refreshed.has(layerId))) {
      const saved = await db.read(ticket, layerId, false, ownedLayers);
      assertCurrent(signal);
      if (saved) return layerObjects(saved);
    }

    const data = await fetchLayerObjects(layerId, signal);
    assertCurrent(signal);
    // マーカーAPIは所有者を省略する場合があるため、認証済みレイヤとの一致も確認する。
    const markers = Object.values(data.markers);
    if (
      !markers.every(
        (m): m is OwnedMarker =>
          m.layer_id === layerId && (!("user_id" in m) || m.user_id === accountId),
      ) ||
      !data.shapes.every((s) => s.layer_id === layerId && s.user_id === accountId)
    )
      throw Error("レイヤの所有者を確認できませんでした。");
    const receivedAt = Date.now();
    if (
      ticket &&
      getMapCacheHours("/", accountId) > 0 &&
      !(await db.save(ticket, layerId, false, ownedLayers, markers, data.shapes, receivedAt))
    ) {
      // 編集や失効が取得より先に確定した場合、古い応答で画面も巻き戻さない。
      const latest = await db.begin(ticket);
      assertCurrent(signal);
      if (
        latest &&
        (latest.revision !== ticket.revision ||
          latest.pendingInvalidation !== ticket.pendingInvalidation)
      ) {
        const saved = await db.read(latest, layerId, false, ownedLayers);
        assertCurrent(signal);
        if (!saved) throw Error("レイヤが変更されました。再試行してください。");
        refreshed.add(layerId);
        return layerObjects(saved);
      }
    }
    assertCurrent(signal);
    refreshed.add(layerId);
    return { ...data, fetchedAt: getMapCacheHours("/", accountId) > 0 ? receivedAt : undefined };
  }

  return Object.assign(load, { dispose });
}
