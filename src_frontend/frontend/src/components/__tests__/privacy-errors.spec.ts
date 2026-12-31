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
import { getUserInfoUrl, userTotpDisableUrl, userTotpVerifyUrl } from "@/router/urls";
import { refreshSession } from "../../../../template-scripts/src/auth/tokenRotation";
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
const drawQr = vi.hoisted(() => vi.fn());
vi.mock("@/axiosClient", () => ({ default: api }));
vi.mock("qrcode", () => ({ default: { toCanvas: drawQr } }));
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
const toggle = '[title="アカウントの2段階認証設定を切り替えます。"] .switch';
async function openTotp(enabled = false) {
  api.get.mockResolvedValueOnce({ data: { is_private: false, is_totp_enabled: enabled } });
  const wrapper = mount(UserPrivacySetting);
  wrapper.vm.openCloseUserSettingModal();
  await flushPromises();
  await wrapper.get(toggle).trigger("click");
  await flushPromises();
  return wrapper;
}

function held<T>() {
  let finish!: (v: T) => void;
  const promise = new Promise<T>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

it("プライバシー設定の見出しから親モーダルを閉じる", async () => {
  const w = mount(UserPrivacySetting, { attachTo: document.body });
  w.vm.openCloseUserSettingModal();
  await flushPromises();
  const dialog = w.get("#content-update-user");
  expect(dialog.isVisible()).toBe(true);
  expect(dialog.get(".modal-header h2").text()).toBe("プライバシー設定の変更");
  expect(dialog.find(".btn-zone").exists()).toBe(false);
  await dialog.get(".modal-header button").trigger("click");
  expect(dialog.isVisible()).toBe(false);
  w.unmount();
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
  it("未取得の項目だけを保留し、再確認で全項目を更新する", async () => {
    api.get.mockResolvedValueOnce({ data: { is_private: "false", is_totp_enabled: false } });
    const w = mount(UserPrivacySetting);
    await flushPromises();
    expect(w.text()).toContain("プライバシーモード：未確認");
    expect(w.text()).not.toContain("パスワード変更");
    expect(w.text()).toContain("2段階認証：OFF");
    api.get.mockResolvedValueOnce({
      data: { is_private: true, is_totp_enabled: true, password_login_allowed: true },
    });
    await w.get(".recheck-account").trigger("click");
    await flushPromises();
    expect(w.text()).toContain("プライバシーモード：ON");
    expect(w.text()).toContain("パスワード変更");
    expect(w.text()).toContain("2段階認証：ON");
    w.unmount();
  });
  it("パスキー管理で確認した禁止状態を古い読込結果で上書きしない", async () => {
    Object.assign(useApplicationInitStore().appInitData, {
      passkeyEnabled: true,
      passkeyOrigin: location.origin,
    });
    const delayed = held<unknown>();
    api.get.mockReturnValueOnce(delayed.promise);
    const w = mount(UserPrivacySetting, {
      global: { stubs: { PasskeySettings: true } },
    });
    await w.get(".setting-btn").trigger("click");
    const panel = w.getComponent({ name: "PasskeySettings" });
    expect(panel.props("compactClose")).toBe(true);
    panel.vm.$emit("policy", false);
    panel.vm.$emit("close");
    delayed.finish({
      data: { is_private: true, is_totp_enabled: false, password_login_allowed: true },
    });
    await flushPromises();
    expect(w.text()).toContain("プライバシーモード：ON");
    expect(w.text()).not.toContain("パスワード変更");
    expect(w.find(".recheck-account").exists()).toBe(false);
    w.unmount();
  });
  it("設定の再取得中は古い公開状態をもとにした変更要求を送らない", async () => {
    api.get.mockResolvedValueOnce({ data: { is_private: false, is_totp_enabled: true } });
    const w = mount(UserPrivacySetting);
    await flushPromises();
    const delayed = held<unknown>();
    api.get.mockReturnValueOnce(delayed.promise);
    await w.get(".recheck-account").trigger("click");
    await w.get(privacySwitch).trigger("click");
    expect(api.put).not.toHaveBeenCalled();
    delayed.finish({
      data: { is_private: true, is_totp_enabled: true, password_login_allowed: true },
    });
    await flushPromises();
    expect(w.text()).toContain("プライバシーモード：ON");
    expect(w.text()).toContain("パスワード変更");
    w.unmount();
  });
  it("古い利用者の応答を無視し、新しい利用者の表示を保持する", async () => {
    const delayed = held<unknown>();
    api.get.mockReturnValueOnce(delayed.promise);
    const w = mount(UserPrivacySetting);
    useAuthStore().accountId = "another";
    await flushPromises();
    delayed.finish({
      data: { is_private: true, is_totp_enabled: true, password_login_allowed: false },
    });
    await flushPromises();
    expect(w.text()).toContain("プライバシーモード：OFF");
    expect(w.text()).toContain("2段階認証：OFF");
    expect(w.text()).toContain("パスワード変更");
    expect(w.emitted("message")).toBeUndefined();
    w.unmount();
  });
  it("保存成功時だけ1回通知し、連打による重複送信や応答不明時の再送を防ぐ", async () => {
    const saved = held<unknown>();
    api.put.mockReturnValueOnce(saved.promise);
    const w = mount(UserPrivacySetting);
    await flushPromises();
    await w.get(privacySwitch).trigger("click");
    await w.get(privacySwitch).trigger("click");
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put.mock.calls[0][1]).toEqual({ is_private: true });
    expect(w.text()).not.toContain("プライバシーモード：ON");
    expect(w.emitted("message")).toBeUndefined();
    saved.finish({});
    await flushPromises();
    expect(w.emitted("message")).toEqual([[expect.stringContaining("ON になりました")]]);
    expect(w.text()).toContain("プライバシーモード：ON");
    api.put.mockRejectedValueOnce(new Error("offline"));
    api.get.mockRejectedValueOnce(new Error("offline"));
    await w.get(privacySwitch).trigger("click");
    await flushPromises();
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(api.put.mock.calls[1][1]).toEqual({ is_private: false });
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(w.text()).toContain("プライバシーモード：未確認");
    expect(w.find(privacySwitch).exists()).toBe(false);
    expect(w.emitted("message")?.flat().join("")).not.toContain("OFF になりました");
    expect(console.error).not.toHaveBeenCalled();
    w.unmount();
  });
  it("利用者の切替前に送信した保存の成功を新しい画面に反映しない", async () => {
    const saved = held<unknown>();
    api.put.mockReturnValueOnce(saved.promise);
    const w = mount(UserPrivacySetting);
    await flushPromises();
    await w.get(privacySwitch).trigger("click");
    useAuthStore().login();
    await flushPromises();
    saved.finish({});
    await flushPromises();
    expect(w.text()).toContain("プライバシーモード：OFF");
    expect(w.emitted("message")).toBeUndefined();
    w.unmount();
  });
  it("TOTP準備失敗を処理し、コード未入力と検証失敗では有効化しない", async () => {
    api.post.mockRejectedValueOnce(new Error("offline"));
    const w = await openTotp();
    expect(w.get("[role=alert]").text()).toContain("再取得");
    const dialog = w.get("#content-gen-qrcode");
    expect(dialog.get("header h2").text()).toBe("2段階認証");
    expect(dialog.find(".btn-close").exists()).toBe(false);
    expect(dialog.findAll(".compact-modal-close").map((b) => b.text())).toEqual(["閉じる"]);
    expect(w.get<HTMLInputElement>(".post-code-input").element.disabled).toBe(true);
    await w.get("#content-gen-qrcode .setting-btn").trigger("click");
    await flushPromises();
    for (const invalid of ["", "12345", "12345a"]) {
      await w.get(".post-code-input").setValue(invalid);
      expect(w.get<HTMLButtonElement>(".post-code-btn").element.disabled).toBe(true);
      await w.get(".post-code").trigger("submit");
    }
    expect(api.post).toHaveBeenCalledTimes(2);
    api.post.mockRejectedValueOnce({ response: { status: 401 } });
    await w.get(".post-code-input").setValue("123456");
    expect(w.get<HTMLButtonElement>(".post-code-btn").element.disabled).toBe(false);
    await w.get(".post-code").trigger("submit");
    await flushPromises();
    expect(w.text()).toContain("次のコードでお試しください");
    const message = w.get("#content-message");
    expect(message.get("header h2").text()).toBe("メッセージ");
    expect(message.find(".message-btn-close").exists()).toBe(false);
    await message.get("header button.compact-modal-close").trigger("click");
    expect(w.get("#overlay-message").isVisible()).toBe(false);
    expect(dialog.isVisible()).toBe(true);
    expect(w.get<HTMLInputElement>(".post-code-input").element.value).toBe("");
    expect(useAuthStore().isTokenRotationPending).toBe(false);
    expect(w.vm.isTotpAuth).toBe(false);
    w.unmount();
  });
  it("閉じてから再取得で401になっても前のQRと入力を残さず、再ログインを案内する", async () => {
    const w = await openTotp();
    const previous = w.get<HTMLCanvasElement>(".qrcode canvas").element;
    await w.get(".post-code-input").setValue("123456");
    await w.get("#content-gen-qrcode header button.compact-modal-close").trigger("click");
    expect(previous.width).toBe(0);
    expect(w.find(".qrcode canvas").exists()).toBe(false);
    api.post.mockRejectedValueOnce({ response: { status: 401, data: { error: "token_expired" } } });
    await w.get(toggle).trigger("click");
    await flushPromises();
    expect(w.get(".qrcode canvas").element).not.toBe(previous);
    expect(w.get(".setting-contents").isVisible()).toBe(false);
    const input = w.get<HTMLInputElement>(".post-code-input");
    expect(input.element.value).toBe("");
    expect(input.element.disabled).toBe(true);
    expect(w.get<HTMLButtonElement>(".post-code-btn").element.disabled).toBe(true);
    expect(w.get("[role=alert]").text()).toContain("再度ログイン");
    await w.get(".post-code").trigger("submit");
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(drawQr).toHaveBeenCalledOnce();
    expect(console.error).not.toHaveBeenCalled();
    w.unmount();
  });
  it("取得中に開き直した場合も仮鍵発行を直列化し、最新の結果だけを描画する", async () => {
    const first = held<{ data: { otpauth_url: string } }>();
    api.post.mockReturnValueOnce(first.promise);
    const w = await openTotp();
    await w.get("#content-gen-qrcode header button.compact-modal-close").trigger("click");
    await w.get(toggle).trigger("click");
    await w.get(toggle).trigger("click");
    expect(api.post).toHaveBeenCalledOnce();
    expect(w.get<HTMLInputElement>(".post-code-input").element.disabled).toBe(true);
    first.finish({ data: { otpauth_url: "otpauth://old" } });
    await flushPromises();
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(drawQr).toHaveBeenCalledExactlyOnceWith(
      w.get(".qrcode canvas").element,
      "otpauth://test",
      expect.any(Object),
    );
    w.unmount();
  });
  it("描画失敗後に再取得でき、描画中に別の利用者に切り替えると結果を破棄する", async () => {
    drawQr.mockRejectedValueOnce(new Error("draw failure"));
    const w = await openTotp();
    expect(w.get("[role=alert]").text()).toContain("再取得");
    expect(w.get<HTMLCanvasElement>(".qrcode canvas").element.width).toBe(0);
    const pending = held<void>();
    drawQr.mockReturnValueOnce(pending.promise);
    await w.get("#content-gen-qrcode .setting-btn").trigger("click");
    await flushPromises();
    const canvas = w.get<HTMLCanvasElement>(".qrcode canvas").element;
    expect(w.get<HTMLInputElement>(".post-code-input").element.disabled).toBe(true);
    expect(w.get("[role=status]").text()).toContain("準備");
    useAuthStore().accountId = "account-b";
    await flushPromises();
    expect(canvas.width).toBe(0);
    canvas.width = 128;
    pending.finish();
    await flushPromises();
    expect(canvas.width).toBe(0);
    expect(w.find("#overlay-gen-qrcode").exists()).toBe(false);
    expect(console.error).not.toHaveBeenCalled();
    w.unmount();
  });
  it("親の設定画面を閉じた時と破棄時にQRを消去する", async () => {
    const w = await openTotp();
    const previous = w.get<HTMLCanvasElement>(".qrcode canvas").element;
    w.vm.openCloseUserSettingModal();
    await flushPromises();
    expect(previous.width).toBe(0);
    expect(w.find("#overlay-gen-qrcode").exists()).toBe(false);
    w.vm.openCloseUserSettingModal();
    await w.get(toggle).trigger("click");
    await flushPromises();
    const current = w.get<HTMLCanvasElement>(".qrcode canvas").element;
    w.unmount();
    expect(current.width).toBe(0);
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
    api.post.mockRejectedValueOnce({ response: { status: 401 } });
    await w.get("#content-disable-totp form").trigger("submit");
    await flushPromises();
    expect(w.text()).toContain("次のコードでお試しください");
    expect(w.get<HTMLInputElement>(".totp-disable-input").element.value).toBe("");
    expect(w.vm.isTotpAuth).toBe(true);
    expect(useAuthStore().isTokenRotationPending).toBe(false);
    w.unmount();
  });
  it.each([false, true])(
    "TOTP設定の429で設定とセッションを維持する（有効=%s）",
    async (enabled) => {
      api.get.mockResolvedValue({ data: { is_private: false, is_totp_enabled: enabled } });
      const w = mount(UserPrivacySetting);
      await flushPromises();
      await w.get(toggle).trigger("click");
      await flushPromises();
      const input = w.get<HTMLInputElement>(enabled ? ".totp-disable-input" : ".post-code-input");
      await input.setValue("123456");
      api.post.mockRejectedValueOnce({
        response: { status: 429, headers: { "retry-after": "90" } },
      });
      if (enabled) await w.get("#content-disable-totp form").trigger("submit");
      else await w.get(".post-code").trigger("submit");
      await flushPromises();
      expect(input.element.value).toBe("");
      expect(w.text()).toContain("あと2分ほど待ってから");
      expect(w.vm.isTotpAuth).toBe(enabled);
      expect(useAuthStore().isTokenRotationPending).toBe(false);
      expect(api.post).toHaveBeenCalledTimes(enabled ? 1 : 2);
      w.unmount();
    },
  );
  it.each([false, true, undefined])(
    "解除の応答が途絶えたら再送せず、再確認した状態（%s）を反映する",
    async (enabled) => {
      const w = await openTotp(true);
      api.post.mockRejectedValueOnce({ response: { status: 500 } });
      if (enabled === undefined) api.get.mockRejectedValueOnce(new Error("offline"));
      else api.get.mockResolvedValueOnce({ data: { is_totp_enabled: enabled } });
      await w.get(".totp-disable-input").setValue("123456");
      await w.get("#content-disable-totp form").trigger("submit");
      await flushPromises();
      expect(api.get).toHaveBeenLastCalledWith(
        getUserInfoUrl,
        expect.objectContaining({ fetchOptions: { cache: "no-store" } }),
      );
      expect(api.post).toHaveBeenCalledOnce();
      expect(w.find("#content-disable-totp").exists()).toBe(false);
      expect(w.vm.isTotpAuth).toBe(enabled);
      expect(w.text()).toContain(
        enabled === undefined ? "再度ログイン" : enabled ? "有効です" : "無効です",
      );
      if (enabled === undefined) {
        expect(w.text()).toContain("2段階認証：未確認");
        expect(w.find(toggle).exists()).toBe(false);
      }
      w.unmount();
    },
  );
  it.each([false, true])(
    "有効=%sの設定変更は認証更新の完了後に1回だけ送信する",
    async (enabled) => {
      const w = await openTotp(enabled);
      const pending = held<void>();
      const auth = useAuthStore();
      const refresh = refreshSession(auth, () => pending.promise).catch(() => {});
      api.post.mockClear();
      await w.get(enabled ? ".totp-disable-input" : ".post-code-input").setValue("123456");
      const form = w.get(enabled ? "#content-disable-totp form" : ".post-code");
      await form.trigger("submit");
      await form.trigger("submit");
      if (!enabled) {
        const close = w.get<HTMLButtonElement>("#content-gen-qrcode header button");
        expect(close.element.disabled).toBe(true);
      }
      expect(api.post).not.toHaveBeenCalled();
      expect(auth.isTokenRotationPending).toBe(true);
      pending.finish();
      await refresh;
      await flushPromises();
      expect(api.post).toHaveBeenCalledExactlyOnceWith(
        enabled ? userTotpDisableUrl : userTotpVerifyUrl,
        { token: "123456" },
        { timeout: 30_000 },
      );
      expect(w.vm.isTotpAuth).toBe(!enabled);
      expect(auth.isTokenRotationPending).toBe(false);
      w.unmount();
    },
  );
  it("先行した認証更新が失敗したらQRを破棄して未送信を案内する", async () => {
    const w = await openTotp();
    await w.get(".post-code-input").setValue("123456");
    const pending = held<void>();
    const auth = useAuthStore();
    const refresh = refreshSession(auth, async () => {
      await pending.promise;
      throw new Error("expired");
    }).catch(() => {});
    api.post.mockClear();
    await w.get(".post-code").trigger("submit");
    pending.finish();
    await refresh;
    await flushPromises();
    expect(api.post).not.toHaveBeenCalled();
    expect(api.get).toHaveBeenCalledOnce();
    expect(w.find("#overlay-gen-qrcode").exists()).toBe(false);
    expect(w.text()).toContain("送信していません");
    expect(auth.isTokenRotationPending).toBe(false);
    w.unmount();
  });
  it("認証更新の待機中に利用者が変わったら、古い設定を送信しない", async () => {
    const w = await openTotp(true);
    const pending = held<void>();
    const auth = useAuthStore();
    const refresh = refreshSession(auth, () => pending.promise).catch(() => {});
    await w.get(".totp-disable-input").setValue("123456");
    await w.get("#content-disable-totp form").trigger("submit");
    auth.login();
    pending.finish();
    await refresh;
    await flushPromises();
    expect(api.post).not.toHaveBeenCalled();
    expect(w.find("#overlay-disable-totp").exists()).toBe(false);
    expect(auth.isTokenRotationPending).toBe(false);
    w.unmount();
  });
});
