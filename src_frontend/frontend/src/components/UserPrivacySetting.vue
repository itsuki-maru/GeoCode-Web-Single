<script setup lang="ts">
import { ref, onBeforeUnmount, computed, watch, reactive, toRefs } from "vue";
import {
  accountSettings,
  initialAccountSettings,
} from "../../../template-scripts/src/auth/accountSettings";
import { useRouter } from "vue-router";
import AccountSettingRow from "../../../template-scripts/src/auth/AccountSettingRow.vue";
import PasskeySettings from "../../../template-scripts/src/auth/PasskeySettings.vue";
import PasswordUpdateForm from "../../../template-scripts/src/auth/PasswordUpdateForm.vue";
import ModalHeader from "../../../template-scripts/src/common/ModalHeader.vue";
import { totpSettingError } from "../../../template-scripts/src/auth/authErrors";
import {
  authRequestTimeout,
  TokenRotationBlocked,
  withTokenRotation,
} from "../../../template-scripts/src/auth/tokenRotation";
import QRCode from "qrcode";
import {
  getUserInfoUrl,
  userPrivacySettingUrl,
  userTotpSettingUrl,
  userTotpVerifyUrl,
  userTotpDisableUrl,
} from "@/router/urls";
import apiClient from "@/axiosClient";
import { useApplicationInitStore } from "@/stores/appInits";
import { useAuthStore } from "@/stores/auth";
import { invalidateMapAccountRecords } from "@/stores/map-persistence";
import { useMapObjectStore } from "@/stores/mapobjects";
import { useShapeStore } from "@/stores/shapes";
import { baseUrl } from "@/setting";
import {
  getMapCacheHours,
  setMapCacheHours,
} from "../../../template-scripts/src/map/common/map-cache-duration";

const emit = defineEmits<{
  message: [text: string];
}>();

const appInitStore = useApplicationInitStore();
const authStore = useAuthStore();
const router = useRouter();
const settings = reactive(initialAccountSettings());
const { isUserPrivate, isTotpAuth, passwordLoginAllowed, readingInfo, savingPrivacy } =
  toRefs(settings);
const { reset, readAccountInfo, setPasswordPolicy, togglePrivacy } = accountSettings(
  settings,
  () =>
    apiClient.get(getUserInfoUrl, {
      timeout: 15_000,
      adapter: "fetch",
      fetchOptions: { cache: "no-store" },
    }),
  (isPrivate) =>
    apiClient.put(userPrivacySettingUrl, { is_private: isPrivate }, { timeout: 15_000 }),
  (message) => emit("message", message),
);
const passkeySettingsOpen = ref(false);
const passkeysConfigured = computed(
  () =>
    appInitStore.appInitData.passkeyEnabled &&
    appInitStore.appInitData.passkeyOrigin === window.location.origin,
);
const isAllowUserUpdatePassword = computed(
  () => appInitStore.appInitData.allowUserUpdatePassword && passwordLoginAllowed.value === true,
);
const unconfirmed = computed(
  () =>
    isUserPrivate.value === undefined ||
    isTotpAuth.value === undefined ||
    passwordLoginAllowed.value === undefined,
);
const isOpenUserSettingModal = ref(false);
const cacheHours = ref<number | string>("");
const cacheHoursSaveFailed = ref(false);
watch(
  [isOpenUserSettingModal, () => authStore.accountId],
  ([open, accountId]) => {
    if (open) {
      cacheHours.value = getMapCacheHours(baseUrl, accountId);
      cacheHoursSaveFailed.value = false;
    }
  },
  { flush: "sync" },
);
const applyCacheHours = async () => {
  const accountId = authStore.accountId;
  if (!accountId) return;
  const previous = getMapCacheHours(baseUrl, accountId);
  let hours: number;
  try {
    hours = setMapCacheHours(baseUrl, accountId, cacheHours.value);
  } catch {
    cacheHours.value = previous;
    cacheHoursSaveFailed.value = true;
    return;
  }
  cacheHours.value = hours;
  cacheHoursSaveFailed.value = false;
  if (hours === previous || (hours > 0 && previous > 0)) return;
  useMapObjectStore().invalidateCache();
  useShapeStore().invalidateCache();
  if (hours === 0) await invalidateMapAccountRecords(accountId);
};
const openCloseUserSettingModal = (): void => {
  if (isOpenUserSettingModal.value) {
    if (submitting.value) return;
    closeTotpModal();
    passkeySettingsOpen.value = false;
    isOpenUserSettingModal.value = false;
  } else {
    isOpenUserSettingModal.value = true;
  }
};

const totpDialog = ref<"loading" | "ready" | "expired" | "error" | "disable">();
const token = ref("");
const submitting = ref(false);
const canSubmit = computed(
  () =>
    (totpDialog.value === "ready" || totpDialog.value === "disable") &&
    !submitting.value &&
    /^\d{6}$/.test(token.value),
);
const totpQrCodeCanvas = ref<HTMLCanvasElement>();
const requestId = ref(0);
let setupPending: Promise<unknown> | undefined;
let waitingToSave: AbortController | undefined;

function closeTotpModal() {
  ++requestId.value;
  waitingToSave?.abort();
  waitingToSave = undefined;
  if (totpQrCodeCanvas.value) totpQrCodeCanvas.value.width = 0;
  token.value = "";
  totpDialog.value = undefined;
  submitting.value = false;
}

onBeforeUnmount(closeTotpModal);

function totpRequestGuard() {
  const id = requestId.value;
  const { identityEpoch, accountId } = authStore;
  return () =>
    id === requestId.value &&
    !!totpDialog.value &&
    identityEpoch === authStore.identityEpoch &&
    accountId === authStore.accountId;
}

async function openTotpModal() {
  if (
    readingInfo.value ||
    savingPrivacy.value ||
    isTotpAuth.value === undefined ||
    (totpDialog.value && totpDialog.value !== "error")
  )
    return;
  closeTotpModal();
  totpDialog.value = isTotpAuth.value ? "disable" : "loading";
  if (isTotpAuth.value) return;
  const current = totpRequestGuard();
  // setup はサーバー上の仮鍵を書き換える。閉じて再度開いた場合も発行を重ねない。
  if (setupPending) await setupPending.catch(() => {});
  if (!current()) return;
  let canvas: HTMLCanvasElement | undefined;
  try {
    const setup = apiClient.post(userTotpSettingUrl, undefined, { timeout: authRequestTimeout });
    setupPending = setup;
    const { data } = await setup.finally(() => {
      setupPending = undefined;
    });
    if (!current()) return;
    canvas = totpQrCodeCanvas.value;
    if (
      !canvas ||
      typeof data.otpauth_url !== "string" ||
      !data.otpauth_url.startsWith("otpauth://")
    ) {
      throw new Error("Invalid TOTP setup");
    }
    await QRCode.toCanvas(canvas, data.otpauth_url, {
      width: 128,
      margin: 0,
      errorCorrectionLevel: "H",
      color: { dark: "#000000", light: "#ffffff" },
    });
    if (current()) totpDialog.value = "ready";
  } catch (error) {
    if (!current()) return;
    const status = (error as { response?: { status?: number } })?.response?.status;
    totpDialog.value = status === 401 ? "expired" : "error";
  } finally {
    if (canvas && (!current() || totpDialog.value !== "ready")) canvas.width = 0;
  }
}

async function submitTotp() {
  if (!canSubmit.value) return;
  const current = totpRequestGuard();
  const enable = totpDialog.value === "ready";
  const payload = { token: token.value };
  token.value = "";
  submitting.value = true;
  waitingToSave = new AbortController();
  try {
    await withTokenRotation(
      authStore,
      (timeout) =>
        apiClient.post(enable ? userTotpVerifyUrl : userTotpDisableUrl, payload, { timeout }),
      { isCurrent: current, signal: waitingToSave.signal },
    );
    if (!current()) return;
    isTotpAuth.value = enable;
    closeTotpModal();
    messageModalOpenClose(
      enable ? "二段階認証が有効になりました。" : "2段階認証を無効化しました。",
    );
  } catch (error) {
    if (!current()) return;
    if (error instanceof TokenRotationBlocked) {
      closeTotpModal();
      messageModalOpenClose(error.message);
      return;
    }
    const response = (error as { response?: { status?: number; data?: { error?: string } } })
      ?.response;
    if (!response?.status || response.status >= 500 || response.status === 408) {
      // 応答を受け取れなくても保存済みの場合がある。確認コードの再送はしない。
      isTotpAuth.value = undefined;
      await readAccountInfo();
      if (!current()) return;
      closeTotpModal();
      messageModalOpenClose(
        isTotpAuth.value === undefined
          ? "2段階認証の設定を確認できませんでした。再度ログインして設定をご確認ください。"
          : `設定を再確認しました。現在、2段階認証は${isTotpAuth.value ? "有効" : "無効"}です。`,
      );
      return;
    }
    if (
      response.status === 401 &&
      ["token_expired", "refresh_token_expired"].includes(response.data?.error ?? "")
    ) {
      closeTotpModal();
    }
    messageModalOpenClose(totpSettingError(error));
  } finally {
    if (current()) {
      waitingToSave = undefined;
      submitting.value = false;
    }
  }
}

const isOpenPasswordUpdateModal = ref(false);
const passwordUpdateNotice = ref<{ title: string; message: string }>();
const showPasswordUpdateNotice = (title: string, message: string) => {
  isOpenPasswordUpdateModal.value = false;
  passwordUpdateNotice.value = { title, message };
};

defineExpose({
  openCloseUserSettingModal,
  isUserPrivate,
  isTotpAuth,
});

// メッセージ表示モーダル機能
const isMessageModal = ref(false);
const messageText = ref("");
const messageModalOpenClose = (message: string): void => {
  if (!isMessageModal.value) {
    messageText.value = message;
    isMessageModal.value = true;
  } else {
    isMessageModal.value = false;
    messageText.value = "";
  }
};

const redirectToLoginAfterPasswordUpdate = (): void => {
  authStore.logout();
  void router.replace("/account/login");
};
onBeforeUnmount(reset);
const identity = [
  () => authStore.identityEpoch,
  () => authStore.accountId,
  () => authStore.isAuthenticated,
];
watch(
  identity,
  () => {
    reset();
    closeTotpModal();
    isOpenPasswordUpdateModal.value = false;
    passwordUpdateNotice.value = undefined;
    passkeySettingsOpen.value = false;
    isMessageModal.value = false;
    messageText.value = "";
  },
  { flush: "sync" },
);
watch(
  identity,
  () => {
    if (authStore.isAuthenticated) void readAccountInfo();
  },
  { immediate: true },
);
</script>

<template>
  <div id="overlay-update-user" v-show="isOpenUserSettingModal">
    <div id="content-update-user" :class="{ 'passkey-panel': passkeySettingsOpen }">
      <PasskeySettings
        v-if="passkeySettingsOpen && passkeysConfigured"
        compact-close
        @close="passkeySettingsOpen = false"
        @message="emit('message', $event)"
        @policy="setPasswordPolicy"
      />
      <template v-else>
        <ModalHeader title="プライバシー設定の変更" @close="openCloseUserSettingModal" />
        <div class="privacy-settings-body">
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Set</th>
              </tr>
            </thead>
            <tbody>
              <AccountSettingRow
                label="プライバシーモード"
                title="アカウントのプライバシー設定を切り替えます。"
                :enabled="isUserPrivate"
                :reading="readingInfo"
                :saving="savingPrivacy"
                @toggle="togglePrivacy"
              />
              <AccountSettingRow
                label="2段階認証"
                title="アカウントの2段階認証設定を切り替えます。"
                :enabled="isTotpAuth"
                :reading="readingInfo"
                :disabled="savingPrivacy"
                @toggle="openTotpModal"
              />
              <tr v-if="unconfirmed">
                <td class="mode">{{ readingInfo ? "設定を確認中" : "未確認の設定があります" }}</td>
                <td>
                  <button
                    type="button"
                    class="recheck-account"
                    :disabled="readingInfo || savingPrivacy"
                    @click="readAccountInfo"
                  >
                    再確認
                  </button>
                </td>
              </tr>
              <tr v-if="isAllowUserUpdatePassword">
                <td class="mode"><strong>パスワード変更</strong></td>
                <td>
                  <button
                    class="setting-btn"
                    type="button"
                    :disabled="readingInfo || savingPrivacy"
                    @click="isOpenPasswordUpdateModal = true"
                  >
                    変更
                  </button>
                </td>
              </tr>
              <tr v-if="passkeysConfigured">
                <td class="mode"><strong>パスキーとログイン方法</strong></td>
                <td>
                  <button class="setting-btn" type="button" @click="passkeySettingsOpen = true">
                    管理
                  </button>
                </td>
              </tr>
              <tr>
                <td class="mode">
                  <strong><label for="map-cache-hours">地図キャッシュの有効時間</label></strong>
                  <p id="map-cache-hours-help">
                    このブラウザで使う設定です。0時間にするとキャッシュを使わずに取得します。
                  </p>
                </td>
                <td>
                  <span class="cache-hours-value">
                    <input
                      id="map-cache-hours"
                      v-model="cacheHours"
                      type="number"
                      min="0"
                      step="any"
                      inputmode="decimal"
                      :disabled="!authStore.accountId"
                      aria-describedby="map-cache-hours-help"
                      @input="cacheHoursSaveFailed = false"
                      @change="applyCacheHours"
                      @keydown.enter.prevent="($event.currentTarget as HTMLInputElement).blur()"
                    />
                    時間
                  </span>
                  <p v-if="cacheHoursSaveFailed" class="cache-hours-error" role="alert">
                    このブラウザに設定を保存できませんでした。
                  </p>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </div>
  </div>

  <!-- パスワード更新モーダル -->
  <div id="overlay-update-password" v-if="isOpenPasswordUpdateModal && isAllowUserUpdatePassword">
    <PasswordUpdateForm
      compact-close
      @close="isOpenPasswordUpdateModal = false"
      @login-required="showPasswordUpdateNotice"
      @message="messageModalOpenClose"
    />
  </div>

  <div v-if="passwordUpdateNotice" class="reauthentication-overlay">
    <div
      class="reauthentication-content"
      role="dialog"
      aria-modal="true"
      aria-labelledby="password-updated-title"
    >
      <h2 id="password-updated-title" class="modal-h2">{{ passwordUpdateNotice.title }}</h2>
      <p>{{ passwordUpdateNotice.message }}</p>
      <button type="button" v-on:click="redirectToLoginAfterPasswordUpdate">ログイン画面へ</button>
    </div>
  </div>

  <!-- 2段階認証無効化モーダル -->
  <div id="overlay-disable-totp" v-if="totpDialog === 'disable'">
    <div
      id="content-disable-totp"
      role="dialog"
      aria-modal="true"
      aria-labelledby="disable-totp-title"
    >
      <h2 id="disable-totp-title" class="modal-h2">2段階認証の無効化</h2>
      <p>認証アプリに表示されている現在の6桁コードを入力してください。</p>
      <form @submit.prevent="submitTotp">
        <input
          class="totp-disable-input"
          type="text"
          inputmode="numeric"
          autocomplete="one-time-code"
          pattern="[0-9]{6}"
          maxlength="6"
          placeholder="XXXXXX"
          aria-label="6桁の確認コード"
          required
          v-model.trim="token"
          :disabled="submitting"
        />
        <div class="btn-zone">
          <button type="button" @click="closeTotpModal()" :disabled="submitting">キャンセル</button>
          <button type="submit" class="danger-btn" :disabled="!canSubmit">
            {{ submitting ? "確認中..." : "無効化" }}
          </button>
        </div>
      </form>
    </div>
  </div>

  <!-- QR生成モーダル -->
  <div id="overlay-gen-qrcode" v-if="totpDialog && totpDialog !== 'disable'">
    <div id="content-gen-qrcode">
      <ModalHeader
        title="2段階認証"
        wrap-when-narrow
        :close-disabled="submitting"
        @close="closeTotpModal"
      />
      <div class="totp-setup">
        <p v-if="totpDialog === 'loading'" role="status">QRコードを準備しています…</p>
        <p v-else-if="totpDialog === 'expired'" role="alert">
          セッションの有効期限が切れました。再度ログインしてください。
        </p>
        <template v-else-if="totpDialog === 'error'">
          <p role="alert">QRコードを表示できませんでした。再取得してください。</p>
          <button class="setting-btn" type="button" @click="openTotpModal()">再取得</button>
        </template>
        <p v-else>このQRコードをGoogle Authenticator等で読み取ってください。</p>
        <div v-show="totpDialog === 'ready'" class="setting-contents">
          <div class="qrcode">
            <canvas :key="requestId" ref="totpQrCodeCanvas" width="128" height="128"></canvas>
          </div>
        </div>
        <form class="post-code" @submit.prevent="submitTotp">
          <label class="post-code-label" for="totp-enable-code">確認コード（6桁）：</label>
          <input
            id="totp-enable-code"
            class="post-code-input"
            inputmode="numeric"
            autocomplete="one-time-code"
            pattern="[0-9]{6}"
            :disabled="totpDialog !== 'ready' || submitting"
            v-model.trim="token"
            maxlength="6"
            required
            placeholder="XXXXXX"
          />
          <button class="post-code-btn" type="submit" :disabled="!canSubmit">
            {{ submitting ? "確認中..." : "認証して有効化" }}
          </button>
        </form>
      </div>
    </div>
  </div>

  <!-- 各種メッセージモーダル -->
  <div id="overlay-message" v-show="isMessageModal">
    <div id="content-message">
      <ModalHeader
        title="メッセージ"
        wrap-when-narrow
        @close="messageModalOpenClose('No Message')"
      />
      <p class="input-text-zone">
        <strong>{{ messageText }}</strong>
      </p>
    </div>
  </div>
</template>

<style scoped>
/* ユーザー設定モーダル */
#overlay-update-user {
  z-index: 1;
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background-color: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
}

#content-update-user {
  box-sizing: border-box;
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  z-index: 2;
  width: 50%;
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
}

#content-update-user.passkey-panel {
  width: min(540px, calc(100vw - 24px));
}

#content-update-user:not(.passkey-panel) {
  display: flex;
  flex-direction: column;
  min-width: min(500px, calc(100vw - 32px));
}

.privacy-settings-body {
  overflow: auto;
}

.recheck-account,
.setting-btn {
  min-width: 64px;
  padding: 0.4em 0.8em;
}

.cache-hours-value {
  white-space: nowrap;
}

.cache-hours-value input {
  width: 4.5em;
  padding: 0.3em;
}

#map-cache-hours-help,
.cache-hours-error {
  margin: 0.4em 0 0;
  font-size: 0.9em;
}

#overlay-update-password,
#overlay-disable-totp {
  z-index: 15;
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background-color: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
}

#content-update-password,
#content-disable-totp {
  z-index: 16;
  width: 32%;
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
}

.reauthentication-overlay {
  z-index: 21;
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  padding: 16px;
  background-color: rgba(0, 0, 0, 0.5);
  text-align: center;
}

.reauthentication-content {
  z-index: 22;
  width: min(100%, 520px);
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
}

.totp-disable-input {
  width: 100%;
  margin: 12px 0 20px;
  padding: 0.6em 1.2em;
  border-radius: 5px;
  box-sizing: border-box;
  font-size: 24px;
  letter-spacing: 0.25em;
  text-align: center;
}

.danger-btn {
  background-color: #b42318;
  color: white;
}

.danger-btn:hover:not(:disabled) {
  background-color: #8f1c13;
}

.danger-btn:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.mode {
  font-size: 1em;
}
table {
  width: 100%;
}

thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: rgb(44, 52, 78);
  color: whitesmoke;
}

td,
th {
  text-align: center;
}

th:nth-child(1) {
  width: 90%;
}

th:nth-child(2) {
  width: 10%;
}

/* QRコード生成モーダル */
#overlay-gen-qrcode {
  z-index: 15;
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background-color: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
}

#content-gen-qrcode {
  z-index: 16;
  width: max(40%, 300px);
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
}

.totp-setup {
  display: grid;
  grid-template-columns: minmax(0, max-content);
  justify-content: center;
}

.totp-setup > p {
  margin-top: 0;
}

.qrcode {
  margin-bottom: 5%;
  display: grid;
  place-items: center;
}

.post-code {
  display: grid;
  width: 100%;
}

.post-code-label {
  margin-top: 12px;
}

.post-code-input {
  min-width: 0;
  font-size: 24px;
  height: 40px;
  text-align: center;
  border-radius: 5px;
}

.post-code-btn {
  margin-top: 12px;
  background-color: #184aa5;
  font-size: 16px;
}

.post-code-btn:hover:not(:disabled) {
  background-color: #152852;
}

.post-code-btn:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

/* メッセージモーダル */
#overlay-message {
  z-index: 19;
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background-color: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
}

#content-message {
  z-index: 20;
  width: 20%;
  min-width: min(268px, calc(100vw - 64px));
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
}

#content-message > p {
  margin: 0;
  padding-block: 12px;
}

#content-gen-qrcode,
#content-message {
  max-height: calc(100dvh - 2em - 32px);
  overflow-y: auto;
  overflow-wrap: anywhere;
}

@media (max-width: 768px) {
  #content-update-password,
  #content-disable-totp {
    width: 90%;
  }
}

@media (orientation: portrait) {
  #overlay-update-user,
  #overlay-update-password,
  #overlay-disable-totp,
  #overlay-gen-qrcode,
  #overlay-message {
    box-sizing: border-box;
    padding: 16px;
  }

  #content-update-user,
  #content-update-password,
  #content-disable-totp,
  #content-gen-qrcode,
  #content-message {
    box-sizing: border-box;
    max-width: 100%;
    max-height: calc(100dvh - 32px);
    overflow-y: auto;
  }

  #content-update-user {
    width: min(calc(100vw - 32px), 760px);
  }

  #content-update-password,
  #content-disable-totp,
  #content-message {
    width: min(calc(100vw - 32px), 520px);
  }

  #content-gen-qrcode {
    width: min(calc(100vw - 32px), 600px);
  }
}

/* 確認コード欄と認証ボタンの幅300pxを確保できるよう、狭い画面では左右の余白を詰める。 */
@media (width < 364px) {
  #overlay-gen-qrcode {
    padding-inline: 0;
  }

  #content-gen-qrcode {
    box-sizing: border-box;
    width: min(100%, 316px);
    padding-inline: 8px;
  }

  #content-gen-qrcode > .modal-header {
    padding-inline: 8px;
  }
}
</style>
