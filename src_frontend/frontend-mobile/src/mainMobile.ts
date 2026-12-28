import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./AppMobile.vue";
import router from "./router";
import { assetsUrl } from "@/settingMobile";
import { useApplicationInitStore } from "./stores/appInits";
import { useAuthStore } from "./stores/auth";
import { watchMapAccount } from "./stores/map-persistence";
import { applicationFeatures } from "./applicationFeatures";

const app = createApp(App);
const pinia = createPinia();
app.use(pinia);
function registerWorker() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker
      .register(`${assetsUrl}service-worker.js`)
      .then((registration) => {
        console.log("Service Worker registered: ", registration);
      })
      .catch((error) => {
        console.log("Service Worker registration failed:", error);
      });
  }
}

async function start() {
  const store = useApplicationInitStore(pinia);
  if (!(await store.init())) {
    const message = document.createElement("p");
    message.setAttribute("role", "alert");
    message.textContent = "初期設定を読み込めませんでした。";
    const retry = document.createElement("button");
    retry.textContent = "再試行";
    retry.addEventListener(
      "click",
      () => {
        retry.disabled = true;
        void start();
      },
      { once: true },
    );
    document.getElementById("app")?.replaceChildren(message, retry);
    return;
  }
  const features = applicationFeatures(store.appInitData.capabilities);
  app.provide("applicationFeatures", features);
  if (!features.externalServices) document.body.dataset.offline = "true";
  if (!features.offline) {
    if (document.readyState === "complete") registerWorker();
    else window.addEventListener("load", registerWorker, { once: true });
  }
  app.use(router);
  watchMapAccount(() => {
    useAuthStore(pinia).logout(false);
    void router.replace("/account/login");
  });
  app.mount("#app");
}

void start();
