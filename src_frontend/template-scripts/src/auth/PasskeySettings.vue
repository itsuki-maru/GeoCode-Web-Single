<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useApplicationInitStore } from "@/stores/appInits";
import { useAuthStore } from "@/stores/auth";
import apiClient from "@/axiosClient";
import { getUserInfoUrl, passkeysUrl, passwordLoginUrl } from "@/router/urls";
import PermissionSwitch from "./PermissionSwitch.vue";
import ModalHeader from "../common/ModalHeader.vue";
import { nextCodeHint } from "./authErrors";
import {
  authRequestTimeout,
  TokenRotationBlocked,
  waitForPendingRefresh,
  withTokenRotation,
} from "./tokenRotation";
import {
  authenticatePasskey,
  canUsePasskey,
  passkeyErrorMessage,
  registerPasskey,
} from "./passkey";

interface PasskeyItem {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
}

interface Policy {
  password_login_allowed: boolean;
  password_login_revision: number;
  is_totp_enabled: boolean;
}

type Selection =
  | { action: "register" }
  | { action: "remove"; key: PasskeyItem }
  | { action: "password_login"; allowed: boolean };

defineProps<{ compactClose?: boolean; mobile?: boolean }>();

const emit = defineEmits<{
  close: [];
  message: [text: string];
  policy: [allowed: boolean | undefined];
}>();

const auth = useAuthStore();
const config = useApplicationInitStore();
const available = computed(() =>
  canUsePasskey(config.appInitData.passkeyEnabled, config.appInitData.passkeyOrigin),
);
const policy = ref<Policy>();
const items = ref<PasskeyItem[]>([]);
const maxCount = ref(0);
const selected = ref<Selection>();
const label = ref("");
const password = ref("");
const totp = ref("");
const usePassword = ref(false);
const inputError = ref("");
const phase = ref<"loading" | "verify" | "beforeCreate" | "waiting" | "commit">();
const busy = computed(() => phase.value !== undefined);
const showReload = computed(() => !policy.value && !busy.value);
// 登録操作の waiting は端末での作成成功後、登録確定の送信前に限る。
const registrationPending = computed(
  () => selected.value?.action === "register" && phase.value === "waiting",
);
const incompleteRegistration =
  "端末にパスキーが作成されましたが、このサービスへの登録は完了していません。";
const lastKeyProtected = computed(
  () => !policy.value?.password_login_allowed && items.value.length <= 1,
);
const canReauthWithPassword = computed(
  () =>
    selected.value?.action !== "password_login" && policy.value?.password_login_allowed === true,
);
const canReauthWithKey = computed(
  () =>
    available.value &&
    items.value.length > 0 &&
    (selected.value?.action !== "remove" || items.value.length > 1 || !canReauthWithPassword.value),
);
const actionLabel = computed(() => {
  switch (selected.value?.action) {
    case "register":
      return "パスキーを追加";
    case "remove":
      return "パスキーを削除";
    case "password_login":
      return selected.value.allowed ? "パスワードログインを許可" : "パスワードログインを禁止";
  }
});
const dates = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" });
function formatTime(value: string | null) {
  return value ? dates.format(new Date(value)) : "未使用";
}

let request: AbortController | undefined;
function clearSecrets() {
  password.value = "";
  totp.value = "";
}
function select(choice?: Selection) {
  if (phase.value === "commit") return;
  const notify = !choice && registrationPending.value && !request?.signal.aborted;
  request?.abort();
  phase.value = undefined;
  selected.value = choice;
  label.value = "";
  inputError.value = "";
  clearSecrets();
  usePassword.value = canReauthWithPassword.value && !canReauthWithKey.value;
  if (notify) emit("message", incompleteRegistration);
}

function stop() {
  request?.abort();
  clearSecrets();
}
onBeforeUnmount(stop);
watch(
  [() => auth.identityEpoch, () => auth.accountId],
  () => {
    stop();
    emit("close");
  },
  { flush: "sync" },
);

async function reload(resultMessage = "") {
  request = new AbortController();
  const { signal } = request;
  phase.value = "loading";
  try {
    const [account, list] = await Promise.all([
      apiClient.get<Policy>(getUserInfoUrl, { signal, timeout: authRequestTimeout }),
      apiClient.get<{ items: PasskeyItem[]; max_count: number }>(passkeysUrl, {
        signal,
        timeout: authRequestTimeout,
      }),
    ]);
    if (signal.aborted) return;
    if (
      typeof account.data.password_login_allowed !== "boolean" ||
      !Number.isInteger(account.data.password_login_revision) ||
      !Array.isArray(list.data.items)
    )
      throw new Error("Invalid passkey settings response");
    policy.value = account.data;
    items.value = list.data.items;
    maxCount.value = list.data.max_count;
    emit("policy", account.data.password_login_allowed);
    if (resultMessage) emit("message", resultMessage);
  } catch {
    if (signal.aborted) return;
    policy.value = undefined;
    // 操作結果が一覧の取得エラーで上書きされないよう、まとめて通知する。
    emit("message", resultMessage + "ログイン設定を取得できませんでした。再読み込みしてください。");
  } finally {
    if (!signal.aborted) phase.value = undefined;
  }
}
onMounted(reload);

async function submit() {
  const choice = selected.value;
  const info = policy.value;
  if (
    !choice ||
    !info ||
    busy.value ||
    auth.isTokenRotationPending ||
    auth.isReauthenticationPending
  )
    return;
  if (choice.action === "register" && !label.value.trim()) {
    inputError.value = "パスキーの名前を入力してください。";
    return;
  }
  if (usePassword.value) {
    if (
      !canReauthWithPassword.value ||
      !password.value ||
      (info.is_totp_enabled && !/^\d{6}$/.test(totp.value))
    ) {
      inputError.value = "現在のパスワードと必要な確認コードを入力してください。";
      return;
    }
  } else if (!canReauthWithKey.value) return;

  request = new AbortController();
  const { signal } = request;
  const { identityEpoch, accountId } = auth;
  const current = () =>
    !signal.aborted &&
    auth.identityEpoch === identityEpoch &&
    auth.accountId === accountId &&
    selected.value === choice;
  const options = { signal, timeout: authRequestTimeout };
  const operation =
    choice.action === "password_login"
      ? {
          action: choice.action,
          allowed: choice.allowed,
          expected_revision: info.password_login_revision,
        }
      : choice.action === "register"
        ? { action: choice.action, label: label.value.trim() }
        : { action: choice.action, id: choice.key.id };
  const passwordProof = usePassword.value
    ? {
        current_password: password.value,
        ...(info.is_totp_enabled ? { totp_token: totp.value } : {}),
      }
    : undefined;
  clearSecrets();
  inputError.value = "";
  phase.value = "verify";
  let sent = false;
  let resultMessage: string;
  try {
    const reauth =
      passwordProof ??
      (await authenticatePasskey(
        (await apiClient.post(passkeysUrl + "/reauth/start", operation, options)).data,
        signal,
      ));
    signal.throwIfAborted();

    let proof: Awaited<ReturnType<typeof registerPasskey>> | undefined;
    if (operation.action === "register") {
      const start = await apiClient.post(
        passkeysUrl + "/register/start",
        { label: operation.label, reauth },
        options,
      );
      if (!current()) return;
      // 端末での鍵作成前は先行更新だけを待つ。端末操作中の更新は保存直前に再確認する。
      phase.value = "beforeCreate";
      await waitForPendingRefresh(auth, { signal, isCurrent: current });
      if (!current()) return;
      phase.value = "verify";
      proof = await registerPasskey(start.data, signal);
    }
    if (!current()) return;
    phase.value = "waiting";
    resultMessage = await withTokenRotation(
      auth,
      async () => {
        phase.value = "commit";
        sent = true;
        if (operation.action === "register") {
          await apiClient.post(passkeysUrl + "/register/finish", proof, options);
          return "パスキーを追加しました。";
        }
        if (operation.action === "remove") {
          await apiClient.post(passkeysUrl + "/remove", { id: operation.id, reauth }, options);
          return "パスキーを削除しました。";
        }
        // 保存後の一覧取得に失敗したり、取得中に閉じたりしても古い許可を残さない。
        emit("policy", undefined);
        await apiClient.put(
          passwordLoginUrl,
          {
            allowed: operation.allowed,
            expected_revision: operation.expected_revision,
            reauth,
          },
          options,
        );
        return operation.allowed
          ? "パスワードログインを許可しました。"
          : "パスワードログインを禁止しました。";
      },
      { signal, isCurrent: () => phase.value === "waiting" && current() },
    );
    if (signal.aborted) return;
    selected.value = undefined;
  } catch (reason) {
    if (signal.aborted) return;
    if (reason instanceof TokenRotationBlocked) {
      const notice = registrationPending.value ? incompleteRegistration : "";
      emit("message", notice + reason.message);
      return;
    }
    const status = (reason as { response?: { status?: number } })?.response?.status;
    const needsCode = passwordProof?.totp_token && !(sent && operation.action === "register");
    resultMessage =
      status === 401
        ? "本人確認ができませんでした。" +
          (needsCode ? nextCodeHint : "入力内容を確認し、もう一度お試しください。")
        : sent && (!status || status === 408 || status >= 500)
          ? "操作の結果を確認できませんでした。最新の登録状況を確認してください。"
          : passkeyErrorMessage(reason);
    if (sent || status === 409) selected.value = undefined;
  } finally {
    if (!signal.aborted) phase.value = undefined;
  }
  if (signal.aborted) return;
  if (selected.value) emit("message", resultMessage);
  else await reload(resultMessage);
}
</script>

<template>
  <section class="passkey-settings" aria-labelledby="passkeys-title" :aria-busy="busy">
    <ModalHeader
      :mobile="mobile"
      :title="actionLabel ?? 'パスキーとログイン方法'"
      title-id="passkeys-title"
    >
      <button
        type="button"
        class="close-button"
        :class="{ 'compact-modal-close': compactClose }"
        :disabled="phase === 'commit'"
        @click="selected && policy ? select() : emit('close')"
      >
        閉じる
      </button>
    </ModalHeader>
    <p v-if="inputError" class="warning" role="alert">{{ inputError }}</p>
    <p v-if="phase === 'loading'" role="status">読み込み中…</p>

    <form v-if="selected && policy" method="post" @submit.prevent="submit">
      <label v-if="selected.action === 'register'">
        パスキーの名前
        <input
          v-model="label"
          type="text"
          maxlength="64"
          autocomplete="off"
          required
          placeholder="例：自宅のパソコン"
          :disabled="busy"
        />
      </label>
      <template v-else-if="selected.action === 'remove'">
        <p>
          「<strong>{{ selected.key.label }}</strong
          >」を削除しますか？ 同じパスキーを同期したすべての端末で使えなくなります。
        </p>
        <p v-if="items.length === 1">
          次回からパスワード{{ policy.is_totp_enabled ? "と確認コード" : "" }}が必要です。
        </p>
        <p v-if="!policy.password_login_allowed">削除せずに残すパスキーで本人確認してください。</p>
      </template>
      <p v-else-if="selected.allowed">
        現在のパスワードで再びログインできるようになります。{{
          policy.is_totp_enabled ? "2段階認証の確認コードも必要です。" : ""
        }}
      </p>
      <p v-else>
        次回からパスキーが必要です。端末の紛失に備え、別の認証器にも登録することをおすすめします。現在のShareCliは利用できなくなります。
      </p>
      <p class="notice">変更後は、ほかの端末やアプリからログアウトされます。</p>

      <fieldset v-if="canReauthWithPassword && canReauthWithKey" :disabled="busy">
        <legend>本人確認の方法</legend>
        <label
          ><input v-model="usePassword" type="radio" :value="false" @change="clearSecrets" />
          パスキー</label
        >
        <label
          ><input v-model="usePassword" type="radio" :value="true" @change="clearSecrets" />
          パスワード</label
        >
      </fieldset>
      <template v-if="usePassword">
        <label>
          現在のパスワード
          <input
            v-model="password"
            type="password"
            name="current-password"
            required
            autocomplete="current-password"
            :disabled="busy"
          />
        </label>
        <label v-if="policy.is_totp_enabled">
          認証アプリの確認コード
          <input
            v-model="totp"
            type="text"
            required
            inputmode="numeric"
            pattern="[0-9]{6}"
            maxlength="6"
            autocomplete="one-time-code"
            :disabled="busy"
          />
        </label>
      </template>
      <p v-else>登録済みのパスキーで本人確認を行います。</p>
      <div class="buttons">
        <button
          type="submit"
          :disabled="busy"
          :class="selected.action === 'remove' ? 'danger' : 'primary'"
        >
          <template v-if="phase === 'beforeCreate' || phase === 'waiting'">認証更新中…</template>
          <template v-else>{{
            phase === "commit" ? "変更中…" : busy ? "本人確認中…" : actionLabel
          }}</template>
        </button>
      </div>
    </form>

    <template v-else>
      <template v-if="policy && !busy">
        <div class="row">
          <strong>登録済みパスキー（{{ items.length }}/{{ maxCount }}）</strong>
          <button
            v-if="available"
            type="button"
            class="add-button"
            :disabled="items.length >= maxCount"
            @click="select({ action: 'register' })"
          >
            追加
          </button>
        </div>
        <p v-if="!available">
          このブラウザではパスキーを利用できません。対応ブラウザでお試しください。
        </p>
        <p v-if="!items.length">パスキーを追加すると、端末の生体認証やPINでログインできます。</p>
        <ul v-else>
          <li v-for="item in items" :key="item.id" class="row">
            <div>
              <strong>{{ item.label }}</strong>
              <small>登録日　{{ formatTime(item.created_at) }}</small>
              <small>最終使用　{{ formatTime(item.last_used_at) }}</small>
            </div>
            <button
              type="button"
              class="danger"
              :disabled="lastKeyProtected || (!available && !policy.password_login_allowed)"
              @click="select({ action: 'remove', key: item })"
            >
              削除
            </button>
          </li>
        </ul>
        <p v-if="lastKeyProtected">
          最後のパスキーを削除するには、別のパスキーを追加するか、パスワードログインを許可してください。
        </p>
        <div class="row policy">
          <strong id="password-login-label">パスワードログイン</strong>
          <PermissionSwitch
            aria-labelledby="password-login-label"
            :allowed="policy.password_login_allowed"
            :disabled="!available || !items.length"
            @click="select({ action: 'password_login', allowed: !policy.password_login_allowed })"
          />
        </div>
        <p v-if="!items.length">設定を変更するには、パスキーを追加してください。</p>
      </template>
      <div v-if="showReload" class="buttons">
        <button type="button" @click="reload()">再読み込み</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.passkey-settings {
  color: #1d2e46;
  text-align: left;
  font-size: 15px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
p {
  margin: 10px 0;
}
ul {
  margin: 8px 0 16px;
  padding: 0;
}
li,
.policy {
  border-top: 1px solid #d4dce7;
  padding: 12px 0;
}
small {
  display: block;
  color: #4c607d;
}
.row,
.buttons {
  display: flex;
  gap: 10px;
  align-items: center;
}
.buttons {
  margin-top: 18px;
  justify-content: flex-end;
  flex-wrap: wrap;
}
.row {
  justify-content: space-between;
}
/* 一覧の「追加」と「閉じる」は地図画面の共通ボタンの配色を使う。 */
button:not(.close-button, .policy-switch) {
  flex: none;
  min-width: 68px;
  min-height: 40px;
}
button:not(.close-button, .add-button, .policy-switch) {
  padding: 7px 14px;
  background: white;
  border: 1px solid #acbad0;
  color: #163f75;
  border-radius: 6px;
  font-size: 15px;
}
button.primary {
  background: #184aa5;
  color: white;
  border-color: #184aa5;
}
button.danger {
  background: #b42318;
  border-color: #b42318;
  color: white;
}
button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
button:not(.close-button, .add-button, .policy-switch):enabled:hover {
  filter: brightness(0.93);
}
fieldset {
  border: 1px solid #acbad0;
  border-radius: 6px;
  margin: 10px 0;
}
fieldset label {
  display: inline-block;
  margin-right: 12px;
}
form > label {
  display: block;
  margin-bottom: 14px;
}
input:not([type="radio"]) {
  display: block;
  box-sizing: border-box;
  width: 100%;
  margin-top: 4px;
  border: 1px solid #acbad0;
  border-radius: 5px;
  background: white;
  color: #1d2e46;
  padding: 8px;
  font-size: 16px;
}
.notice,
.warning {
  padding: 10px;
  border-radius: 5px;
  background: #e5eefb;
}
.warning {
  background: #fff0eb;
  color: #8f2516;
}
</style>
