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
    try {
      localStorage.setItem(identityKey, id);
    } catch {
      // 認証と IndexedDB 内の所有者照合はストレージ通知の可否に依存しない。
    }
  }

  async function verifiedMapSession(id: string) {
    if (!id || account !== id) return null;
    const version = generation;
    const verified = await mapPersistence.session(id);
    if (version !== generation || account !== id) return null;
    session = verified;
    return session;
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
    window.addEventListener("storage", (event) => {
      if (event.key !== identityKey && event.key !== null) return;
      const currentOwner = rememberedOwner();
      if (account ? currentOwner !== account : event.oldValue && event.oldValue !== currentOwner) {
        onChange();
      }
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted && account && rememberedOwner() !== account) onChange();
    });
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
    selectMapAccount,
    revokeMapAccount,
    watchMapAccount,
    patchMapRecord,
  };
}
