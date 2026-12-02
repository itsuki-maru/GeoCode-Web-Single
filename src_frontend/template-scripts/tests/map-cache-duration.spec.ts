import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMapCacheAccount } from "../src/map/common/map-cache-account";
import {
  getMapCacheHours,
  isMapCacheFresh,
  setMapCacheHours,
} from "../src/map/common/map-cache-duration";

beforeEach(() => localStorage.clear());

describe("地図キャッシュの有効時間", () => {
  it("0時間の失効処理では現在の保存所有者を取り替えない", async () => {
    const account = createMapCacheAccount("/");
    const owner = { accountId: "A", generation: "active" };
    const open = vi.spyOn(account.mapPersistence, "session").mockResolvedValue(owner);
    const invalidate = vi.spyOn(account.mapPersistence, "invalidate").mockResolvedValue(undefined);
    account.selectMapAccount("A");
    await account.invalidateMapAccountRecords("A");
    expect(open).toHaveBeenCalledWith("A", false);
    expect(invalidate).toHaveBeenCalledWith(owner);
    localStorage.setItem("geocode-web:map-account:" + location.origin + "/", "B");
    await account.invalidateMapAccountRecords("A");
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("初回は6時間を保存し、破損・空・負数・非有限の値も6時間に戻す", () => {
    expect(getMapCacheHours("/", "A")).toBe(6);
    const key = localStorage.key(0)!;
    expect(localStorage.getItem(key)).toBe("6");
    for (const value of ["", " ", "NaN", "Infinity", "1e309", "-1", "null", "0x10", "壊れた値"]) {
      localStorage.setItem(key, value);
      expect(getMapCacheHours("/", "A")).toBe(6);
      expect(localStorage.getItem(key)).toBe("6");
    }
  });

  it("0と正の小数を保存し、不正な入力は既定値で保存する", () => {
    for (const [value, expected] of [
      ["0", 0],
      [" .25 ", 0.25],
      [1.75, 1.75],
      ["", 6],
      [-4, 6],
      [Infinity, 6],
    ] as const) {
      expect(setMapCacheHours("/", "A", value)).toBe(expected);
      expect(getMapCacheHours("/", "A")).toBe(expected);
    }
  });

  it("接続先の正規化を地図原本に合わせ、別アカウントと別APIを分離する", () => {
    setMapCacheHours("", "A", 12);
    expect(getMapCacheHours(location.origin, "A")).toBe(12);
    expect(getMapCacheHours(location.origin + "/", "A")).toBe(12);
    expect(getMapCacheHours("/", "B")).toBe(6);
    setMapCacheHours("/api", "A", 3);
    expect(getMapCacheHours("/api/", "A")).toBe(6);
    expect(getMapCacheHours("/api", "A")).toBe(3);
    expect(getMapCacheHours("/", "A")).toBe(12);
  });

  it("利用者確定前は保存領域に触れず、ストレージ拒否時は読み出しと保存失敗を区別する", () => {
    expect(getMapCacheHours("/", "")).toBe(6);
    expect(() => setMapCacheHours("/", "", 0)).toThrow();
    expect(localStorage.length).toBe(0);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw Error("denied");
    });
    expect(getMapCacheHours("/", "A")).toBe(6);
    expect(() => setMapCacheHours("/", "A", 0)).toThrow("denied");
  });

  it("期限ちょうど・未来・取得時刻不明・0時間設定はすべて再取得する", () => {
    const start = Date.UTC(2026, 0, 1);
    expect(isMapCacheFresh(start, 0.5, start)).toBe(true);
    expect(isMapCacheFresh(start, 0.5, start + 1_799_999)).toBe(true);
    expect(isMapCacheFresh(start, 0.5, start + 1_800_000)).toBe(false);
    expect(isMapCacheFresh(start, 0, start)).toBe(false);
    expect(isMapCacheFresh(start, Infinity, start)).toBe(false);
    expect(isMapCacheFresh(start, 6, NaN)).toBe(false);
    for (const at of [null, undefined, -1, NaN, Infinity, start + 1])
      expect(isMapCacheFresh(at, 6, start)).toBe(false);
  });
});
