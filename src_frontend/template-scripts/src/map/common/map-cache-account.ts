import {
  MapRecordPersistence,
  type MapCacheSession,
  type StoredMapRecord,
} from "./map-record-persistence";

/** Authenticated map sessions share an IndexedDB across tabs on the same API. */
export function createMapCacheAccount<M extends StoredMapRecord, S extends StoredMapRecord>(
  apiUrl: string,
) {
  const endpoint = new URL(apiUrl || "/", window.location.origin).href;
  const mapPersistence = new MapRecordPersistence<M, S>(endpoint);
  const identityKey = "geocode-web:map-account:" + endpoint;
  let account = "";
  let generation = 0;
  let session: MapCacheSession | null = null;
  let ownerStored = false;

  function rememberedOwner() {
    try {
      return localStorage.getItem(identityKey);
    } catch {
      return null;
    }
  }

  function selectMapAccount(id: string) {
    if (account === id) return;
    account = id;
    session = null;
    ++generation;
    ownerStored = false;
    try {
      localStorage.setItem(identityKey, id);
      ownerStored = true;
    } catch {
      // 認証と IndexedDB 内の所有者照合はストレージ通知の可否に依存しない。
    }
  }

  function isCurrentMapAccount(id: string) {
    return account === id && (!ownerStored || rememberedOwner() === id);
  }

  async function verifiedMapSession(id: string, allowOwnerSwitch = true) {
    if (!id || account !== id) return null;
    const version = generation;
    const verified = await mapPersistence.session(id, allowOwnerSwitch);
    if (version !== generation || account !== id) return null;
    session = verified;
    return session;
  }

  async function invalidateMapAccountRecords(id: string) {
    if (!id || !isCurrentMapAccount(id)) return;
    // 使用中のセッションがあればawait前に失効印を付け、直後の画面終了にも備える。
    const current = session ?? (await verifiedMapSession(id, false));
    if (current && isCurrentMapAccount(id)) await mapPersistence.invalidate(current);
  }

  function revokeMapAccount(purge = true) {
    const owner = account || rememberedOwner() || undefined;
    account = "";
    session = null;
    ++generation;
    if (!purge) {
      mapPersistence.detach();
      return;
    }
    void mapPersistence.revoke(owner);
    try {
      if (localStorage.getItem(identityKey) === owner) localStorage.removeItem(identityKey);
    } catch {
      // ストレージが利用できない場合も、このタブのセッションは失効済み。
    }
  }

  function watchMapAccount(onChange: () => void) {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== identityKey && event.key !== null) return;
      const currentOwner = rememberedOwner();
      if (account ? currentOwner !== account : event.oldValue && event.oldValue !== currentOwner) {
        onChange();
      }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted && account && rememberedOwner() !== account) onChange();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", onPageShow);
    };
  }

  function patchMapRecord(
    id: string,
    kind: "marker" | "shape",
    recordId: string,
    record: M | S | null,
  ) {
    if (session && account === id) void mapPersistence.patch(session, kind, recordId, record);
  }

  return {
    mapPersistence,
    verifiedMapSession,
    invalidateMapAccountRecords,
    rememberedOwner,
    isCurrentMapAccount,
    selectMapAccount,
    revokeMapAccount,
    watchMapAccount,
    patchMapRecord,
  };
}
