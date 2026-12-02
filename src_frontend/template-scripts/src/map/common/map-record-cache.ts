export interface LayerRecord {
  id: string;
  layer_id: string;
}
export interface RecordOwnership {
  accountId: string;
  layerIds: ReadonlySet<string>;
  refreshLayerIds?: () => Promise<ReadonlySet<string> | null>;
  /** 完全な範囲を取り直す。進行中の同じ取得は引き続き共有できる。 */
  refreshScope?: boolean;
  /** 0時間で取得した原本は表示・編集専用。設定が延長されても過去の取得には適用しない。 */
  cacheResult?: boolean;
  pair?: MapReadPair;
}

/** 強制再取得した2種類を両方検証してから、それぞれの原本を更新する。 */
export class MapReadPair {
  private ready = 0;
  private finish!: (ok: boolean) => void;
  private readonly result = new Promise<boolean>((resolve) => {
    this.finish = resolve;
  });

  constructor(signal?: AbortSignal) {
    if (!signal) return;
    const cancel = () => this.cancel();
    if (signal.aborted) cancel();
    else {
      signal.addEventListener("abort", cancel, { once: true });
      void this.result.then(() => signal.removeEventListener("abort", cancel));
    }
  }

  arrive() {
    if (++this.ready === 2) this.finish(true);
    return this.result;
  }

  cancel() {
    this.finish(false);
  }
}
interface Scope {
  ids: Set<string>;
  loaded: boolean;
  ownedLayers?: ReadonlySet<string>;
  fetchedAt?: number;
  reusable?: boolean;
  generation: number;
  touched: number;
  promise?: Promise<boolean>;
  controller?: AbortController;
  readers: number;
}
// ID ごとに一つの正規レコードを持ち、正常に空と判定された範囲も含め、範囲には ID だけを保持する。
export class MapRecordCache<T extends LayerRecord> {
  readonly records = new Map<string, T>();
  private scopes = new Map<string, Scope>();
  private changes = new Map<string, { revision: number; record: T | null }>();
  private revision = 0;
  private epoch = 0;
  private serial = 0;
  private account = "";
  private active = "all";
  private pending = 0;
  private accountEpoch = 0;
  private leases = new Map<string, number>();
  private removed = new Set<string>();
  private readSequence = 0;
  /** 読み込み済み地物と、その属性データを同じ世代へ結び付ける。 */
  get dataRevision() {
    return this.revision;
  }
  private observed = new Map<string, { sequence: number; deleted: boolean }>();
  get generation() {
    return this.accountEpoch;
  }
  get accountId() {
    return this.account;
  }
  get invalidationEpoch() {
    return this.epoch;
  }
  hasLoadedScope(layerId: string, all: boolean) {
    return !!(this.scopes.get(this.key(layerId, all))?.loaded || this.scopes.get("all")?.loaded);
  }
  fetchedAt(layerId: string, all: boolean, reusableOnly = false) {
    const scope = this.scopes.get(this.key(layerId, all));
    const complete = scope?.loaded ? scope : this.scopes.get("all");
    return complete?.loaded && (!reusableOnly || complete.reusable !== false)
      ? (complete.fetchedAt ?? null)
      : null;
  }
  setFetchedAt(layerId: string, all: boolean, fetchedAt: number) {
    this.scope(this.key(layerId, all)).fetchedAt = fetchedAt;
  }
  canRestoreScope(layerId: string, all: boolean) {
    const scope = this.scopes.get(this.key(layerId, all));
    return (
      !!this.account && !scope?.promise && !(all ? this.pending : this.scopes.get("all")?.promise)
    );
  }
  isReadingScope(layerId: string, all: boolean) {
    return !!this.scopes.get(this.key(layerId, all))?.promise;
  }
  checkOwnedLayers(ownedLayers: ReadonlySet<string>) {
    const aggregate = this.scopes.get("all");
    const previous = aggregate?.ownedLayers;
    if (
      aggregate?.loaded &&
      previous &&
      (previous.size !== ownedLayers.size || [...previous].some((id) => !ownedLayers.has(id)))
    ) {
      aggregate.loaded = false;
    }
  }
  restoreScope(layerId: string, all: boolean, records: T[], ownedLayers?: ReadonlySet<string>) {
    if (!this.canRestoreScope(layerId, all)) return false;
    const key = this.key(layerId, all);
    const scope = this.scope(key);
    if (scope.loaded) return true;
    const ids = new Set<string>();
    for (const saved of records) {
      if (this.removed.has(saved.id)) continue;
      const previous = this.records.get(saved.id);
      const record = this.older(saved, previous) ? previous! : saved;
      if (previous && previous.layer_id !== record.layer_id)
        this.scopes.get(this.key(previous.layer_id, false))?.ids.delete(record.id);
      this.records.set(record.id, record);
      if (this.matches(record, key)) ids.add(record.id);
    }
    // 以前の取得範囲から削除された地物を、単体参照でも返さない。
    for (const id of all ? this.records.keys() : scope.ids) {
      const previous = this.records.get(id);
      if (previous && this.matches(previous, key) && !ids.has(id)) {
        this.records.delete(id);
        this.scopes.get("all")?.ids.delete(id);
        this.scopes.get(this.key(previous.layer_id, false))?.ids.delete(id);
      }
    }
    scope.ids = ids;
    if (all) {
      scope.ownedLayers = ownedLayers;
      // 全件を基準に、必要になったレイヤの所属IDを再構成する。
      for (const other of this.scopes.values()) {
        if (other !== scope) {
          other.loaded = false;
          other.ids.clear();
        }
      }
    }
    scope.loaded = true;
    scope.reusable = true;
    ++this.revision;
    return true;
  }
  private stamp(record: T | undefined): bigint | null {
    const value = record as (T & { updated_at?: string; update_at?: string }) | undefined;
    const text = value?.updated_at ?? value?.update_at;
    const parts = text?.match(
      /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})?$/,
    );
    if (!parts) return null;
    const base = Date.parse(parts[1] + (parts[3] ?? "Z"));
    return Number.isFinite(base)
      ? BigInt(base) * 1000000n + BigInt((parts[2] ?? "").padEnd(9, "0"))
      : null;
  }
  private older(record: T, previous: T | undefined) {
    const before = this.stamp(previous),
      after = this.stamp(record);
    return before !== null && after !== null && after < before;
  }
  private key(layerId: string, all: boolean) {
    return all ? "all" : "layer:" + layerId;
  }
  private matches(record: T, key: string) {
    return key === "all" || record.layer_id === key.slice(6);
  }
  setAccount(account: string) {
    if (account === this.account) return false;
    this.reset();
    this.account = account;
    return true;
  }
  setActive(layerId: string, all: boolean) {
    this.active = this.key(layerId, all);
  }
  retainScope(layerId: string, all: boolean): () => void {
    const key = this.key(layerId, all),
      epoch = this.accountEpoch;
    this.scope(key);
    this.leases.set(key, (this.leases.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released || epoch !== this.accountEpoch) return;
      released = true;
      const count = (this.leases.get(key) ?? 1) - 1;
      if (count) this.leases.set(key, count);
      else this.leases.delete(key);
      this.prune();
    };
  }
  private scope(key: string) {
    let scope = this.scopes.get(key);
    if (!scope) {
      scope = { ids: new Set(), loaded: false, generation: 0, touched: ++this.serial, readers: 0 };
      this.scopes.set(key, scope);
    }
    scope.touched = ++this.serial;
    return scope;
  }
  private cached(key: string) {
    const own = this.scope(key);
    if (own.loaded && own.reusable !== false) return true;
    const all = this.scopes.get("all");
    if (key !== "all" && all?.loaded && all.reusable !== false) {
      own.ids = new Set(
        [...all.ids].filter((id) => {
          const record = this.records.get(id);
          return record && this.matches(record, key);
        }),
      );
      own.loaded = true;
      own.reusable = true;
      own.fetchedAt = all.fetchedAt;
      return true;
    }
    return false;
  }
  getRecords(layerId: string, all: boolean): T[] {
    const key = this.key(layerId, all);
    const scope = this.scopes.get(key);
    const ids = scope?.loaded ? scope.ids : this.records.keys();
    const result: T[] = [];
    for (const id of ids) {
      const record = this.records.get(id);
      if (record && this.matches(record, key)) result.push(record);
    }
    return result;
  }
  upsert(record: T) {
    if (this.removed.has(record.id) || this.older(record, this.records.get(record.id)))
      return false;
    this.records.set(record.id, record);
    this.changes.set(record.id, { revision: ++this.revision, record });
    for (const [key, scope] of this.scopes) {
      if (this.matches(record, key)) scope.ids.add(record.id);
      else scope.ids.delete(record.id);
    }
    // 移動済み・新規のレコードは保持するが、移動先全体を取得済みとはみなさない。
    if (![...this.scopes.values()].some((scope) => scope.ids.has(record.id)))
      this.scope("layer:" + record.layer_id).ids.add(record.id);
    if (!this.pending) this.changes.clear();
    return true;
  }
  remove(id: string) {
    this.removed.add(id);
    this.records.delete(id);
    this.changes.set(id, { revision: ++this.revision, record: null });
    for (const scope of this.scopes.values()) scope.ids.delete(id);
    if (!this.pending) this.changes.clear();
  }
  invalidate() {
    ++this.revision;
    ++this.epoch;
    for (const scope of this.scopes.values()) {
      ++scope.generation;
      scope.loaded = false;
      scope.fetchedAt = undefined;
      scope.controller?.abort();
      scope.promise = undefined;
      scope.controller = undefined;
    }
  }
  reset() {
    ++this.accountEpoch;
    this.leases.clear();
    this.removed.clear();
    this.invalidate();
    this.scopes.clear();
    this.records.clear();
    this.changes.clear();
    this.observed.clear();
  }
  private prune() {
    // 表示中の範囲は、キャッシュの上限を超えても保持する。
    const inactive = [...this.scopes]
      .filter(
        ([key, scope]) =>
          key !== this.active &&
          !(key === "all" && scope.loaded) &&
          !scope.promise &&
          !this.leases.has(key),
      )
      .sort((a, b) => a[1].touched - b[1].touched);
    while (this.scopes.size > 8 && inactive.length) this.scopes.delete(inactive.shift()![0]);
    const all = this.scopes.get("all");
    if (all?.loaded && all.ids.size === this.records.size) return;
    const retained = new Set<string>();
    for (const scope of this.scopes.values()) for (const id of scope.ids) retained.add(id);
    for (const id of this.changes.keys()) retained.add(id);
    for (const id of this.records.keys())
      if (!retained.has(id)) {
        this.records.delete(id);
        if (!this.pending) this.observed.delete(id);
      }
  }
  // 編集地図が既に利用している通信は共有し、別画面の最後の要求が消えた通信だけを止める。
  private waitForRead(scope: Scope, signal?: AbortSignal): Promise<boolean> {
    const pending = scope.promise!;
    ++scope.readers;
    if (!signal) return pending;
    return new Promise((resolve) => {
      const cancel = () => {
        if (scope.promise === pending && --scope.readers === 0) {
          scope.controller?.abort();
          scope.promise = undefined;
        }
        resolve(false);
      };
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });
      void pending.then((loaded) => {
        signal.removeEventListener("abort", cancel);
        resolve(loaded);
      });
    });
  }
  async load(
    layerId: string,
    all: boolean,
    read: (signal: AbortSignal) => Promise<T[]>,
    force = false,
    ownership?: RecordOwnership,
    readerSignal?: AbortSignal,
  ) {
    if (readerSignal?.aborted) return false;
    const key = this.key(layerId, all);
    if (!force && !ownership?.refreshScope && this.cached(key)) {
      this.prune();
      return true;
    }
    const scope = this.scope(key);
    if (!force && scope.promise) return this.waitForRead(scope, readerSignal);
    if (force) {
      ++scope.generation;
      scope.controller?.abort();
    }
    const generation = scope.generation,
      epoch = this.epoch,
      revision = this.revision;
    const sequence = ++this.readSequence;
    const controller = new AbortController();
    if (ownership?.pair) {
      const pair = ownership.pair;
      controller.signal.addEventListener("abort", () => pair.cancel(), { once: true });
    }
    scope.readers = 0;
    scope.controller = controller;
    this.pending++;
    const promise = Promise.resolve().then(async () => {
      try {
        const response = await read(controller.signal);
        if (controller.signal.aborted || epoch !== this.epoch || generation !== scope.generation)
          return false;
        if (ownership) {
          if (this.account !== ownership.accountId) return false;
          const valid = (record: T) =>
            !!record?.id &&
            ownership.layerIds.has(record.layer_id) &&
            this.matches(record, key) &&
            (!("user_id" in record) || record.user_id === ownership.accountId);
          if (!response.every(valid)) {
            if (
              !all ||
              !ownership.refreshLayerIds ||
              !response.some(
                (record) => record?.layer_id && !ownership.layerIds.has(record.layer_id),
              )
            )
              return false;
            const refreshed = await ownership.refreshLayerIds();
            if (
              !refreshed ||
              controller.signal.aborted ||
              epoch !== this.epoch ||
              generation !== scope.generation
            )
              return false;
            ownership.layerIds = refreshed;
            if (!response.every(valid)) return false;
          }
        }
        if (ownership?.pair) {
          if (
            !(await ownership.pair.arrive()) ||
            controller.signal.aborted ||
            epoch !== this.epoch ||
            generation !== scope.generation
          )
            return false;
        }
        const incoming = new Map(response.map((record) => [record.id, record]));
        // この GET の通信中に成功した書き込みを、削除も含めて再適用する。
        for (const [id, change] of this.changes)
          if (change.revision > revision) {
            if (change.record && this.matches(change.record, key)) incoming.set(id, change.record);
            else incoming.delete(id);
          }
        // 後続の範囲読み取りで、より新しいレコードや削除がすでに判明している場合がある。
        for (const [id, observed] of this.observed)
          if (observed.sequence > sequence) {
            const record = this.records.get(id);
            if (!observed.deleted && record && this.matches(record, key)) incoming.set(id, record);
            else incoming.delete(id);
          }
        // masterから未展開のレイヤを再取得した場合も、サーバーで消えたIDを除く。
        // 通信が成功するまでは、期限切れの全件からレイヤ配列を作らない。
        const priorIds =
          key !== "all" && !scope.loaded && this.scopes.get("all")?.loaded
            ? this.records.keys()
            : scope.ids;
        for (const id of priorIds)
          if (!incoming.has(id)) {
            const record = this.records.get(id);
            if (
              record &&
              this.matches(record, key) &&
              (this.observed.get(id)?.sequence ?? 0) <= sequence
            ) {
              this.records.delete(id);
              this.observed.set(id, { sequence, deleted: true });
              for (const other of this.scopes.values()) other.ids.delete(id);
            }
          }
        for (const [id, candidate] of incoming) {
          const previous = this.records.get(id);
          const record = this.older(candidate, previous) ? previous! : candidate;
          if (!this.matches(record, key)) {
            incoming.delete(id);
            continue;
          }
          incoming.set(id, record);
          if (!this.matches(record, key)) throw Error("Unexpected layer in map response");
          this.records.set(id, record);
          this.removed.delete(id);
          if ((this.observed.get(id)?.sequence ?? 0) <= sequence)
            this.observed.set(id, { sequence, deleted: false });
          for (const [otherKey, other] of this.scopes) {
            if (other === scope || !other.loaded) continue;
            if (this.matches(record, otherKey)) other.ids.add(id);
            else other.ids.delete(id);
          }
        }
        const fetchedAt = Date.now();
        if (key === "all") {
          scope.ownedLayers = ownership?.layerIds;
          for (const [otherKey, other] of this.scopes)
            if (other !== scope && other.loaded) {
              other.fetchedAt = fetchedAt;
              other.reusable = ownership?.cacheResult !== false;
              other.ids = new Set(
                [...incoming.values()].filter((r) => this.matches(r, otherKey)).map((r) => r.id),
              );
            }
        } else if (force || ownership?.refreshScope) {
          const allScope = this.scopes.get("all");
          if (allScope) allScope.loaded = false;
        }
        scope.ids = new Set(incoming.keys());
        scope.loaded = true;
        scope.reusable = ownership?.cacheResult !== false;
        scope.fetchedAt = fetchedAt;
        ++this.revision;
        return true;
      } catch {
        return false;
      } finally {
        ownership?.pair?.cancel();
        this.pending--;
        if (scope.promise === promise) {
          scope.promise = undefined;
          scope.controller = undefined;
        }
        if (!this.pending) {
          this.changes.clear();
          this.observed.clear();
        }
        this.prune();
      }
    });
    scope.promise = promise;
    return this.waitForRead(scope, readerSignal);
  }
}

// ローカルのテキスト編集では、省略可能な二つの AND 条件で文字列をそのまま部分一致検索し、前後の空白は除去しない。
// データベースと JavaScript では大小文字の扱いが異なる場合があるため、未変更のテキストはサーバーの結果を保持する。
export function matchesMapSearch(fields: Array<string | null | undefined>, terms: string[]) {
  const values = fields.map((value) => (value ?? "").toLowerCase());
  return terms.every((term) => !term || values.some((value) => value.includes(term.toLowerCase())));
}

export class MapSearchMatches {
  readonly records = new Map<string, { layerId: string; fields: string[] }>();
  readonly ids: Set<string>;

  constructor(records: Iterable<readonly [string, string, string[]]>, ids: Iterable<string>) {
    this.ids = new Set(ids);
    for (const [id, layerId, fields] of records) this.records.set(id, { layerId, fields });
  }

  matches(id: string, layerId: string, fields: string[], terms: string[]) {
    const previous = this.records.get(id);
    if (
      previous?.layerId === layerId &&
      previous.fields.every((value, index) => value === fields[index])
    )
      return this.ids.has(id);
    // サーバーで一致した図形が、クエリ実行後に正規キャッシュへ読み込まれる場合がある。
    const matched = (!previous && this.ids.has(id)) || matchesMapSearch(fields, terms);
    this.records.set(id, { layerId, fields });
    if (matched) this.ids.add(id);
    else this.ids.delete(id);
    return matched;
  }
}
