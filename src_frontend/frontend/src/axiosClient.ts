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
import { baseUrl } from "./setting";
import { refreshTokenUrl } from "./router/urls";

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

// リフレッシュ処理制御用フラグ
let refreshing: { epoch: number; promise: Promise<void> } | undefined;
const requestEpochs = new WeakMap<object, number>();

// `/api/refresh` でアクセストークンを更新
async function refreshToken(): Promise<void> {
  try {
    await apiClient.post(refreshTokenUrl);
  } catch (error) {
    throw new Error("Token refresh failed");
  }
}

interface TokenErrorResponse {
  error: string;
  user_id?: string;
}

// Axiosのリクエストインターセプタ―
apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    requestEpochs.set(config, useAuthStore().identityEpoch);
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
      // 認証状態の切り替え中は、並行リクエストによる先行遷移を防ぐ。
      if (authStore.isReauthenticationPending || authStore.isTokenRotationPending) {
        return Promise.reject(error);
      }
      if (apiClient.isAxiosError(error) && error.response?.data) {
        const errorData = error.response.data as TokenErrorResponse;

        if (errorData.error === "token_expired") {
          if (error.config?.url === refreshTokenUrl) return Promise.reject(error);
          if (!refreshing || refreshing.epoch !== epoch) {
            refreshing = { epoch, promise: refreshToken() };
          }
          const attempt = refreshing;
          try {
            await attempt.promise;
          } catch (refreshError) {
            if (authStore.identityEpoch === epoch) {
              authStore.logout();
              router.push("/account/login");
            }
            return Promise.reject(refreshError);
          } finally {
            if (refreshing === attempt) refreshing = undefined;
          }
          // 失効したアカウントの要求を、更新後の別の利用者として再送しない。
          if (authStore.identityEpoch !== epoch) return Promise.reject(error);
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
