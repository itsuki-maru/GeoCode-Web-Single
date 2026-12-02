import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStandaloneLayerLoader } from "../src/map/common/standalone-layer-cache";
import { setMapCacheHours } from "../src/map/common/map-cache-duration";
import { MapRecordPersistence } from "../src/map/common/map-record-persistence";

const accountId = "owner";
const layer = (id: string) => ({
  id,
  user_id: accountId,
  layer_name: id,
  is_master: id === "master",
  marker_icon_id: null,
  marker_icon_filename: null,
});
const layers = { master: layer("master"), L: layer("L") };
const token = { accountId, generation: "first" };
const ticket = { ...token, revision: 1, memoryEpoch: 0 };
const marker = {
  id: "M",
  layer_id: "L",
  latitude: 35,
  longitude: 139,
  marker_name: "marker",
  detail: "",
};
const store = MapRecordPersistence.prototype;
let loader: ReturnType<typeof createStandaloneLayerLoader> | undefined;
function open() {
  loader = createStandaloneLayerLoader({ tileVisibilityAccountId: accountId, layers });
  return loader;
}
const signal = () => new AbortController().signal;
const get = vi.fn<typeof fetch>();
const originalNavigation = Object.getOwnPropertyDescriptor(performance, "getEntriesByType");

beforeEach(() => {
  localStorage.setItem("geocode-web:map-account:" + location.origin + "/", accountId);
  vi.spyOn(store, "session").mockResolvedValue(token);
  vi.spyOn(store, "begin").mockResolvedValue(ticket);
  vi.spyOn(store, "read").mockResolvedValue(null);
  vi.spyOn(store, "save").mockResolvedValue(true);
  get
    .mockReset()
    .mockImplementation(async (path) =>
      Response.json(String(path).startsWith("/shapes") ? [] : { M: marker }),
    );
  vi.stubGlobal("fetch", get);
});
afterEach(() => {
  loader?.dispose();
  loader = undefined;
  localStorage.clear();
  if (originalNavigation)
    Object.defineProperty(performance, "getEntriesByType", originalNavigation);
  else Reflect.deleteProperty(performance, "getEntriesByType");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("直接開いた別画面地図", () => {
  it("空を含む取得済みグループでは地物APIを呼ばない", async () => {
    vi.mocked(store.read)
      .mockResolvedValueOnce({ markers: [marker], shapes: [], fetchedAt: 42 })
      .mockResolvedValueOnce({ markers: [], shapes: [], fetchedAt: 42 });
    const load = open();
    expect(await load("L", signal())).toEqual({
      markers: { M: marker },
      shapes: [],
      fetchedAt: 42,
    });
    expect(await load("master", signal())).toEqual({ markers: {}, shapes: [], fetchedAt: 42 });
    expect(store.read).toHaveBeenLastCalledWith(ticket, "master", false, new Set(["master", "L"]));
    expect(get).not.toHaveBeenCalled();
  });

  it("欠けたグループを2API各1回で取得し、取得前の世代で保存する", async () => {
    expect(await open()("L", signal())).toEqual({
      markers: { M: marker },
      shapes: [],
      fetchedAt: expect.any(Number),
    });
    expect(get.mock.calls.map(([url]) => String(url))).toEqual([
      "/marker/read/all?layer=L&is_master=false",
      "/shapes?layer_id=L&is_master=false",
    ]);
    expect(store.save).toHaveBeenCalledWith(
      ticket,
      "L",
      false,
      new Set(["master", "L"]),
      [marker],
      [],
      expect.any(Number),
    );
  });

  it("片側の失敗を保存せず同じレイヤを再試行できる", async () => {
    get
      .mockResolvedValueOnce(Response.json({ M: marker }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    const load = open();
    await expect(load("L", signal())).rejects.toThrow();
    expect(store.save).not.toHaveBeenCalled();
    expect(await load("L", signal())).toEqual({
      markers: { M: marker },
      shapes: [],
      fetchedAt: expect.any(Number),
    });
  });

  it("ブラウザ更新では成功したレイヤごとに一度だけ再取得する", async () => {
    Object.defineProperty(performance, "getEntriesByType", {
      configurable: true,
      value: () => [{ type: "reload" }],
    });
    vi.mocked(store.read).mockResolvedValue({ markers: [marker], shapes: [], fetchedAt: 42 });
    const load = open();
    await load("L", signal());
    expect(store.read).not.toHaveBeenCalled();
    await load("L", signal());
    expect(get).toHaveBeenCalledTimes(2);
    get.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json([]));
    await load("master", signal());
    expect(store.read).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(4);
  });

  it("未所有レイヤと、別の所有者で返った図形を受け付けない", async () => {
    const load = open();
    await expect(load("other", signal())).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
    get
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json([{ id: "S", layer_id: "L", user_id: "different" }]));
    await expect(load("L", signal())).rejects.toThrow();
    expect(store.save).not.toHaveBeenCalled();
  });

  it("遅れて開いた別アカウントの地図が現在の所有者や地物を上書きしない", async () => {
    const key = "geocode-web:map-account:" + location.origin + "/";
    localStorage.setItem(key, "different");
    get.mockResolvedValueOnce(Response.json({ id: "different" }));
    await expect(open()("L", signal())).rejects.toThrow("地図の利用者が変更");
    expect(get.mock.calls.map(([path]) => path)).toEqual(["/account/auth"]);
    expect(localStorage.getItem(key)).toBe("different");
    expect(store.session).not.toHaveBeenCalled();
    expect(store.begin).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });

  it("Cookieの利用者が一致しても他アカウントの保存領域を保全する", async () => {
    const key = "geocode-web:map-account:" + location.origin + "/";
    localStorage.setItem(key, "different");
    get.mockResolvedValueOnce(Response.json({ id: accountId }));
    expect(await open()("L", signal())).toEqual({
      markers: { M: marker },
      shapes: [],
      fetchedAt: expect.any(Number),
    });
    expect(localStorage.getItem(key)).toBe("different");
    expect(store.session).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });

  it("初回は認証を共有し、確認中に別のタブが選んだ所有者を保持する", async () => {
    const key = "geocode-web:map-account:" + location.origin + "/";
    localStorage.removeItem(key);
    let confirm!: (response: Response) => void;
    get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          confirm = resolve;
        }),
    );
    const load = open();
    const requests = Promise.allSettled([load("master", signal()), load("L", signal())]);
    localStorage.setItem(key, "different");
    confirm(Response.json({ id: accountId }));
    expect((await requests).map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(key)).toBe("different");
    expect(store.session).not.toHaveBeenCalled();
  });

  it("初回の認証に成功してもIndexedDBで他の所有者を置き換えない", async () => {
    localStorage.clear();
    get.mockResolvedValueOnce(Response.json({ id: accountId }));
    await open()("L", signal());
    expect(store.session).toHaveBeenCalledWith(accountId, false);
    expect(localStorage.getItem("geocode-web:map-account:" + location.origin + "/")).toBe(
      accountId,
    );
  });

  it("別タブがアカウントを切り替えた場合は到着した結果を保存・表示しない", async () => {
    let returned!: (response: Response) => void;
    get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          returned = resolve;
        }),
    );
    const result = open()("L", signal());
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    localStorage.setItem("geocode-web:map-account:" + location.origin + "/", "different");
    returned(Response.json({ M: marker }));
    await expect(result).rejects.toThrow();
    expect(store.save).not.toHaveBeenCalled();
  });

  it("IndexedDBが使えない場合も認証済みレイヤの地物を取得できる", async () => {
    vi.mocked(store.session).mockResolvedValue(null);
    expect(await open()("L", signal())).toEqual({
      markers: { M: marker },
      shapes: [],
      fetchedAt: expect.any(Number),
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(store.save).not.toHaveBeenCalled();
  });

  it("取得中に別タブが編集を確定した場合は新しい原本を表示する", async () => {
    const edited = { ...marker, marker_name: "edited" };
    vi.mocked(store.begin)
      .mockResolvedValueOnce(ticket)
      .mockResolvedValueOnce({ ...ticket, revision: 2 });
    vi.mocked(store.read)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ markers: [edited], shapes: [], fetchedAt: 43 });
    vi.mocked(store.save).mockResolvedValue(false);
    expect(await open()("L", signal())).toEqual({
      markers: { M: edited },
      shapes: [],
      fetchedAt: 43,
    });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("0時間では地物を端末に保存せず、設定を延長した後の要求から再び保存する", async () => {
    setMapCacheHours("/", accountId, 0);
    const load = open();
    for (let n = 0; n < 2; n++) expect((await load("L", signal())).fetchedAt).toBeUndefined();
    expect(get).toHaveBeenCalledTimes(4);
    expect(store.session).not.toHaveBeenCalled();
    expect(store.read).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
    setMapCacheHours("/", accountId, 2);
    expect((await load("L", signal())).fetchedAt).toEqual(expect.any(Number));
    expect(store.save).toHaveBeenCalledOnce();
  });
});
