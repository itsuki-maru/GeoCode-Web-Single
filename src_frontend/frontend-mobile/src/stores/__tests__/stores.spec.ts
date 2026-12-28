import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  delete: vi.fn(),
}));
const axiosGet = vi.hoisted(() => vi.fn());

vi.mock("@/axiosClient", () => ({ default: api }));
vi.mock("axios", () => ({ default: { get: axiosGet } }));

import { useApplicationInitStore } from "@/stores/appInits";
import { useAuthStore } from "@/stores/auth";
import { useImageStore } from "@/stores/images";
import { useLayersStore } from "@/stores/layers";
import { useMapObjectStore } from "@/stores/mapobjects";
import { useMarkerIconStore } from "@/stores/markerIcons";
import { useShapeStore } from "@/stores/shapes";

const marker = (id: string) => ({
  id,
  layer_id: "layer-1",
  marker_name: `marker-${id}`,
  latitude: 35,
  longitude: 139,
  detail: "detail",
  update_at: "2026-01-01T00:00:00.000Z",
});

const shape = (id: string) => ({
  id,
  layer_id: "layer-1",
  name: `shape-${id}`,
  geojson: { type: "Feature", geometry: { type: "Point", coordinates: [139, 35] }, properties: {} },
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
});

beforeEach(() => {
  setActivePinia(createPinia());
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("認証・アプリケーション初期化ストア", () => {
  it("現在のユーザーをログアウト状態にする", () => {
    const store = useAuthStore();
    expect(store.isAuthenticated).toBe(true);
    store.beginReauthentication();
    expect(store.isReauthenticationPending).toBe(true);
    store.beginTokenRotation();
    expect(store.isTokenRotationPending).toBe(true);
    store.endTokenRotation();
    expect(store.isTokenRotationPending).toBe(false);
    store.beginTokenRotation();
    store.logout();
    expect(store.isAuthenticated).toBe(false);
    expect(store.isReauthenticationPending).toBe(false);
    expect(store.isTokenRotationPending).toBe(false);
    store.login();
    expect(store.isAuthenticated).toBe(true);
  });

  it("Cookie更新中の状態は同一アカウントでだけ維持する", () => {
    const store = useAuthStore();
    store.setAccount("account-a");
    store.beginTokenRotation();
    store.setAccount("account-a");
    expect(store.isTokenRotationPending).toBe(true);
    store.setAccount("account-b");
    expect(store.isTokenRotationPending).toBe(false);
  });

  it("アプリケーション初期化状態をクリアする", () => {
    const store = useApplicationInitStore();
    store.appInitData = {
      appTitle: "temporary",
      maxUploadFileSizeMb: 500,
      allowUserAccountCreate: true,
      allowUserUpdatePassword: true,
      allowOrigins: "*",
      passkeyEnabled: true,
      passkeyOrigin: "https://example.com",
    };
    store.clear();
    expect(store.appInitData).toEqual({
      appTitle: "",
      maxUploadFileSizeMb: 100,
      allowUserAccountCreate: false,
      allowUserUpdatePassword: false,
      allowOrigins: "",
      passkeyEnabled: false,
      passkeyOrigin: null,
    });
  });

  it("アプリケーション初期化APIの項目を状態へ変換する", async () => {
    axiosGet.mockResolvedValue({
      data: {
        app_title: "GeoCode",
        max_upload_file_size_mb: 500,
        allow_user_account_create: true,
        allow_user_update_password: false,
        allow_origins: "https://example.com",
        passkey_enabled: true,
        passkey_origin: "https://example.com",
      },
    });
    const store = useApplicationInitStore();
    await store.init();
    expect(store.appInitData).toEqual({
      appTitle: "GeoCode",
      maxUploadFileSizeMb: 500,
      allowUserAccountCreate: true,
      allowUserUpdatePassword: false,
      allowOrigins: "https://example.com",
      passkeyEnabled: true,
      passkeyOrigin: "https://example.com",
    });
  });

  it.each([undefined, 50, 100.5, "500", null, Number.MAX_SAFE_INTEGER, 2 ** 33 - 6])(
    "アップロード上限が未設定・不正な場合は100 MiBを使う（%s）",
    async (value) => {
      axiosGet.mockResolvedValue({ data: { max_upload_file_size_mb: value } });
      const store = useApplicationInitStore();
      await store.init();
      expect(store.appInitData.maxUploadFileSizeMb).toBe(100);
    },
  );

  it("初期化に失敗してもアップロードの既定値を使える", async () => {
    axiosGet.mockRejectedValue(new Error("offline"));
    const store = useApplicationInitStore();
    expect(await store.init()).toBe(false);
    expect(store.appInitData.maxUploadFileSizeMb).toBe(100);
  });

  it("初期化応答が壊れていたら起動せず、再取得時の機能設定を反映する", async () => {
    const data = { app_title: "GeoCode", allow_origins: location.origin };
    axiosGet
      .mockResolvedValueOnce({ data: "<html></html>" })
      .mockResolvedValueOnce({ data: { ...data, capabilities: { offline: "false" } } })
      .mockResolvedValueOnce({ data: { ...data, capabilities: { offline: true } } });
    const store = useApplicationInitStore();
    expect(await store.init()).toBe(false);
    expect(await store.init()).toBe(false);
    expect(await store.init()).toBe(true);
    expect(store.appInitData.capabilities?.offline).toBe(true);
  });
});

describe("地図オブジェクトストア", () => {
  it("APIデータを変換してフィルターをリセットしID降順に並べる", async () => {
    api.get.mockResolvedValue({ data: { a: marker("a"), b: marker("b") } });
    const store = useMapObjectStore();
    store.filteredShapeIds = ["old-shape"];
    await store.initList();
    expect([...store.mapObjectList.keys()]).toEqual(["b", "a"]);
    expect(store.filteredShapeIds).toBeNull();
    expect(store.getById("a").marker_name).toBe("marker-a");
  });

  it("API成功後に既存オブジェクトをローカルで更新する", async () => {
    api.put.mockResolvedValue({ data: {} });
    const store = useMapObjectStore();
    store.addMapObject(marker("a"));
    const updated = await store.updateMapObject("a", "renamed", "new detail", "layer-2");
    expect(api.put).toHaveBeenCalledWith(expect.stringContaining("a"), {
      name: "renamed",
      detail: "new detail",
      layer_id: "layer-2",
    });
    expect(updated).toMatchObject({
      id: "a",
      marker_name: "renamed",
      detail: "new detail",
      layer_id: "layer-2",
    });
  });

  it("マーカーと図形の検索結果を保存する", async () => {
    api.get.mockResolvedValue({
      data: { markers: { a: marker("a") }, shape_ids: ["shape-2", "shape-1"] },
    });
    const store = useMapObjectStore();
    await store.queryWordMapObject("tokyo", "station", "layer-1");
    expect(api.get).toHaveBeenCalledWith(expect.stringContaining("query1=tokyo"));
    expect(store.filteredShapeIds).toEqual(["shape-2", "shape-1"]);
    expect([...store.mapObjectList.keys()]).toEqual(["a"]);
  });

  it("削除API成功後だけマーカーをローカル一覧から削除する", async () => {
    const store = useMapObjectStore();
    store.addMapObject(marker("a"));
    api.delete.mockResolvedValueOnce({ data: {} });
    expect(await store.deleteMapObject("a")).toBe(true);
    expect(store.mapObjectList.has("a")).toBe(false);
  });

  it("削除API失敗時はマーカーをローカル一覧に残す", async () => {
    const store = useMapObjectStore();
    store.addMapObject(marker("a"));
    api.delete.mockRejectedValueOnce(new Error("delete failed"));
    expect(await store.deleteMapObject("a")).toBe(false);
    expect(store.mapObjectList.has("a")).toBe(true);
  });
});

describe("画像ストア", () => {
  it("画像を正規化してID降順に並べる", () => {
    const store = useImageStore();
    store.setImageList({
      first: { id: "1", filename: "one.png", uuid_filename: "uuid-1.png" },
      second: { id: "2", filename: "two.png", uuid_filename: "uuid-2.png" },
    });
    expect([...store.imageList.keys()]).toEqual(["2", "1"]);
    expect(store.getById("1").filename).toBe("one.png");
  });

  it("空の検索語では初期一覧を取得しそれ以外では検索条件を送信する", async () => {
    api.get.mockResolvedValue({ data: {} });
    const store = useImageStore();
    await store.queryImage("");
    expect(api.get).toHaveBeenCalledWith(expect.stringMatching(/\/50$/));
    await store.queryImage("map");
    expect(api.get).toHaveBeenLastCalledWith(expect.any(String), {
      params: { query: "map", limit: 50 },
    });
  });
});

describe("図形ストア", () => {
  it("絞り込み条件付きで図形を取得し逆順で保存する", async () => {
    api.get.mockResolvedValue({ data: [shape("1"), shape("2")] });
    const store = useShapeStore();
    expect(await store.queryShapes("layer-1", false)).toBe(true);
    expect(api.get).toHaveBeenCalledWith(
      expect.stringContaining("is_master=false&layer_id=layer-1"),
    );
    expect([...store.shapeList.keys()]).toEqual(["2", "1"]);
  });

  it("既存図形を更新して空白の名前を正規化する", async () => {
    api.put.mockResolvedValue({ data: {} });
    const store = useShapeStore();
    store.shapeList.set("1", shape("1") as never);
    const geojson = {
      type: "Feature",
      geometry: { type: "Point", coordinates: [140, 36] },
      properties: {},
    };
    const updated = await store.updateShape("1", "   ", "layer-2", geojson as never);
    expect(updated).toMatchObject({ id: "1", name: null, layer_id: "layer-2", geojson });
  });
});

describe("レイヤー・マーカーアイコンストア", () => {
  it("レイヤーを変換してID昇順に並べる", async () => {
    api.get.mockResolvedValue({
      data: {
        b: {
          id: "b",
          user_id: "user",
          layer_name: "Beta",
          is_master: false,
          marker_icon_id: null,
          marker_icon_filename: null,
        },
        a: {
          id: "a",
          user_id: "user",
          layer_name: "Alpha",
          is_master: true,
          marker_icon_id: "icon",
          marker_icon_filename: "icon.png",
        },
      },
    });
    const store = useLayersStore();
    await store.initList();
    expect([...store.layersList.keys()]).toEqual(["a", "b"]);
    expect(store.getById("a").name).toBe("Alpha");
  });

  it("レイヤー削除APIの完了結果を返し、一覧の同期は呼び出し側に委ねる", async () => {
    api.delete.mockResolvedValue({ data: {} });
    const layers = useLayersStore();
    layers.layersList.set("a", { id: "a", name: "Alpha" } as never);
    expect(await layers.deleteLayer("a")).toBe(true);
    expect(api.delete).toHaveBeenCalledWith(expect.stringContaining("a"));
    expect(layers.layersList.has("a")).toBe(true);
  });

  it("レイヤー削除APIが失敗した場合は失敗を返して状態を維持する", async () => {
    api.delete.mockRejectedValueOnce(new Error("delete failed"));
    const layers = useLayersStore();
    layers.layersList.set("a", { id: "a", name: "Alpha" } as never);
    expect(await layers.deleteLayer("a")).toBe(false);
    expect(layers.layersList.has("a")).toBe(true);
  });

  it("マーカーアイコンの取得・アップロード・削除を行う", async () => {
    const store = useMarkerIconStore();
    api.get.mockResolvedValue({ data: [{ id: "icon-1", filename: "one.png" }] });
    await store.load("one");
    expect(api.get).toHaveBeenCalledWith(expect.any(String), { params: { query: "one" } });
    expect(store.icons).toHaveLength(1);
    const uploaded = { id: "icon-2", filename: "two.png" };
    api.post.mockResolvedValue({ data: uploaded });
    api.get.mockResolvedValue({ data: [uploaded] });
    const file = new File(["image"], "two.png", { type: "image/png" });
    expect(await store.upload(file)).toEqual(uploaded);
    expect(api.post.mock.calls[0][1]).toBeInstanceOf(FormData);
    await store.remove("icon-2");
    expect(api.delete).toHaveBeenCalledWith(expect.stringContaining("icon-2"));
  });
});

describe("レイヤ更新と画像操作の失敗時の状態", () => {
  it.each([undefined, null, "icon"])(
    "レイヤのアイコン指定を送信して一覧を取り直す: %s",
    async (icon) => {
      const store = useLayersStore();
      store.layersList.set("old", { id: "old", name: "以前", is_master: false });
      api.put.mockResolvedValue({});
      api.get.mockResolvedValue({ data: [{ id: "new", layer_name: "変更後", is_master: false }] });
      await store.updateLayer("old", "変更後", icon);
      expect(api.put).toHaveBeenCalledWith(expect.stringContaining("old"), {
        name: "変更後",
        marker_icon_id: icon ?? null,
        update_marker_icon: icon !== undefined,
      });
      expect([...store.layersList.keys()]).toEqual(["new"]);
      expect(store.getById("new").name).toBe("変更後");
      store.clearLayers();
      expect(store.layersList.size).toBe(0);
    },
  );
  it("レイヤの保存失敗時は既存一覧を保持して再取得しない", async () => {
    const store = useLayersStore();
    store.layersList.set("old", { id: "old", name: "以前", is_master: false });
    api.put.mockRejectedValueOnce(new Error("offline"));
    await store.updateLayer("old", "変更後");
    expect(store.getById("old").name).toBe("以前");
    expect(api.get).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });
  it("画像の追加と削除を一覧へ反映し、取得失敗は呼び出し元へ返す", async () => {
    const store = useImageStore();
    const image = { id: "image", filename: "調査.jpg", uuid_filename: "uuid.jpg" };
    store.addImage(image);
    expect(store.getById("image")).toEqual(image);
    const error = new Error("offline");
    api.get.mockRejectedValue(error);
    await expect(store.initList()).rejects.toBe(error);
    await expect(store.queryImage("調査")).rejects.toBe(error);
    expect(store.getById("image")).toEqual(image);
    store.deleteImage("image");
    expect(store.imageList.size).toBe(0);
  });
});
