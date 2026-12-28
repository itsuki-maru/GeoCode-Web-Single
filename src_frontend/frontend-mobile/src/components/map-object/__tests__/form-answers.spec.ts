import { mount, flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import Input from "../MapObjectFormInputModal.vue";
import BaseModal from "@/components/common/BaseModal.vue";
import FormAnswersModal from "@/components/map-object/FormAnswersModal.vue";
import { applicationFeatures } from "@/applicationFeatures";
const api = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), isAxiosError: vi.fn(() => false) }));
vi.mock("@/axiosClient", () => ({ default: api }));
const field = { id: "amount", label: "現在の項目名", field_type: "number", choices: [] };
const row = {
  id: "answer",
  target_type: "marker",
  target_id: "target",
  target_name: "対象A",
  layer_id: "layer",
  layer_name: "レイヤ",
  create_at: "2026-01-01T00:00:00",
  source_form: { id: "common", version: 1 },
  common_form_name: "共通",
  common_form_deleted: true,
  form_snapshot: {
    form_title: "投稿時の名前",
    form_description: "当時の説明",
    form_schema: {
      fields: [
        { id: "amount", label: "当時の項目名", type: "number" },
        { id: "flag", label: "確認", type: "checkbox" },
      ],
    },
  },
  submitted_values: { amount: 0, flag: false },
};
const options = {
  forms: [{ id: "common", name: "共通", deleted: true }],
  layers: [{ id: "layer", name: "レイヤ" }],
  versions: [2, 1],
  fields: [field],
};
const result = {
  rows: [row],
  total: 60,
  target_count: 1,
  as_of: "2026-01-02T00:00:00Z",
  next_cursor: { id: "answer", at: row.create_at, target_type: "marker" },
};
beforeEach(() => {
  api.get.mockResolvedValue({ data: {} });
  api.post.mockImplementation(async (url: string) => ({
    data: url.endsWith("options") ? options : url.endsWith("csv-check") ? { count: 60 } : result,
  }));
  vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
});
const open = async (props = {}, offline = false) => {
  const wrapper = mount(FormAnswersModal, {
    global: { provide: { applicationFeatures: applicationFeatures({ offline }) } },
    attachTo: document.body,
    props: { isOpen: false, ...props },
  });
  await wrapper.setProps({ isOpen: true });
  await flushPromises();
  return wrapper;
};
const button = (wrapper: ReturnType<typeof mount>, text: string) =>
  wrapper.findAll("button").find((button) => button.text() === text)!;
const select = (wrapper: ReturnType<typeof mount>, label: string) =>
  wrapper
    .findAll("label")
    .find((item) => item.text().startsWith(label))!
    .get("select");
it("CSVの実ダウンロードで401になっても適用済み条件のまま再送し、閉じると通知を破棄する", async () => {
  const wrapper = await open({ initialFormId: "common" });
  await button(wrapper, "CSV出力").trigger("click");
  await flushPromises();
  const form = wrapper
    .findAll("form")
    .find((f) =>
      new URL(f.attributes("action") || location.href, location.href).pathname.endsWith(
        "/form-answers/download",
      ),
    )!;
  const query = form.get('input[name="query"]').element as HTMLInputElement;
  const originalQuery = query.value;
  const frame = wrapper.get('iframe[title="登録CSVダウンロード"]').element as HTMLIFrameElement;
  const action = new URL(form.attributes("action")!);
  const sendError = () =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        origin: action.origin,
        data: {
          type: "native-form-auth-error",
          requestId: action.searchParams.get("native_request_id"),
          error: "token_expired",
        },
      }),
    );
  sendError();
  await flushPromises();
  expect(api.get).toHaveBeenCalledWith(
    "/account/auth",
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(HTMLFormElement.prototype.submit).toHaveBeenCalledTimes(2);
  expect(query.value).toBe(originalQuery);
  expect(api.post.mock.calls.filter(([url]) => url === "/form-answers/csv-check")).toHaveLength(1);
  await wrapper.setProps({ isOpen: false });
  sendError();
  await flushPromises();
  expect(HTMLFormElement.prototype.submit).toHaveBeenCalledTimes(2);
  wrapper.unmount();
});
describe("登録一覧", () => {
  it("オフラインでは地図・CSVを出さず回答の詳細と編集を残す", async () => {
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith("options") ? options : { ...result, editing_supported: true },
    }));
    const wrapper = await open({ initialFormId: "common" }, true);
    expect(wrapper.text()).not.toMatch(/地図で確認|CSV出力|外部公開/);
    expect(wrapper.find("iframe").exists()).toBe(false);
    await button(wrapper, "詳細を見る").trigger("click");
    expect(wrapper.text()).toContain("投稿時の名前");
    await button(wrapper, "登録内容を編集").trigger("click");
    expect(wrapper.getComponent(Input).props("answerId")).toBe("answer");
    wrapper.unmount();
  });
  it("地図には未反映の変更を混ぜず、一覧の全ページ条件と検索基準日時を渡す", async () => {
    const wrapper = await open({ initialFormId: "common" });
    await select(wrapper, "表示モード").setValue("latest");
    await button(wrapper, "地図で確認").trigger("click");
    await flushPromises();
    const native = wrapper
      .findAll("form")
      .find((f) =>
        new URL(f.attributes("action")!, window.location.href).pathname.endsWith(
          "/form-answers/map",
        ),
      )!;
    const sent = JSON.parse((native.get('input[name="query"]').element as HTMLInputElement).value);
    expect(sent).toEqual(
      expect.objectContaining({
        common_form_id: "common",
        mode: "history",
        as_of: result.as_of,
        cursor: null,
      }),
    );
    expect(wrapper.find('iframe[title="登録条件に一致する対象の地図"]').exists()).toBe(true);
    const close = wrapper.get(".answer-map-overlay").get("button");
    await close.trigger("click");
    expect(wrapper.find(".answer-map-overlay").exists()).toBe(false);
    expect(wrapper.text()).toContain("60件");
    wrapper.unmount();
  });
  it("該当登録がない場合は地図を開けない", async () => {
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith("options") ? options : { ...result, rows: [], total: 0 },
    }));
    const wrapper = await open();
    expect(button(wrapper, "地図で確認").attributes("disabled")).toBeDefined();
    wrapper.unmount();
  });
  it.each([
    { total: 10_000, target_count: 10_000 },
    { total: 20_000, target_count: 20_000 },
    { total: 20_000, target_count: 2 },
    { total: 20_000, target_count: undefined },
  ])("対象数による上限なく地図を開ける: %j", async ({ total, target_count }) => {
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith("options") ? options : { ...result, total, target_count },
    }));
    const wrapper = await open();
    expect((button(wrapper, "地図で確認").element as HTMLButtonElement).disabled).toBe(false);
    await button(wrapper, "地図で確認").trigger("click");
    await flushPromises();
    expect(wrapper.find('iframe[title="登録条件に一致する対象の地図"]').exists()).toBe(true);
    wrapper.unmount();
  });
  it("多数の対象でも入力中の条件変更だけで地図を無効にしない", async () => {
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith("options") ? options : { ...result, total: 10_001, target_count: 10_001 },
    }));
    const wrapper = await open();
    await select(wrapper, "共通フォームを選択").setValue("common");
    await flushPromises();
    expect(button(wrapper, "地図で確認").attributes("disabled")).toBeUndefined();
    api.post.mockResolvedValueOnce({ data: result });
    await wrapper.get("form.search-form").trigger("submit");
    await flushPromises();
    expect(button(wrapper, "地図で確認").attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });
  it("APIのフォーム入力順を表示項目とテーブル列に維持する", async () => {
    const fields = [
      { id: "z-last-id", label: "最初の質問", field_type: "text", choices: [] },
      { id: "a-first-id", label: "次の質問", field_type: "text", choices: [] },
      { id: "m-middle-id", label: "最後の質問", field_type: "text", choices: [] },
    ];
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith("options") ? { ...options, fields } : result,
    }));
    const wrapper = await open({ initialFormId: "common" });
    expect(wrapper.findAll(".column-options label").map((label) => label.text())).toEqual(
      fields.map((field) => field.label),
    );
    const middle = wrapper.findAll(".column-options input")[1]!;
    await middle.setValue(false);
    await middle.setValue(true);
    expect(
      wrapper
        .findAll("thead th")
        .slice(3, -1)
        .map((th) => th.text()),
    ).toEqual(fields.map((field) => field.label));
    wrapper.unmount();
  });
  it("検索操作を同じ行にまとめ、絞り込み後も検索欄を開いたままにする", async () => {
    const wrapper = await open({ initialFormId: "common" });
    await wrapper
      .findAll("button")
      .find((b) => b.text().startsWith("絞り込み"))!
      .trigger("click");
    expect(
      wrapper
        .findAll(".search-grid > label")
        .map((label) => label.element.firstChild?.textContent?.trim()),
    ).toEqual(["共通フォームを選択", "適用元の版", "対象種別", "レイヤ"]);
    expect(wrapper.text()).not.toMatch(/詳しい条件|登録日時・開始|登録日時・終了/);
    expect(wrapper.find(".search-grid input").exists()).toBe(false);
    expect(
      wrapper
        .get(".filter-actions")
        .findAll("button")
        .map((b) => b.text()),
    ).toEqual(["条件を追加", "条件をクリア", "絞り込む"]);
    await wrapper.get("form.search-form").trigger("submit");
    await flushPromises();
    expect(wrapper.get(".search-form").attributes("style") || "").not.toContain("display: none");
    expect(
      wrapper
        .findAll("button")
        .find((b) => b.text().startsWith("絞り込み"))!
        .attributes("aria-expanded"),
    ).toBe("true");
    wrapper.unmount();
  });
  it("? ボタンで一覧とCSVの説明を開閉する", async () => {
    const wrapper = await open();
    const help = wrapper.get('button[aria-label="一覧とCSVについて"]');
    expect(help.text()).toBe("?");
    expect(wrapper.find(".usage-help").exists()).toBe(false);
    await help.trigger("click");
    expect(help.attributes("aria-expanded")).toBe("true");
    expect(wrapper.get(".usage-help").text()).toContain("全ページを出力");
    await help.trigger("click");
    expect(wrapper.find(".usage-help").exists()).toBe(false);
    wrapper.unmount();
  });
  it("共通フォームの検索と削除済み表示、投稿時定義の詳細を表示する", async () => {
    const wrapper = await open({ initialFormId: "common" });
    expect(api.post).toHaveBeenCalledWith(
      "/form-answers/search",
      expect.objectContaining({ common_form_id: "common", mode: "history" }),
    );
    expect(wrapper.text()).toContain("60件");
    expect(wrapper.text()).toContain("削除済み");
    await button(wrapper, "詳細を見る").trigger("click");
    expect(wrapper.text()).toContain("投稿時の名前");
    expect(wrapper.text()).toContain("当時の項目名");
    expect(wrapper.text()).toContain("いいえ");
    expect(wrapper.findAll("td").some((td) => td.text() === "0")).toBe(true);
    wrapper.unmount();
  });
  it("最新登録と数値条件をサーバーへ送り、同じ条件と基準時刻で次ページを取得する", async () => {
    const wrapper = await open({ initialFormId: "common" });
    await select(wrapper, "表示モード").setValue("latest");
    await button(wrapper, "条件を追加").trigger("click");
    const condition = wrapper.get(".condition-row");
    await condition.findAll("select")[1]!.setValue("gte");
    await condition.get("input").setValue("10");
    await wrapper.get("form.search-form").trigger("submit");
    await flushPromises();
    expect(api.post).toHaveBeenLastCalledWith(
      "/form-answers/search",
      expect.objectContaining({
        mode: "latest",
        conditions: [
          expect.objectContaining({
            field_id: "amount",
            field_type: "number",
            op: "gte",
            value: "10",
          }),
        ],
      }),
    );
    await button(wrapper, "次へ").trigger("click");
    await flushPromises();
    expect(api.post).toHaveBeenLastCalledWith(
      "/form-answers/search",
      expect.objectContaining({ mode: "latest", as_of: result.as_of, cursor: result.next_cursor }),
    );
    wrapper.unmount();
  });
  it("未適用の条件編集をCSVへ混ぜず、表示中の全件をネイティブダウンロードする", async () => {
    const wrapper = await open({ initialFormId: "common" });
    await select(wrapper, "表示モード").setValue("latest");
    await button(wrapper, "CSV出力").trigger("click");
    await flushPromises();
    expect(api.post).toHaveBeenLastCalledWith(
      "/form-answers/csv-check",
      expect.objectContaining({ mode: "history", as_of: result.as_of, cursor: null }),
    );
    expect(HTMLFormElement.prototype.submit).toHaveBeenCalledOnce();
    expect(wrapper.text()).not.toContain("CSVのダウンロードを開始しました。");
    const request = JSON.parse(
      (wrapper.get('input[name="query"]').element as HTMLInputElement).value,
    );
    expect(request.mode).toBe("history");
    expect(request.cursor).toBeNull();
    wrapper.unmount();
  });
  it("個別対象の履歴を開き、定義なしの登録を代替項目名で表示する", async () => {
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith("options")
        ? { ...options, fields: [] }
        : {
            ...result,
            rows: [
              {
                ...row,
                form_snapshot: null,
                source_form: null,
                common_form_name: null,
                submitted_values: { legacy: "旧登録" },
              },
            ],
          },
    }));
    const wrapper = await open({ targetType: "marker", targetId: "target" });
    expect(api.post).toHaveBeenCalledWith(
      "/form-answers/search",
      expect.objectContaining({ target_type: "marker", target_id: "target" }),
    );
    expect(wrapper.text()).toContain("投稿時の定義情報なし");
    await button(wrapper, "詳細を見る").trigger("click");
    expect(wrapper.get("dl").text()).toContain("項目名不明の項目 1");
    expect(wrapper.get("dl").text()).not.toContain("legacy");
    expect(wrapper.get(".management-info").attributes("open")).toBeUndefined();
    expect(wrapper.text()).toContain("旧登録");
    wrapper.unmount();
  });
  it("CSVの事前検証失敗を表示し、ダウンロードを開始しない", async () => {
    const wrapper = await open({ initialFormId: "common" });
    api.post.mockRejectedValueOnce(new Error("failure"));
    await button(wrapper, "CSV出力").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("CSVを出力できませんでした");
    expect(HTMLFormElement.prototype.submit).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it("検索欄を閉じて開き、フォーム変更は明示的に反映し、適用前の一覧を保持する", async () => {
    const wrapper = await open();
    expect(wrapper.get(".search-form").attributes("style")).toContain("display: none");
    expect(wrapper.find('input[placeholder="UUID（任意）"]').exists()).toBe(false);
    await wrapper
      .findAll("button")
      .find((b) => b.text().startsWith("絞り込み"))!
      .trigger("click");
    expect(wrapper.get(".search-form").attributes("style") || "").not.toContain("display: none");
    api.post.mockClear();
    await select(wrapper, "共通フォーム").setValue("common");
    await flushPromises();
    expect(api.post.mock.calls.every(([url]) => url.endsWith("options"))).toBe(true);
    expect(wrapper.text()).toContain("条件が変更されています");
    expect(wrapper.text()).toContain("60件");
    await wrapper.get("form.search-form").trigger("submit");
    await flushPromises();
    expect(api.post).toHaveBeenLastCalledWith(
      "/form-answers/search",
      expect.objectContaining({ common_form_id: "common" }),
    );
    expect(wrapper.text()).not.toContain("条件が変更されています");
    wrapper.unmount();
  });
  it("同名項目をIDを表示せず区別し、選択肢はチェックボックスで検索する", async () => {
    const fields = [
      { id: "internal-one", label: "状態", field_type: "select", choices: ["良好", "要確認"] },
      { id: "internal-two", label: "状態", field_type: "select", choices: ["その他"] },
    ];
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith("options") ? { ...options, fields } : result,
    }));
    const wrapper = await open({ initialFormId: "common" });
    await button(wrapper, "条件を追加").trigger("click");
    const condition = wrapper.get(".condition-row");
    expect(condition.text()).toContain("状態（選択・1）");
    expect(condition.text()).toContain("状態（選択・2）");
    expect(condition.text()).not.toContain("internal-one");
    await condition.findAll('input[type="checkbox"]')[0]!.setValue(true);
    await wrapper.get("form.search-form").trigger("submit");
    await flushPromises();
    expect(api.post).toHaveBeenLastCalledWith(
      "/form-answers/search",
      expect.objectContaining({
        conditions: [expect.objectContaining({ field_id: "internal-one", value: ["良好"] })],
      }),
    );
    wrapper.unmount();
  });
  it("条件クリアでも呼び出し元の対象範囲を保持する", async () => {
    const wrapper = await open({ targetId: "target", targetType: "marker" });
    await select(wrapper, "レイヤ").setValue("layer");
    await button(wrapper, "条件を追加").trigger("click");
    await button(wrapper, "条件をクリア").trigger("click");
    await wrapper.get("form.search-form").trigger("submit");
    await flushPromises();
    expect(api.post).toHaveBeenLastCalledWith(
      "/form-answers/search",
      expect.objectContaining({
        target_id: "target",
        target_type: "marker",
        layer_id: null,
        conditions: [],
      }),
    );
    wrapper.unmount();
  });
});

it("CSVと地図それぞれの横に説明を置き、地図の対象範囲を独立して案内する", async () => {
  const w = await open();
  expect(
    w
      .get(".result-actions")
      .findAll("button")
      .map((b) => b.text()),
  ).toEqual(["CSV出力", "?", "地図で確認", "?"]);
  await w.get('[aria-label="地図で確認について"]').trigger("click");
  expect(w.text()).toContain("個別フォームの登録条件は、一覧で指定してください");
  expect(w.get('[aria-label="一覧とCSVについて"]').attributes("aria-expanded")).toBe("false");
  await w.setProps({ isOpen: false });
  await w.setProps({ isOpen: true });
  await flushPromises();
  expect(w.get('[aria-label="地図で確認について"]').attributes("aria-expanded")).toBe("false");
  w.unmount();
});

it("一覧と詳細の編集から同じ登録を開き、保存後は基準日時を更新して再取得する", async () => {
  api.get.mockResolvedValue({
    data: { ...row.form_snapshot, revision: 1, values: row.submitted_values },
  });
  api.post.mockImplementation(async (url: string) => ({
    data: url.endsWith("options") ? options : { ...result, editing_supported: true },
  }));
  const wrapper = await open();
  await button(wrapper, "編集").trigger("click");
  expect(wrapper.getComponent(Input).props()).toMatchObject({
    answerId: "answer",
    targetId: "target",
    targetType: "marker",
    isOpen: true,
  });
  wrapper.getComponent(Input).vm.$emit("close");
  await flushPromises();
  await button(wrapper, "詳細を見る").trigger("click");
  await button(wrapper, "登録内容を編集").trigger("click");
  expect(wrapper.getComponent(Input).props("answerId")).toBe("answer");
  const object = { id: "target", detail: "更新後" };
  const listener = vi.fn();
  window.addEventListener("geocode-answer-updated", listener);
  wrapper.getComponent(Input).vm.$emit("saved", object);
  await flushPromises();
  expect(wrapper.findComponent(Input).exists()).toBe(false);
  expect(listener).toHaveBeenCalledOnce();
  expect(api.post.mock.calls.at(-1)![1]).not.toHaveProperty("as_of");
  expect(wrapper.text()).toContain("登録内容を更新しました。");
  window.removeEventListener("geocode-answer-updated", listener);
  wrapper.unmount();
});
it("編集API未対応のバックエンドでは編集操作を表示しない", async () => {
  const wrapper = await open();
  expect(wrapper.findAll("button").some((b) => b.text() === "編集")).toBe(false);
  wrapper.unmount();
});

// レスポンシブ表示とライフサイクルの確認には、明示的なメディアイベントと完了を制御できるリクエストを使う。
const mediaScreen = (initial: boolean) => {
  let narrow = initial;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const media = {
    get matches() {
      return narrow;
    },
    addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) =>
      listeners.add(listener),
    removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) =>
      listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", () => media);
  return {
    resize(value: boolean) {
      narrow = value;
      for (const listener of listeners) listener({ matches: value } as MediaQueryListEvent);
    },
    listeners,
  };
};
const deferredAnswer = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
const searchProgress = () => document.body.querySelector<HTMLElement>(".answer-search-progress");

describe("登録検索中の全画面スピナー", () => {
  it.each([
    { action: "更新", success: true },
    { action: "更新", success: false },
    { action: "絞り込む", success: true },
    { action: "絞り込む", success: false },
  ])("%sの待機中だけ前面に表示し、完了後に解除する", async ({ action, success }) => {
    const wrapper = await open();
    try {
      expect(searchProgress()).toBeNull();
      if (action === "絞り込む") {
        await button(wrapper, "絞り込み").trigger("click");
        await select(wrapper, "表示モード").setValue("latest");
      }
      const pending = deferredAnswer<{ data: typeof result }>();
      api.post.mockReturnValueOnce(pending.promise);
      const before = api.post.mock.calls.length;
      if (action === "更新") await button(wrapper, "更新").trigger("click");
      else await wrapper.get("form.search-form").trigger("submit");
      const overlay = searchProgress()!;
      expect(overlay).not.toBeNull();
      expect(overlay.parentElement).toBe(document.body);
      expect(overlay.classList.contains("overlay-progress-bar")).toBe(true);
      expect(overlay.classList.contains("progress-inline")).toBe(false);
      expect(overlay.style.display).not.toBe("none");
      expect(overlay.style.zIndex).toBe("120");
      expect(overlay.getAttribute("role")).toBe("status");
      expect(overlay.getAttribute("aria-label")).toBe("登録データを読み込んでいます…");
      expect(overlay.querySelector("svg.spinner")).not.toBeNull();
      expect(wrapper.text()).toContain("登録データを読み込んでいます…");
      expect(api.post.mock.calls.slice(before)).toEqual([
        [
          "/form-answers/search",
          expect.objectContaining({
            mode: action === "更新" ? "history" : "latest",
            limit: 50,
            cursor: null,
          }),
        ],
      ]);
      if (success) pending.resolve({ data: { ...result, total: 40 } });
      else pending.reject(new Error("search failed"));
      await flushPromises();
      expect(searchProgress()).toBeNull();
      expect(wrapper.text()).toContain(success ? "40件" : "登録データを読み込めませんでした。");
      expect(api.post).toHaveBeenCalledTimes(before + 1);
    } finally {
      wrapper.unmount();
    }
  });

  it.each(["resolve", "reject"] as const)(
    "閉鎖後の古い応答が%sしても、再表示中のスピナーを解除しない",
    async (outcome) => {
      const old = deferredAnswer<{ data: typeof result }>();
      const current = deferredAnswer<{ data: typeof result }>();
      let searches = 0;
      api.post.mockImplementation((url: string) =>
        url.endsWith("options")
          ? Promise.resolve({ data: options })
          : ++searches === 1
            ? old.promise
            : current.promise,
      );
      const wrapper = await open();
      try {
        expect(searchProgress()).not.toBeNull();
        const close = searchProgress()!.querySelector<HTMLButtonElement>(".progress-close-button")!;
        expect(close.disabled).toBe(false);
        close.click();
        await nextTick();
        expect(wrapper.emitted("close")).toHaveLength(1);
        await wrapper.setProps({ isOpen: false });
        expect(searchProgress()).toBeNull();
        await wrapper.setProps({ isOpen: true });
        await flushPromises();
        const overlay = searchProgress();
        expect(overlay).not.toBeNull();
        if (outcome === "resolve")
          old.resolve({ data: { ...result, rows: [{ ...row, target_name: "古い応答" }] } });
        else old.reject(new Error("old search failed"));
        await flushPromises();
        expect(searchProgress()).toBe(overlay);
        expect(wrapper.text()).not.toContain("古い応答");
        expect(wrapper.text()).not.toContain("登録データを読み込めませんでした。");
        current.resolve({ data: { ...result, rows: [{ ...row, target_name: "新しい登録" }] } });
        await flushPromises();
        expect(searchProgress()).toBeNull();
        expect(wrapper.get("tbody").text()).toContain("新しい登録");
        expect(searches).toBe(2);
      } finally {
        wrapper.unmount();
      }
    },
  );

  it("検索中に破棄してもbodyへスピナーを残さない", async () => {
    const pending = deferredAnswer<{ data: typeof result }>();
    api.post.mockImplementation((url: string) =>
      url.endsWith("options") ? Promise.resolve({ data: options }) : pending.promise,
    );
    const wrapper = await open();
    expect(searchProgress()).not.toBeNull();
    wrapper.unmount();
    expect(searchProgress()).toBeNull();
    pending.resolve({ data: result });
    await flushPromises();
    expect(searchProgress()).toBeNull();
  });

  it("呼び出し元のclass・属性は一覧overlayへ渡し、前面スピナーへ混ぜない", async () => {
    const pending = deferredAnswer<{ data: typeof result }>();
    api.post.mockImplementation((url: string) =>
      url.endsWith("options") ? Promise.resolve({ data: options }) : pending.promise,
    );
    const wrapper = mount(FormAnswersModal, {
      attachTo: document.body,
      props: { isOpen: true },
      attrs: {
        class: "caller-answers",
        "data-caller": "retained",
        style: "--answers-caller: kept",
      },
    });
    try {
      await flushPromises();
      const overlay = wrapper.get(".base-modal-overlay.caller-answers").element as HTMLElement;
      expect(overlay.dataset.caller).toBe("retained");
      expect(overlay.style.getPropertyValue("--answers-caller")).toBe("kept");
      const spinner = searchProgress()!;
      expect(spinner).not.toBeNull();
      expect(spinner.classList.contains("caller-answers")).toBe(false);
      expect(spinner.getAttribute("data-caller")).toBeNull();
      expect(spinner.style.getPropertyValue("--answers-caller")).toBe("");
      pending.resolve({ data: result });
      await flushPromises();
      expect(searchProgress()).toBeNull();
    } finally {
      wrapper.unmount();
    }
  });
});

describe("登録一覧の初期取得", () => {
  it.each(["options", "search"])(
    "%sが先に完了しても、並行取得した登録と項目が揃ってから表示する",
    async (first) => {
      const definitions = deferredAnswer<{ data: typeof options }>();
      const answers = deferredAnswer<{ data: typeof result }>();
      api.post.mockImplementation((url: string) =>
        url.endsWith("options") ? definitions.promise : answers.promise,
      );
      const wrapper = await open({
        initialFormId: "common",
        targetId: "target",
        targetType: "marker",
      });
      expect(api.post.mock.calls.map(([url]) => url)).toEqual([
        "/form-answers/options",
        "/form-answers/search",
      ]);
      for (const [, request] of api.post.mock.calls)
        expect(request).toMatchObject({
          common_form_id: "common",
          target_id: "target",
          target_type: "marker",
        });
      expect(api.post.mock.calls[1]![1]).toMatchObject({
        mode: "history",
        limit: 50,
        cursor: null,
      });
      if (first === "options") definitions.resolve({ data: options });
      else answers.resolve({ data: result });
      await flushPromises();
      expect(wrapper.findAll("tbody tr")).toHaveLength(0);
      expect(button(wrapper, "更新").attributes("disabled")).toBeDefined();
      definitions.resolve({ data: options });
      answers.resolve({ data: result });
      await flushPromises();
      expect(wrapper.findAll("tbody tr")).toHaveLength(1);
      expect(wrapper.get("thead").text()).toContain(field.label);
      expect(wrapper.get("tbody .answer-value").text()).toBe("0");
      expect(api.post).toHaveBeenCalledTimes(2);
      wrapper.unmount();
    },
  );
  it.each(["options", "search"])(
    "%sの取得失敗後にもう一方が完了しても、一覧を部分表示せずエラーを保持する",
    async (failed) => {
      const definitions = deferredAnswer<{ data: typeof options }>();
      const answers = deferredAnswer<{ data: typeof result }>();
      api.post.mockImplementation((url: string) =>
        url.endsWith("options") ? definitions.promise : answers.promise,
      );
      const wrapper = await open();
      if (failed === "options") definitions.reject(new Error("options failed"));
      else answers.reject(new Error("search failed"));
      await flushPromises();
      definitions.resolve({ data: options });
      answers.resolve({ data: result });
      await flushPromises();
      expect(wrapper.findAll("tbody tr")).toHaveLength(0);
      expect(wrapper.text()).toContain(
        failed === "options"
          ? "検索項目を読み込めませんでした。"
          : "登録データを読み込めませんでした。",
      );
      expect(button(wrapper, "更新").attributes("disabled")).toBeUndefined();
      wrapper.unmount();
    },
  );
});
describe("登録一覧の軽量表示と解放", () => {
  afterEach(() => vi.unstubAllGlobals());
  const manyFields = Array.from({ length: 20 }, (_, index) => ({
    id: `field-${index}`,
    label: `項目${index}`,
    field_type: "textarea",
    choices: [],
  }));
  const manyRow = () => ({
    ...row,
    form_snapshot: {
      ...row.form_snapshot,
      form_schema: {
        fields: manyFields.map((field) => ({
          id: field.id,
          label: field.label,
          type: field.field_type,
        })),
      },
    },
    submitted_values: Object.fromEntries(
      manyFields.map((field) => [field.id, "長文😀".repeat(1000)]),
    ),
  });
  const manyResults = () => {
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith("options")
        ? { ...options, fields: manyFields }
        : { ...result, rows: [manyRow()] },
    }));
  };
  it("creates only three selected answer cells on narrow screens and restores selection on resize", async () => {
    const media = mediaScreen(true);
    manyResults();
    const wrapper = await open();
    const checks = () =>
      wrapper
        .findAll<HTMLInputElement>(".column-options input")
        .filter((input) => input.element.checked);
    expect(checks()).toHaveLength(5);
    expect(wrapper.findAll("tbody .answer-value")).toHaveLength(3);
    expect(
      wrapper.findAll("tbody .answer-value").every((cell) => [...cell.text()].length <= 201),
    ).toBe(true);
    const calls = api.post.mock.calls.length;
    media.resize(false);
    await nextTick();
    expect(wrapper.findAll("tbody .answer-value")).toHaveLength(5);
    await wrapper.findAll(".column-options input")[1]!.setValue(false);
    media.resize(true);
    await nextTick();
    expect(
      wrapper.findAll("tbody .answer-value").map((cell) => cell.attributes("data-label")),
    ).toEqual(["項目0", "項目2", "項目3"]);
    media.resize(false);
    await nextTick();
    expect(checks()).toHaveLength(4);
    expect(wrapper.findAll("tbody .answer-value")).toHaveLength(4);
    expect(api.post).toHaveBeenCalledTimes(calls);
    wrapper.unmount();
    expect(media.listeners.size).toBe(0);
  });
  it("shows bounded previews in the list and full original text in the detail", async () => {
    mediaScreen(false);
    manyResults();
    const wrapper = await open();
    expect(wrapper.get("tbody .answer-value").text()).toMatch(/…$/);
    await button(wrapper, "詳細を見る").trigger("click");
    expect(wrapper.get(".answer-detail dl dd").text()).toBe("長文😀".repeat(1000));
    expect(wrapper.findAll(".answer-detail dl dt")).toHaveLength(20);
    wrapper.unmount();
  });
  it("releases the hidden DOM and raw page, without reviving a late response after reopening", async () => {
    mediaScreen(false);
    const late = deferredAnswer<{ data: typeof result }>();
    let searches = 0;
    api.post.mockImplementation(async (url: string) => {
      if (url.endsWith("options")) return { data: options };
      if (++searches === 1) return late.promise;
      return { data: { ...result, rows: [{ ...row, target_name: "新しい一覧" }] } };
    });
    const wrapper = await open();
    await wrapper.setProps({ isOpen: false });
    expect(wrapper.find(".answers-modal").exists()).toBe(false);
    expect((wrapper.vm.$.setupState as any).rows).toEqual([]);
    expect((wrapper.vm.$.setupState as any).options.fields).toEqual([]);
    await wrapper.setProps({ isOpen: true });
    await flushPromises();
    expect(wrapper.get("tbody").text()).toContain("新しい一覧");
    late.resolve({ data: { ...result, rows: [{ ...row, target_name: "古い応答" }] } });
    await flushPromises();
    expect(wrapper.get("tbody").text()).toContain("新しい一覧");
    expect(wrapper.text()).not.toContain("古い応答");
    await wrapper.setProps({ isOpen: false });
    expect((wrapper.vm.$.setupState as any).rows).toEqual([]);
    expect((wrapper.vm.$.setupState as any).tableRows).toEqual([]);
    expect((wrapper.vm.$.setupState as any).applied).toBeNull();
    wrapper.unmount();
  });
  it("ignores options from a closed session without applying partial results or starting another search", async () => {
    const old = deferredAnswer<{ data: typeof options }>(),
      current = deferredAnswer<{ data: typeof options }>();
    let requests = 0;
    api.post.mockImplementation(async (url: string) =>
      url.endsWith("options")
        ? ++requests === 1
          ? old.promise
          : current.promise
        : { data: result },
    );
    const wrapper = await open();
    await wrapper.setProps({ isOpen: false });
    await wrapper.setProps({ isOpen: true });
    old.resolve({ data: { ...options, fields: [{ ...field, label: "古い項目" }] } });
    await flushPromises();
    expect(api.post.mock.calls.filter(([url]) => url.endsWith("search"))).toHaveLength(2);
    expect(wrapper.findAll("tbody tr")).toHaveLength(0);
    current.resolve({ data: { ...options, fields: [{ ...field, label: "最新項目" }] } });
    await flushPromises();
    expect(api.post.mock.calls.filter(([url]) => url.endsWith("search"))).toHaveLength(2);
    expect(wrapper.get("thead").text()).toContain("最新項目");
    expect(wrapper.text()).not.toContain("古い項目");
    wrapper.unmount();
  });
  it("releases pending search state on unmount and keeps typed answer IDs distinct", async () => {
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith("options")
        ? options
        : {
            ...result,
            editing_supported: true,
            rows: [row, { ...row, target_type: "shape", target_id: "shape-target" }],
          },
    }));
    api.get.mockResolvedValue({
      data: { ...row.form_snapshot, revision: 1, values: row.submitted_values },
    });
    const wrapper = await open();
    expect(wrapper.findAll("tbody tr").map((tr) => tr.attributes("data-answer-key"))).toEqual([
      "marker:answer",
      "shape:answer",
    ]);
    await wrapper.get('[data-answer-key="shape:answer"]').findAll("button")[1]!.trigger("click");
    expect(wrapper.getComponent(Input).props()).toMatchObject({
      targetType: "shape",
      targetId: "shape-target",
      answerId: "answer",
    });
    wrapper.getComponent(Input).vm.$emit("close");
    await flushPromises();
    const pending = deferredAnswer<{ data: typeof result }>();
    api.post.mockReturnValueOnce(pending.promise);
    await button(wrapper, "更新").trigger("click");
    const state = wrapper.vm.$.setupState as any;
    wrapper.unmount();
    pending.resolve({ data: result });
    await flushPromises();
    expect(state.rows).toEqual([]);
    expect(state.tableRows).toEqual([]);
  });
});

it("保存後の再取得が閉じたセッションへ完了しても、新しい一覧へ通知や詳細を戻さない", async () => {
  let searches = 0;
  const late = deferredAnswer<{ data: typeof result }>();
  api.post.mockImplementation(async (url: string) => {
    if (url.endsWith("options")) return { data: options };
    if (++searches === 2) return late.promise;
    return {
      data: {
        ...result,
        editing_supported: true,
        rows: [{ ...row, target_name: searches > 2 ? "再表示した登録" : "保存前" }],
      },
    };
  });
  api.get.mockResolvedValue({
    data: { ...row.form_snapshot, revision: 1, values: row.submitted_values },
  });
  const wrapper = await open();
  await button(wrapper, "詳細を見る").trigger("click");
  await button(wrapper, "登録内容を編集").trigger("click");
  wrapper.getComponent(Input).vm.$emit("saved", { id: "target", detail: "保存済み" });
  await nextTick();
  await wrapper.setProps({ isOpen: false });
  await wrapper.setProps({ isOpen: true });
  await flushPromises();
  late.resolve({ data: result });
  await flushPromises();
  expect(wrapper.get("tbody").text()).toContain("再表示した登録");
  expect(wrapper.text()).not.toContain("登録内容を更新しました。");
  expect(wrapper.find(".answer-detail").exists()).toBe(false);
  wrapper.unmount();
});
describe("登録条件の型変換と一覧復帰", () => {
  it("項目変更で値をリセットし、型別の条件と範囲上限を送る", async () => {
    const fields = [
      field,
      { id: "flag", label: "確認", field_type: "checkbox", choices: [] },
      { id: "photo", label: "写真", field_type: "image", choices: [] },
      { id: "note", label: "備考", field_type: "text", choices: [] },
    ];
    api.post.mockImplementation(async (url: string) => ({
      data: url.endsWith("options") ? { ...options, fields } : result,
    }));
    const w = await open({ initialFormId: "common" });
    await select(w, "対象種別").setValue("shape");
    await flushPromises();
    await select(w, "適用元の版").setValue("2");
    await button(w, "条件を追加").trigger("click");
    const condition = w.get(".condition-row");
    await condition.findAll("select")[1]!.setValue("between");
    await condition.findAll("input")[0]!.setValue("10");
    await condition.findAll("input")[1]!.setValue("20");
    await w.get(".search-form").trigger("submit");
    await flushPromises();
    expect(api.post).toHaveBeenLastCalledWith(
      "/form-answers/search",
      expect.objectContaining({
        version: 2,
        target_type: "shape",
        conditions: [expect.objectContaining({ value: "10", upper: "20" })],
      }),
    );
    const fieldSelect = condition.findAll("select")[0]!;
    const key = (label: string) =>
      fieldSelect
        .findAll("option")
        .find((option) => option.text().startsWith(label))!
        .attributes("value")!;
    await fieldSelect.setValue(key("確認"));
    expect(condition.findAll("select")[2]!.element.value).toBe("true");
    await condition.findAll("select")[2]!.setValue("false");
    await w.get(".search-form").trigger("submit");
    await flushPromises();
    expect(api.post).toHaveBeenLastCalledWith(
      "/form-answers/search",
      expect.objectContaining({
        conditions: [
          expect.objectContaining({ field_id: "flag", op: "eq", value: false, upper: "" }),
        ],
      }),
    );
    await fieldSelect.setValue(key("写真"));
    expect(
      condition
        .findAll("select")[1]!
        .findAll("option")
        .map((x) => x.attributes("value")),
    ).toEqual(["filled", "empty", "missing"]);
    expect(condition.find("input").exists()).toBe(false);
    await fieldSelect.setValue(key("備考"));
    expect(condition.findAll("select")[1]!.element.value).toBe("contains");
    await condition.get("input").setValue("点検");
    await button(w, "条件を削除").trigger("click");
    expect(w.findAll(".condition-row")).toHaveLength(0);
    await button(w, "次へ").trigger("click");
    await flushPromises();
    await button(w, "前へ").trigger("click");
    await flushPromises();
    expect(api.post).toHaveBeenLastCalledWith(
      "/form-answers/search",
      expect.objectContaining({ cursor: null, as_of: result.as_of }),
    );
    await button(w, "詳細を見る").trigger("click");
    await w.get(".answer-detail .close-button").trigger("click");
    expect(w.find(".answer-detail").exists()).toBe(false);
    w.unmount();
  });
  it("APIの検証エラーを利用者向けに表示し、モーダルを閉じられる", async () => {
    api.isAxiosError.mockReturnValue(true);
    api.post.mockRejectedValueOnce({
      response: { data: { error: "validation error: 条件を確認してください" } },
    });
    const w = await open();
    expect(w.text()).toContain("条件を確認してください");
    expect(w.text()).not.toContain("validation error:");
    w.getComponent(BaseModal).vm.$emit("close");
    expect(w.emitted("close")).toHaveLength(1);
    api.isAxiosError.mockReturnValue(false);
    w.unmount();
  });
});

it("一覧は文字プレビューを維持し、詳細ではテキスト項目だけMarkdownを描画する", async () => {
  const markdownRow = {
    ...row,
    form_snapshot: {
      ...row.form_snapshot,
      form_schema: {
        fields: [
          { id: "text", label: "短文", type: "text" },
          { id: "note", label: "記録", type: "textarea" },
          { id: "choice", label: "選択", type: "select" },
        ],
      },
    },
    submitted_values: { text: "**重要**", note: "## 見出し\n\n- 点検", choice: "**選択肢**" },
  };
  api.post.mockImplementation(async (url: string) => ({
    data: url.endsWith("options")
      ? { ...options, fields: [{ id: "text", label: "短文", field_type: "text", choices: [] }] }
      : { ...result, rows: [markdownRow], total: 1, next_cursor: null },
  }));
  const w = await open();
  expect(w.get(".answer-value").text()).toBe("**重要**");
  expect(w.find(".answer-value strong").exists()).toBe(false);
  await button(w, "詳細を見る").trigger("click");
  const detail = w.get(".answer-detail");
  expect(detail.get(".form-value-markdown strong").text()).toBe("重要");
  expect(detail.get(".form-value-markdown h2").text()).toBe("見出し");
  expect(detail.get(".form-value-markdown li").text()).toBe("点検");
  expect(detail.findAll(".form-value-markdown")).toHaveLength(2);
  expect(detail.text()).toContain("**選択肢**");
  w.unmount();
});
