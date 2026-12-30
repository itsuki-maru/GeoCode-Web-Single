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
import { getUserInfoUrl, userPrivacySettingUrl } from "@/router/urls";
import apiClient from "@/axiosClient";
import { useApplicationInitStore } from "@/stores/appInits";
import { useAuthStore } from "@/stores/auth";
import { invalidateMapAccountRecords } from "@/stores/map-persistence";
import { useMapObjectStore } from "@/stores/mapobjects";
import { useShapeStore } from "@/stores/shapes";
import { baseUrl } from "@/settingMobile";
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
const { isUserPrivate, passwordLoginAllowed, readingInfo, savingPrivacy } = toRefs(settings);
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
  () => isUserPrivate.value === undefined || passwordLoginAllowed.value === undefined,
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
    passkeySettingsOpen.value = false;
    isOpenUserSettingModal.value = false;
  } else {
    isOpenUserSettingModal.value = true;
  }
};

const isOpenPasswordUpdateModal = ref(false);
const passwordUpdateNotice = ref<{ title: string; message: string }>();
const showPasswordUpdateNotice = (title: string, message: string) => {
  isOpenPasswordUpdateModal.value = false;
  passwordUpdateNotice.value = { title, message };
};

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

defineExpose({
  openCloseUserSettingModal,
  isUserPrivate,
});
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
        mobile
        compact-close
        @close="passkeySettingsOpen = false"
        @message="emit('message', $event)"
        @policy="setPasswordPolicy"
      />
      <template v-else>
        <ModalHeader
          mobile
          inline-when-fits
          :title="['プライバシー', '設定の変更']"
          @close="openCloseUserSettingModal"
        />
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
      </template>
    </div>
  </div>

  <!-- パスワード更新モーダル -->
  <div id="overlay-update-password" v-if="isOpenPasswordUpdateModal && isAllowUserUpdatePassword">
    <PasswordUpdateForm
      mobile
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

  <!-- 各種メッセージモーダル -->
  <div id="overlay-message" v-show="isMessageModal">
    <div id="content-message">
      <ModalHeader
        mobile
        inline-when-fits
        title="メッセージ"
        @close="messageModalOpenClose('No Message')"
      />
      <p>
        <strong>{{ messageText }}</strong>
      </p>
    </div>
  </div>
</template>

<style scoped>
/* ユーザー設定モーダル */
#overlay-update-user {
  z-index: 3;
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
  z-index: 4;
  width: 90%;
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
}

#content-update-user.passkey-panel {
  width: min(540px, calc(100vw - 24px));
}

.recheck-account,
.setting-btn {
  min-width: 56px;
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
#overlay-message {
  z-index: 5;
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
#content-message {
  z-index: 6;
  width: 90%;
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
}

#content-message {
  max-height: calc(100dvh - 64px);
  overflow-y: auto;
  overflow-wrap: anywhere;
}

#content-message > p {
  margin: 0;
  padding-block: 12px;
}

.reauthentication-overlay {
  z-index: 7;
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
  z-index: 8;
  width: min(100%, 520px);
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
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
</style>
