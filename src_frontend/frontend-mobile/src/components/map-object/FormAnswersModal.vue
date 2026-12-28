<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, toRef, watch } from "vue";
import BaseModal from "@/components/common/BaseModal.vue";
import MessageModal from "@/components/common/MessageModal.vue";
import ProgressSpinner from "@/components/common/ProgressSpinner.vue";
import MapObjectFormInputModal from "./MapObjectFormInputModal.vue";
import type { MapObjectData, ShapeData } from "@/interface";
import AnswerMapModal from "./AnswerMapModal.vue";
import { useApplicationFeatures } from "@/applicationFeatures";
import AnswerResultsTable from "./AnswerResultsTable.vue";
import AnswerDeleteModal from "./AnswerDeleteModal.vue";
import FormValueMarkdown from "./FormValueMarkdown.vue";
import apiClient from "@/axiosClient";
import { submitAuthenticatedForm } from "@/utils/authenticated-form";
import { baseUrl } from "@/settingMobile";

import {
  answerFieldKey as fieldKey,
  answerDateLabel as dateLabel,
  describeAnswerFields,
  type AnswerField as Field,
  type FormAnswer as Answer,
} from "@/utils/answer-presentation";
import { useAnswerPresentation } from "@/composables/useAnswerPresentation";

defineOptions({ inheritAttrs: false });

interface Options {
  forms: { id: string; name: string; deleted: boolean }[];
  layers: { id: string; name: string }[];
  fields: Field[];
  versions: number[];
}
interface Cursor {
  at: string;
  id: string;
  target_type: string;
}
interface Page {
  editing_supported?: boolean;
  deletion_supported?: boolean;
  rows: Answer[];
  total: number;
  target_count?: number;
  as_of: string;
  next_cursor: Cursor | null;
}
interface Condition {
  key: string;
  op: string;
  value: string;
  upper: string;
  choices: string[];
}
const { publicForms, offline } = useApplicationFeatures();
const props = defineProps<{
  isOpen: boolean;
  initialFormId?: string;
  targetId?: string;
  targetType?: "marker" | "shape";
}>();
const emit = defineEmits<{ close: [] }>();
const emptyOptions = (): Options => ({ forms: [], layers: [], fields: [], versions: [] });
const options = shallowRef<Options>(emptyOptions());
const filtersOpen = ref(false);
const usageHelpOpen = ref(false);
const mapHelpOpen = ref(false);
const mode = ref("history");
const form = ref("");
const version = ref("");
const kind = ref("");
const target = ref("");
const layer = ref("");
const conditions = ref<Condition[]>([]);
const displayFields = ref<string[]>([]);
const resultFields = shallowRef<Field[]>([]);
const rows = shallowRef<Answer[]>([]);
const total = ref(0);
const asOf = ref("");
const nextCursor = ref<Cursor | null>(null);
const cursors = ref<(Cursor | null)[]>([null]);
const page = ref(0);
const detail = shallowRef<Answer | null>(null);
const editing = shallowRef<Answer | null>(null),
  editingSupported = ref(false);
const deleting = shallowRef<Answer | null>(null),
  deletionSupported = ref(false);
const deleteSession = ref(0),
  deletePending = ref(false);
const deleteResultOpen = ref(false);
const answerSaved = async (object: MapObjectData | ShapeData) => {
  const session = openSequence;
  const fromDetail = !!detail.value,
    answerId = editing.value?.id,
    answerKind = editing.value?.target_type;
  editing.value = null;
  window.dispatchEvent(new CustomEvent("geocode-answer-updated", { detail: object }));
  if (!props.isOpen || disposed) return;
  if (applied.value) {
    const request = { ...applied.value };
    delete request.as_of;
    applied.value = request;
  }
  cursors.value = [null];
  const refreshed = await search(null, 0, false);
  if (!refreshed || session !== openSequence || !props.isOpen || disposed) return;
  if (fromDetail)
    detail.value =
      rows.value.find((row) => row.id === answerId && row.target_type === answerKind) || null;
  mapOpen.value = false;
  message.value = "登録内容を更新しました。";
};
const openDelete = (answer: Answer) => {
  if (
    busy.value ||
    !deletionSupported.value ||
    !Number.isSafeInteger(answer.revision) ||
    (answer.revision ?? 0) < 1
  )
    return;
  deleteSession.value++;
  deleting.value = answer;
};
const answerDeleted = async (selection: number) => {
  if (selection !== deleteSession.value || !props.isOpen || disposed) return;
  const session = openSequence;
  deleting.value = null;
  deleteResultOpen.value = true;
  detail.value = null;
  mapOpen.value = false;
  mapQuery.value = null;
  const request = { ...applied.value };
  delete request.as_of;
  applied.value = request;
  cursors.value = [null];
  const optionsReady = loadOptions();
  rows.value = [];
  total.value = 0;
  nextCursor.value = null;
  asOf.value = "";
  const refreshed = await search(null, 0, false, optionsReady, true);
  if (session !== openSequence || selection !== deleteSession.value || !props.isOpen || disposed)
    return;
  message.value = refreshed
    ? ""
    : "削除は完了していますが、一覧や検索項目を再取得できませんでした。再検索してください。";
};
const loading = ref(false);
const optionsLoading = ref(false);
const exporting = ref(false);
const message = ref("");
const applied = ref<Record<string, unknown> | null>(null);
const exportForm = ref<HTMLFormElement | null>(null);
const exportFrame = ref<HTMLIFrameElement | null>(null);
let disposeDownload: (() => void) | undefined;
let exportSequence = 0;
const stopDownload = () => {
  exportSequence++;
  disposeDownload?.();
  disposeDownload = undefined;
};

const exportQuery = ref("");
const mapOpen = ref(false);
const mapQuery = ref<Record<string, unknown> | null>(null);
const openMap = () => {
  if (offline || busy.value || !applied.value || !total.value) return;
  mapQuery.value = { ...applied.value, cursor: null };
  mapOpen.value = true;
};
const downloadFrame = `answers-${Math.random().toString(36).slice(2)}`;
let initialising = false;
let disposed = false;
let openSequence = 0;
let searchSequence = 0;
let optionsSequence = 0;
const busy = computed(
  () => loading.value || optionsLoading.value || exporting.value || deletePending.value,
);
const {
  allColumns: resultColumns,
  columns,
  tableRows,
  detailView,
} = useAnswerPresentation(rows, resultFields, displayFields, detail, toRef(props, "isOpen"));
const optionColumns = computed(() => describeAnswerFields(options.value.fields));
const optionIndex = computed(() => new Map(optionColumns.value.map((field) => [field.key, field])));
const scoped = computed(() => !!target.value || (!!form.value && form.value !== "individual"));
const apiUrl = (path: string) =>
  new URL(path, new URL(baseUrl || window.location.origin, window.location.origin)).href;
const errorText = (error: unknown, fallback: string) => {
  if (apiClient.isAxiosError(error)) {
    const data = error.response?.data as { error?: string } | undefined;
    if (data?.error) return data.error.replace(/^validation error:\s*/, "");
  }
  return fallback;
};
const scope = () => ({
  common_form_id: form.value && form.value !== "individual" ? form.value : null,
  individual_only: form.value === "individual",
  target_id: target.value || null,
  target_type: kind.value || null,
});

const operatorOptions = (condition: Condition) => {
  const type = optionIndex.value.get(condition.key)?.field_type;
  const common = [
    { value: "filled", label: "登録あり" },
    { value: "empty", label: "未入力" },
    { value: "missing", label: "項目なし" },
  ];
  if (type === "number" || type === "date")
    return [
      { value: "eq", label: "等しい" },
      { value: "gte", label: type === "date" ? "以後" : "以上" },
      { value: "lte", label: type === "date" ? "以前" : "以下" },
      { value: "between", label: "範囲" },
      ...common,
    ];
  if (type === "select" || type === "radio")
    return [{ value: "in", label: "選択値のいずれか" }, ...common];
  if (type === "checkbox") return [{ value: "eq", label: "等しい" }, ...common];
  if (type === "image") return common;
  return [{ value: "contains", label: "部分一致" }, { value: "eq", label: "完全一致" }, ...common];
};
const selectedField = (condition: Condition) => optionIndex.value.get(condition.key);
const resetCondition = (condition: Condition) => {
  condition.op = operatorOptions(condition)[0]!.value;
  condition.value = selectedField(condition)?.field_type === "checkbox" ? "true" : "";
  condition.upper = "";
  condition.choices = [];
};
const addCondition = () => {
  const first = options.value.fields[0];
  if (!first || conditions.value.length >= 10) return;
  const condition = { key: fieldKey(first), op: "", value: "", upper: "", choices: [] };
  resetCondition(condition);
  conditions.value.push(condition);
};
const buildRequest = () => ({
  ...scope(),
  mode: mode.value,
  version: version.value ? Number(version.value) : null,
  layer_id: layer.value || null,
  conditions: conditions.value.map((condition) => {
    const field = selectedField(condition)!;
    return {
      field_id: field.id,
      field_type: field.field_type,
      op: condition.op,
      value:
        field.field_type === "checkbox"
          ? condition.value === "true"
          : condition.op === "in"
            ? condition.choices
            : condition.value,
      upper: condition.upper,
    };
  }),
  limit: 50,
});

const pending = computed(() => {
  if (!applied.value) return false;
  const { as_of: _asOf, ...request } = applied.value;
  return JSON.stringify(buildRequest()) !== JSON.stringify(request);
});
const filterCount = computed(
  () =>
    [form.value, version.value, props.targetId ? "" : kind.value, layer.value].filter(Boolean)
      .length + conditions.value.length,
);
const clearFilters = () => {
  form.value = props.initialFormId || "";
  version.value = "";
  kind.value = props.targetType || "";
  layer.value = "";
  conditions.value = [];
};
const search = async (
  cursor: Cursor | null = null,
  index = 0,
  fresh = true,
  initialOptions?: Promise<boolean>,
  refreshFields = false,
) => {
  if (!props.isOpen || disposed) return false;
  const sequence = ++searchSequence;
  loading.value = true;
  message.value = "";
  detail.value = null;
  try {
    const request = fresh ? buildRequest() : { ...applied.value };
    // 初回のリクエストは独立しているため、両方の完了を待ってからページの列を準備する。
    const [response, optionsReady] = await Promise.all([
      apiClient.post<Page>("/form-answers/search", { ...request, cursor }),
      initialOptions ?? true,
    ]);
    if (!optionsReady || sequence !== searchSequence || !props.isOpen || disposed) return false;
    const result = response.data;
    rows.value = result.rows;
    editingSupported.value = result.editing_supported === true;
    deletionSupported.value = result.deletion_supported === true;
    if (
      fresh ||
      (refreshFields &&
        request.common_form_id === scope().common_form_id &&
        request.individual_only === scope().individual_only &&
        request.target_id === scope().target_id &&
        request.target_type === scope().target_type)
    ) {
      const fieldsChanged =
        JSON.stringify(resultFields.value.map(fieldKey)) !==
        JSON.stringify(options.value.fields.map(fieldKey));
      resultFields.value = [...options.value.fields];
      if (fieldsChanged) {
        const available = new Set(resultFields.value.map(fieldKey));
        displayFields.value = fresh
          ? resultFields.value.slice(0, 5).map(fieldKey)
          : displayFields.value.filter((key) => available.has(key));
      }
    }
    total.value = result.total;
    asOf.value = result.as_of;
    nextCursor.value = result.next_cursor;
    page.value = index;
    applied.value = { ...request, as_of: result.as_of };
    if (fresh) cursors.value = [null];
    else cursors.value[index] = cursor;
    return true;
  } catch (error) {
    if (sequence === searchSequence && props.isOpen && !disposed) {
      rows.value = [];
      total.value = 0;
      nextCursor.value = null;
      asOf.value = "";
      applied.value = null;
      message.value = errorText(error, "登録データを読み込めませんでした。");
    }
    return false;
  } finally {
    if (sequence === searchSequence) loading.value = false;
  }
};
const loadOptions = async () => {
  const sequence = ++optionsSequence;
  optionsLoading.value = true;
  try {
    const data = (await apiClient.post<Options>("/form-answers/options", scope())).data;
    if (sequence !== optionsSequence || !props.isOpen || disposed) return false;
    options.value = data;
    return true;
  } catch (error) {
    if (sequence === optionsSequence) {
      options.value = { ...options.value, fields: [] };
      message.value = errorText(error, "検索項目を読み込めませんでした。");
    }
    return false;
  } finally {
    if (sequence === optionsSequence) optionsLoading.value = false;
  }
};
const releaseAnswers = () => {
  stopDownload();
  ++searchSequence;
  ++optionsSequence;
  ++openSequence;
  initialising = false;
  loading.value = false;
  optionsLoading.value = false;
  exporting.value = false;
  applied.value = null;
  conditions.value = [];
  rows.value = [];
  resultFields.value = [];
  displayFields.value = [];
  options.value = emptyOptions();
  detail.value = null;
  editing.value = null;
  editingSupported.value = false;
  deleting.value = null;
  deletionSupported.value = false;
  deleteResultOpen.value = false;
  deleteSession.value++;
  mapOpen.value = false;
  mapQuery.value = null;
  exportQuery.value = "";
  asOf.value = "";
  nextCursor.value = null;
  cursors.value = [null];
  page.value = 0;
  total.value = 0;
  message.value = "";
};
onBeforeUnmount(() => {
  disposed = true;
  releaseAnswers();
});
watch(
  () => [props.isOpen, props.targetId, props.targetType, props.initialFormId] as const,
  async ([open]) => {
    releaseAnswers();
    if (!open) {
      return;
    }
    const session = ++openSequence;
    initialising = true;
    filtersOpen.value = false;
    usageHelpOpen.value = false;
    mapHelpOpen.value = false;
    mode.value = "history";
    form.value = props.initialFormId || "";
    version.value = "";
    kind.value = props.targetType || "";
    target.value = props.targetId || "";
    layer.value = "";
    conditions.value = [];
    message.value = "";
    rows.value = [];
    resultFields.value = [];
    applied.value = null;
    total.value = 0;
    const optionsReady = loadOptions();
    await Promise.all([optionsReady, search(null, 0, true, optionsReady)]);
    if (disposed || !props.isOpen || session !== openSequence) return;
    initialising = false;
  },
  { immediate: true },
);
watch([form, target, kind], async () => {
  if (!props.isOpen || initialising) return;
  conditions.value = [];
  version.value = "";
  await loadOptions();
});

const exportCsv = async () => {
  if (offline || !applied.value || busy.value) return;
  exporting.value = true;
  stopDownload();
  const sequence = exportSequence;
  message.value = "";
  try {
    const request = { ...applied.value, cursor: null };
    await apiClient.post("/form-answers/csv-check", request);
    if (!props.isOpen || sequence !== exportSequence) return;
    exportQuery.value = JSON.stringify(request);
    // ネイティブのダウンロードに任せ、ブラウザ内に全CSVを蓄積しない。
    const input = exportForm.value?.querySelector<HTMLInputElement>('input[name="query"]');
    if (input) input.value = exportQuery.value;
    if (!exportForm.value || !exportFrame.value) throw new Error("Download frame unavailable");
    disposeDownload = submitAuthenticatedForm(exportForm.value, exportFrame.value, (error) => {
      if (props.isOpen && sequence === exportSequence) message.value = error;
    });
  } catch (error) {
    if (props.isOpen && sequence === exportSequence)
      message.value = errorText(error, "CSVを出力できませんでした。");
  } finally {
    if (sequence === exportSequence) exporting.value = false;
  }
};
</script>

<template>
  <Teleport to="body">
    <ProgressSpinner
      v-if="isOpen && loading"
      :is-open="true"
      class="answer-search-progress"
      :style="{ zIndex: 120 }"
      :inert="deleteResultOpen || undefined"
      role="status"
      aria-label="登録データを読み込んでいます…"
    >
      <template #controls>
        <button type="button" class="progress-close-button" @click="emit('close')">閉じる</button>
      </template>
    </ProgressSpinner>
  </Teleport>
  <BaseModal
    v-bind="$attrs"
    class="answers-overlay"
    :isOpen="isOpen"
    :zIndex="24"
    :closeOnOverlayClick="false"
    @close="emit('close')"
  >
    <div
      v-if="isOpen"
      :inert="!!editing || !!deleting || deletePending || deleteResultOpen || undefined"
      class="answers-modal"
    >
      <header>
        <h2>登録一覧</h2>
        <button class="close-button" @click="emit('close')">閉じる</button>
      </header>
      <div class="answers-scroll">
        <p class="analysis-scope">
          フォーム経由の登録内容を分析します<span v-if="publicForms"
            >（内部入力・外部公開フォームの両方）</span
          >。本文・メモへの直接入力は含みません。
        </p>
        <div class="list-toolbar">
          <label
            >表示モード<select v-model="mode" :disabled="busy">
              <option value="history">全登録</option>
              <option value="latest">最新登録</option>
            </select></label
          >
          <div class="toolbar-actions">
            <button type="button" :aria-expanded="filtersOpen" @click="filtersOpen = !filtersOpen">
              絞り込み{{ filterCount ? `（${filterCount}）` : "" }}
            </button>
            <button type="button" class="filter-submit" :disabled="busy" @click="search()">
              {{ pending ? "変更を反映" : "更新" }}
            </button>
          </div>
        </div>
        <p v-if="target" class="scope-note">
          この対象の登録データを表示しています：{{
            rows[0]?.target_name || "選択中の地図オブジェクト"
          }}
        </p>
        <p v-if="pending" role="status">
          条件が変更されています。「絞り込む」または「変更を反映」で一覧に反映します。
        </p>
        <form v-show="filtersOpen" class="search-form" @submit.prevent="search()">
          <fieldset :disabled="busy">
            <div class="search-grid">
              <label
                >共通フォームを選択<select v-model="form">
                  <option value="">すべて</option>
                  <option value="individual">個別フォームのみ</option>
                  <option v-for="item in options.forms" :key="item.id" :value="item.id">
                    {{ item.name }}{{ item.deleted ? "（削除済み）" : "" }}
                  </option>
                </select></label
              >
              <label
                >適用元の版<select v-model="version" :disabled="!form || form === 'individual'">
                  <option value="">すべて</option>
                  <option v-for="item in options.versions" :key="item" :value="String(item)">
                    第{{ item }}版
                  </option>
                </select></label
              >
              <label
                >対象種別<select v-model="kind" :disabled="!!target">
                  <option value="">すべて</option>
                  <option value="marker">マーカー</option>
                  <option value="shape">図形</option>
                </select></label
              >
              <label
                >レイヤ<select v-model="layer">
                  <option value="">すべて</option>
                  <option v-for="item in options.layers" :key="item.id" :value="item.id">
                    {{ item.name }}
                  </option>
                </select></label
              >
            </div>
            <div class="condition-heading">
              <strong>登録条件（すべてに一致）</strong>
            </div>
            <p v-if="!scoped">登録内容で絞り込むには、共通フォームを選んでください。</p>
            <div v-for="(condition, index) in conditions" :key="index" class="condition-row">
              <label
                >項目<select v-model="condition.key" @change="resetCondition(condition)">
                  <option
                    v-for="field in optionColumns"
                    :key="fieldKey(field)"
                    :value="fieldKey(field)"
                  >
                    {{ field.displayLabel }}
                  </option>
                </select></label
              >
              <label
                >条件<select v-model="condition.op">
                  <option
                    v-for="op in operatorOptions(condition)"
                    :key="op.value"
                    :value="op.value"
                  >
                    {{ op.label }}
                  </option>
                </select></label
              >
              <template v-if="!['filled', 'empty', 'missing'].includes(condition.op)">
                <fieldset v-if="condition.op === 'in'" class="choice-options">
                  <legend>一致させる選択肢（複数可）</legend>
                  <label v-for="choice in selectedField(condition)?.choices || []" :key="choice">
                    <input v-model="condition.choices" type="checkbox" :value="choice" />{{
                      choice
                    }}
                  </label>
                </fieldset>
                <label v-else-if="selectedField(condition)?.field_type === 'checkbox'"
                  >値<select v-model="condition.value">
                    <option value="true">はい</option>
                    <option value="false">いいえ</option>
                  </select></label
                >
                <label v-else
                  >値<input
                    :value="condition.value"
                    @input="condition.value = ($event.target as HTMLInputElement).value"
                    :type="
                      selectedField(condition)?.field_type === 'date'
                        ? 'date'
                        : selectedField(condition)?.field_type === 'number'
                          ? 'number'
                          : 'text'
                    "
                    step="any"
                    required
                    maxlength="5000"
                /></label>
                <label v-if="condition.op === 'between'"
                  >上限<input
                    :value="condition.upper"
                    @input="condition.upper = ($event.target as HTMLInputElement).value"
                    :type="selectedField(condition)?.field_type === 'date' ? 'date' : 'number'"
                    step="any"
                    required
                /></label>
              </template>
              <button type="button" @click="conditions.splice(index, 1)">条件を削除</button>
            </div>
            <div class="filter-actions">
              <button
                type="button"
                :disabled="!scoped || !options.fields.length || conditions.length >= 10"
                @click="addCondition"
              >
                条件を追加
              </button>
              <button type="button" @click="clearFilters">条件をクリア</button>
              <button type="submit" class="filter-submit">
                {{ loading ? "検索中…" : "絞り込む" }}
              </button>
            </div>
          </fieldset>
        </form>
        <p v-if="message" role="status">{{ message }}</p>
        <div class="result-actions">
          <strong>{{ total }}件</strong
          ><button v-if="!offline" :disabled="busy || !applied" @click="exportCsv">CSV出力</button>
          <button
            type="button"
            class="help-button"
            :aria-label="offline ? '一覧について' : '一覧とCSVについて'"
            :aria-expanded="usageHelpOpen"
            @click="usageHelpOpen = !usageHelpOpen"
          >
            ?
          </button>
          <button v-if="!offline" :disabled="busy || !applied || !total" @click="openMap">
            地図で確認
          </button>
          <button
            v-if="!offline"
            type="button"
            class="help-button"
            aria-label="地図で確認について"
            :aria-expanded="mapHelpOpen"
            @click="mapHelpOpen = !mapHelpOpen"
          >
            ?
          </button>
        </div>
        <div v-if="!offline && mapHelpOpen" class="usage-help">
          <p>
            一覧の全ページの該当対象を、重複を除いて地図に表示します。位置・名前などは現在の情報です。
          </p>
          <p>
            共通フォームの登録は、地図内でも登録値で絞り込めます。個別フォームの登録条件は、一覧で指定してください。名前検索・レイヤ切替はどちらも利用できます。
          </p>
        </div>
        <div v-if="usageHelpOpen" class="usage-help">
          <p>「最新登録」は、対象・フォームごとの最新1件を選んでから条件で絞り込みます。</p>
          <p v-if="!offline">
            CSVは一覧に反映済みの条件で全ページを出力します（最大10,000件）。対象名・レイヤ名は現在の情報です。
          </p>
          <p v-if="asOf">検索基準：{{ dateLabel(asOf) }}</p>
        </div>
        <details v-if="resultFields.length">
          <summary>表示する項目</summary>
          <div class="column-options">
            <label v-for="field in resultColumns" :key="fieldKey(field)"
              ><input v-model="displayFields" type="checkbox" :value="fieldKey(field)" />{{
                field.displayLabel
              }}</label
            >
          </div>
        </details>
        <p v-if="loading">登録データを読み込んでいます…</p>
        <p v-else-if="!rows.length">該当する登録はありません。</p>
        <AnswerResultsTable
          v-if="rows.length"
          :rows="tableRows"
          :columns="columns"
          :editingSupported="editingSupported"
          :deletionSupported="deletionSupported"
          @detail="detail = $event"
          @edit="editing = $event"
          @delete="openDelete"
        />
        <nav v-if="rows.length" class="pagination" aria-label="登録のページ">
          <button
            :disabled="busy || !applied || page === 0"
            @click="search(cursors[page - 1], page - 1, false)"
          >
            前へ</button
          ><span>{{ page + 1 }}ページ</span
          ><button
            :disabled="busy || !applied || !nextCursor"
            @click="search(nextCursor, page + 1, false)"
          >
            次へ
          </button>
        </nav>
      </div>
    </div>
  </BaseModal>
  <BaseModal :isOpen="isOpen && !!detail" :zIndex="26" @close="detail = null">
    <div
      v-if="isOpen && detail && detailView"
      :inert="!!editing || !!deleting || deletePending || deleteResultOpen || undefined"
      class="answer-detail"
    >
      <header>
        <h2 class="modal-h2">登録の詳細</h2>
        <button class="close-button" @click="detail = null">閉じる</button>
        <button v-if="editingSupported" :disabled="!detailView.canEdit" @click="editing = detail">
          登録内容を編集
        </button>
      </header>
      <div class="answer-detail-scroll">
        <p>{{ detail.target_name }} / {{ detailView.dateLabel }}</p>
        <p v-if="detail.edited_at">編集日時：{{ detailView.editedDateLabel }}</p>
        <details class="management-info">
          <summary>管理用情報</summary>
          <p>対象ID：{{ detail.target_id }}</p>
          <p>登録ID：{{ detail.id }}</p>
          <ul>
            <li v-for="field in detailView.fields" :key="field.key">
              {{ field.displayLabel }}：{{ field.id }}
            </li>
          </ul>
        </details>
        <h3>{{ detail.form_snapshot?.form_title || "投稿時の定義情報なし" }}</h3>
        <p class="preserve-lines">{{ detail.form_snapshot?.form_description }}</p>
        <dl>
          <template v-for="field in detailView.fields" :key="field.key"
            ><dt>
              {{ field.displayLabel }}
            </dt>
            <dd>
              <a
                v-if="field.imagePath && apiUrl(field.imagePath)"
                :href="field.imagePath && apiUrl(field.imagePath)"
                target="_blank"
                rel="noopener noreferrer"
                ><img
                  :src="field.imagePath && apiUrl(field.imagePath)"
                  :alt="field.label"
                  loading="lazy" /></a
              ><FormValueMarkdown
                v-else-if="field.field_type === 'text' || field.field_type === 'textarea'"
                :text="field.text"
              /><span v-else class="preserve-lines">{{ field.text }}</span>
            </dd></template
          >
        </dl>
      </div>
    </div>
  </BaseModal>
  <MapObjectFormInputModal
    v-if="editing"
    :isOpen="isOpen && !!editing"
    :targetType="editing.target_type"
    :targetId="editing.target_id"
    :answerId="editing.id"
    @close="editing = null"
    @saved="answerSaved"
  />
  <AnswerDeleteModal
    :answer="isOpen ? deleting : null"
    :session="deleteSession"
    @close="deleting = null"
    @busy="deletePending = $event"
    @deleted="answerDeleted"
  />
  <MessageModal
    v-if="isOpen && deleteResultOpen"
    class="answer-delete-result"
    :isOpen="true"
    :zIndex="130"
    message="削除しました。"
    @close="deleteResultOpen = false"
  />
  <iframe
    v-if="!offline"
    ref="exportFrame"
    :name="downloadFrame"
    title="登録CSVダウンロード"
    hidden
  />
  <AnswerMapModal
    v-if="!offline"
    class="answer-map-mobile-layout"
    :isOpen="isOpen && mapOpen"
    :query="mapQuery"
    :action="apiUrl('/form-answers/map')"
    @close="mapOpen = false"
  />
  <form
    v-if="!offline"
    ref="exportForm"
    :action="apiUrl('/form-answers/download')"
    :target="downloadFrame"
    method="post"
    hidden
  >
    <input name="query" type="hidden" :value="exportQuery" />
  </form>
</template>

<style scoped>
.answers-overlay :deep(.base-modal-content) {
  width: auto;
}
.answers-modal {
  width: calc(100vw - 96px);
  height: min(86dvh, 1000px);
  display: flex;
  flex-direction: column;
  min-height: 0;
  color: #172033;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}
h2 {
  margin: 8px 0 12px;
}
.analysis-scope {
  margin: 0 0 12px;
  padding: 10px 12px;
  border-left: 3px solid #7890b6;
  background: #edf4ff;
  color: #334155;
  font-size: 0.875rem;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.answers-scroll {
  overflow: auto;
  min-height: 0;
  overscroll-behavior: contain;
}
fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.search-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
input,
select {
  font: inherit;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  padding: 8px;
  border: 1px solid #aeb9c8;
  border-radius: 6px;
  background: white;
  color: #172033;
}
button {
  border: 1px solid #aeb9c8;
  border-radius: 8px;
  padding: 8px 12px;
  background: white;
  color: #172033;
  cursor: pointer;
  font: inherit;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
.close-button {
  background: #5f5f5f;
  color: white;
  border-color: transparent;
  box-shadow: 0 2px 2px #0003;
}
.condition-heading,
.result-actions,
.pagination {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin: 16px 0;
}
.pagination {
  justify-content: center;
}
.condition-row {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0;
  border-bottom: 1px solid #ccd5e1;
  padding-bottom: 12px;
}
.condition-row > label {
  flex: 1 1 150px;
  margin: 0;
}
.condition-row select,
.condition-row input:not([type="checkbox"]) {
  height: calc(1.4em + 18px);
  line-height: 1.4;
  margin: 0;
}
.condition-row > button {
  align-self: flex-end;
  margin: 0;
  box-shadow: none;
}
.column-options {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin: 12px 0;
  max-height: 160px;
  overflow: auto;
}
.column-options label {
  flex-direction: row;
  align-items: center;
}
.answer-detail {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(760px, calc(100vw - 64px));
  box-sizing: border-box;
  max-width: 100%;
  min-width: 0;
  max-height: 80dvh;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.answer-detail header {
  display: block;
  min-width: 0;
}
.answer-detail .modal-h2 {
  width: auto;
  min-width: 0;
}
.answer-detail .close-button {
  position: absolute;
  top: 0;
  right: 0;
  margin: 0;
  z-index: 2;
  flex-shrink: 0;
}
.answer-detail :is(p, h3, dl, dt, dd, ul, li, .preserve-lines) {
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  overflow-wrap: anywhere;
}
.answer-detail-scroll {
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.answer-detail img {
  max-width: 100%;
  max-height: 400px;
}
dt {
  font-weight: bold;
  margin-top: 16px;
}
dd {
  margin: 8px 0;
}
.preserve-lines {
  white-space: pre-wrap;
}
@media (max-width: 700px) {
  .search-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px 8px;
  }
  .condition-row > label {
    flex-basis: 100%;
  }
}

.filter-actions {
  display: flex;
  flex-wrap: nowrap;
  gap: 12px;
}
.filter-actions > button {
  flex: 0 1 auto;
  min-width: 0;
}
.list-toolbar {
  display: flex;
  align-items: end;
  flex-wrap: wrap;
  gap: 12px;
  margin: 8px 0 16px;
}
.list-toolbar label {
  flex: 1 1 240px;
}
.toolbar-actions {
  display: contents;
}
.search-form {
  background: #eef1f5;
  padding: 16px;
  border-radius: 8px;
}
summary {
  cursor: pointer;
  padding: 8px 0;
}
.scope-note {
  font-size: 13px;
  color: #5c6778;
}
.choice-options {
  flex: 1 1 200px;
  max-height: 180px;
  overflow: auto;
}
.choice-options label {
  flex-direction: row;
  align-items: center;
  padding: 6px 0;
}
@media (min-width: 701px) {
  .answers-modal {
    height: min(92dvh, 1200px);
    max-height: calc(100dvh - 64px);
  }
  .answers-scroll {
    display: flex;
    flex: 1;
    flex-direction: column;
  }
  .answers-scroll > * {
    flex-shrink: 0;
  }
  .list-toolbar > label {
    flex-direction: row;
    align-items: center;
  }
}
.modal-h2 {
  flex: 1;
  text-align: center;
  border-bottom: 2px solid #acacac;
  padding-bottom: 10px;
}
button {
  background: #5f5f5f;
  color: #fff;
  border-color: transparent;
}
.filter-submit {
  background: #2165bb;
  border-color: #2165bb;
}
.help-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  min-height: 0;
  padding: 0;
  border: 1px solid #5f5f5f;
  border-radius: 50%;
  background: #fff;
  color: #333;
  font-size: 13px;
  flex-shrink: 0;
}
.help-button:focus-visible {
  outline: 2px solid #396cd8;
  outline-offset: 2px;
}
.usage-help {
  margin: 12px 0;
  padding: 12px;
  border-radius: 8px;
  background: #eef1f5;
}
@media (min-width: 701px) and (max-width: 1000px) {
  .search-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 700px) {
  .answers-modal {
    width: calc(100vw - 64px);
  }
  .filter-actions {
    gap: 6px;
  }
  .filter-actions > button {
    flex: 1 1 0;
    padding: 8px 4px;
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .list-toolbar {
    display: grid;
    grid-template-columns: minmax(100px, 1fr) max-content;
    gap: 6px;
  }
  .list-toolbar label {
    min-width: 0;
  }
  .toolbar-actions {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px;
  }
  .list-toolbar button {
    padding: 8px 6px;
    font-size: 12px;
  }
  .list-toolbar select,
  .search-grid input,
  .search-grid select {
    width: 100%;
    font-size: 12px;
    padding: 8px 4px;
    min-height: 40px;
  }
  .search-grid label {
    font-size: 12px;
  }
  .search-form {
    padding: 12px;
  }
  button:not(.help-button),
  summary {
    min-height: 40px;
  }
}
</style>
