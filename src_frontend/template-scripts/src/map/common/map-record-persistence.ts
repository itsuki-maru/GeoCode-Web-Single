/** 通常編集地図の前回表示範囲を、認証済みの接続先・利用者に結び付けて保存する。 */
export interface StoredMapRecord {
  id: string;
  layer_id: string;
  user_id?: string;
  update_at?: string;
  updated_at?: string;
}

export interface MapCacheSession {
  readonly accountId: string;
  readonly generation: string;
}

export interface MapCacheTicket extends MapCacheSession {
  readonly revision: number;
  readonly memoryEpoch: number;
  readonly pendingInvalidation?: string | null;
}

interface Snapshot {
  format: number;
  layerId: string;
  isMaster: boolean;
  ownedLayerIds: string[];
  markerCount: number;
  shapeCount: number;
  fetchedAt: number;
  serial: string;
  markerOrder: number;
  shapeOrder: number;
}

interface State extends MapCacheSession {
  revision: number;
  dataRevision: string;
  snapshot: Snapshot | null;
}

type Kind = "marker" | "shape";
interface StoredRow<T extends StoredMapRecord> {
  id: string;
  order: number;
  record: T;
}
const stores = ["control", "marker", "shape", "removed"];
const batchSize = 512;
const stateKey = "state";

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

function newGeneration(): string {
  return [...crypto.getRandomValues(new Uint32Array(4))].join("-");
}

function freshState(accountId: string): State {
  return {
    accountId,
    generation: newGeneration(),
    revision: 0,
    dataRevision: newGeneration(),
    snapshot: null,
  };
}

function sameOwner(state: MapCacheSession | undefined, session: MapCacheSession): boolean {
  return state?.accountId === session.accountId && state.generation === session.generation;
}

function clearRows(tx: IDBTransaction) {
  tx.objectStore("marker").clear();
  tx.objectStore("shape").clear();
  tx.objectStore("removed").clear();
}

function inScope(record: StoredMapRecord, layerId: string, isMaster: boolean, layers: Set<string>) {
  return isMaster ? layers.has(record.layer_id) : record.layer_id === layerId;
}

function owned(record: StoredMapRecord, kind: Kind, accountId: string): boolean {
  return (
    !!record &&
    typeof record.id === "string" &&
    !!record.id &&
    typeof record.layer_id === "string" &&
    !!record.layer_id &&
    (kind === "marker"
      ? record.user_id === undefined || record.user_id === accountId
      : record.user_id === accountId)
  );
}

function usable(row: StoredMapRecord, kind: Kind): boolean {
  if (kind === "marker") {
    const marker = row as StoredMapRecord & {
      marker_name?: unknown;
      detail?: unknown;
      latitude?: unknown;
      longitude?: unknown;
    };
    return (
      typeof marker.marker_name === "string" &&
      typeof marker.detail === "string" &&
      Number.isFinite(marker.latitude) &&
      Number.isFinite(marker.longitude)
    );
  }
  const shape = row as StoredMapRecord & {
    shape_type?: string;
    geojson?: { type?: string; geometry?: { type?: string; coordinates?: unknown } };
  };
  return (
    ["circle", "polyline", "polygon", "rectangle"].includes(shape.shape_type ?? "") &&
    shape.geojson?.type === "Feature" &&
    Array.isArray(shape.geojson.geometry?.coordinates)
  );
}

function validRows(
  rows: readonly StoredMapRecord[],
  kind: Kind,
  accountId: string,
  layerId: string,
  isMaster: boolean,
  layers: Set<string>,
) {
  return rows.every(
    (row) =>
      owned(row, kind, accountId) && inScope(row, layerId, isMaster, layers) && usable(row, kind),
  );
}

/** APIのUTC時刻（タイムゾーンなしを含む）を小数秒を丸めず比較する。 */
function timestamp(record: StoredMapRecord): string | null {
  const match = (record.updated_at ?? record.update_at)?.match(
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})?$/,
  );
  if (!match) return null;
  const seconds = Date.parse(match[1] + (match[3] ?? "Z"));
  return Number.isFinite(seconds)
    ? new Date(seconds).toISOString().slice(0, 19) + "." + (match[2] ?? "").padEnd(9, "0")
    : null;
}

async function readRows<T extends StoredMapRecord>(
  store: IDBObjectStore,
  count: number,
): Promise<T[]> {
  const rows: StoredRow<T>[] = [];
  let after: IDBKeyRange | undefined;
  while (rows.length < count) {
    const batch: StoredRow<T>[] = await request(store.getAll(after, batchSize));
    rows.push(...batch);
    if (batch.length !== batchSize) break;
    after = IDBKeyRange.lowerBound(batch[batch.length - 1]!.id, true);
  }
  // キー順は取得順と異なる。サーバーの順序・重なった地物の描画順も復元する。
  return rows.sort((a, b) => a.order - b.order).map((row) => row.record);
}

// 一回のトランザクションで公開し、ブラウザの要求キューに全件を同時投入しない。
async function replaceRows(store: IDBObjectStore, rows: readonly StoredMapRecord[]) {
  for (let start = 0; start < rows.length; start += batchSize) {
    let last!: IDBRequest<IDBValidKey>;
    const end = Math.min(start + batchSize, rows.length);
    for (let i = start; i < end; i++) {
      const record = rows[i]!;
      last = store.add({ id: record.id, order: i, record });
    }
    await request(last);
  }
}

export class MapRecordPersistence<M extends StoredMapRecord, S extends StoredMapRecord> {
  private connection?: Promise<IDBDatabase>;
  private active: MapCacheSession | null = null;
  private desiredAccount = "";
  private serial = 0;
  private observedGeneration = "";
  private observedDataRevision = "";
  private memoryEpoch = 0;
  private displayedSnapshot: string | undefined;
  private transitions: Promise<unknown> = Promise.resolve();
  private readonly live = new Set<IDBTransaction>();

  constructor(private readonly apiBase: string) {}

  private invalidationKey(session: MapCacheSession): string {
    return "geocode-web:map-invalidation:" + session.generation;
  }

  private pendingInvalidation(session: MapCacheSession): string | null {
    try {
      return localStorage.getItem(this.invalidationKey(session));
    } catch {
      return null;
    }
  }

  // サーバーで成功した一括変更・ログアウト直後にタブを閉じても旧スナップショットを読ませない。
  // IDBの削除より先に、小さい失効印だけを同期的に保存する。地物や利用者IDは含めない。
  private markInvalid(session: MapCacheSession): string | null {
    try {
      const value = newGeneration();
      localStorage.setItem(this.invalidationKey(session), value);
      return value;
    } catch {
      return null;
    }
  }

  private clearInvalidation(session: MapCacheSession, value: string | null | undefined) {
    if (!value || this.pendingInvalidation(session) !== value) return;
    try {
      localStorage.removeItem(this.invalidationKey(session));
    } catch {
      /* 不可なら次回も再取得する。 */
    }
  }

  // 別タブで確定したデータ変更を見た時だけ、既に取得したメモリ原本を失効させる。
  // 自タブの書き込み直前にも確認し、外部変更が直後のローカル編集で隠れないようにする。
  private observe(state: State) {
    if (
      state.generation !== this.observedGeneration ||
      state.dataRevision !== this.observedDataRevision
    ) {
      ++this.memoryEpoch;
      this.observedGeneration = state.generation;
      this.observedDataRevision = state.dataRevision;
    }
  }

  private commit(control: IDBObjectStore, state: State, changed: boolean) {
    this.observe(state);
    if (changed) {
      // 失敗したトランザクションと別タブの次の成功が同じ世代になるのを避ける。
      state.dataRevision = newGeneration();
      this.observedDataRevision = state.dataRevision;
    }
    state.revision++;
    control.put(state, stateKey);
  }

  private open(): Promise<IDBDatabase> {
    if (!this.connection) {
      const opening = new Promise<IDBDatabase>((resolve, reject) => {
        const backend = new URL(this.apiBase || "/", location.origin).href;
        const operation = indexedDB.open("geocode-web:map-records:" + backend, 1);
        let abandoned = false;
        operation.onupgradeneeded = () => {
          const db = operation.result;
          db.createObjectStore("control");
          db.createObjectStore("marker", { keyPath: "id" });
          db.createObjectStore("shape", { keyPath: "id" });
          db.createObjectStore("removed");
        };
        operation.onerror = () => reject(operation.error);
        operation.onblocked = () => {
          abandoned = true;
          reject(new Error("Map cache database is blocked"));
        };
        operation.onsuccess = () => {
          const db = operation.result;
          if (abandoned) {
            db.close();
            return;
          }
          db.onversionchange = () => {
            db.close();
            this.connection = undefined;
          };
          db.onclose = () => {
            this.connection = undefined;
          };
          resolve(db);
        };
      });
      this.connection = opening;
      void opening.catch(() => {
        if (this.connection === opening) this.connection = undefined;
      });
    }
    return this.connection;
  }

  private async transaction<T>(
    mode: IDBTransactionMode,
    names: string[],
    run: (tx: IDBTransaction) => Promise<T>,
    track = true,
  ): Promise<T> {
    const db = await this.open();
    const tx = db.transaction(names, mode);
    if (track) this.live.add(tx);
    const completed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("Map cache transaction was cancelled"));
    });
    // A request can fail or be cancelled before its callback has run.
    void completed.catch(() => {});
    try {
      const value = await run(tx);
      await completed;
      return value;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        /* finished */
      }
      throw error;
    } finally {
      this.live.delete(tx);
    }
  }

  private transition<T>(work: () => Promise<T>): Promise<T> {
    const next = this.transitions.then(work, work);
    this.transitions = next;
    return next;
  }

  private forget(accountId: string) {
    ++this.serial;
    this.desiredAccount = accountId;
    this.active = null;
    this.displayedSnapshot = undefined;
    for (const tx of this.live) {
      try {
        tx.abort();
      } catch {
        /* finished */
      }
    }
  }

  /** 他タブの認証変更を受けたとき、自タブの資格と処理だけを取り消す。 */
  detach(): void {
    this.forget("");
  }

  /** 認証サーバーが返したアカウントでのみ呼ぶ。古いタブのトークンでは所有者を取り戻せない。 */
  async session(accountId: string): Promise<MapCacheSession | null> {
    if (!accountId) return null;
    if (this.desiredAccount !== accountId) this.forget(accountId);
    const serial = this.serial;
    return this.transition(async () => {
      if (serial !== this.serial) return null;
      try {
        const token = await this.transaction("readwrite", stores, async (tx) => {
          const control = tx.objectStore("control");
          let state: State | undefined = await request(control.get(stateKey));
          if (serial !== this.serial) return null;
          if (this.active && !sameOwner(state, this.active)) return null;
          if (
            state?.accountId !== accountId ||
            !state.generation ||
            !Number.isSafeInteger(state.revision) ||
            typeof state.dataRevision !== "string"
          ) {
            clearRows(tx);
            state = freshState(accountId);
            control.put(state, stateKey);
          }
          return { accountId: state.accountId, generation: state.generation };
        });
        if (serial !== this.serial || !token) return null;
        this.active = token;
        return token;
      } catch {
        return null;
      }
    });
  }

  async begin(session: MapCacheSession): Promise<MapCacheTicket | null> {
    if (!this.active || !sameOwner(this.active, session)) return null;
    try {
      return await this.transaction("readonly", ["control"], async (tx) => {
        const state: State | undefined = await request(tx.objectStore("control").get(stateKey));
        if (!state || !sameOwner(state, session)) return null;
        this.observe(state);
        return {
          ...session,
          revision: state.revision,
          memoryEpoch: this.memoryEpoch,
          pendingInvalidation: this.pendingInvalidation(session),
        };
      });
    } catch {
      return null;
    }
  }

  async read(
    ticket: MapCacheTicket,
    layerId: string,
    isMaster: boolean,
    ownedLayerIds: Iterable<string>,
  ): Promise<{ markers: M[]; shapes: S[]; fetchedAt: number } | null> {
    const layers = new Set(ownedLayerIds);
    if (
      !this.active ||
      !sameOwner(this.active, ticket) ||
      !layers.has(layerId) ||
      ticket.pendingInvalidation ||
      this.pendingInvalidation(ticket)
    )
      return null;
    try {
      return await this.transaction("readonly", ["control", "marker", "shape"], async (tx) => {
        const state: State | undefined = await request(tx.objectStore("control").get(stateKey));
        const snapshot = state?.snapshot;
        if (
          !state ||
          !sameOwner(state, ticket) ||
          state.revision !== ticket.revision ||
          !snapshot ||
          snapshot.format !== 1 ||
          snapshot.layerId !== layerId ||
          snapshot.isMaster !== isMaster ||
          !Number.isFinite(snapshot.fetchedAt)
        )
          return null;
        if (
          isMaster &&
          (layers.size !== snapshot.ownedLayerIds.length ||
            !snapshot.ownedLayerIds.every((id) => layers.has(id)))
        )
          return null;
        const marker = tx.objectStore("marker"),
          shape = tx.objectStore("shape");
        const [markerCount, shapeCount] = await Promise.all([
          request(marker.count()),
          request(shape.count()),
        ]);
        if (markerCount !== snapshot.markerCount || shapeCount !== snapshot.shapeCount) return null;
        const [markers, shapes] = await Promise.all([
          readRows<M>(marker, markerCount),
          readRows<S>(shape, shapeCount),
        ]);
        if (
          markers.length !== markerCount ||
          shapes.length !== shapeCount ||
          !validRows(markers, "marker", ticket.accountId, layerId, isMaster, layers) ||
          !validRows(shapes, "shape", ticket.accountId, layerId, isMaster, layers) ||
          this.pendingInvalidation(ticket)
        )
          return null;
        this.displayedSnapshot = snapshot.serial;
        return { markers, shapes, fetchedAt: snapshot.fetchedAt };
      });
    } catch {
      return null;
    }
  }

  async save(
    ticket: MapCacheTicket,
    layerId: string,
    isMaster: boolean,
    ownedLayerIds: Iterable<string>,
    markers: readonly M[],
    shapes: readonly S[],
    fetchedAt: number,
    serverRead = true,
  ): Promise<boolean> {
    const layers = new Set(ownedLayerIds);
    if (
      !this.active ||
      !sameOwner(this.active, ticket) ||
      !Number.isFinite(fetchedAt) ||
      (ticket.pendingInvalidation ?? null) !== this.pendingInvalidation(ticket) ||
      (ticket.pendingInvalidation && !serverRead) ||
      !layers.has(layerId) ||
      !validRows(markers, "marker", ticket.accountId, layerId, isMaster, layers) ||
      !validRows(shapes, "shape", ticket.accountId, layerId, isMaster, layers)
    )
      return false;
    try {
      const saved = await this.transaction("readwrite", stores, async (tx) => {
        const control = tx.objectStore("control");
        const state: State | undefined = await request(control.get(stateKey));
        if (!state || !sameOwner(state, ticket) || state.revision !== ticket.revision) return false;
        clearRows(tx);
        await Promise.all([
          replaceRows(tx.objectStore("marker"), markers),
          replaceRows(tx.objectStore("shape"), shapes),
        ]);
        state.snapshot = {
          format: 1,
          layerId,
          isMaster,
          ownedLayerIds: isMaster ? [...layers] : [layerId],
          markerCount: markers.length,
          shapeCount: shapes.length,
          fetchedAt,
          serial: newGeneration(),
          markerOrder: markers.length,
          shapeOrder: shapes.length,
        };
        this.displayedSnapshot = state.snapshot.serial;
        this.commit(control, state, serverRead);
        return true;
      });
      if (saved) this.clearInvalidation(ticket, ticket.pendingInvalidation);
      return saved;
    } catch {
      return false;
    }
  }

  /** サーバーで確定した変更だけを受け取る。検索の結果は保存しない。 */
  async patch(
    session: MapCacheSession,
    kind: Kind,
    id: string,
    record: M | S | null,
  ): Promise<boolean> {
    if (
      !this.active ||
      !sameOwner(this.active, session) ||
      !id ||
      (record && (record.id !== id || !owned(record, kind, session.accountId)))
    )
      return false;
    try {
      return await this.transaction("readwrite", stores, async (tx) => {
        const control = tx.objectStore("control");
        const state: State | undefined = await request(control.get(stateKey));
        if (!state || !sameOwner(state, session)) return false;
        const snapshot = state.snapshot;
        if (snapshot) {
          const store = tx.objectStore(kind),
            removed = tx.objectStore("removed");
          const [old, fence]: [StoredRow<M | S> | undefined, string | undefined] =
            await Promise.all([request(store.get(id)), request(removed.get([kind, id]))]);
          const stamp = record && timestamp(record);
          const previousStamp = old ? timestamp(old.record) : fence;
          if (record && previousStamp && stamp && stamp < previousStamp) return true;
          if (record && fence === "deleted") return true;
          const belongs =
            record &&
            inScope(record, snapshot.layerId, snapshot.isMaster, new Set(snapshot.ownedLayerIds));
          if (belongs) {
            if (
              !usable(record, kind) ||
              (!old && !fence && this.displayedSnapshot !== snapshot.serial)
            ) {
              // 別タブが公開した新しい全件結果から既に消えたIDを古い通知で復活させない。
              clearRows(tx);
              state.snapshot = null;
              this.commit(control, state, true);
              return false;
            }
            const order =
              old?.order ?? (kind === "marker" ? snapshot.markerOrder++ : snapshot.shapeOrder++);
            store.put({ id, order, record });
            removed.delete([kind, id]);
          } else {
            if (old) store.delete(id);
            removed.put(record ? (stamp ?? "") : "deleted", [kind, id]);
          }
          const delta = Number(!!belongs) - Number(!!old);
          if (kind === "marker") snapshot.markerCount += delta;
          else snapshot.shapeCount += delta;
        }
        // 保存範囲に無関係の編集でも、別範囲の古い全件取得が遅れて公開されるのを防ぐ。
        this.commit(control, state, true);
        return true;
      });
    } catch {
      await this.invalidate(session);
      return false;
    }
  }

  async invalidate(session: MapCacheSession): Promise<void> {
    if (!this.active || !sameOwner(this.active, session)) return;
    const flag = this.markInvalid(session);
    try {
      await this.transaction("readwrite", stores, async (tx) => {
        const control = tx.objectStore("control");
        const state: State | undefined = await request(control.get(stateKey));
        if (!state || !sameOwner(state, session)) return;
        clearRows(tx);
        state.snapshot = null;
        this.commit(control, state, true);
      });
      this.clearInvalidation(session, flag);
    } catch {
      /* ブラウザで利用できない場合は通常のサーバー取得を使う。 */
    }
  }

  async revoke(accountId?: string): Promise<void> {
    const previous = this.active;
    const expected = accountId || this.desiredAccount;
    const flag = previous && previous.accountId === expected ? this.markInvalid(previous) : null;
    if (!expected || expected === this.desiredAccount) this.forget("");
    await this.transition(async () => {
      try {
        await this.transaction(
          "readwrite",
          stores,
          async (tx) => {
            const control = tx.objectStore("control");
            const state: State | undefined = await request(control.get(stateKey));
            if (
              !state ||
              (expected && state.accountId !== expected) ||
              (previous?.accountId === expected && !sameOwner(state, previous))
            )
              return;
            clearRows(tx);
            control.put(freshState(""), stateKey);
          },
          false,
        );
        if (previous) this.clearInvalidation(previous, flag);
      } catch {
        /* 次回の復元時にも認証済み所有者を照合する。 */
      }
    });
  }
}
