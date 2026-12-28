import axios from "axios";
import type {
  AxiosError,
  AxiosInstance,
  AxiosRequestConfig,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from "axios";
import { useAuthStore } from "@/stores/auth";
import router from "@/router"; // 直接 router インスタンスをインポート
import { baseUrl } from "./settingMobile";
import { refreshTokenUrl } from "./router/urls";
import {
  isAuthSubmission,
  isTokenRotationError,
  markTokenRotationError,
} from "../../template-scripts/src/auth/authErrors";
import { authRequestTimeout, refreshSession } from "../../template-scripts/src/auth/tokenRotation";

// カスタムAxiosインスタンス型
interface CustomAxiosInstance extends AxiosInstance {
  isAxiosError: (error: unknown) => error is AxiosError;
}

// Axiosインスタンス
const apiClient: CustomAxiosInstance = axios.create({
  baseURL: baseUrl,
  withCredentials: true,
}) as CustomAxiosInstance;

// `isAxiosError` を追加
apiClient.isAxiosError = (error: unknown): error is AxiosError => axios.isAxiosError(error);

// 埋め込み地図と通常の通信で同じ更新を待つ。
export function refreshAccessToken(): Promise<void> {
  return refreshSession(useAuthStore(), () => apiClient.post(refreshTokenUrl));
}

export async function refreshForMap(): Promise<void> {
  const auth = useAuthStore();
  const epoch = auth.identityEpoch;
  try {
    await refreshAccessToken();
  } catch (error) {
    if (
      auth.identityEpoch === epoch &&
      !isTokenRotationError(error) &&
      apiClient.isAxiosError(error) &&
      error.response?.status === 401
    ) {
      auth.logout();
      router.push("/account/login");
    }
    throw error;
  }
}

const requestEpochs = new WeakMap<object, number>();

interface TokenErrorResponse {
  error: string;
  user_id?: string;
}

// Axiosのリクエストインターセプタ―
apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    requestEpochs.set(config, useAuthStore().identityEpoch);
    if (config.url === refreshTokenUrl) config.timeout = authRequestTimeout;
    // 端末保存の照合と明示リロードでは、HTTP キャッシュを介さずサーバーに問い合わせる。
    if (
      config.method === "get" &&
      typeof config.adapter !== "function" &&
      /\/(?:account\/auth|layer\/(?:masterid|read\/all)|marker\/read\/all|shapes)$/.test(
        config.url?.split("?")[0] ?? "",
      )
    ) {
      config.adapter = "fetch";
      config.fetchOptions = { ...config.fetchOptions, cache: "no-store" };
    }
    // FormDataを送信する場合は `Content-Type` を設定しない
    if (config.data instanceof FormData) {
      delete config.headers?.["Content-Type"];
    } else {
      config.headers["Content-Type"] = "application/json";
    }
    return config;
  },
  (error) => Promise.reject(error),
);

// Axiosのレスポンスインターセプター
apiClient.interceptors.response.use(
  (response: AxiosResponse) => {
    const sentEpoch = requestEpochs.get(response.config);
    if (sentEpoch !== undefined && sentEpoch !== useAuthStore().identityEpoch) {
      return Promise.reject(new Error("Account changed during request"));
    }
    return response;
  },
  async (error: AxiosError) => {
    const authStore = useAuthStore();

    const epoch = authStore.identityEpoch;
    const sentEpoch = error.config && requestEpochs.get(error.config);
    if (sentEpoch !== undefined && sentEpoch !== epoch) return Promise.reject(error);
    if (error.response?.status === 401) {
      // Cookie 切り替え中の通常通信は、呼び出し元でも自動ログアウトを抑止する。
      if (authStore.isReauthenticationPending || authStore.isTokenRotationPending) {
        if (authStore.isTokenRotationPending && !isAuthSubmission(error.config)) {
          markTokenRotationError(error);
        }
        return Promise.reject(error);
      }
      // 更新自体の失効は、保存との競合を判定した後に呼び出し元で扱う。
      if (error.config?.url === refreshTokenUrl) return Promise.reject(error);
      if (apiClient.isAxiosError(error) && error.response?.data) {
        const errorData = error.response.data as TokenErrorResponse;

        if (errorData.error === "token_expired") {
          if (isAuthSubmission(error.config)) return Promise.reject(error);
          try {
            await refreshAccessToken();
          } catch (refreshError) {
            // 先に始まった更新が保存と重なった場合も、待機元に伝える。
            if (isTokenRotationError(refreshError)) {
              markTokenRotationError(error);
              return Promise.reject(error);
            }
            if (authStore.identityEpoch === epoch) {
              authStore.logout();
              router.push("/account/login");
            }
            return Promise.reject(new Error("Token refresh failed"));
          }
          // 失効したアカウントの要求を、更新後の別の利用者として再送しない。
          if (authStore.identityEpoch !== epoch) return Promise.reject(error);
          if (authStore.isTokenRotationPending || authStore.isReauthenticationPending) {
            markTokenRotationError(error);
            return Promise.reject(error);
          }
          return apiClient.request(error.config as AxiosRequestConfig);
        } else if (errorData.error === "refresh_token_expired") {
          authStore.logout();
          router.push("/account/login"); // ここで router を直接使用
          return Promise.reject(error);
        }
      }
    }
    if (
      error.config?.url?.endsWith("/account/auth") &&
      (error.response?.status === 401 || error.response?.status === 403)
    ) {
      authStore.logout();
    }
    return Promise.reject(error);
  },
);

export default apiClient;
