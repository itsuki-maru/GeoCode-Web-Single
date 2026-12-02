import { getMapCacheHours, isMapCacheFresh } from "./map-cache-duration";

/** 取得済みの地図原本を、認証済みの接続先・利用者に結び付けて保存する。 */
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

interface LegacySnapshot {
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
  snapshot?: LegacySnapshot | null;
  catalog: Catalog;
}

type Kind = "marker" | "shape";
interface LayerCoverage {
  id: string;
  fetchedAt: number;
  marker: number;
  shape: number;
  revision: number;
}
interface Catalog {
  master: { id: string; fetchedAt: number } | null;
  layers: LayerCoverage[];
  markerOrder: number;
  shapeOrder: number;
  // master取得・編集・一括失効より前に開始した個別GETを公開しない。
  barrier: number;
}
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

function emptyCatalog(revision: number): Catalog {
  return { master: null, layers: [], markerOrder: 0, shapeOrder: 0, barrier: revision };
}

function emptyLayer(id: string, fetchedAt: number, revision: number): LayerCoverage {
  return { id, fetchedAt, revision, marker: 0, shape: 0 };
}

function freshState(accountId: string): State {
  return {
    accountId,
    generation: newGeneration(),
    revision: 0,
    dataRevision: newGeneration(),
    catalog: emptyCatalog(0),
  };
}

function sameOwner(state: MapCacheSession | undefined, session: MapCacheSession): boolean {
  return state?.accountId === session.accountId && state.generation === session.generation;
}

function currentScope(state: State, revision: number, master: boolean, layer?: LayerCoverage) {
  // 並行した別レイヤの全件GETだけなら、元のチケットを引き続き使える。
  return (
    state.revision === revision ||
    (!master &&
      state.revision > revision &&
      state.catalog.barrier <= revision &&
      (layer?.revision ?? 0) <= revision)
  );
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

function layerRange(layer: string, after?: string) {
  // IDは文字列。配列キーは全ての文字列より後に並ぶ。
  return IDBKeyRange.bound(
    after === undefined ? [layer] : [layer, after],
    [layer, []],
    after !== undefined,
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
  layer?: string,
): Promise<T[]> {
  const rows: StoredRow<T>[] = [];
  const source = layer === undefined ? store : store.index("byLayer");
  let range = layer === undefined ? undefined : layerRange(layer);
  if ((await request(source.count(range))) !== count) throw new Error("Incomplete map cache");
  while (rows.length < count) {
    const batch: StoredRow<T>[] = await request(source.getAll(range, batchSize));
    rows.push(...batch);
    if (batch.length !== batchSize) break;
    const last = batch[batch.length - 1]!.id;
    range = layer === undefined ? IDBKeyRange.lowerBound(last, true) : layerRange(layer, last);
  }
  if (
    rows.length !== count ||
    rows.some((row) => row.id !== row.record.id || !Number.isSafeInteger(row.order))
  )
    throw new Error("Invalid map cache rows");
  // キー順は取得順と異なる。サーバーの順序・重なった地物の描画順も復元する。
  return rows.sort((a, b) => a.order - b.order).map((row) => row.record);
}

// 旧形式には全件の件数だけがある。既存レコードをコピーせず、索引から各レイヤの件数を得る。
async function migrateCoverage(tx: IDBTransaction, state: State) {
  const old = state.snapshot;
  const catalog = emptyCatalog(state.revision);
  delete state.snapshot;
  state.catalog = catalog;
  if (!old) return;
  const ids = new Set(Array.isArray(old.ownedLayerIds) ? old.ownedLayerIds : []);
  if (
    old.format === 1 &&
    Number.isFinite(old.fetchedAt) &&
    ids.size > 0 &&
    [...ids].every((id) => typeof id === "string" && !!id) &&
    ids.has(old.layerId) &&
    Number.isSafeInteger(old.markerOrder) &&
    old.markerOrder >= old.markerCount &&
    Number.isSafeInteger(old.shapeOrder) &&
    old.shapeOrder >= old.shapeCount &&
    ids.size === old.ownedLayerIds.length &&
    (old.isMaster || ids.size === 1)
  ) {
    const marker = tx.objectStore("marker"),
      shape = tx.objectStore("shape");
    const [markerCount, shapeCount, layers] = await Promise.all([
      request(marker.count()),
      request(shape.count()),
      Promise.all(
        [...ids].map(async (id) => {
          const range = layerRange(id);
          const [markers, shapes] = await Promise.all([
            request(marker.index("byLayer").count(range)),
            request(shape.index("byLayer").count(range)),
          ]);
          return {
            ...emptyLayer(id, old.fetchedAt, state.revision),
            marker: markers,
            shape: shapes,
          };
        }),
      ),
    ]);
    if (
      markerCount === old.markerCount &&
      shapeCount === old.shapeCount &&
      layers.reduce((n, l) => n + l.marker, 0) === markerCount &&
      layers.reduce((n, l) => n + l.shape, 0) === shapeCount
    ) {
      catalog.master = old.isMaster ? { id: old.layerId, fetchedAt: old.fetchedAt } : null;
      catalog.layers = layers;
      catalog.markerOrder = old.markerOrder;
      catalog.shapeOrder = old.shapeOrder;
      return;
    }
  }
  clearRows(tx);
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

// 対象レイヤ以外の行は維持する。API取得で別レイヤからの移動が判明した場合もIDは一つ。
async function replaceLayerRows(
  tx: IDBTransaction,
  kind: Kind,
  layer: LayerCoverage,
  rows: readonly StoredMapRecord[],
  coverage: Map<string, LayerCoverage>,
  catalog: Catalog,
  ticket: MapCacheTicket,
  revision: number,
) {
  const store = tx.objectStore(kind),
    removed = tx.objectStore("removed");
  const incomingIds = new Set(rows.map((row) => row.id));
  if (incomingIds.size !== rows.length) throw new Error("Duplicate map record");
  // レイヤ内に既に存在するIDはキーだけで照合し、巨大な図形本体の読み直しを避ける。
  const index = store.index("byLayer");
  let range = layerRange(layer.id);
  while (true) {
    const existing = await request(index.getAllKeys(range, batchSize));
    for (const id of existing) {
      if (typeof id !== "string") throw new Error("Invalid map record key");
      if (!incomingIds.delete(id)) {
        store.delete(id);
        // この範囲から消えたIDを、並行した別レイヤの古い取得や編集通知で復活させない。
        removed.put(revision, [kind, id]);
      }
    }
    if (existing.length < batchSize) break;
    range = layerRange(layer.id, existing[existing.length - 1] as string);
  }
  const orderKey = kind === "marker" ? "markerOrder" : "shapeOrder";
  for (let start = 0; start < rows.length; start += batchSize) {
    const batch = rows.slice(start, start + batchSize);
    await Promise.all(
      batch
        .filter((row) => incomingIds.has(row.id))
        .map(async (row) => {
          const [old, fence] = await Promise.all([
            coverage.size > 1
              ? request<StoredRow<StoredMapRecord> | undefined>(store.get(row.id))
              : undefined,
            revision > ticket.revision + 1 ? request(removed.get([kind, row.id])) : undefined,
          ]);
          if (typeof fence === "number" && fence > ticket.revision)
            throw new Error("Conflicting map record removal");
          if (old) {
            const source = coverage.get(old.record.layer_id);
            if (!source || (source.revision > ticket.revision && source.revision !== revision))
              throw new Error("Conflicting map record move");
            source[kind]--;
            source.revision = revision;
          }
          if (catalog.layers.length) removed.delete([kind, row.id]);
        }),
    );
    let last!: IDBRequest<IDBValidKey>;
    for (const row of batch) {
      last = store.put({ id: row.id, order: catalog[orderKey]++, record: row });
    }
    await request(last);
  }
  layer[kind] = rows.length;
}

export class MapRecordPersistence<M extends StoredMapRecord, S extends StoredMapRecord> {
  private connection?: Promise<IDBDatabase>;
  private active: MapCacheSession | null = null;
  private desiredAccount = "";
  private serial = 0;
  private observedGeneration = "";
  private observedDataRevision = "";
  private memoryEpoch = 0;
  private readonly displayedLayers = new Map<string, number>();
  private transitions: Promise<unknown> = Promise.resolve();
  private readonly live = new Set<IDBTransaction>();

  constructor(private readonly apiBase: string) {}

  hours(accountId: string): number {
    return getMapCacheHours(this.apiBase, accountId);
  }

  private rememberDisplayed(session: MapCacheSession, scopes: LayerCoverage[]) {
    if (!this.active || !sameOwner(this.active, session)) return;
    for (const scope of scopes)
      if ((this.displayedLayers.get(scope.id) ?? -1) < scope.revision)
        this.displayedLayers.set(scope.id, scope.revision);
  }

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
        const operation = indexedDB.open("geocode-web:map-records:" + backend, 2);
        let abandoned = false;
        operation.onupgradeneeded = (event) => {
          const db = operation.result;
          if (event.oldVersion === 0) {
            db.createObjectStore("control");
            db.createObjectStore("marker", { keyPath: "id" });
            db.createObjectStore("shape", { keyPath: "id" });
            db.createObjectStore("removed");
          }
          for (const kind of ["marker", "shape"])
            operation
              .transaction!.objectStore(kind)
              .createIndex("byLayer", ["record.layer_id", "id"]);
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
    this.displayedLayers.clear();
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
  async session(accountId: string, allowOwnerSwitch = true): Promise<MapCacheSession | null> {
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
          if (!allowOwnerSwitch && state?.accountId && state.accountId !== accountId) return null;
          if (
            state?.accountId !== accountId ||
            !state.generation ||
            !Number.isSafeInteger(state.revision) ||
            typeof state.dataRevision !== "string"
          ) {
            clearRows(tx);
            state = freshState(accountId);
            control.put(state, stateKey);
          } else if (!state.catalog) {
            await migrateCoverage(tx, state);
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
      let displayed: LayerCoverage[] = [];
      const value = await this.transaction(
        "readonly",
        ["control", "marker", "shape"],
        async (tx) => {
          const state: State | undefined = await request(tx.objectStore("control").get(stateKey));
          if (!state || !sameOwner(state, ticket)) return null;
          const { catalog } = state;
          const layer = catalog.layers.find((scope) => scope.id === layerId);
          if (!currentScope(state, ticket.revision, isMaster, layer)) return null;
          if (
            isMaster &&
            (catalog.master?.id !== layerId ||
              layers.size !== catalog.layers.length ||
              catalog.layers.some((scope) => !layers.has(scope.id)))
          )
            return null;
          const scopes = isMaster ? catalog.layers : layer ? [layer] : [];
          const fetchedAt = isMaster ? catalog.master?.fetchedAt : scopes[0]?.fetchedAt;
          // 期限切れの範囲は、大きな地物レコードを読み出す前に除外する。
          if (fetchedAt === undefined || !isMapCacheFresh(fetchedAt, this.hours(ticket.accountId)))
            return null;
          const selected = isMaster ? undefined : layerId;
          const [markers, shapes] = await Promise.all([
            readRows<M>(
              tx.objectStore("marker"),
              scopes.reduce((n, scope) => n + scope.marker, 0),
              selected,
            ),
            readRows<S>(
              tx.objectStore("shape"),
              scopes.reduce((n, scope) => n + scope.shape, 0),
              selected,
            ),
          ]);
          if (
            !validRows(markers, "marker", ticket.accountId, layerId, isMaster, layers) ||
            !validRows(shapes, "shape", ticket.accountId, layerId, isMaster, layers) ||
            this.pendingInvalidation(ticket)
          )
            return null;
          displayed = scopes;
          return { markers, shapes, fetchedAt };
        },
      );
      if (
        !value ||
        !this.active ||
        !sameOwner(this.active, ticket) ||
        this.pendingInvalidation(ticket) ||
        !isMapCacheFresh(value.fetchedAt, this.hours(ticket.accountId))
      )
        return null;
      this.rememberDisplayed(ticket, displayed);
      return value;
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
      this.hours(ticket.accountId) === 0 ||
      (ticket.pendingInvalidation ?? null) !== this.pendingInvalidation(ticket) ||
      (ticket.pendingInvalidation && !serverRead) ||
      !layers.has(layerId) ||
      !validRows(markers, "marker", ticket.accountId, layerId, isMaster, layers) ||
      !validRows(shapes, "shape", ticket.accountId, layerId, isMaster, layers)
    )
      return false;
    try {
      let displayed: LayerCoverage[] = [];
      const saved = await this.transaction("readwrite", stores, async (tx) => {
        const control = tx.objectStore("control");
        const state: State | undefined = await request(control.get(stateKey));
        if (
          !state ||
          !sameOwner(state, ticket) ||
          (ticket.pendingInvalidation ?? null) !== this.pendingInvalidation(ticket)
        )
          return false;
        const revision = state.revision + 1;
        const previousLayer = state.catalog.layers.find((scope) => scope.id === layerId);
        if (!currentScope(state, ticket.revision, isMaster, previousLayer)) return false;
        // メモリから表示しただけなら、全件保存や他レイヤの取得日時を変更しない。
        if (!serverRead) return isMaster ? state.catalog.master?.id === layerId : !!previousLayer;
        // 一括失効のIDB処理が失敗していた場合も、古い範囲を残さない。
        if (isMaster || ticket.pendingInvalidation) {
          clearRows(tx);
          state.catalog = emptyCatalog(revision);
        }
        const catalog = state.catalog;
        if (isMaster) {
          const coverage = new Map(
            [...layers].map((id) => [id, emptyLayer(id, fetchedAt, revision)]),
          );
          for (const marker of markers) coverage.get(marker.layer_id)!.marker++;
          for (const shape of shapes) coverage.get(shape.layer_id)!.shape++;
          await Promise.all([
            replaceRows(tx.objectStore("marker"), markers),
            replaceRows(tx.objectStore("shape"), shapes),
          ]);
          catalog.layers = [...coverage.values()];
          catalog.master = { id: layerId, fetchedAt };
          catalog.markerOrder = markers.length;
          catalog.shapeOrder = shapes.length;
        } else {
          const coverage = new Map(catalog.layers.map((scope) => [scope.id, scope]));
          const layer = emptyLayer(layerId, fetchedAt, revision);
          coverage.set(layerId, layer);
          await Promise.all([
            replaceLayerRows(tx, "marker", layer, markers, coverage, catalog, ticket, revision),
            replaceLayerRows(tx, "shape", layer, shapes, coverage, catalog, ticket, revision),
          ]);
          catalog.master = null;
          catalog.layers = [...coverage.values()];
        }
        // 移動元の件数を直しても、そのレイヤ全体をこのタブが確認したことにはならない。
        displayed = isMaster
          ? catalog.layers
          : catalog.layers.filter((scope) => scope.id === layerId);
        // 書き込み中に他の画面でキャッシュが無効になった場合は行の変更も取り消す。
        if (this.hours(ticket.accountId) === 0) {
          tx.abort();
          return false;
        }
        this.commit(control, state, true);
        return true;
      });
      if (saved) {
        // 容量不足などで取り消された書き込みの世代を、別タブの次の確定と取り違えない。
        this.rememberDisplayed(ticket, displayed);
        this.clearInvalidation(ticket, ticket.pendingInvalidation);
      }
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
    if (this.hours(session.accountId) === 0) {
      await this.invalidate(session);
      return false;
    }
    try {
      return await this.transaction("readwrite", stores, async (tx) => {
        const control = tx.objectStore("control");
        const state: State | undefined = await request(control.get(stateKey));
        if (!state || !sameOwner(state, session)) return false;
        const catalog = state.catalog;
        if (catalog.layers.length) {
          const store = tx.objectStore(kind),
            removed = tx.objectStore("removed");
          const [old, fence]: [StoredRow<M | S> | undefined, string | number | undefined] =
            await Promise.all([request(store.get(id)), request(removed.get([kind, id]))]);
          const stamp = record && timestamp(record);
          const previousStamp = old
            ? timestamp(old.record)
            : typeof fence === "string"
              ? fence
              : null;
          if (record && previousStamp && stamp && stamp < previousStamp) return true;
          if (record && fence === "deleted") return true;
          const destination =
            record && catalog.layers.find((scope) => scope.id === record.layer_id);
          if (record && destination) {
            if (
              !usable(record, kind) ||
              typeof fence === "number" ||
              (!old && !fence && this.displayedLayers.get(destination.id) !== destination.revision)
            ) {
              // 別タブが公開した新しい全件結果から既に消えたIDを古い通知で復活させない。
              clearRows(tx);
              state.catalog = emptyCatalog(state.revision + 1);
              this.commit(control, state, true);
              return false;
            }
            const order =
              old?.order ?? (kind === "marker" ? catalog.markerOrder++ : catalog.shapeOrder++);
            store.put({ id, order, record });
            removed.delete([kind, id]);
          } else {
            if (old) store.delete(id);
            removed.put(record ? (stamp ?? "") : "deleted", [kind, id]);
          }
          if (old?.record.layer_id !== destination?.id) {
            const source = old && catalog.layers.find((scope) => scope.id === old.record.layer_id);
            if (source) source[kind]--;
            if (destination) destination[kind]++;
          }
        }
        // 保存範囲に無関係の編集でも、別範囲の古い全件取得が遅れて公開されるのを防ぐ。
        if (this.hours(session.accountId) === 0) {
          tx.abort();
          return false;
        }
        catalog.barrier = state.revision + 1;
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
        state.catalog = emptyCatalog(state.revision + 1);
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
