import { afterEach, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { watchOfflineResume } from "@/utils/offline-resume";

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  const read = vi.fn();
  const refresh = vi.fn().mockResolvedValue(undefined);
  const notify = vi.fn();
  const activeAccount = vi.fn(() => "owner");
  vi.stubGlobal("fetch", read);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const visibility = (value: boolean) => {
    hidden.mockReturnValue(value);
    document.dispatchEvent(new Event("visibilitychange"));
  };
  stop = watchOfflineResume(activeAccount, refresh, notify);
  return { read, refresh, notify, visibility, activeAccount };
}

it("起動時の表示通知は無視し、復帰時は一度だけ確認して更新処理を共用する", async () => {
  const { read, refresh, notify, visibility, activeAccount } = fixture();
  visibility(false);
  activeAccount.mockReturnValueOnce("");
  visibility(true);
  visibility(false);
  expect(read).not.toHaveBeenCalled();
  read
    .mockResolvedValueOnce(Response.json({ error: "token_expired" }, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ id: "owner" }));
  visibility(true);
  visibility(false);
  visibility(false);
  await flushPromises();
  expect(read).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledOnce();
  expect(notify).not.toHaveBeenCalled();
});

it.each([401, 403, 500])("復帰時の %s は未保存の入力を控えるよう案内する", async (status) => {
  const { read, notify, visibility } = fixture();
  read.mockResolvedValueOnce(new Response(null, { status }));
  visibility(true);
  visibility(false);
  await flushPromises();
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("未保存"));
});

it("破棄後の応答と復帰イベントでは案内も再確認もしない", async () => {
  const { read, notify, visibility } = fixture();
  read.mockResolvedValueOnce(new Response(null, { status: 403 }));
  visibility(true);
  visibility(false);
  stop?.();
  visibility(true);
  visibility(false);
  await flushPromises();
  expect(read).toHaveBeenCalledOnce();
  expect(notify).not.toHaveBeenCalled();
});
