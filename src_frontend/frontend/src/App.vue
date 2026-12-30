<script setup lang="ts">
import "../../template-scripts/src/common/compact-modal-close.css";
import { useRouter } from "vue-router";
import { provide, onMounted, onUnmounted, ref } from "vue";
import { assetsUrl } from "@/setting";
import { disableTokenUrl, externalSiteUrl } from "@/router/urls";
import { useAuthStore } from "./stores/auth";
import { useApplicationInitStore } from "./stores/appInits";
import apiClient from "@/axiosClient";
import ModalHeader from "../../template-scripts/src/common/ModalHeader.vue";
import ExternalSiteUrlSettingModal from "@/components/site/ExternalSiteUrlSettingModal.vue";
import MessageModal from "@/components/common/MessageModal.vue";

const appInitStore = useApplicationInitStore();
const appTitle = ref(appInitStore.appInitData.appTitle);
const activeView = ref<{ openUserPrivacySettings?: () => void } | null>(null);

// MapView.vueへのリダイレクト
const router = useRouter();
const mapviewRedirect = (): void => {
  router.push("/mapview");
};

mapviewRedirect();

// 画面右上の機能ボタンゾーンの表示非表示管理
const isShowOtherFunctionButtonZone = ref(true);
// 他の子コンポーネントで表示・非表示を切り替えられるようにprovide
provide("isShowOtherFunctionButtonZone", isShowOtherFunctionButtonZone);

// メモモーダルの描画
const showMemoContent = ref(false);
const showExternalSiteUrlSettingModal = ref(false);
const isMessageModal = ref(false);
const messageText = ref("");
const defaultExternalSiteHref = "https://project.geocode-web.com";
const externalSiteHref = ref(defaultExternalSiteHref);
const onOpenCloseMemoModal = (): void => {
  if (showMemoContent.value === true) {
    showMemoContent.value = false;
  } else {
    showMemoContent.value = true;
    // カーソルのフォーカスがエディタ描画完了後になるようにsetTimeoutで遅延させる
    setTimeout(() => {
      document.getElementById("memo-textarea")!.focus();
    }, 300);
  }
};

async function loginRedirect(): Promise<void> {
  useAuthStore().logout();
  try {
    await apiClient.post(disableTokenUrl);
  } catch (error) {
    console.error(error);
  }
  resetExternalSiteHref();
  isShowOtherFunctionButtonZone.value = false;
  router.push("/account/login");
}

const showAppMessage = (message: string): void => {
  messageText.value = message;
  isMessageModal.value = true;
};

const closeAppMessage = (): void => {
  messageText.value = "";
  isMessageModal.value = false;
};

const resetExternalSiteHref = (): void => {
  externalSiteHref.value = defaultExternalSiteHref;
};

const fetchExternalSiteHref = async (): Promise<void> => {
  try {
    const response = await apiClient.get(externalSiteUrl);
    externalSiteHref.value = response.data["url"];
  } catch (error) {
    console.error("External site URL get error.", error);
  }
};

provide("fetchExternalSiteHref", fetchExternalSiteHref);
provide("resetExternalSiteHref", resetExternalSiteHref);

// メモモーダル表示時に灰色の部分のクリック時にもメモモーダルを閉じる処理
// HTMLが描画後に組み込む（onmoutedを利用）
onMounted(() => {
  // オーバレイとメモの内容を取得
  const memoModal = document.getElementById("overlay-memo");
  const memoModalContent = document.getElementById("content-memo");

  // 灰色部分クリック時にクローズ処理がなされるようにイベント設定
  if (memoModal) {
    memoModal.addEventListener("click", function (event) {
      if (showMemoContent.value === true) {
        showMemoContent.value = false;
      } else {
        return;
      }
    });
  }

  // 灰色の部分以外（content-memo）をクリックした時にはイベント伝搬を止め、クローズさせない
  if (memoModalContent) {
    memoModalContent.addEventListener("click", function (event) {
      event.stopPropagation();
    });
  }
});

// メモ機能呼び出しのショートカットキーを追加
const handleKeyDown = (event: KeyboardEvent) => {
  if (event.altKey && event.key === "m") {
    event.preventDefault(); // デフォルトのブラウザのショートカットをキャンセル
    onOpenCloseMemoModal();
  }
};

// コンポーネントマウント時にイベントリスナーを追加
onMounted(() => {
  fetchExternalSiteHref();
  window.addEventListener("keydown", handleKeyDown);
});

// コンポーネントがアンマウントされた際にイベントリスナーを削除
onUnmounted(() => {
  window.removeEventListener("keydown", handleKeyDown);
});

const showSplashScreen = ref(true);
provide("showSplashScreen", showSplashScreen);
// スプラッシュスクリーンを約1秒後に非表示にする
onMounted(() => {
  setTimeout(() => {
    showSplashScreen.value = false;
  }, 1350);
});
</script>

<template>
  <div v-if="showSplashScreen" id="splash-screen">
    <img :src="`${assetsUrl}icon-512x512.png`" alt="App Logo" class="logo" />
    <h1 id="splash-title">GeoCode-Web</h1>
  </div>
  <div class="app-header">
    <h1>{{ appTitle }}</h1>
  </div>
  <div v-if="isShowOtherFunctionButtonZone" class="other-function-btn-zone">
    <a
      href="https://project.geocode-web.com/user-guide.html"
      target="_blank"
      ref="nooperner noreferer"
      class="btn-memo-open-close"
      title="ユーザーガイドを開く"
    >
      <img :src="`${assetsUrl}help_24.png`" class="btn-img" alt="help_24.png" />
    </a>
    <button class="btn-memo-open-close" title="Memo" v-on:click="onOpenCloseMemoModal">
      <img :src="`${assetsUrl}memo_24.png`" class="btn-img" alt="memo_24.png" />
    </button>
    <a
      :href="externalSiteHref"
      target="_blank"
      rel="noopener noreferrer"
      class="btn-memo-open-close"
      title="外部サイトを開く"
    >
      <img :src="`${assetsUrl}new_window_fill24.png`" class="btn-img" alt="new_window_fill24.png" />
    </a>
    <button
      class="btn-memo-open-close"
      title="外部サイトURL設定"
      v-on:click="showExternalSiteUrlSettingModal = true"
    >
      <img :src="`${assetsUrl}link_24.png`" class="btn-img" alt="link_24.png" />
    </button>
    <button
      type="button"
      class="btn-memo-open-close"
      title="ユーザー設定&#10;アカウントのプライバシー設定を変更します。"
      @click="activeView?.openUserPrivacySettings?.()"
    >
      <img :src="`${assetsUrl}manage_accounts_24.png`" class="btn-img" alt="ユーザー設定" />
    </button>
    <button
      class="btn-memo-open-close"
      title="ログアウト&#10;アカウントを変更します。"
      v-on:click="loginRedirect"
    >
      <img :src="`${assetsUrl}exit_24.png`" class="btn-img" alt="exit_24.png" />
    </button>
  </div>
  <div class="main-content-zone">
    <RouterView v-slot="{ Component }">
      <component :is="Component" ref="activeView" />
    </RouterView>

    <!-- メモモーダル -->
    <transition>
      <div id="overlay-memo" v-show="showMemoContent">
        <div id="content-memo">
          <ModalHeader title="MEMO" wrap-when-narrow>
            <button type="button" class="compact-modal-close" @click="onOpenCloseMemoModal">
              閉じる
            </button>
          </ModalHeader>
          <textarea name="memo-textarea" id="memo-textarea"></textarea>
        </div>
      </div>
    </transition>

    <ExternalSiteUrlSettingModal
      :isOpen="showExternalSiteUrlSettingModal"
      @close="showExternalSiteUrlSettingModal = false"
      @message="showAppMessage"
      @loginRedirect="loginRedirect()"
      @saved="fetchExternalSiteHref()"
    />

    <MessageModal :isOpen="isMessageModal" :message="messageText" @close="closeAppMessage" />
  </div>
</template>

<style scoped>
.app-header h1 {
  background-color: black;
  color: whitesmoke;
  text-align: center;
  font-size: 40px;
  margin: -8px -8px 10px -8px;
  padding: 5px;
}

a {
  color: whitesmoke;
  text-decoration: none;
}

.main-content-zone {
  width: 100%;
}

.v-enter-active,
.v-leave-active {
  transition: all 0.3s ease-in-out;
}

.v-enter-from,
.v-leave-to {
  opacity: 0;
}

.other-function-btn-zone {
  display: flex;
  gap: 18px;
  z-index: 0;
  position: fixed;
  top: 1%;
  right: 1%;
}

/* メモモーダル */
#overlay-memo {
  z-index: 10;
  position: fixed;
  top: 0;
  left: 0;
  height: 100%;
  width: 100%;
  background-color: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
}

/* メモモーダルのコンテンツ */
#content-memo {
  z-index: 11;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 100%;
  width: clamp(14rem, 30%, 100%);
  padding: 1em;
  margin-left: auto;
  background: whitesmoke;
  overflow-y: auto;
}

#content-memo :deep(.modal-h2) {
  color: rgb(56, 56, 56);
  font-size: clamp(1.5rem, 18cqi, 2.5rem);
}

#memo-textarea {
  flex: 1;
  min-height: 0;
  font-size: 22px;
}

#memo-textarea:focus {
  outline: none;
  border-color: #007bff;
  box-shadow: 0 0 5px rgba(0, 123, 255, 0.5);
}

@media (orientation: portrait) {
  #content-memo {
    width: 60vw;
  }
}

.btn-memo-open-close {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 35px;
  height: 35px;
  background: whitesmoke;
  color: #fff;
  padding: 5px 5px;
  text-decoration: none;
  border: 1px solid rgb(207, 207, 207);
  border-radius: 50%;
  transition-property: opacity;
  -webkit-transition-property: opacity;
  transition-duration: 0.5s;
  -webkit-transition-duration: 0.5s;
  margin: 5px 0 10px 0;
  box-shadow: 0 2px 2px rgba(0, 0, 0, 0.2);
  cursor: pointer;
}

.btn-memo-open-close:hover {
  opacity: 0.7;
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

#splash-screen {
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  background: linear-gradient(135deg, #727272, #ffffff);
  color: white;
  text-align: center;
  z-index: 1000;
  z-index: 10;
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
}

#splash-title {
  color: #505050;
  font-size: 2.5rem;
  font-family: "Roboto", sans-serif;
  font-weight: 700;
  text-shadow: 2px 1px 2px rgb(165, 165, 165);
  letter-spacing: 1px;
  text-align: center;
  letter-spacing: 2px;
  margin: 0;
  padding: 20px 10px;
  animation: fade-in 1.5s ease-in-out;
}

.logo {
  width: 100px;
  height: auto;
  animation: fade-in 1.5s ease-in-out;
  z-index: 1000;
  border: none;
  box-shadow: none;
}

.message {
  margin-top: 20px;
  font-size: 18px;
  animation: fade-in 2s ease-in-out;
}

@keyframes fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
</style>
