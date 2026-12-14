<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import apiClient from "@/axiosClient";
import BaseModal from "@/components/common/BaseModal.vue";
import type { UserData } from "@/interface";
import {
  accountInfoUrl,
  passkeysUrl,
  passkeyReauthUrl,
  passwordLoginUrl,
  revokeAllPasskeysUrl,
} from "@/router/urls";
import { useApplicationInitStore } from "@/stores/appInits";
import { nextCodeHint } from "../../../../template-scripts/src/auth/authErrors";
import {
  authenticatePasskey,
  canUsePasskey,
  passkeyErrorMessage,
} from "../../../../template-scripts/src/auth/passkey";

const props = defineProps<{
  target: UserData;
  operator: string;
  action: "password_login" | "revoke_all_passkeys";
}>();
const emit = defineEmits<{ close: []; finish: [message: string] }>();

// 確認時の対象・希望値・版を固定し、一覧更新後に別の操作として実行しない。
const {
  id,
  username,
  password_login_allowed,
  password_login_revision,
  passkey_count,
  passkey_revision,
} = props.target;
const { action } = props;
const revoke = action === "revoke_all_passkeys";
const dialogId = revoke ? "revoke-passkeys" : "password-login";
const change = { allowed: !password_login_allowed, expected_revision: password_login_revision };
const request = revoke ? { expected_revision: passkey_revision } : change;
const actionLabel = revoke ? "すべて失効" : change.allowed ? "許可" : "禁止";
const { passkeyEnabled, passkeyOrigin } = useApplicationInitStore().appInitData;
const canUseKey = ref(false);
const canUsePassword = ref(false);
const method = ref<"passkey" | "password">("password");
const needsCode = ref(false);
const password = ref("");
const code = ref("");
const errorMessage = ref("");
const stage = ref<"loading" | "ready" | "authenticating" | "saving">("loading");
const controller = new AbortController();
const { signal } = controller;

function resetInputs() {
  password.value = "";
  code.value = "";
}

onBeforeUnmount(() => {
  controller.abort();
  resetInputs();
});

function cancel() {
  if (stage.value === "saving") return;
  controller.abort();
  resetInputs();
  emit("close");
}

async function loadOperator() {
  try {
    const { data } = await apiClient.get(accountInfoUrl, { signal });
    if (signal.aborted) return;
    canUsePassword.value = data.password_login_allowed === true;
    needsCode.value = data.is_totp_enabled === true;
    if (canUsePasskey(passkeyEnabled, passkeyOrigin)) {
      // 登録直後で利用履歴がない鍵も、管理者本人の再認証には使える。
      canUseKey.value =
        data.has_verified_passkey === true ||
        (await apiClient.get(passkeysUrl, { signal })).data.items.length > 0;
    }
    if (revoke && canUseKey.value) method.value = "passkey";
    if (!canUseKey.value && !canUsePassword.value) {
      errorMessage.value =
        "この管理者はパスキーでの再認証が必要です。対応する環境で開いてください。";
    }
    stage.value = "ready";
  } catch {
    if (signal.aborted) return;
    if (canUsePassword.value) {
      stage.value = "ready";
      errorMessage.value = "パスキーの一覧を取得できませんでした。パスワードで確認できます。";
    } else {
      errorMessage.value = "管理者の認証方法を取得できませんでした。開き直してください。";
    }
  }
}

async function submit(method: "passkey" | "password") {
  if (stage.value !== "ready") return;
  if (
    method === "password" &&
    (!canUsePassword.value || !password.value || (needsCode.value && !/^\d{6}$/.test(code.value)))
  )
    return;
  if (method === "passkey" && !canUseKey.value) return;
  errorMessage.value = "";
  stage.value = "authenticating";
  try {
    let reauth;
    if (method === "passkey") {
      resetInputs();
      const start = await apiClient.post(
        passkeyReauthUrl,
        { action, target_user_id: id, ...request },
        { signal },
      );
      reauth = await authenticatePasskey(start.data, signal);
    } else {
      reauth = {
        current_password: password.value,
        ...(needsCode.value && { totp_token: code.value }),
      };
      resetInputs();
    }
    if (signal.aborted) return;
    stage.value = "saving";
    const config = { signal, timeout: 30_000 };
    if (revoke) {
      const { data } = await apiClient.post(
        revokeAllPasskeysUrl(id),
        { ...request, reauth },
        config,
      );
      if (signal.aborted) return;
      emit(
        "finish",
        data?.revoked_count === passkey_count
          ? `${username} のパスキーを${data.revoked_count}件失効しました。`
          : "失効件数を確認できませんでした。最新の一覧を確認してください。",
      );
    } else {
      await apiClient.put(passwordLoginUrl(id), { ...request, reauth }, config);
      if (!signal.aborted)
        emit("finish", `${username} のパスワードログインを${actionLabel}しました。`);
    }
  } catch (error) {
    if (signal.aborted) return;
    const status = apiClient.isAxiosError(error) ? error.response?.status : undefined;
    if (status === 409 || status === 404) {
      emit(
        "finish",
        "対象の設定またはパスキーの状態が変わりました。最新の一覧を確認してください。",
      );
      return;
    }
    if (stage.value === "saving" && (!status || status === 408 || status >= 500)) {
      emit("finish", "更新結果を確認できませんでした。最新の一覧を確認してください。");
      return;
    }
    stage.value = "ready";
    errorMessage.value =
      status === 401
        ? "管理者の再認証が完了しませんでした。" +
          (method === "password" && needsCode.value ? nextCodeHint : "もう一度お試しください。")
        : passkeyErrorMessage(error);
  }
}

void loadOperator();
</script>

<template>
  <BaseModal
    :is-open="true"
    :title-id="`${dialogId}-title`"
    :overlay-id="`${dialogId}-dialog`"
    @close="cancel"
  >
    <h2 :id="`${dialogId}-title`">
      {{ revoke ? "パスキー" : "パスワードログイン" }}を{{ actionLabel }}
    </h2>
    <template v-if="revoke">
      <p class="target">
        <strong>{{ username }}</strong> のパスキー {{ passkey_count }}件をすべて失効します。
      </p>
      <p class="notice">
        未使用の鍵や旧ドメインの鍵も含まれます。この操作は取り消せません。<br />
        対象ユーザーはすべての端末からログアウトされます。次回はパスワードでログインし、二段階認証が有効な場合は確認コードも必要です。端末に保存された鍵は削除されません。
      </p>
    </template>
    <template v-else>
      <p class="target">
        <strong>{{ username }}</strong
        >　{{ change.allowed ? "禁止" : "許可" }} → {{ actionLabel }}
      </p>
      <p class="notice">
        対象ユーザーはすべての端末からログアウトされます。
        <template v-if="change.allowed"
          >現在のパスワードが再び有効になります。二段階認証やロックの設定は変わりません。</template
        >
        <template v-else
          >次回からパスキーが必要になり、現在のShareCliではログインできなくなります。</template
        >
      </p>
    </template>
    <p v-if="errorMessage" role="alert">{{ errorMessage }}</p>
    <p v-else-if="stage === 'loading'" role="status">認証方法を確認中です。</p>
    <form
      v-if="stage !== 'loading' && (canUsePassword || canUseKey)"
      :id="`${dialogId}-form`"
      @submit.prevent="submit(method)"
    >
      <strong>管理者 {{ operator }} として再認証</strong>
      <label v-if="revoke && canUseKey && canUsePassword" class="field">
        <span class="field-label">本人確認の方法</span>
        <select v-model="method" :disabled="stage !== 'ready'" @change="resetInputs">
          <option value="passkey">パスキー</option>
          <option value="password">パスワード</option>
        </select>
      </label>
      <span v-else-if="revoke && canUseKey" class="field-help">管理者のパスキーで確認します。</span>
      <button
        v-if="!revoke && canUseKey"
        type="button"
        class="button-primary"
        :disabled="stage !== 'ready'"
        @click="submit('passkey')"
      >
        パスキーで確認して{{ actionLabel }}
      </button>
      <template v-if="canUsePassword && method === 'password'">
        <input type="hidden" name="username" autocomplete="username" :value="operator" />
        <label class="field">
          <span class="field-label">管理者のパスワード</span>
          <input
            v-model="password"
            type="password"
            required
            autocomplete="current-password"
            :disabled="stage !== 'ready'"
          />
        </label>
        <label v-if="needsCode" class="field">
          <span class="field-label">管理者の確認コード（6桁）</span>
          <input
            v-model="code"
            inputmode="numeric"
            pattern="[0-9]{6}"
            maxlength="6"
            autocomplete="one-time-code"
            required
            :disabled="stage !== 'ready'"
          />
          <span v-if="revoke" class="field-help"
            >直前の操作で確認コードを使った場合は、次のコードを入力してください。</span
          >
        </label>
        <button
          v-if="!revoke"
          type="submit"
          :class="canUseKey ? 'button-secondary' : 'button-primary'"
          :disabled="stage !== 'ready'"
        >
          パスワードで確認して{{ actionLabel }}
        </button>
      </template>
    </form>
    <div v-if="revoke" class="button-row revoke-actions">
      <button type="button" :disabled="stage === 'saving'" @click="cancel">閉じる</button>
      <button
        type="submit"
        :form="`${dialogId}-form`"
        class="button-danger"
        :disabled="stage !== 'ready' || (!canUseKey && !canUsePassword)"
      >
        すべて失効
      </button>
    </div>
    <div v-else class="button-row">
      <button type="button" class="button-secondary" :disabled="stage === 'saving'" @click="cancel">
        キャンセル
      </button>
    </div>
  </BaseModal>
</template>

<style scoped>
h2 {
  font-size: 1.25rem;
  margin-bottom: 8px;
}
form {
  display: grid;
  gap: 12px;
  margin-bottom: 16px;
}
form strong,
.target {
  overflow-wrap: anywhere;
}
.notice {
  padding: 12px;
  font-size: 0.9rem;
  background: var(--admin-surface-muted);
  border-left: 3px solid var(--admin-warning);
}
.revoke-actions {
  justify-content: space-between;
  flex-direction: row;
}
.revoke-actions button {
  width: auto;
}
[role="alert"] {
  color: var(--admin-danger);
}
</style>
