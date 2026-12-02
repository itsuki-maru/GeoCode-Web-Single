import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UserPrivacySetting from "@/components/UserPrivacySetting.vue";
import { useApplicationInitStore } from "@/stores/appInits";
import { useMapObjectStore } from "@/stores/mapobjects";
import { useShapeStore } from "@/stores/shapes";
import * as persistence from "@/stores/map-persistence";
import { baseUrl } from "@/setting";
import {
  getMapCacheHours,
  setMapCacheHours,
} from "../../../../template-scripts/src/map/common/map-cache-duration";
import { useAuthStore } from "@/stores/auth";
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock("@/axiosClient", () => ({ default: api }));
vi.mock("qrcode", () => ({ default: { toCanvas: vi.fn().mockResolvedValue(undefined) } }));
vi.mock("vue-router", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
beforeEach(() => {
  setActivePinia(createPinia());
  useApplicationInitStore().appInitData.allowUserUpdatePassword = true;
  api.get.mockResolvedValue({ data: { is_private: false, is_totp_enabled: false } });
  api.post.mockResolvedValue({ data: { otpauth_url: "otpauth://test" } });
  api.put.mockResolvedValue({});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
const toggle = '[title="アカウントの2段階認証設定を切り替えます。"] .switch';
describe("アカウント設定の失敗系", () => {
  it("入力途中は保存せず、確定した有効時間を利用者別に保存して開き直したときに表示する", async () => {
    const auth = useAuthStore();
    auth.accountId = "duration-A";
    setMapCacheHours(baseUrl, auth.accountId, 6);
    const w = mount(UserPrivacySetting);
    w.vm.openCloseUserSettingModal();
    await flushPromises();
    const hours = w.get("#content-update-user tbody").get<HTMLInputElement>("#map-cache-hours");
    const row = hours.element.closest("tr")!;
    expect(row.querySelector("button")).toBeNull();
    expect(hours.element.value).toBe("6");
    hours.element.value = "1.5";
    await hours.trigger("input");
    expect(getMapCacheHours(baseUrl, auth.accountId)).toBe(6);
    const blur = vi.spyOn(hours.element, "blur");
    await hours.trigger("keydown", { key: "Enter" });
    await hours.trigger("keyup", { key: "Enter" });
    expect(blur).toHaveBeenCalledTimes(1);
    // jsdomはEnterによるフォーカス移動時のchangeを生成しないため、ブラウザと同じ順で通知する。
    expect(getMapCacheHours(baseUrl, auth.accountId)).toBe(6);
    await hours.trigger("change");
    await flushPromises();
    expect(getMapCacheHours(baseUrl, auth.accountId)).toBe(1.5);
    expect(row.querySelector("[role=status], [role=alert]")).toBeNull();
    expect(row.textContent).not.toContain("保存しました");
    setMapCacheHours(baseUrl, "duration-B", 2);
    auth.accountId = "duration-B";
    await flushPromises();
    expect(hours.element.value).toBe("2");
    hours.element.value = "-1";
    await hours.trigger("input");
    await hours.trigger("change");
    expect(hours.element.value).toBe("6");
    w.vm.openCloseUserSettingModal();
    setMapCacheHours(baseUrl, "duration-B", 12);
    w.vm.openCloseUserSettingModal();
    await flushPromises();
    expect(hours.element.value).toBe("12");
    expect(getMapCacheHours(baseUrl, "duration-A")).toBe(1.5);
    expect(api.put).not.toHaveBeenCalled();
    w.unmount();
  });

  it("0時間の保存時にメモリと永続データを失効させ、保存拒否は成功として表示しない", async () => {
    const account = "duration-zero";
    useAuthStore().accountId = account;
    setMapCacheHours(baseUrl, account, 6);
    const markers = vi.spyOn(useMapObjectStore(), "invalidateCache");
    const shapes = vi.spyOn(useShapeStore(), "invalidateCache");
    const disk = vi.spyOn(persistence, "invalidateMapAccountRecords").mockResolvedValue(undefined);
    const w = mount(UserPrivacySetting);
    w.vm.openCloseUserSettingModal();
    await flushPromises();
    const hours = w.get<HTMLInputElement>("#map-cache-hours");
    const row = hours.element.closest("tr")!;
    const deny = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw Error("denied");
    });
    hours.element.value = "0";
    await hours.trigger("input");
    await hours.trigger("change");
    await flushPromises();
    expect(row.querySelector("[role=alert]")?.textContent).toContain("保存できません");
    expect(hours.element.value).toBe("6");
    expect(getMapCacheHours(baseUrl, account)).toBe(6);
    expect(markers).not.toHaveBeenCalled();
    expect(shapes).not.toHaveBeenCalled();
    expect(disk).not.toHaveBeenCalled();
    deny.mockRestore();
    hours.element.value = "0";
    await hours.trigger("input");
    await hours.trigger("change");
    await flushPromises();
    expect(getMapCacheHours(baseUrl, account)).toBe(0);
    expect(markers).toHaveBeenCalledTimes(1);
    expect(shapes).toHaveBeenCalledTimes(1);
    expect(disk).toHaveBeenCalledWith(account);
    expect(row.querySelector("[role=status], [role=alert]")).toBeNull();
    expect(row.textContent).not.toContain("保存しました");
    hours.element.value = "0.5";
    await hours.trigger("input");
    await hours.trigger("change");
    await flushPromises();
    expect(getMapCacheHours(baseUrl, account)).toBe(0.5);
    expect(markers).toHaveBeenCalledTimes(2);
    expect(shapes).toHaveBeenCalledTimes(2);
    expect(disk).toHaveBeenCalledTimes(1);
    w.unmount();
  });
  it.each([
    ["", "", "", "現在のパスワード"],
    ["current", "", "", "入力されていません"],
    ["current", "short", "short", "8文字以上"],
    ["current", "password1", "password2", "一致しません"],
  ])("不正なパスワード更新は送信しない: %s/%s", async (current, password, check, message) => {
    const w = mount(UserPrivacySetting);
    await flushPromises();
    await w.get(".setting-btn").trigger("click");
    await w.get("#current-password").setValue(current);
    await w.get("#new-password").setValue(password);
    await w.get("#check-password").setValue(check);
    await w.get("#content-update-password").trigger("submit");
    expect(w.text()).toContain(message);
    expect(api.post).not.toHaveBeenCalled();
    w.unmount();
  });
  it("ユーザー情報取得失敗から回復し、プライバシー変更を両方向へ送信する", async () => {
    api.get.mockRejectedValueOnce(new Error("offline"));
    const w = mount(UserPrivacySetting);
    await flushPromises();
    const target = '[title="アカウントのプライバシー設定を切り替えます。"] .switch';
    await w.get(target).trigger("click");
    await flushPromises();
    expect(api.put).toHaveBeenLastCalledWith(expect.any(String), { is_private: true });
    api.put.mockRejectedValueOnce(new Error("offline"));
    await w.get(target).trigger("click");
    await flushPromises();
    expect(api.put).toHaveBeenLastCalledWith(expect.any(String), { is_private: false });
    w.vm.openCloseUserSettingModal();
    await flushPromises();
    await w.get("#content-update-user .btn-zone button").trigger("click");
    expect(w.vm.isInitialized).toBe(true);
    w.unmount();
  });
  it("TOTP準備失敗を処理し、コード未入力と検証失敗では有効化しない", async () => {
    api.post.mockRejectedValueOnce(new Error("offline"));
    const w = mount(UserPrivacySetting);
    await flushPromises();
    await w.get(toggle).trigger("click");
    await flushPromises();
    await w.get("#content-gen-qrcode .btn-close button").trigger("click");
    await w.get(toggle).trigger("click");
    await flushPromises();
    await w.get(".post-code-btn").trigger("click");
    expect(w.text()).toContain("6桁の数字");
    await w.get(".message-btn-close button").trigger("click");
    api.post.mockRejectedValueOnce(new Error("invalid"));
    await w.get(".post-code-input").setValue("123456");
    await w.get(".post-code-btn").trigger("click");
    await flushPromises();
    expect(w.text()).toContain("トークンが正しくありません");
    expect(useAuthStore().isTokenRotationPending).toBe(false);
    expect(w.vm.isTotpAuth).toBe(false);
    w.unmount();
  });
  it("TOTP解除の入力不足・キャンセル・失敗で認証状態を維持する", async () => {
    api.get.mockResolvedValue({ data: { is_private: false, is_totp_enabled: true } });
    const w = mount(UserPrivacySetting);
    await flushPromises();
    await w.get(toggle).trigger("click");
    await w.get("#content-disable-totp form").trigger("submit");
    expect(api.post).not.toHaveBeenCalled();
    await w.get('#content-disable-totp button[type="button"]').trigger("click");
    await w.get(toggle).trigger("click");
    await w.get(".totp-disable-input").setValue("123456");
    api.post.mockRejectedValueOnce(new Error("invalid"));
    await w.get("#content-disable-totp form").trigger("submit");
    await flushPromises();
    expect(w.text()).toContain("無効化できませんでした");
    expect(w.vm.isTotpAuth).toBe(true);
    expect(useAuthStore().isTokenRotationPending).toBe(false);
    w.unmount();
  });
});
