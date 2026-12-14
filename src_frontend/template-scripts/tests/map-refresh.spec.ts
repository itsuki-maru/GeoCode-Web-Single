import { afterEach, expect, it, vi } from "vitest";
import { markTokenRotationError } from "../src/auth/authErrors";
import { refreshSession, withTokenRotation } from "../src/auth/tokenRotation";
import {
  refreshReadOnlySession,
  refreshWithParent,
  replyToMapRefresh,
} from "../src/map/common/map-refresh";

function embed() {
  const post = vi.fn();
  vi.stubGlobal("parent", { postMessage: post });
  vi.stubGlobal("fetch", vi.fn());
  vi.stubGlobal("__GEOCODE_MAP_BOOTSTRAP__", { page: "map-anather" });
  history.replaceState(null, "", "?parent_layers=1");
  return post;
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, "", location.pathname);
});

it.each(["editor", "fullscreen", "answer"])(
  "%s 地図は要求専用のポートで更新結果のみ受け取る",
  async (type) => {
    const post = embed();
    if (type === "answer")
      vi.stubGlobal("__GEOCODE_MAP_BOOTSTRAP__", {
        page: "form-answer-map",
        answerPreview: { parentOrigin: location.origin, requestId: "current" },
      });
    const pending =
      type === "editor"
        ? refreshWithParent(location.origin, { runtimeId: "frame" })
        : refreshReadOnlySession();
    const [data, origin, ports] = post.mock.calls[0]!;
    expect(origin).toBe(location.origin);
    const identity =
      type === "editor"
        ? { runtimeId: "frame" }
        : type === "answer"
          ? { requestId: "current" }
          : {};
    expect(data).toEqual({ type: "mapSessionRefresh", ...identity });
    await replyToMapRefresh(
      ports[0],
      async () => {},
      () => true,
    );
    await expect(pending).resolves.toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each(["blocked", "replaced", "failed"])(
  "認証更新を継続できない場合は地図から独自に更新しない（%s）",
  async (mode) => {
    const post = embed();
    const pending = refreshReadOnlySession();
    const error = Error("test");
    if (mode === "blocked") markTokenRotationError(error);
    const refresh = async () => {
      if (mode !== "replaced") throw error;
    };
    await replyToMapRefresh(post.mock.calls[0]![2][0], refresh, () => mode !== "replaced");
    if (mode === "failed") await expect(pending).resolves.toBe(false);
    else await expect(pending).rejects.toThrow("中止");
    expect(fetch).not.toHaveBeenCalled();
  },
);

it("親の応答がない場合と途中で中断した場合も別の更新要求を開始しない", async () => {
  vi.useFakeTimers();
  const post = embed();
  const timeout = expect(refreshReadOnlySession()).rejects.toThrow("中止");
  await vi.advanceTimersByTimeAsync(30_000);
  await timeout;
  const controller = new AbortController();
  const aborted = refreshReadOnlySession(controller.signal);
  controller.abort();
  await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
  expect(vi.getTimerCount()).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
  for (const [, , [port]] of post.mock.calls) port.close();
});

it("時間切れと再度の保存中止を挟んでも、最後の地図要求だけが同じ更新で再開する", async () => {
  vi.useFakeTimers();
  const auth = {
    identityEpoch: 1,
    accountId: "account",
    isReauthenticationPending: false,
    isTokenRotationPending: false,
    beginTokenRotation() {
      this.isTokenRotationPending = true;
    },
    endTokenRotation() {
      this.isTokenRotationPending = false;
    },
  };
  const refresh = Promise.withResolvers<void>();
  const send = vi.fn(() => refresh.promise);
  const request = async () => {
    const { port1, port2 } = new MessageChannel();
    const reply = vi.spyOn(port1, "postMessage");
    await replyToMapRefresh(
      port1,
      () => refreshSession(auth, send),
      () => true,
    );
    port2.close();
    expect(reply).toHaveBeenCalledOnce();
    return reply.mock.calls[0]![0];
  };
  const save = vi.fn();
  const before = request();
  const timeout = expect(withTokenRotation(auth, save)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(10_000);
  await timeout;
  const between = request();
  const controller = new AbortController();
  const pending = withTokenRotation(auth, save, { signal: controller.signal });
  await expect(request()).resolves.toBe("interrupted");
  controller.abort();
  await expect(pending).rejects.toThrow();
  const after = request();
  refresh.resolve();
  await expect(before).resolves.toBe("interrupted");
  await expect(between).resolves.toBe("interrupted");
  await expect(after).resolves.toBe("ok");
  expect(send).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("信頼できない親へ更新要求を送らない", async () => {
  const post = embed();
  vi.spyOn(document, "referrer", "get").mockReturnValue("https://untrusted.test/map");
  await expect(refreshReadOnlySession()).rejects.toThrow("中止");
  expect(post).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
