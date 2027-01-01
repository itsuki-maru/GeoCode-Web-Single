import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UserPrivacySetting from "@/components/UserPrivacySetting.vue";
import { useApplicationInitStore } from "@/stores/appInits";
import { useAuthStore } from "@/stores/auth";
import { useMapObjectStore } from "@/stores/mapobjects";
import { useShapeStore } from "@/stores/shapes";
import * as persistence from "@/stores/map-persistence";
import { baseUrl } from "@/settingMobile";
import {
  getMapCacheHours,
  setMapCacheHours,
} from "../../../../template-scripts/src/map/common/map-cache-duration";
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock("@/axiosClient", () => ({ default: api }));
vi.mock("vue-router", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
beforeEach(() => {
  setActivePinia(createPinia());
  useApplicationInitStore().appInitData.allowUserUpdatePassword = true;
  api.get.mockResolvedValue({
    data: { is_private: false, is_totp_enabled: false, password_login_allowed: true },
  });
  api.post.mockResolvedValue({ data: { otpauth_url: "otpauth://test" } });
  api.put.mockResolvedValue({});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
describe("モバイルの設定モーダル", () => {
  it("メッセージ、パスワード変更、設定の順に各見出しから閉じる", async () => {
    const w = mount(UserPrivacySetting, { attachTo: document.body });
    w.vm.openCloseUserSettingModal();
    await flushPromises();
    const settings = w.get("#content-update-user");
    const header = settings.get("header.mobile-inline-header");
    expect(header.get("h2").text()).toBe("プライバシー設定の変更");
    expect(header.get("button").text()).toBe("閉じる");
    await settings.get(".setting-btn").trigger("click");
    const form = w.get("#content-update-password");
    expect(form.get("header #password-update-title").text()).toBe("パスワード変更");
    expect(form.get("header .compact-modal-close").text()).toBe("閉じる");
    expect(form.get(".btn-zone").text()).toBe("更新");
    await form.trigger("submit");
    const message = w.get("#content-message");
    expect(message.isVisible()).toBe(true);
    await message.get("header.mobile-inline-header button").trigger("click");
    expect(message.isVisible()).toBe(false);
    await form.get("header button[type=button]").trigger("click");
    expect(w.find("#content-update-password").exists()).toBe(false);
    expect(settings.isVisible()).toBe(true);
    await settings.get("header button").trigger("click");
    expect(settings.isVisible()).toBe(false);
    expect(api.put).not.toHaveBeenCalled();
    w.unmount();
  });

  it("パスキーの確認画面を閉じると一覧に戻り、次に閉じると設定に戻る", async () => {
    Object.assign(useApplicationInitStore().appInitData, {
      passkeyEnabled: true,
      passkeyOrigin: location.origin,
    });
    const w = mount(UserPrivacySetting);
    w.vm.openCloseUserSettingModal();
    await flushPromises();
    api.get.mockResolvedValueOnce({
      data: { password_login_allowed: true, password_login_revision: 1, is_totp_enabled: false },
    });
    api.get.mockResolvedValueOnce({
      data: { items: [{ id: "a", label: "端末", created_at: "2026-01-01" }], max_count: 5 },
    });
    await w
      .findAll(".setting-btn")
      .find((button) => button.text() === "管理")!
      .trigger("click");
    await flushPromises();
    const panel = w.get(".passkey-settings");
    expect(panel.get("header #passkeys-title").text()).toBe("パスキーとログイン方法");
    expect(panel.get("header .compact-modal-close").text()).toBe("閉じる");
    expect(panel.find(".buttons").exists()).toBe(false);
    await panel.get("li button").trigger("click");
    expect(panel.get("header .compact-modal-close").text()).toBe("閉じる");
    expect(panel.get("form .buttons").text()).toBe("パスキーを削除");
    await panel.get("header .close-button").trigger("click");
    expect(panel.find("form").exists()).toBe(false);
    expect(panel.get("li").text()).toContain("端末");
    await panel.get("header .close-button").trigger("click");
    expect(w.get("#content-update-user header h2").text()).toBe("プライバシー設定の変更");
    expect(api.post).not.toHaveBeenCalled();
    w.unmount();
  });
});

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
  const privacySwitch = '[title="アカウントのプライバシー設定を切り替えます。"] .switch';
  it("初回取得に失敗したら状態を断定せず、再確認でプライバシーとパスワード変更可否を反映する", async () => {
    api.get.mockRejectedValueOnce(new Error("offline"));
    const w = mount(UserPrivacySetting);
    w.vm.openCloseUserSettingModal();
    expect(w.text()).toContain("プライバシーモード：確認中");
    await flushPromises();
    expect(w.text()).toContain("プライバシーモード：未確認");
    expect(w.find(privacySwitch).exists()).toBe(false);
    expect(w.text()).not.toContain("パスワード変更");
    api.get.mockResolvedValueOnce({
      data: { is_private: true, is_totp_enabled: true, password_login_allowed: false },
    });
    await w.get(".recheck-account").trigger("click");
    await flushPromises();
    expect(w.text()).toContain("プライバシーモード：ON");
    expect(w.text()).not.toContain("パスワード変更");
    expect(w.find(".recheck-account").exists()).toBe(false);
    expect(api.put).not.toHaveBeenCalled();
    expect(w.emitted("message")).toBeUndefined();
    w.unmount();
  });
  it("アカウント切替時に入力中のパスワードを破棄し、再確認まで前の利用者の非公開表示を残さない", async () => {
    api.get.mockResolvedValueOnce({
      data: { is_private: true, is_totp_enabled: false, password_login_allowed: true },
    });
    const w = mount(UserPrivacySetting);
    w.vm.openCloseUserSettingModal();
    await flushPromises();
    await w.get(".setting-btn").trigger("click");
    await w.get("#current-password").setValue("password");
    api.get.mockRejectedValueOnce(new Error("offline"));
    useAuthStore().accountId = "next";
    await flushPromises();
    expect(w.find("#current-password").exists()).toBe(false);
    expect(w.text()).toContain("プライバシーモード：未確認");
    expect(w.text()).not.toContain("パスワード変更");
    await w.get(".recheck-account").trigger("click");
    await flushPromises();
    expect(w.text()).toContain("プライバシーモード：OFF");
    expect(w.text()).toContain("パスワード変更");
    expect(w.find("#current-password").exists()).toBe(false);
    expect(w.emitted("message")).toBeUndefined();
    w.unmount();
  });
  it("応答不明時は再取得し、通知は保存が確定した場合だけ行う", async () => {
    const w = mount(UserPrivacySetting);
    await flushPromises();
    api.put.mockRejectedValueOnce(new Error("offline"));
    api.get.mockResolvedValueOnce({ data: { is_private: true, password_login_allowed: false } });
    await w.get(privacySwitch).trigger("click");
    await flushPromises();
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(w.text()).toContain("プライバシーモード：ON");
    expect(w.text()).not.toContain("パスワード変更");
    expect(w.emitted("message")?.flat().join("") ?? "").not.toContain("ON になりました");
    await w.get(privacySwitch).trigger("click");
    await flushPromises();
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(api.put.mock.calls[1][1]).toEqual({ is_private: false });
    expect(w.emitted("message")?.at(-1)).toEqual([expect.stringContaining("OFF になりました")]);
    w.unmount();
  });
});
