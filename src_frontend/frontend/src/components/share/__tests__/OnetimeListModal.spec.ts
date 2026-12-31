import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import OnetimeListModal from "../OnetimeListModal.vue";
import apiClient from "@/axiosClient";

vi.mock("@/axiosClient", () => ({ default: { get: vi.fn(), delete: vi.fn() } }));

const legacy = {
  id: "a",
  label: null,
  url: "/onetime/a",
  expiration: "2099-01-01T12:00:00",
  is_snapshot: false,
  is_password_protected: false,
};
const captured = {
  id: "b",
  label: "避難所",
  url: "/onetime/b",
  expiration: "2099-01-02T12:00:00",
  is_snapshot: true,
  is_password_protected: true,
};

const openList = (snapshotMode = false) =>
  mount(OnetimeListModal, { props: { isOpen: true, snapshotMode } });
const copy = vi.fn();

beforeEach(() => {
  vi.mocked(apiClient.get).mockResolvedValue({ data: [legacy, captured] });
  vi.stubGlobal("navigator", {
    userAgent: navigator.userAgent,
    clipboard: { writeText: copy.mockResolvedValue(undefined) },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("共有URL一覧", () => {
  it("ラベル未設定の既存URLと新しいURLを別々の行に表示する", async () => {
    const w = openList();
    await flushPromises();
    expect(apiClient.get).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/\/onetimeurl\/list$/),
    );
    const [first, second] = w.findAll("tbody tr");
    expect(first!.text()).toContain("未設定");
    expect(second!.text()).toContain("避難所");
    expect(first!.get("a").attributes("href")).toBe(legacy.url);
    expect(first!.findAll("td")[1]!.text()).toBe("レイヤ選択");
    expect(first!.findAll("td")[3]!.text()).toBe("なし");
    expect(second!.get("a").attributes("href")).toBe(captured.url);
    expect(second!.findAll("td")[1]!.text()).toBe("全画面地図");
    expect(second!.findAll("td")[3]!.text()).toBe("あり");
    expect(first!.text()).not.toContain("避難所");
    expect(second!.text()).not.toContain("未設定");
    w.unmount();
  });

  it.each([
    {
      origin: "地図トップ",
      snapshotMode: false,
      editable: legacy,
      blocked: captured,
      hint: "全画面地図から更新できます（PC版）。",
    },
    {
      origin: "全画面地図",
      snapshotMode: true,
      editable: captured,
      blocked: legacy,
      hint: "地図トップから更新できます。",
    },
  ])(
    "$origin では同じ方式のURLだけを更新でき、別方式のURLもコピー・失効できる",
    async ({ snapshotMode, editable, blocked, hint }) => {
      const w = openList(snapshotMode);
      await flushPromises();
      expect(w.find("tbody :is(.compact-modal-action, .compact-modal-close)").exists()).toBe(false);
      const rows = w.findAll("tbody tr");
      expect(rows).toHaveLength(2);
      const editableRow = rows.find((row) => row.get("a").attributes("href") === editable.url)!;
      const blockedRow = rows.find((row) => row.get("a").attributes("href") === blocked.url)!;
      const editButton = editableRow.findAll("button").find((button) => button.text() === "更新")!;
      const blockedButton = blockedRow
        .findAll("button")
        .find((button) => button.text() === "更新")!;
      expect(editButton.element.disabled).toBe(false);
      expect(blockedButton.element.disabled).toBe(true);
      expect(blockedRow.text()).toContain(hint);
      expect(editableRow.text()).not.toContain(hint);
      await blockedButton.trigger("click");
      expect(w.emitted("edit")).toBeUndefined();
      await editButton.trigger("click");
      expect(w.emitted("edit")).toEqual([[editable]]);
      await blockedRow
        .findAll("button")
        .find((button) => button.text() === "コピー")!
        .trigger("click");
      await flushPromises();
      expect(copy).toHaveBeenCalledExactlyOnceWith(window.location.origin + blocked.url);
      vi.mocked(apiClient.delete).mockResolvedValue({ status: 204 });
      await blockedRow
        .findAll("button")
        .find((button) => button.text() === "失効")!
        .trigger("click");
      await flushPromises();
      expect(apiClient.delete).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("/onetimeurl/delete/" + blocked.id),
      );
      expect(w.findAll("tbody tr").map((row) => row.get("a").attributes("href"))).toEqual([
        editable.url,
      ]);
      w.unmount();
    },
  );

  it("失効に失敗したときはURLを一覧に保持する", async () => {
    const w = openList();
    await flushPromises();
    vi.mocked(apiClient.delete).mockRejectedValueOnce(new Error("offline"));
    await w
      .findAll("tbody tr")[0]!
      .findAll("button")
      .find((button) => button.text() === "失効")!
      .trigger("click");
    await flushPromises();
    const rows = w.findAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain("未設定");
    expect(rows[1]!.text()).toContain("避難所");
    w.unmount();
  });

  it("自動コピーに失敗したときはURLを選択して一覧内に案内し、成功時だけ完了通知を出す", async () => {
    const w = mount(OnetimeListModal, { attachTo: document.body, props: { isOpen: true } });
    await flushPromises();
    const button = w
      .findAll("tbody tr")[1]!
      .findAll("button")
      .find((button) => button.text() === "コピー")!;
    copy.mockRejectedValueOnce(new Error("clipboard denied"));
    await button.trigger("click");
    await flushPromises();
    expect(window.getSelection()?.toString()).toBe(window.location.origin + captured.url);
    expect(w.get('[role="status"]').text()).toBe("URLを選択してコピーしてください。");
    expect(w.emitted("message")).toBeUndefined();

    let finish!: () => void;
    copy.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await button.trigger("click");
    expect(w.emitted("message")).toBeUndefined();
    finish();
    await flushPromises();
    expect(w.emitted("message")).toEqual([["URLをコピーしました。"]]);
    expect(w.find('[role="status"]').exists()).toBe(false);
    expect(w.emitted("close")).toBeUndefined();
    w.unmount();
  });

  it("コピーの完了より先に閉じた一覧からは通知を表示しない", async () => {
    let finish!: () => void;
    copy.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const w = openList();
    await flushPromises();
    const button = w
      .findAll("tbody tr")[0]!
      .findAll("button")
      .find((button) => button.text() === "コピー")!;
    await button.trigger("click");
    await w.setProps({ isOpen: false });
    finish();
    await flushPromises();
    expect(w.emitted("message")).toBeUndefined();
    w.unmount();
  });

  it("一覧が空でも見出しと同じヘッダーで新規発行と閉じるを操作できる", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: [] });
    const w = openList();
    await flushPromises();
    const header = w.get("header");
    expect(header.get("h2").text()).toBe("共有マップ一覧");
    const create = header.get(".list-actions button.compact-modal-action");
    const close = header.get(".list-actions button.compact-modal-close");
    expect(create.text()).toBe("新規発行");
    expect(close.text()).toBe("閉じる");
    await create.trigger("click");
    expect(w.emitted("create")).toHaveLength(1);
    expect(w.emitted("close")).toBeUndefined();
    await close.trigger("click");
    expect(w.emitted("close")).toHaveLength(1);
    expect(w.emitted("create")).toHaveLength(1);
    w.unmount();
  });
});
