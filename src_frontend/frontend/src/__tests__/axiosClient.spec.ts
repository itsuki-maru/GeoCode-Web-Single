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
    get isReauthenticationPending() {
      return state.reauthenticationPending;
    },
    get isTokenRotationPending() {
      return state.tokenRotationPending;
    },
    beginTokenRotation() {
      state.tokenRotationPending = true;
    },
    endTokenRotation() {
      state.tokenRotationPending = false;
    },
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

import apiClient, { refreshForMap } from "@/axiosClient";
import { useAuthStore } from "@/stores/auth";
import { isTokenRotationError } from "../../../template-scripts/src/auth/authErrors";
import { withTokenRotation } from "../../../template-scripts/src/auth/tokenRotation";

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
  it("地図と通常の更新を共用し、先行更新の成功を待って保存する", async () => {
    const refresh = Promise.withResolvers<void>();
    state.post.mockReturnValueOnce(refresh.promise);
    const error = {
      config: { url: "/account/auth", method: "get" },
      response: { status: 401, data: { error: "token_expired" } },
    };
    const original = state.responseHandler!(error).catch((reason) => reason);
    const frame = refreshForMap().catch((reason) => reason);
    const save = vi.fn(async () => "saved");
    const result = withTokenRotation(useAuthStore(), save);
    expect(isTokenRotationError(await refreshForMap().catch((reason) => reason))).toBe(true);
    expect(state.post).toHaveBeenCalledExactlyOnceWith("/account/refresh");
    expect(save).not.toHaveBeenCalled();
    refresh.resolve();
    await expect(result).resolves.toBe("saved");
    expect(save).toHaveBeenCalledOnce();
    expect(await original).toBe(error);
    expect(isTokenRotationError(error)).toBe(true);
    expect(isTokenRotationError(await frame)).toBe(true);
    expect(state.request).not.toHaveBeenCalled();
    expect(state.tokenRotationPending).toBe(false);
    expect(state.logout).not.toHaveBeenCalled();
    expect(state.push).not.toHaveBeenCalled();
  });

  it.each(["成功", "401"])(
    "保存待ちを中止した後の通信だけが先行更新の結果を受け取る（%s）",
    async (outcome) => {
      const refresh = Promise.withResolvers<void>();
      state.post.mockReturnValueOnce(refresh.promise);
      const expired = (url: string) => ({
        config: { url, method: "get" },
        response: { status: 401, data: { error: "token_expired" } },
      });
      const old = expired("/layer/read/all");
      const original = state.responseHandler!(old).catch((reason) => reason);
      const controller = new AbortController();
      const save = vi.fn();
      const pending = withTokenRotation(useAuthStore(), save, { signal: controller.signal });
      controller.abort();
      await expect(pending).rejects.toThrow();
      expect(state.tokenRotationPending).toBe(false);

      const next = expired("/shapes");
      const current = state.responseHandler!(next);
      if (outcome === "401") {
        refresh.reject({ response: { status: 401 } });
        await expect(current).rejects.toThrow("Token refresh failed");
        expect(state.request).not.toHaveBeenCalled();
        expect(state.logout).toHaveBeenCalledOnce();
        expect(state.push).toHaveBeenCalledExactlyOnceWith("/account/login");
      } else {
        refresh.resolve();
        await current;
        expect(state.request).toHaveBeenCalledExactlyOnceWith(next.config);
        expect(state.logout).not.toHaveBeenCalled();
      }
      expect(state.post).toHaveBeenCalledExactlyOnceWith("/account/refresh");
      expect(await original).toBe(old);
      expect(isTokenRotationError(old)).toBe(true);
      expect(save).not.toHaveBeenCalled();
    },
  );

  it("地図からの通常更新が失効したらログイン画面へ戻る", async () => {
    state.post.mockRejectedValueOnce({ response: { status: 401 } });
    await expect(refreshForMap()).rejects.toMatchObject({ response: { status: 401 } });
    expect(state.logout).toHaveBeenCalledOnce();
    expect(state.push).toHaveBeenCalledExactlyOnceWith("/account/login");
  });

  it.each([
    "/account/token",
    "/account/totp/token",
    "/account/totp/setup",
    "/account/totp/verify",
    "/account/totp/disable",
    "/account/password-update",
    "/account/passkeys/register/finish",
    "/account/passkeys/remove",
    "/account/password-login",
  ])("%s の本人確認結果を自動再送しない", async (url) => {
    const error = {
      response: { status: 401, data: { error: "token_expired" } },
      config: { url, method: "post" },
    };
    await expect(state.responseHandler?.(error)).rejects.toBe(error);
    expect(state.post).not.toHaveBeenCalled();
    expect(state.request).not.toHaveBeenCalled();
  });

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

  it.each([
    ["/layer/read/all", "token_expired"],
    ["/shapes", "refresh_token_expired"],
    ["/account/auth", "unauthorized"],
  ])("Cookie更新中に %s が401を返しても再送・ログアウトしない (%s)", async (url, reason) => {
    state.tokenRotationPending = true;
    const error = {
      config: state.requestHandler!({ method: "get", url, headers: {} }),
      response: { status: 401, data: { error: reason } },
    };
    await expect(state.responseHandler!(error)).rejects.toBe(error);
    expect(state.post).not.toHaveBeenCalled();
    expect(state.request).not.toHaveBeenCalled();
    expect(state.logout).not.toHaveBeenCalled();
    expect(state.push).not.toHaveBeenCalled();
    state.tokenRotationPending = false;
    expect(isTokenRotationError(error)).toBe(true);
    expect(isTokenRotationError({ ...error })).toBe(false);
  });

  it("保存中の並行401と本人確認エラーを区別し、終了後は通常の更新に戻る", async () => {
    const expired = (url: string, method = "get") => ({
      config: { url, method },
      response: { status: 401, data: { error: "token_expired" } },
    });
    const requests = [
      expired("/layer/read/all"),
      expired("/shapes"),
      expired("/account/password-login", "put"),
    ];
    state.tokenRotationPending = true;
    await Promise.all(
      requests.map((error) => expect(state.responseHandler!(error)).rejects.toBe(error)),
    );
    expect(requests.map(isTokenRotationError)).toEqual([true, true, false]);
    expect(state.post).not.toHaveBeenCalled();
    expect(state.request).not.toHaveBeenCalled();
    state.tokenRotationPending = false;
    const next = expired("/layer/read/all");
    await state.responseHandler!(next);
    expect(state.post).toHaveBeenCalledExactlyOnceWith("/account/refresh");
    expect(state.request).toHaveBeenCalledExactlyOnceWith(next.config);
    expect(isTokenRotationError(next)).toBe(false);
  });

  it("先行した自動更新が保存中に401になった場合も待機中の通信からログアウトしない", async () => {
    let fail!: (reason: unknown) => void;
    state.post.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    const original = {
      config: { url: "/account/auth", method: "get" },
      response: { status: 401, data: { error: "token_expired" } },
    };
    const pending = state.responseHandler!(original);
    expect(state.post).toHaveBeenCalledExactlyOnceWith("/account/refresh");
    state.tokenRotationPending = true;
    const refresh = {
      config: { url: "/account/refresh", method: "post" },
      response: { status: 401, data: { error: "refresh_token_expired" } },
    };
    // 自動更新も同じインターセプターを通る。呼び出し元が再開する前に保存が完了する。
    await state.responseHandler!(refresh).catch(fail);
    state.tokenRotationPending = false;
    await expect(pending).rejects.toBe(original);
    expect(isTokenRotationError(original)).toBe(true);
    expect(state.request).not.toHaveBeenCalled();
    expect(state.logout).not.toHaveBeenCalled();
    expect(state.push).not.toHaveBeenCalled();
  });

  it("Cookie更新中も認証確認の403は従来どおりログアウトする", async () => {
    state.tokenRotationPending = true;
    const error = { config: { url: "/account/auth" }, response: { status: 403 } };
    await expect(state.responseHandler!(error)).rejects.toBe(error);
    expect(state.logout).toHaveBeenCalledOnce();
    expect(isTokenRotationError(error)).toBe(false);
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
