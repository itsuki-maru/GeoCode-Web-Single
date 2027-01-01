<script setup lang="ts">
import { ref, inject, onBeforeUnmount } from "vue";
import PasskeyLoginButton from "../../../../template-scripts/src/auth/PasskeyLoginButton.vue";
import ModalHeader from "../../../../template-scripts/src/common/ModalHeader.vue";
import type { Ref } from "vue";
import {
  passwordLoginError,
  totpLoginError,
} from "../../../../template-scripts/src/auth/authErrors";
import { getTokenUrl, licensesGetUrl, getTokenFromTotpUrl } from "@/router/urls";
import { useRouter } from "vue-router";
import apiClient from "@/axiosClient";
import { useApplicationInitStore } from "@/stores/appInits";
import { useAuthStore } from "@/stores/auth";

const appInitStore = useApplicationInitStore();
const authStore = useAuthStore();
const isAllowUserCreateAccount = ref(appInitStore.appInitData.allowUserAccountCreate);

// App.vueで定義した画面右上の機能ボタンゾーン表示非表示管理変数をinject
const isShowOtherFunctionButtonZone = inject("isShowOtherFunctionButtonZone") as Ref<boolean>;
const fetchExternalSiteHref = inject("fetchExternalSiteHref") as () => Promise<void>;
const resetExternalSiteHref = inject("resetExternalSiteHref") as () => void;
// サインアップ・ログイン画面では非表示にする
isShowOtherFunctionButtonZone.value = false;
resetExternalSiteHref();

const router = useRouter();

// 処理結果のメッセージ表示モーダル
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

const isTotpPostModal = ref(false);
const challengeId = ref("");
const submitting = ref(false);
const passkeyPending = ref(false);
let disposed = false;
onBeforeUnmount(() => {
  disposed = true;
});

const finishLogin = async (username: string) => {
  if (disposed || !username) return;
  submitting.value = true;
  try {
    loginInfo.value.password = "";
    token.value = "";
    localStorage.setItem("loginuser", username);
    localStorage.removeItem("loginUser");
    authStore.login();
    const epoch = authStore.identityEpoch;
    await fetchExternalSiteHref();
    if (disposed || authStore.identityEpoch !== epoch) return;
    isShowOtherFunctionButtonZone.value = true;
    await router.push("/mapview");
  } finally {
    submitting.value = false;
  }
};
const loginPost = async (): Promise<void> => {
  const username = loginInfo.value.username;
  const password = loginInfo.value.password;

  if (submitting.value || passkeyPending.value || isTotpPostModal.value || !username || !password) {
    return;
  }

  const payload = {
    username: username,
    password: password,
  };

  submitting.value = true;
  try {
    // Cookie の保存設定。
    const response = await apiClient.post(getTokenUrl, payload);

    const isTotp = response.data["totp_required"];
    if (isTotp) {
      loginInfo.value.password = "";
      token.value = "";
      isTotpPostModal.value = true;
      challengeId.value = response.data["challenge_id"];
      return;
    }

    if (response.data.success !== false) await finishLogin(response.data.user);
  } catch (error) {
    loginInfo.value.password = "";
    messageModalOpenClose(passwordLoginError(error));
  } finally {
    submitting.value = false;
  }
};

const token = ref("");
const tokenPost = async (): Promise<void> => {
  if (submitting.value || passkeyPending.value || !challengeId.value || !token.value) {
    return;
  }

  const data = {
    totp_token: token.value,
    challenge_id: challengeId.value,
  };

  submitting.value = true;
  try {
    const response = await apiClient.post(getTokenFromTotpUrl, data);

    if (response.data.success !== false) await finishLogin(response.data.user);
  } catch (error) {
    token.value = "";
    const { message, discardChallenge } = totpLoginError(error);
    if (discardChallenge) {
      challengeId.value = "";
      isTotpPostModal.value = false;
    }
    messageModalOpenClose(message);
  } finally {
    submitting.value = false;
  }
};

interface typeLogin {
  username: string;
  password: string;
}

const lastLoginUser = localStorage.getItem("loginuser") || localStorage.getItem("loginUser");
const loginInfoInit: typeLogin = {
  username: "",
  password: "",
};

if (lastLoginUser !== null) {
  loginInfoInit.username = lastLoginUser;
}
const loginInfo = ref(loginInfoInit);
</script>

<template>
  <section>
    <div class="login">
      <h2>LOGIN</h2>
      <!-- v-on:submit.prevent="メソッド"でリロード回避 -->
      <form method="post" v-on:submit.prevent="loginPost">
        <input
          class="form-input"
          id="username"
          pattern="^[A-Za-z0-9@_.\x2D]{3,}$"
          title="The username must be at least 3 characters and can contain letters, numbers, @, _, -, and ."
          type="text"
          name="u"
          placeholder="Username"
          autocomplete="username"
          required
          :readonly="submitting || isTotpPostModal"
          v-model="loginInfo.username"
        /><br />
        <input
          class="form-input"
          id="password"
          pattern=".{8,}"
          title="The password must be at least 8 characters."
          type="password"
          name="p"
          placeholder="Password"
          autocomplete="current-password"
          required
          :disabled="submitting || passkeyPending || isTotpPostModal"
          v-model="loginInfo.password"
        /><br />
        <button
          type="submit"
          class="btn btn-primary btn-block btn-large"
          :disabled="submitting || passkeyPending || isTotpPostModal"
        >
          ログイン
        </button>
        <PasskeyLoginButton
          :username="loginInfo.username"
          :disabled="submitting || isTotpPostModal"
          @pending="passkeyPending = $event"
          @login="finishLogin"
          @error="messageModalOpenClose"
        />
        <p>
          <RouterLink to="/account/signup" v-if="isAllowUserCreateAccount"
            >アカウントを作成しますか？</RouterLink
          >
        </p>
      </form>
    </div>

    <div id="overlay-token-post" v-if="isTotpPostModal">
      <div id="content-token-post">
        <div class="totp">
          <h2 class="modal-h2">2段階認証</h2>
          <p>6桁のトークンを送信してください。</p>
          <!-- v-on:submit.prevent="メソッド"でリロード回避 -->
          <form method="post" v-on:submit.prevent="tokenPost">
            <input v-model="token" maxlength="6" required />
            <button
              type="submit"
              class="btn btn-primary btn-block btn-large"
              :disabled="submitting"
            >
              送信
            </button>
          </form>
        </div>
      </div>
    </div>

    <!-- 各種メッセージモーダル -->
    <div id="overlay-message" v-show="isMessageModal">
      <div id="content-message">
        <ModalHeader title="メッセージ" wrap-when-narrow>
          <button
            type="button"
            class="compact-modal-close"
            @click="messageModalOpenClose('No Message')"
          >
            閉じる
          </button>
        </ModalHeader>
        <p class="input-text-zone">
          <strong>{{ messageText }}</strong>
        </p>
      </div>
    </div>
  </section>

  <!-- フッターゾーン -->
  <footer class="footer-zone">
    <div class="left-footer-zone"></div>
    <div class="right-footer-zone">
      <a :href="licensesGetUrl" target="_blank" rel="noopener noreferrer">OSS Licenses</a>
    </div>
  </footer>
</template>

<style scoped>
@import url(https://fonts.googleapis.com/css?family=Open+Sans);

.btn {
  display: inline-block;
  padding: 4px 10px 4px;
  margin-bottom: 0;
  font-size: 13px;
  line-height: 18px;
  color: #333333;
  text-align: center;
  text-shadow: 0 1px 1px rgba(255, 255, 255, 0.75);
  vertical-align: middle;
  background-color: #f5f5f5;
  background-image: -moz-linear-gradient(top, #ffffff, #e6e6e6);
  background-image: -ms-linear-gradient(top, #ffffff, #e6e6e6);
  background-image: -webkit-gradient(linear, 0 0, 0 100%, from(#ffffff), to(#e6e6e6));
  background-image: -webkit-linear-gradient(top, #ffffff, #e6e6e6);
  background-image: -o-linear-gradient(top, #ffffff, #e6e6e6);
  background-image: linear-gradient(top, #ffffff, #e6e6e6);
  background-repeat: repeat-x;
  filter: progid:dximagetransform.microsoft.gradient(startColorstr=#ffffff, endColorstr=#e6e6e6, GradientType=0);
  border-color: #e6e6e6 #e6e6e6 #e6e6e6;
  border-color: rgba(0, 0, 0, 0.1) rgba(0, 0, 0, 0.1) rgba(0, 0, 0, 0.25);
  border: 1px solid #e6e6e6;
  -webkit-border-radius: 4px;
  -moz-border-radius: 4px;
  border-radius: 4px;
  -webkit-box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.2),
    0 1px 2px rgba(0, 0, 0, 0.05);
  -moz-box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.2),
    0 1px 2px rgba(0, 0, 0, 0.05);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.2),
    0 1px 2px rgba(0, 0, 0, 0.05);
  cursor: pointer;
}

.btn:hover,
.btn:active,
.btn.active,
.btn.disabled,
.btn[disabled] {
  background-color: #e6e6e6;
}

.btn-large {
  padding: 9px 14px;
  font-size: 15px;
  line-height: normal;
  -webkit-border-radius: 5px;
  -moz-border-radius: 5px;
  border-radius: 5px;
}

.btn:hover {
  color: #333333;
  text-decoration: none;
  background-color: #e6e6e6;
  background-position: 0 -15px;
  -webkit-transition: background-position 0.1s linear;
  -moz-transition: background-position 0.1s linear;
  -ms-transition: background-position 0.1s linear;
  -o-transition: background-position 0.1s linear;
  transition: background-position 0.1s linear;
}

.btn-primary,
.btn-primary:hover {
  text-shadow: 0 -1px 0 rgba(0, 0, 0, 0.25);
  color: #ffffff;
}

.btn-primary.active {
  color: rgba(255, 255, 255, 0.75);
}

.btn-primary {
  background-color: #4a77d4;
  background-image: -moz-linear-gradient(top, #6eb6de, #4a77d4);
  background-image: -ms-linear-gradient(top, #6eb6de, #4a77d4);
  background-image: -webkit-gradient(linear, 0 0, 0 100%, from(#6eb6de), to(#4a77d4));
  background-image: -webkit-linear-gradient(top, #6eb6de, #4a77d4);
  background-image: -o-linear-gradient(top, #6eb6de, #4a77d4);
  background-image: linear-gradient(top, #6eb6de, #4a77d4);
  background-repeat: repeat-x;
  filter: progid:dximagetransform.microsoft.gradient(startColorstr=#6eb6de, endColorstr=#4a77d4, GradientType=0);
  border: 1px solid #3762bc;
  text-shadow: 1px 1px 1px rgba(0, 0, 0, 0.4);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.2),
    0 1px 2px rgba(0, 0, 0, 0.5);
}

.btn-primary:hover,
.btn-primary:active,
.btn-primary.active,
.btn-primary.disabled,
.btn-primary[disabled] {
  filter: none;
  background-color: #4a77d4;
}

.btn-block {
  width: 100%;
  display: block;
}

* {
  -webkit-box-sizing: border-box;
  -moz-box-sizing: border-box;
  -ms-box-sizing: border-box;
  -o-box-sizing: border-box;
  box-sizing: border-box;
}

html {
  width: 100%;
  height: 100%;
  overflow: hidden;
}

body {
  width: 100%;
  height: 100%;
  font-family: "Open Sans", sans-serif;
  background: #092756;
  background:
    -moz-radial-gradient(
      0% 100%,
      ellipse cover,
      rgba(104, 128, 138, 0.4) 10%,
      rgba(138, 114, 76, 0) 40%
    ),
    -moz-linear-gradient(top, rgba(57, 173, 219, 0.25) 0%, rgba(42, 60, 87, 0.4) 100%),
    -moz-linear-gradient(-45deg, #670d10 0%, #092756 100%);
  background:
    -webkit-radial-gradient(
      0% 100%,
      ellipse cover,
      rgba(104, 128, 138, 0.4) 10%,
      rgba(138, 114, 76, 0) 40%
    ),
    -webkit-linear-gradient(top, rgba(57, 173, 219, 0.25) 0%, rgba(42, 60, 87, 0.4) 100%),
    -webkit-linear-gradient(-45deg, #670d10 0%, #092756 100%);
  background:
    -o-radial-gradient(
      0% 100%,
      ellipse cover,
      rgba(104, 128, 138, 0.4) 10%,
      rgba(138, 114, 76, 0) 40%
    ),
    -o-linear-gradient(top, rgba(57, 173, 219, 0.25) 0%, rgba(42, 60, 87, 0.4) 100%),
    -o-linear-gradient(-45deg, #670d10 0%, #092756 100%);
  background:
    -ms-radial-gradient(
      0% 100%,
      ellipse cover,
      rgba(104, 128, 138, 0.4) 10%,
      rgba(138, 114, 76, 0) 40%
    ),
    -ms-linear-gradient(top, rgba(57, 173, 219, 0.25) 0%, rgba(42, 60, 87, 0.4) 100%),
    -ms-linear-gradient(-45deg, #670d10 0%, #092756 100%);
  background:
    -webkit-radial-gradient(
      0% 100%,
      ellipse cover,
      rgba(104, 128, 138, 0.4) 10%,
      rgba(138, 114, 76, 0) 40%
    ),
    linear-gradient(to bottom, rgba(57, 173, 219, 0.25) 0%, rgba(42, 60, 87, 0.4) 100%),
    linear-gradient(135deg, #670d10 0%, #092756 100%);
  filter: progid:DXImageTransform.Microsoft.gradient(startColorstr='#3E1D6D', endColorstr='#092756', GradientType=1);
}

.login {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(300px, calc(100vw - 32px));
  max-height: 90dvh;
  overflow-y: auto;
}

.login h2 {
  color: #ffffff;
  text-shadow: 0 0 10px rgba(0, 0, 0, 0.3);
  letter-spacing: 1px;
  text-align: center;
}

.modal-h2 {
  text-align: center;
  border-bottom: 2px solid #cccccc;
}

.input-text-zone {
  margin: 0;
  padding-block: 12px;
  text-align: center;
}

input {
  width: 100%;
  margin-bottom: 10px;
  background: rgba(0, 0, 0, 0.3);
  border: none;
  outline: none;
  padding: 10px;
  font-size: 13px;
  color: #fff;
  text-shadow: 1px 1px 1px rgba(0, 0, 0, 0.3);
  border: 1px solid rgba(0, 0, 0, 0.3);
  border-radius: 4px;
  box-shadow:
    inset 0 -5px 45px rgba(100, 100, 100, 0.2),
    0 1px 1px rgba(255, 255, 255, 0.2);
  -webkit-transition: box-shadow 0.5s ease;
  -moz-transition: box-shadow 0.5s ease;
  -o-transition: box-shadow 0.5s ease;
  -ms-transition: box-shadow 0.5s ease;
  transition: box-shadow 0.5s ease;
}

input:focus {
  box-shadow:
    inset 0 -5px 45px rgba(100, 100, 100, 0.4),
    0 1px 1px rgba(255, 255, 255, 0.2);
}

.login p {
  text-align: center;
}

a {
  color: white;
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
  width: clamp(300px, 40vw, 420px);
  max-width: calc(100vw - 32px);
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overflow-wrap: anywhere;
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
}

.btn-modal-yes {
  width: 70px;
  background: rgb(70, 54, 219);
  color: #fff;
  padding: 10px 7px;
  text-decoration: none;
  border: 1px;
  border-radius: 5px;
  transition-property: opacity;
  -webkit-transition-property: opacity;
  transition-duration: 0.5s;
  -webkit-transition-duration: 0.5s;
  margin: 5px 5px 10px 5px;
}

.footer-zone {
  z-index: 1;
  position: fixed;
  bottom: 2%;
  right: 2%;
}

.footer-zone a {
  color: white;
}

/* 2段階認証トークン送信モーダル */
#overlay-token-post {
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

#content-token-post {
  z-index: 16;
  width: clamp(300px, 40vw, 420px);
  max-width: calc(100vw - 32px);
  padding: 1em;
  background: rgb(223, 223, 223);
  border-radius: 10px;
  text-align: center;
}

.totp input {
  text-align: center;
}

button {
  border-radius: 8px;
  border: 1px solid transparent;
  padding: 0.6em 1.2em;
  font-size: 1em;
  font-weight: 500;
  font-family: inherit;
  transition: border-color 0.25s;
  background-color: #5f5f5f;
  color: #ffffff;
  box-shadow: 0 2px 2px rgba(0, 0, 0, 0.2);
}

button {
  cursor: pointer;
}

button:hover {
  border-color: #396cd8;
}

button:active {
  border-color: #396cd8;
  background-color: #e8e8e8;
}
</style>
