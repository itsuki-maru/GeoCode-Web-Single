<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { AxiosError } from "axios";
import apiClient from "@/axiosClient";
import type { UpdateUserData, UserData } from "@/interface";
import {
  createUserUrl,
  getUserUrl,
  liveLocationPermissionUrl,
  resetUserPasswordUrl,
  unlockUserAccountUrl,
} from "@/router/urls";
import { assetsUrl } from "@/setting";
import { useUsersStore } from "@/stores/users";
import { useApplicationInitStore } from "@/stores/appInits";
import PermissionSwitch from "../../../../template-scripts/src/auth/PermissionSwitch.vue";
import PasswordLoginDialog from "./PasswordLoginDialog.vue";
import BaseModal from "@/components/common/BaseModal.vue";
import ConfirmModal from "@/components/common/ConfirmModal.vue";
import MessageModal from "@/components/common/MessageModal.vue";

const MIN_PASSWORD_LENGTH = 8;
const USERNAME_PATTERN = /^[A-Za-z0-9@_.\x2D]{3,}$/;
const USERNAME_VALIDATION_MESSAGE =
  "ユーザー名は3文字以上で、半角英数字、@、_、-、.のみ使用できます。";

const router = useRouter();
const usersStore = useUsersStore();
const userList = computed((): Map<string, UserData> => usersStore.usersList);
const currentUser = ref("");
const operatorId = ref("");
const appInit = useApplicationInitStore();
const authChange = ref<{
  target: UserData;
  action: "password_login" | "revoke_all_passkeys";
}>();
const refreshingUsers = ref(false);
const showPasswordLogin = computed(
  () =>
    appInit.appInitData.passkeyEnabled ||
    [...userList.value.values()].some((user) => user.password_login_allowed === false),
);
const canChangePasswordLogin = (user: UserData): boolean =>
  !refreshingUsers.value &&
  !usersStore.listError &&
  user.id !== operatorId.value &&
  (!user.password_login_allowed ||
    (appInit.appInitData.passkeyEnabled && user.has_verified_passkey));

const canRevoke = (user: UserData): boolean =>
  !refreshingUsers.value &&
  !usersStore.listError &&
  !!operatorId.value &&
  user.id !== operatorId.value &&
  user.password_login_allowed === true &&
  user.passkey_count > 0 &&
  !!user.passkey_revision;

const isMessageModal = ref(false);
const messageText = ref("");
const showUpdateUserContent = ref(false);
const showUpdateUserCheckContent = ref(false);
const showCreateUserContent = ref(false);

const updateUserData = ref<UpdateUserData>({
  id: "",
  username: "",
  new_password: "",
  is_superuser: false,
});
const newPasswordRef = ref("");
const checkPasswordRef = ref("");
const signupInfo = ref({ username: "", password: "" });

const showMessage = (message: string): void => {
  messageText.value = message;
  isMessageModal.value = true;
};

const closeMessage = (): void => {
  isMessageModal.value = false;
  messageText.value = "";
};

const copiedId = ref("");
let copyTimer: number | undefined;
onBeforeUnmount(() => window.clearTimeout(copyTimer));

const copyUserId = async (id: string): Promise<void> => {
  try {
    await navigator.clipboard.writeText(id);
    window.clearTimeout(copyTimer);
    copiedId.value = id;
    copyTimer = window.setTimeout(() => {
      copiedId.value = "";
    }, 2000);
  } catch {
    copiedId.value = "";
    showMessage(`コピーできませんでした。次のユーザーIDを手動でコピーしてください。 ${id}`);
  }
};

const getDateForDateTime = (dateTimeString: string): string => dateTimeString.split("T")[0] ?? "";

const getCurrentUser = async (): Promise<void> => {
  try {
    const response = await apiClient.get(getUserUrl);
    currentUser.value = response.data["username"];
    operatorId.value = response.data["id"];
  } catch {
    await router.push("/account/login");
  }
};

const finishAuthChange = async (message: string): Promise<void> => {
  authChange.value = undefined;
  showMessage(message);
  refreshingUsers.value = true;
  await usersStore.initList();
  refreshingUsers.value = false;
};

const pendingLocationUpdates = reactive(new Set<string>());
const updateLiveLocationPermission = async (userId: string, enabled: boolean): Promise<void> => {
  if (pendingLocationUpdates.has(userId)) return;
  pendingLocationUpdates.add(userId);
  try {
    await apiClient.put(`${liveLocationPermissionUrl}${userId}/live-location-permission`, {
      enabled,
    });
    const user = userList.value.get(userId);
    if (user) user.can_share_live_location = enabled;
  } catch {
    showMessage("現在位置共有の許可を更新できませんでした。");
  } finally {
    await usersStore.initList();
    pendingLocationUpdates.delete(userId);
  }
};

const unlockUserRequest = async (userId: string): Promise<void> => {
  try {
    await apiClient.post(`${unlockUserAccountUrl}${userId}`);
    await usersStore.initList();
    showMessage("アカウントロックを解除しました。");
  } catch {
    showMessage("アカウントロック解除に失敗しました。");
  }
};

const openUserModal = (selectedUserId: string): void => {
  if (selectedUserId === "") {
    showUpdateUserContent.value = false;
    newPasswordRef.value = "";
    checkPasswordRef.value = "";
    return;
  }

  const selectedUser = usersStore.getById(selectedUserId);
  updateUserData.value.id = selectedUser.id;
  updateUserData.value.username = selectedUser.username;
  showUpdateUserContent.value = true;
};

const validatePasswordUpdateInput = (): boolean => {
  if (newPasswordRef.value === "") {
    showMessage("パスワードが入力されていません。");
    return false;
  }
  if (newPasswordRef.value.length < MIN_PASSWORD_LENGTH) {
    showMessage(`パスワードは${MIN_PASSWORD_LENGTH}文字以上で入力してください。`);
    return false;
  }
  if (newPasswordRef.value !== checkPasswordRef.value) {
    showMessage("パスワードが一致しません。");
    return false;
  }
  return true;
};

const openUpdateCheckModal = (): void => {
  if (!validatePasswordUpdateInput()) return;
  showUpdateUserCheckContent.value = true;
};

const updateUser = async (): Promise<void> => {
  if (!validatePasswordUpdateInput()) {
    showUpdateUserCheckContent.value = false;
    return;
  }

  try {
    await apiClient.post(`${resetUserPasswordUrl}${updateUserData.value.id}`, {
      new_password: newPasswordRef.value,
    });
    showUpdateUserCheckContent.value = false;
    showUpdateUserContent.value = false;
    newPasswordRef.value = "";
    checkPasswordRef.value = "";
    showMessage("更新しました。");
    // パスワード更新によって一括失効の確認用の版も変わる。
    await usersStore.initList();
  } catch {
    showUpdateUserCheckContent.value = false;
    showMessage("更新に失敗しました。");
  }
};

const openCloseUserCreateModal = (): void => {
  showCreateUserContent.value = !showCreateUserContent.value;
  if (!showCreateUserContent.value) signupInfo.value = { username: "", password: "" };
};

const validateSignupInput = (): boolean => {
  if (signupInfo.value.username === "" || signupInfo.value.password === "") {
    showMessage("入力は全て必須です。");
    return false;
  }
  if (!USERNAME_PATTERN.test(signupInfo.value.username)) {
    showMessage(USERNAME_VALIDATION_MESSAGE);
    return false;
  }
  if (signupInfo.value.password.length < MIN_PASSWORD_LENGTH) {
    showMessage(`パスワードは${MIN_PASSWORD_LENGTH}文字以上で入力してください。`);
    return false;
  }
  return true;
};

const signupPost = async (): Promise<void> => {
  if (!validateSignupInput()) return;

  try {
    await apiClient.post(createUserUrl, {
      username: signupInfo.value.username,
      password: signupInfo.value.password,
    });
    showMessage("ユーザーの作成に成功しました。");
    await usersStore.initList();
    signupInfo.value = { username: "", password: "" };
  } catch (error) {
    if (apiClient.isAxiosError(error)) {
      const axiosError = error as AxiosError<any>;
      const errorStatus = axiosError.response?.data?.["error"];
      if (axiosError.response?.status === 409 || errorStatus === "conflict") {
        showMessage("既に使用されているユーザー名です。");
        return;
      }
      if (axiosError.response?.status === 400 && typeof errorStatus === "string") {
        showMessage("ユーザー名またはパスワードの形式が正しくありません。");
        return;
      }
    }
    showMessage("ユーザーの作成に失敗しました。");
  }
};

void usersStore.initList();
void getCurrentUser();
</script>

<template>
  <section class="page-shell" aria-labelledby="users-title">
    <div class="page-heading">
      <div>
        <h1 id="users-title">ユーザー管理</h1>
        <p class="page-description">
          アカウントの作成、ログイン方法、ロック状態と位置共有権限を管理します。
        </p>
        <p v-if="currentUser" class="current-user">ログイン中: {{ currentUser }}</p>
      </div>
      <button
        type="button"
        class="button-primary btn-head-image"
        title="新規ユーザーを作成します。"
        @click="openCloseUserCreateModal"
      >
        <img :src="`${assetsUrl}person_add_24.png`" class="button-icon" alt="" />
        ユーザーを作成
      </button>
    </div>

    <div class="admin-card table-card">
      <div class="table-summary">
        <h2>登録ユーザー</h2>
        <span>{{ userList.size }}件</span>
      </div>
      <span class="sr-only" role="status">{{
        copiedId ? "ユーザーIDをコピーしました。" : ""
      }}</span>
      <div v-if="usersStore.listError" class="table-summary" role="alert">
        最新の一覧を取得できませんでした。再読み込みして登録状況をご確認ください。
        <button type="button" class="button-secondary btn-table" @click="usersStore.initList()">
          再読み込み
        </button>
      </div>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>ユーザー名</th>
              <th>作成日</th>
              <th>権限</th>
              <th>状態</th>
              <th v-if="showPasswordLogin">パスワードログイン</th>
              <th>位置共有</th>
              <th class="actions-heading">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="[id, user] in userList" :key="id">
              <td class="username-cell">
                <button
                  type="button"
                  class="copy-id"
                  :class="{ copied: copiedId === user.id }"
                  :title="`${user.id}（クリックでIDをコピー）`"
                  :aria-label="`${user.username}のユーザーIDをコピー（${user.id}）`"
                  @click="copyUserId(user.id)"
                >
                  <span>{{ user.username }}</span>
                  <svg
                    aria-hidden="true"
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path v-if="copiedId === user.id" d="m4 12 5 5L20 6" />
                    <g v-else>
                      <rect x="8" y="8" width="13" height="13" rx="2" />
                      <path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2" />
                    </g>
                  </svg>
                </button>
              </td>
              <td>{{ getDateForDateTime(user.create_at) }}</td>
              <td>
                <span class="status-badge" :class="user.is_superuser ? 'is-admin' : 'is-standard'">
                  {{ user.is_superuser ? "管理者" : "一般" }}
                </span>
              </td>
              <td>
                <span class="status-badge" :class="user.is_locked ? 'is-locked' : 'is-active'">
                  {{ user.is_locked ? "ロック中" : "有効" }}
                </span>
                <button
                  v-if="user.is_locked"
                  type="button"
                  class="button-secondary btn-table unlock-button"
                  @click="unlockUserRequest(user.id)"
                >
                  ロック解除
                </button>
              </td>
              <td v-if="showPasswordLogin" class="login-policy">
                <template v-if="operatorId && typeof user.password_login_allowed === 'boolean'">
                  <PermissionSwitch
                    :allowed="user.password_login_allowed"
                    :disabled="!canChangePasswordLogin(user)"
                    :aria-label="`${user.username}のパスワードログインを変更`"
                    @click="authChange = { target: user, action: 'password_login' }"
                  />
                  <a v-if="user.id === operatorId" href="/index">自分の設定へ</a>
                  <span
                    v-else-if="
                      !usersStore.listError && !refreshingUsers && !canChangePasswordLogin(user)
                    "
                    class="field-help"
                  >
                    {{
                      appInit.appInitData.passkeyEnabled
                        ? "パスキーの利用実績が必要です"
                        : "パスキー停止中"
                    }}
                  </span>
                </template>
                <span v-else>—</span>
              </td>
              <td class="location-policy">
                <PermissionSwitch
                  :allowed="user.can_share_live_location"
                  off-label="不許可"
                  :aria-label="`${user.username}の現在位置共有を許可`"
                  :disabled="pendingLocationUpdates.has(user.id)"
                  @click="updateLiveLocationPermission(user.id, !user.can_share_live_location)"
                />
              </td>
              <td class="actions-cell">
                <div class="row-actions">
                  <button
                    type="button"
                    class="button-secondary btn-table"
                    @click="openUserModal(user.id)"
                  >
                    パスワード更新
                  </button>
                  <button
                    v-if="Number.isSafeInteger(user.passkey_count)"
                    type="button"
                    class="button-secondary btn-table"
                    :disabled="!canRevoke(user)"
                    :aria-label="`${user.username}のパスキーをすべて失効（${user.passkey_count}件）`"
                    @click="authChange = { target: user, action: 'revoke_all_passkeys' }"
                  >
                    パスキーをすべて失効（{{ user.passkey_count }}件）
                  </button>
                </div>
                <template
                  v-if="
                    operatorId && Number.isSafeInteger(user.passkey_count) && user.passkey_count > 0
                  "
                >
                  <span v-if="user.id === operatorId" class="field-help">
                    自分の一括失効は別の管理者に依頼してください。
                  </span>
                  <span v-else-if="!user.password_login_allowed" class="field-help">
                    先にパスワードログインを許可してください。
                  </span>
                </template>
              </td>
            </tr>
            <tr v-if="userList.size === 0">
              <td :colspan="showPasswordLogin ? 7 : 6" class="empty-state">
                登録ユーザーはありません。
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <PasswordLoginDialog
      v-if="authChange"
      :key="`${authChange.action}-${authChange.target.id}`"
      :target="authChange.target"
      :action="authChange.action"
      :operator="currentUser"
      @close="authChange = undefined"
      @finish="finishAuthChange"
    />

    <BaseModal
      :is-open="showUpdateUserContent"
      title-id="password-update-title"
      overlay-id="overlay-user-info"
      content-id="content-user-info"
      @close="openUserModal('')"
    >
      <h2 id="password-update-title" class="modal-title">パスワード更新</h2>
      <p class="modal-description">
        対象ユーザー: <strong>{{ updateUserData.username }}</strong>
      </p>
      <p
        v-if="userList.get(updateUserData.id)?.password_login_allowed === false"
        class="field-help"
      >
        パスワードを更新しても、パスワードログインは禁止のままです。
      </p>
      <form class="modal-form" @submit.prevent="openUpdateCheckModal">
        <label class="field">
          <span class="field-label">新しいパスワード</span>
          <input
            v-model="newPasswordRef"
            type="password"
            pattern=".{8,}"
            minlength="8"
            autocomplete="new-password"
            required
          />
        </label>
        <label class="field">
          <span class="field-label">新しいパスワード（確認）</span>
          <input
            v-model="checkPasswordRef"
            type="password"
            pattern=".{8,}"
            minlength="8"
            autocomplete="new-password"
            required
          />
        </label>
        <div class="button-row">
          <button type="button" class="button-secondary" @click="openUserModal('')">閉じる</button>
          <button type="submit" class="button-primary">更新内容を確認</button>
        </div>
      </form>
    </BaseModal>

    <BaseModal
      :is-open="showCreateUserContent"
      title-id="create-user-title"
      overlay-id="overlay-create-user"
      content-id="content-create-user"
      @close="openCloseUserCreateModal"
    >
      <h2 id="create-user-title" class="modal-title">ユーザー作成</h2>
      <p class="modal-description">管理対象となる新しいアカウントを作成します。</p>
      <form class="modal-form" @submit.prevent="signupPost">
        <label class="field">
          <span class="field-label">ユーザー名</span>
          <input
            v-model="signupInfo.username"
            type="text"
            pattern="^[A-Za-z0-9@_.\x2D]{3,}$"
            :title="USERNAME_VALIDATION_MESSAGE"
            autocomplete="username"
            required
          />
          <span class="field-help">3文字以上の半角英数字、@、_、-、.が使用できます。</span>
        </label>
        <label class="field">
          <span class="field-label">パスワード</span>
          <input
            v-model="signupInfo.password"
            type="password"
            pattern=".{8,}"
            minlength="8"
            autocomplete="new-password"
            required
          />
          <span class="field-help">8文字以上で入力してください。</span>
        </label>
        <div class="button-row">
          <button type="button" class="button-secondary" @click="openCloseUserCreateModal">
            閉じる
          </button>
          <button type="submit" class="button-primary">アカウント作成</button>
        </div>
      </form>
    </BaseModal>

    <ConfirmModal
      :is-open="showUpdateUserCheckContent"
      title="最終確認"
      :message="`${updateUserData.username} のパスワードを更新しますか？`"
      confirm-label="更新"
      @cancel="showUpdateUserCheckContent = false"
      @confirm="updateUser"
    />

    <MessageModal :is-open="isMessageModal" :message="messageText" @close="closeMessage" />
  </section>
</template>

<style scoped>
.current-user {
  margin: 8px 0 0;
  color: var(--admin-text-muted);
  font-size: 0.82rem;
  font-weight: 600;
}

.button-icon {
  width: 22px;
  height: 22px;
  object-fit: contain;
}
.table-card {
  overflow: hidden;
}
.table-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 20px;
  border-bottom: 1px solid var(--admin-border);
}
.table-summary h2 {
  margin: 0;
  font-size: 1.08rem;
}
.table-summary span {
  color: var(--admin-text-muted);
  font-size: 0.88rem;
}
.table-scroll {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  white-space: nowrap;
}
th,
td {
  padding: 13px 11px;
  border-bottom: 1px solid #e5e9ef;
  text-align: left;
  vertical-align: middle;
}
th {
  position: sticky;
  top: 0;
  z-index: 1;
  color: #344054;
  background: var(--admin-surface-muted);
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.03em;
}
tbody tr:hover {
  background: #f4f7fc;
}
tbody tr:last-child td {
  border-bottom: 0;
}
.username-cell {
  min-width: 7.5rem;
  white-space: normal;
}
.copy-id {
  max-width: 100%;
  min-height: 34px;
  gap: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  box-shadow: none;
  color: #111827;
  font-weight: 650;
  text-align: left;
}
.copy-id span {
  overflow-wrap: anywhere;
}
.copy-id svg {
  flex: none;
}
.copy-id:not(:hover, :focus-visible, .copied) svg {
  color: var(--admin-text-muted);
}
.copy-id:hover,
.copy-id:focus-visible {
  color: var(--admin-primary);
  background: transparent;
}
.copy-id.copied {
  color: var(--admin-success);
}
.status-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 700;
}
.is-admin {
  color: #28407d;
  background: #e8eefb;
}
.is-standard {
  color: #556173;
  background: #eef1f5;
}
.is-locked {
  color: #941c25;
  background: #fbe8ea;
}
.is-active {
  color: #176b4d;
  background: #e2f2ea;
}
.location-policy {
  --switch-label-width: 3em;
}
.location-policy,
.login-policy {
  font-size: 0.82rem;
}
.login-policy a,
.login-policy .field-help {
  display: block;
  white-space: normal;
  text-wrap: balance;
}
.unlock-button {
  display: flex;
  margin-top: 4px;
}
.actions-heading {
  width: 1%;
}
.row-actions {
  display: flex;
  gap: 8px;
}
.row-actions button {
  flex: none;
  white-space: nowrap;
}
.actions-cell .field-help {
  display: block;
  margin-top: 4px;
  white-space: normal;
  text-wrap: balance;
}
.btn-table {
  min-height: 34px;
  padding: 6px 10px;
  font-size: 0.78rem;
}
.empty-state {
  padding: 48px 16px;
  color: var(--admin-text-muted);
  text-align: center;
}
.modal-title {
  margin-bottom: 6px;
  font-size: 1.4rem;
  text-align: center;
}
.modal-description {
  margin-bottom: 22px;
  color: var(--admin-text-muted);
  text-align: center;
}
.modal-form {
  display: grid;
  gap: 18px;
}
.modal-form .button-row {
  margin-top: 6px;
}

@media (max-width: 700px) {
  .table-card {
    margin-inline: -12px;
    border-radius: 0;
  }
  th,
  td {
    padding: 11px;
  }
}
</style>
