<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import apiClient from "@/axiosClient";
import { passkeysUrl } from "@/router/urls";
import { useApplicationInitStore } from "@/stores/appInits";
import { useAuthStore } from "@/stores/auth";
import { authenticatePasskey, canUsePasskey, passkeyErrorMessage } from "./passkey";

const props = defineProps<{ username: string; disabled: boolean }>();
const emit = defineEmits<{
  pending: [value: boolean];
  login: [user: string];
  error: [message: string];
}>();
const auth = useAuthStore();
const config = useApplicationInitStore();
const available = computed(() =>
  canUsePasskey(config.appInitData.passkeyEnabled, config.appInitData.passkeyOrigin),
);
const busy = ref(false);
let request: AbortController | undefined;

function cancel() {
  request?.abort();
  request = undefined;
  busy.value = false;
  emit("pending", false);
}

watch([() => props.username, () => auth.identityEpoch, available], cancel, { flush: "sync" });
onBeforeUnmount(cancel);

async function login() {
  if (props.disabled || busy.value || !available.value) return;
  const username = props.username;
  if (!/^[A-Za-z0-9@_.-]{3,256}$/.test(username)) {
    emit("error", "ユーザー名を入力してください。");
    return;
  }
  request = new AbortController();
  const { signal } = request;
  busy.value = true;
  emit("pending", true);
  try {
    const start = await apiClient.post(passkeysUrl + "/login/start", { username }, { signal });
    const proof = await authenticatePasskey(start.data, signal);
    signal.throwIfAborted();
    const response = await apiClient.post(passkeysUrl + "/login/finish", proof, { signal });
    signal.throwIfAborted();
    if (
      response.data.success !== true ||
      response.data.totp_required !== false ||
      response.data.user !== username
    ) {
      throw new Error("Invalid passkey login response");
    }
    emit("login", response.data.user);
  } catch (error) {
    if (!signal.aborted) emit("error", passkeyErrorMessage(error));
  } finally {
    if (!signal.aborted) cancel();
  }
}
</script>

<template>
  <button
    v-if="available"
    class="passkey-login"
    type="button"
    :disabled="disabled || busy"
    @click="login"
  >
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="7" r="3.5" />
      <path d="M2 20v-1a6 6 0 0 1 10-4.5" />
      <circle cx="18" cy="11" r="3" />
      <path d="M18 14v7m0-3h2m-2 3h2" />
    </svg>
    {{ busy ? "本人確認中…" : "パスキーでログイン" }}
  </button>
  <p v-else-if="config.appInitData.passkeyEnabled" class="passkey-unavailable">
    パスキーは対応ブラウザから登録時と同じURLでご利用ください。
  </p>
</template>

<style scoped>
.passkey-login {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  margin-top: 12px;
  padding: 8px;
  font-size: 16px;
  font-weight: 600;
  border-radius: 5px;
  border: 1px solid #9ebfdf;
  color: #fff;
  background: linear-gradient(#405779, #304464);
  text-shadow: 1px 1px 1px rgba(0, 0, 0, 0.4);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.1),
    0 1px 2px rgba(0, 0, 0, 0.35);
  cursor: pointer;
}

.passkey-login:enabled:hover {
  background: linear-gradient(#4c6991, #3b557c);
  border-color: #c1deff;
}

.passkey-login:enabled:active {
  background: #283b55;
  box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.4);
}

.passkey-login:focus-visible {
  outline: 2px solid #d5eaff;
  outline-offset: -4px;
}

@media (pointer: coarse) {
  .passkey-login {
    min-height: 46px;
  }
}

.passkey-login:disabled {
  opacity: 0.65;
  cursor: wait;
}

.passkey-unavailable {
  font-size: 14px;
  color: #fff;
}
</style>
