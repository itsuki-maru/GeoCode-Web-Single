<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import apiClient from "@/axiosClient";
import { passkeysUrl, userPasswordUpdateUrl } from "@/router/urls";
import { useApplicationInitStore } from "@/stores/appInits";
import { useAuthStore } from "@/stores/auth";
import { authenticatePasskey, canUsePasskey, passkeyErrorMessage } from "./passkey";
import { authRateLimitMessage } from "./authErrors";
import ModalHeader from "../common/ModalHeader.vue";

defineProps<{ compactClose?: boolean; mobile?: boolean }>();

const emit = defineEmits<{
  close: [];
  loginRequired: [title: string, message: string];
  message: [text: string];
}>();

const MIN_PASSWORD_LENGTH = 8;
const SAVE_TIMEOUT_MS = 30_000;
const auth = useAuthStore();
const config = useApplicationInitStore();
const controller = new AbortController();
const { signal } = controller;
const hasPasskeys = ref(false);
const usePasskey = ref(false);
const listFailed = ref(false);
const currentPassword = ref("");
const newPassword = ref("");
const checkPassword = ref("");
const phase = ref<"loading" | "verify" | "save">();
const busy = computed(() => phase.value !== undefined);

function stop() {
  if (signal.aborted) return;
  controller.abort();
  if (phase.value === "save") auth.cancelReauthentication();
  currentPassword.value = newPassword.value = checkPassword.value = "";
}
function close() {
  stop();
  emit("close");
}
onBeforeUnmount(stop);
watch([() => auth.identityEpoch, () => auth.accountId], close, { flush: "sync" });

type RequestError = { response?: { status?: number; data?: { error?: string } } };

function isSessionExpired(error: unknown) {
  const response = (error as RequestError | null)?.response;
  const code = response?.data?.error;
  // 現在のパスワードの誤りや本人確認の失敗でも 401 が返る。
  return response?.status === 401 && (code === "token_expired" || code === "refresh_token_expired");
}

function showSessionExpired() {
  if (phase.value !== "save") auth.beginReauthentication();
  emit(
    "loginRequired",
    "再ログインが必要です",
    "セッションの有効期限が切れました。もう一度ログインしてから、パスワードを変更してください。",
  );
}

async function loadPasskeys() {
  const { passkeyEnabled, passkeyOrigin } = config.appInitData;
  if (!canUsePasskey(passkeyEnabled, passkeyOrigin)) return;
  phase.value = "loading";
  try {
    // 利用実績のない登録直後のパスキーも本人確認に使える。
    const { data } = await apiClient.get<{ items: unknown[] }>(passkeysUrl, { signal });
    if (signal.aborted) return;
    if (!Array.isArray(data.items)) throw new Error("Invalid passkey list");
    hasPasskeys.value = data.items.length > 0;
    usePasskey.value = hasPasskeys.value;
  } catch (error) {
    if (signal.aborted) return;
    if (isSessionExpired(error)) return showSessionExpired();
    listFailed.value = true;
  } finally {
    if (!signal.aborted) phase.value = undefined;
  }
}
onMounted(loadPasskeys);

async function updatePassword() {
  if (signal.aborted || busy.value || auth.isReauthenticationPending || auth.isTokenRotationPending)
    return;
  if (!usePasskey.value && !currentPassword.value) {
    emit("message", "現在のパスワードを入力してください。");
    return;
  }
  if (!newPassword.value) {
    emit("message", "パスワードが入力されていません。");
    return;
  }
  if (Array.from(newPassword.value).length < MIN_PASSWORD_LENGTH) {
    emit("message", `パスワードは${MIN_PASSWORD_LENGTH}文字以上で入力してください。`);
    return;
  }
  if (newPassword.value !== checkPassword.value) {
    emit("message", "パスワードが一致しません。");
    return;
  }

  phase.value = "verify";
  try {
    let url = userPasswordUpdateUrl;
    let payload;
    if (usePasskey.value) {
      const start = await apiClient.post(
        passkeysUrl + "/reauth/start",
        { action: "password_update" },
        { signal },
      );
      const reauth = await authenticatePasskey(start.data, signal);
      signal.throwIfAborted();
      url = passkeysUrl + "/password-update";
      payload = { new_password: newPassword.value, reauth };
    } else {
      payload = { current_password: currentPassword.value, new_password: newPassword.value };
    }
    // 更新時のみ自動再送を抑止し、成功時はログイン画面に戻るまで待機する。
    phase.value = "save";
    auth.beginReauthentication();
    await apiClient.post(url, payload, { signal, timeout: SAVE_TIMEOUT_MS });
    if (!signal.aborted) {
      emit(
        "loginRequired",
        "パスワード変更完了",
        "パスワードを変更しました。セキュリティ保護のため、もう一度ログインしてください。",
      );
    }
  } catch (error) {
    if (signal.aborted) return;
    if (isSessionExpired(error)) return showSessionExpired();
    if (phase.value === "save") {
      const status = (error as RequestError | null)?.response?.status;
      // 応答が届かなくても、サーバーではすでに保存済みの可能性がある。
      if (!status || status === 408 || status >= 500) {
        emit(
          "loginRequired",
          "パスワード変更結果の確認",
          "パスワードの更新結果を確認できませんでした。新しいパスワードでログインできるか確認してください。",
        );
        return;
      }
      auth.cancelReauthentication();
    }
    const message =
      phase.value === "verify"
        ? "本人確認が完了しませんでした。再度試すか、現在のパスワードを選択してください。"
        : "パスワードの更新に失敗しました。";
    if (!usePasskey.value) currentPassword.value = "";
    emit(
      "message",
      usePasskey.value
        ? passkeyErrorMessage(error, message)
        : (authRateLimitMessage(error) ?? message),
    );
  } finally {
    phase.value = undefined;
  }
}
</script>

<template>
  <form
    id="content-update-password"
    method="post"
    aria-labelledby="password-update-title"
    @submit.prevent="updatePassword"
  >
    <ModalHeader :mobile="mobile" title="パスワード変更" title-id="password-update-title">
      <button
        type="button"
        :class="{ 'compact-modal-close': compactClose }"
        :disabled="phase === 'save'"
        @click="close"
      >
        閉じる
      </button>
    </ModalHeader>
    <p v-if="phase === 'loading'" role="status">本人確認の方法を確認しています…</p>
    <template v-else>
      <fieldset v-if="hasPasskeys" :disabled="busy">
        <legend>本人確認の方法</legend>
        <label>
          <input
            type="radio"
            name="verification"
            v-model="usePasskey"
            :value="true"
            @change="currentPassword = ''"
          />
          パスキー
        </label>
        <label>
          <input type="radio" name="verification" v-model="usePasskey" :value="false" />
          現在のパスワード
        </label>
      </fieldset>
      <p v-else-if="listFailed" role="alert">
        パスキーを確認できませんでした。再度試すには、この画面を開き直してください。
      </p>
      <label v-if="!usePasskey" class="password-field">
        現在のパスワード
        <input
          id="current-password"
          name="current-password"
          type="password"
          autocomplete="current-password"
          v-model="currentPassword"
          :disabled="busy"
        />
      </label>
      <label class="password-field">
        新しいパスワード（{{ MIN_PASSWORD_LENGTH }}文字以上）
        <input
          id="new-password"
          name="new-password"
          type="password"
          autocomplete="new-password"
          v-model="newPassword"
          :disabled="busy"
        />
      </label>
      <label class="password-field">
        新しいパスワード（確認）
        <input
          id="check-password"
          name="check-password"
          type="password"
          autocomplete="new-password"
          v-model="checkPassword"
          :disabled="busy"
        />
      </label>
    </template>
    <div class="btn-zone">
      <button type="submit" :disabled="busy">
        {{ phase === "verify" ? "本人確認中…" : phase === "save" ? "更新中…" : "更新" }}
      </button>
    </div>
  </form>
</template>

<style scoped>
form {
  box-sizing: border-box;
  max-width: calc(100vw - 24px);
  max-height: calc(100dvh - 24px);
  overflow-y: auto;
}
/* PC版では画面幅に対してフォームが狭い場合も見出しを中央に保つ。 */
.modal-header:not(.mobile-modal-header) {
  container-type: inline-size;
}
@container (max-width: 380px) {
  .modal-header :deep(.modal-h2) {
    grid-area: 2 / 1 / auto / -1;
    margin-top: 8px;
  }
}
fieldset {
  min-width: 0;
  margin: 0 0 14px;
  padding: 6px 12px 10px;
  border: 1px solid #acbad0;
  border-radius: 6px;
  text-align: left;
}
fieldset label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-right: 10px;
  padding: 5px 0;
  cursor: pointer;
}
.password-field {
  display: block;
  margin-bottom: 14px;
  text-align: left;
}
.password-field input {
  display: block;
  width: 100%;
  box-sizing: border-box;
  margin-top: 4px;
  padding: 8px;
  border: 1px solid #acbad0;
  border-radius: 5px;
  font-size: 16px;
}
.btn-zone {
  display: flex;
  justify-content: flex-end;
  margin-top: 18px;
}
</style>
