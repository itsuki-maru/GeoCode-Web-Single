import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  requestHandler: undefined as ((config: any) => any) | undefined,
  epoch: 1,
  onSuccess: undefined as ((response: any) => any) | undefined,
  responseHandler: undefined as ((error: any) => Promise<any>) | undefined,
  post: vi.fn(),
  request: vi.fn(),
  logout: vi.fn(),
  push: vi.fn(),
  reauthenticationPending: false,
  tokenRotationPending: false,
}));

const client = vi.hoisted(() => ({
  post: state.post,
  request: state.request,
  isAxiosError: vi.fn(() => true),
  interceptors: {
    request: {
      use: vi.fn((fulfilled: (config: any) => any) => {
        state.requestHandler = fulfilled;
      }),
    },
    response: {
      use: vi.fn((fulfilled: (response: any) => any, rejected: (error: any) => Promise<any>) => {
        state.onSuccess = fulfilled;
        state.responseHandler = rejected;
      }),
    },
  },
}));

vi.mock("axios", () => ({
  default: {
    create: vi.fn(() => client),
    isAxiosError: vi.fn(() => true),
  },
}));
vi.mock("@/stores/auth", () => ({
  useAuthStore: () => ({
    get identityEpoch() {
      return state.epoch;
    },
    logout: state.logout,
    isReauthenticationPending: state.reauthenticationPending,
    isTokenRotationPending: state.tokenRotationPending,
  }),
}));
vi.mock("@/router", () => ({
  default: { push: state.push },
}));
vi.mock("@/router/urls", () => ({
  refreshTokenUrl: "/account/refresh",
}));
vi.mock("@/setting", () => ({ baseUrl: "/api" }));
vi.mock("@/settingMobile", () => ({ baseUrl: "/api" }));

import apiClient from "@/axiosClient";

void apiClient;

beforeEach(() => {
  state.epoch = 1;
  state.post.mockReset();
  state.request.mockReset();
  state.logout.mockReset();
  state.push.mockReset();
  state.reauthenticationPending = false;
  state.tokenRotationPending = false;
});

describe("リクエストインターセプター", () => {
  it("通常のペイロードにJSONのContent-Typeを設定する", () => {
    const config = { data: { value: 1 }, headers: {} as Record<string, string> };
    expect(state.requestHandler?.(config).headers["Content-Type"]).toBe("application/json");
  });

  it("FormDataでは明示的なContent-Typeを削除する", () => {
    const config = {
      data: new FormData(),
      headers: { "Content-Type": "multipart/form-data" } as Record<string, string>,
    };
    expect(state.requestHandler?.(config).headers).not.toHaveProperty("Content-Type");
  });
});

describe("レスポンスインターセプター", () => {
  it("再ログイン案内中の401では自動更新や画面遷移を行わない", async () => {
    state.reauthenticationPending = true;
    const error = {
      response: { status: 401, data: { error: "token_expired" } },
      config: { url: "/protected" },
    };

    await expect(state.responseHandler?.(error)).rejects.toBe(error);
    expect(state.post).not.toHaveBeenCalled();
    expect(state.logout).not.toHaveBeenCalled();
    expect(state.push).not.toHaveBeenCalled();
  });

  it("トークン再発行中の401では自動更新や画面遷移を行わない", async () => {
    state.tokenRotationPending = true;
    const error = {
      response: { status: 401, data: { error: "token_expired" } },
      config: { url: "/protected" },
    };

    await expect(state.responseHandler?.(error)).rejects.toBe(error);
    expect(state.post).not.toHaveBeenCalled();
    expect(state.logout).not.toHaveBeenCalled();
    expect(state.push).not.toHaveBeenCalled();
  });

  it("期限切れトークンを更新して元のリクエストを再試行する", async () => {
    state.post.mockResolvedValue({ data: {} });
    state.request.mockResolvedValue({ data: "retried" });
    const originalConfig = { url: "/protected" };

    await expect(
      state.responseHandler?.({
        response: { status: 401, data: { error: "token_expired" } },
        config: originalConfig,
      }),
    ).resolves.toEqual({ data: "retried" });

    expect(state.post).toHaveBeenCalledWith("/account/refresh");
    expect(state.request).toHaveBeenCalledWith(originalConfig);
  });

  it("トークン更新に失敗した場合はログアウトしてログイン画面へ遷移する", async () => {
    state.post.mockRejectedValue(new Error("refresh rejected"));

    await expect(
      state.responseHandler?.({
        response: { status: 401, data: { error: "token_expired" } },
        config: { url: "/protected" },
      }),
    ).rejects.toThrow("Token refresh failed");

    expect(state.logout).toHaveBeenCalledOnce();
    expect(state.push).toHaveBeenCalledWith("/account/login");
  });

  it("リフレッシュトークン期限切れ時は直ちにログアウトする", async () => {
    const error = {
      response: { status: 401, data: { error: "refresh_token_expired" } },
      config: { url: "/protected" },
    };

    await expect(state.responseHandler?.(error)).rejects.toBe(error);
    expect(state.post).not.toHaveBeenCalled();
    expect(state.logout).toHaveBeenCalledOnce();
    expect(state.push).toHaveBeenCalledWith("/account/login");
  });
});

describe("所有者フォームの認証更新", () => {
  it.each(["marker", "shape"])("%s: 期限切れ時も同じmultipartを再送する", async (kind) => {
    const body = new FormData();
    body.append(
      "submission",
      JSON.stringify({ config_token: "snapshot", values: { n: "20", flag: false } }),
    );
    body.append("image__photo", new Blob(["image"]), "photo.jpg");
    const original = {
      url: `/${kind}/one/form/submissions`,
      method: "post",
      data: body,
      headers: {},
    };
    state.post.mockResolvedValue({ data: {} });
    state.request.mockResolvedValue({ data: "saved" });
    await expect(
      state.responseHandler?.({
        response: { status: 401, data: { error: "token_expired" } },
        config: original,
      }),
    ).resolves.toEqual({ data: "saved" });
    expect(state.post).toHaveBeenCalledWith("/account/refresh");
    expect(state.request).toHaveBeenCalledWith(original);
    expect(original.data).toBe(body);
    expect(state.requestHandler?.(original).headers).not.toHaveProperty("Content-Type");
  });
});

describe("JSON取込の認証更新", () => {
  it("期限切れでも同じmultipartとIdempotency-Keyで再送する", async () => {
    const body = new FormData();
    body.append("upload_file", new Blob(['{"n":9007199254740993}']), "export.json");
    const original = {
      url: "/file/import",
      method: "post",
      data: body,
      headers: {
        "Idempotency-Key": "6b2656ed-dc86-45b2-8654-e980d44a330d",
        "X-Import-Account": "a634024e-ffaf-477e-8a66-50887cc56350",
      },
    };
    state.post.mockResolvedValue({ data: {} });
    state.request.mockResolvedValue({ data: "saved" });
    await expect(
      state.responseHandler?.({
        response: { status: 401, data: { error: "token_expired" } },
        config: original,
      }),
    ).resolves.toEqual({ data: "saved" });
    expect(state.request).toHaveBeenCalledWith(original);
    expect(original.data).toBe(body);
    const retried = state.requestHandler?.(original);
    expect(retried.headers["Idempotency-Key"]).toBe(original.headers["Idempotency-Key"]);
    expect(retried.headers["X-Import-Account"]).toBe(original.headers["X-Import-Account"]);
    expect(retried.headers).not.toHaveProperty("Content-Type");
  });
});

describe("認証アカウントの切り替え", () => {
  it.each(["success", "expired"])("旧アカウントの遅延応答を破棄する (%s)", async (result) => {
    const config = state.requestHandler!({ url: "/shapes", headers: {} });
    ++state.epoch;
    if (result === "success") {
      await expect(state.onSuccess!({ config, data: ["account-A-record"] })).rejects.toThrow();
    } else {
      const error = { config, response: { status: 401, data: { error: "refresh_token_expired" } } };
      await expect(state.responseHandler!(error)).rejects.toBe(error);
    }
    expect(state.logout).not.toHaveBeenCalled();
    expect(state.request).not.toHaveBeenCalled();
  });

  it.each([
    "/account/auth",
    "/layer/read/all",
    "/layer/masterid",
    "/shapes?layer_id=l",
    "/marker/read/all?layer=l",
  ])("認証・範囲・地物GETはHTTPキャッシュを使わない (%s)", (url) => {
    expect(state.requestHandler!({ method: "get", url, headers: {} })).toMatchObject({
      adapter: "fetch",
      fetchOptions: { cache: "no-store" },
    });
  });

  it("Aの更新通信中にBへ切り替えた後は元の要求を再送しない", async () => {
    let complete!: () => void;
    state.post.mockReturnValue(
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
    );
    const config = state.requestHandler!({ url: "/shapes", headers: {} });
    const error = { config, response: { status: 401, data: { error: "token_expired" } } };
    const pending = state.responseHandler!(error);
    ++state.epoch;
    complete();
    await expect(pending).rejects.toBe(error);
    expect(state.request).not.toHaveBeenCalled();
    expect(state.logout).not.toHaveBeenCalled();
  });
});
