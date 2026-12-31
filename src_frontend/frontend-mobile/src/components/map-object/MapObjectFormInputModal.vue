<script setup lang="ts">
import "./mobile-data-modal.css";
import { ref, watch, onBeforeUnmount } from "vue";
import BaseModal from "@/components/common/BaseModal.vue";
import { useMobileModalViewport } from "@/composables/useMobileModalViewport";
import apiClient from "@/axiosClient";
import { baseUrl } from "@/settingMobile";
import { resizeImage } from "@/utils/form-image-resize";
import type { MapObjectData, ShapeData } from "@/interface";
interface Field {
  id: string;
  label: string;
  type: string;
  required: boolean;
  max_length: number | null;
  choices: string[];
}
interface InputConfig {
  form_title: string;
  form_description: string;
  form_schema: { fields: Field[] };
  config_token?: string;
  revision?: number;
  body_info?: {
    body: string;
    body_token: string;
    managed_markdown: string;
    sync_required: boolean;
  };
  values: Record<string, unknown>;
}
const formId = `owner-form-input-${Math.random().toString(36).slice(2)}`;
const modalViewportStyle = useMobileModalViewport();
const props = defineProps<{
  isOpen: boolean;
  targetType: "marker" | "shape";
  targetId: string;
  answerId?: string;
}>();
const emit = defineEmits<{ close: []; saved: [object: MapObjectData | ShapeData] }>();
const config = ref<InputConfig | null>(null),
  values = ref<Record<string, string | boolean>>({});
const imageActions = ref<Record<string, string>>({});
const reconcileText = ref(""),
  reconcileConfirmed = ref(false);
const existingImage = (id: string): string => {
  const value = config.value?.values[id];
  const url = value && typeof value === "object" ? (value as { url?: unknown }).url : null;
  if (typeof url !== "string") return "";
  if (url.startsWith("/static/images/")) return baseUrl + url;
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol) ? parsed.href : "";
  } catch {
    return "";
  }
};
const images = new Map<string, { blob: Blob; name: string }>();
const imageStatus = ref<Record<string, string>>({});
const preparing = ref(0),
  loading = ref(false),
  saving = ref(false),
  message = ref(""),
  conflict = ref(false);
let generation = 0,
  controller: AbortController | undefined;
const imageVersions = new Map<string, number>();
const endpoint = () =>
  props.answerId
    ? `/form-answers/${props.targetType}/${props.answerId}`
    : `/${props.targetType}/${props.targetId}/form`;
const errorText = (error: unknown, fallback: string) => {
  if (apiClient.isAxiosError(error)) {
    const status = error.response?.status;
    if (status === 409)
      return props.answerId
        ? "登録または本文・メモが他で更新されました。入力内容を控えたうえで再読み込みしてください。"
        : "フォームの設定が変更されました。再読み込みして入力内容を確認してください。";
    if (status === 404) return "対象またはフォームが見つかりません。編集画面を開き直してください。";
    return (
      (error.response?.data as { error?: string })?.error?.replace(/^validation error:\s*/, "") ||
      fallback
    );
  }
  return fallback;
};
const load = async () => {
  const current = ++generation;
  controller?.abort();
  controller = new AbortController();
  config.value = null;
  images.clear();
  imageVersions.clear();
  imageStatus.value = {};
  preparing.value = 0;
  message.value = "";
  conflict.value = false;
  loading.value = true;
  try {
    const data = (
      await apiClient.get<InputConfig>(endpoint() + (props.answerId ? "" : "/input"), {
        signal: controller.signal,
      })
    ).data;
    if (current !== generation || !props.isOpen) return;
    if (
      !Array.isArray(data?.form_schema?.fields) ||
      !data.values ||
      typeof data.values !== "object"
    )
      throw new Error("フォームの応答が不正です。");
    config.value = data;
    reconcileText.value = "";
    reconcileConfirmed.value = false;
    imageActions.value = Object.fromEntries(
      data.form_schema.fields
        .filter((f) => f.type === "image")
        .map((f) => [f.id, existingImage(f.id) ? "keep" : f.required ? "replace" : "remove"]),
    );
    values.value = Object.fromEntries(
      data.form_schema.fields.map((f) => {
        const v = data.values[f.id];
        return [f.id, f.type === "checkbox" ? v === true : v == null ? "" : String(v)];
      }),
    );
  } catch (error) {
    if (current === generation)
      message.value = errorText(error, "フォームを取得できませんでした。");
  } finally {
    if (current === generation) loading.value = false;
  }
};
watch(
  () => [props.isOpen, props.targetType, props.targetId, props.answerId] as const,
  () => {
    ++generation;
    controller?.abort();
    if (props.isOpen && props.targetId) void load();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  ++generation;
  controller?.abort();
});
const prepareImage = async (field: Field, event: Event) => {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0];
  const current = generation,
    version = (imageVersions.get(field.id) || 0) + 1;
  imageVersions.set(field.id, version);
  images.delete(field.id);
  imageStatus.value[field.id] = "";
  if (!file) return;
  imageActions.value[field.id] = "replace";
  preparing.value++;
  imageStatus.value[field.id] = "画像を縮小しています…";
  try {
    const blob = await resizeImage(file);
    if (current === generation && imageVersions.get(field.id) === version) {
      images.set(field.id, { blob, name: file.name });
      imageStatus.value[field.id] = "準備完了";
    }
  } catch (error) {
    if (current === generation && imageVersions.get(field.id) === version) {
      input.value = "";
      imageStatus.value[field.id] =
        error instanceof Error ? error.message : "画像を処理できませんでした。";
    }
  } finally {
    if (current === generation) preparing.value--;
  }
};
const submit = async () => {
  if (saving.value || loading.value || preparing.value || conflict.value || !config.value) return;
  if (props.answerId && config.value.body_info?.sync_required && !reconcileConfirmed.value) {
    message.value = "自由記述として残す内容を確認してください。";
    return;
  }
  const current = generation;
  saving.value = true;
  message.value = "";
  const body = new FormData();
  const answers = Object.fromEntries(
    config.value.form_schema.fields
      .filter((f) => f.type !== "image")
      .map((f) => [f.id, values.value[f.id]]),
  );
  body.append(
    "submission",
    JSON.stringify(
      props.answerId
        ? {
            revision: config.value.revision,
            values: answers,
            image_actions: imageActions.value,
            ...(config.value.body_info?.sync_required
              ? {
                  reconcile: {
                    free_text: reconcileText.value,
                    token: config.value.body_info.body_token,
                  },
                }
              : {}),
          }
        : { config_token: config.value.config_token, values: answers },
    ),
  );
  for (const [id, image] of images)
    if (!props.answerId || imageActions.value[id] === "replace")
      body.append(`image__${id}`, image.blob, image.name);
  try {
    const data = (
      await (props.answerId
        ? apiClient.put<{ object: MapObjectData | ShapeData }>(endpoint(), body)
        : apiClient.post<{ object: MapObjectData | ShapeData }>(endpoint() + "/submissions", body))
    ).data;
    if (current === generation && props.isOpen) emit("saved", data.object);
  } catch (error) {
    if (current === generation) {
      conflict.value = apiClient.isAxiosError(error) && error.response?.status === 409;
      message.value = errorText(
        error,
        "保存できませんでした。入力内容を確認して再試行してください。",
      );
    }
  } finally {
    if (current === generation) saving.value = false;
  }
};
</script>
<template>
  <BaseModal
    class="mobile-data-modal"
    :style="modalViewportStyle"
    :isOpen="isOpen"
    :zIndex="answerId ? 40 : 20"
    :closeOnOverlayClick="false"
  >
    <section
      class="form-input mobile-data-panel"
      role="dialog"
      aria-modal="true"
      :aria-label="answerId ? 'フォーム登録内容の編集' : 'フォーム登録'"
      :aria-busy="saving || loading"
    >
      <header class="mobile-data-header">
        <h2>{{ answerId ? "フォーム登録内容の編集" : "フォーム登録" }}</h2>
        <button
          class="btn-close compact-modal-close"
          type="button"
          :disabled="saving"
          @click="emit('close')"
        >
          閉じる
        </button>
      </header>
      <div class="mobile-data-body">
        <p class="intro">
          {{
            answerId
              ? "投稿時の項目で登録内容を修正し、分析用データと本文・メモを更新します。登録件数は増えません。"
              : "登録内容を分析用データとして保存し、本文・メモにも追記します。"
          }}
        </p>
        <p v-if="loading" role="status">フォームを読み込んでいます…</p>
        <p v-if="message" class="error" role="alert">{{ message }}</p>
        <button
          v-if="!loading && (!config || conflict)"
          type="button"
          class="btn-close"
          :disabled="saving"
          @click="load"
        >
          再読み込み
        </button>
        <section v-if="answerId && config?.body_info?.sync_required" class="body-reconcile">
          <p role="alert">
            本文・メモと登録の対応を自動判定できません。自由記述として残す内容を確認してください。登録部分は投稿順で再構成します。
          </p>
          <details>
            <summary>現在の本文・メモ</summary>
            <pre>{{ config.body_info.body }}</pre>
          </details>
          <label
            >自由記述として残す内容<textarea
              v-model="reconcileText"
              :disabled="saving || conflict"
            />
          </label>
          <details>
            <summary>再生成するフォーム登録部分（今回の修正は保存時に反映）</summary>
            <pre>{{ config.body_info.managed_markdown }}</pre>
          </details>
          <label
            ><input
              type="checkbox"
              v-model="reconcileConfirmed"
              :disabled="saving || conflict"
            />自由記述として残す内容と登録部分を確認しました</label
          >
        </section>
        <form v-if="config" :id="formId" @submit.prevent="submit">
          <h3>{{ config.form_title }}</h3>
          <p v-if="config.form_description" class="description">{{ config.form_description }}</p>
          <fieldset :disabled="saving || loading || conflict">
            <div v-for="f in config.form_schema.fields" :key="f.id" class="field">
              <label :for="`owner-form-${f.id}`"
                >{{ f.label }}<span v-if="f.required">（必須）</span></label
              >
              <textarea
                v-if="f.type === 'textarea'"
                :id="`owner-form-${f.id}`"
                v-model="values[f.id] as string"
                :required="f.required"
                :maxlength="f.max_length || 2000"
              />
              <select
                v-else-if="f.type === 'select'"
                :id="`owner-form-${f.id}`"
                v-model="values[f.id]"
                :required="f.required"
              >
                <option value="">選択してください</option>
                <option v-for="c in f.choices" :key="c" :value="c">{{ c }}</option>
              </select>
              <div
                v-else-if="f.type === 'radio'"
                :id="`owner-form-${f.id}`"
                role="radiogroup"
                :aria-label="f.label"
              >
                <label v-for="c in f.choices" :key="c" class="choice"
                  ><input
                    v-model="values[f.id]"
                    type="radio"
                    :name="f.id"
                    :value="c"
                    :required="f.required"
                  /><span>{{ c }}</span></label
                ><button
                  v-if="!f.required"
                  type="button"
                  class="btn-close"
                  @click="values[f.id] = ''"
                >
                  選択を解除
                </button>
              </div>
              <label v-else-if="f.type === 'checkbox'" class="choice"
                ><input
                  :id="`owner-form-${f.id}`"
                  v-model="values[f.id]"
                  type="checkbox"
                  :required="f.required"
                /><span>はい</span></label
              >
              <template v-else-if="f.type === 'image'">
                <template v-if="answerId">
                  <img
                    v-if="existingImage(f.id) && imageActions[f.id] === 'keep'"
                    :src="existingImage(f.id)"
                    :alt="f.label"
                    class="existing-image"
                  />
                  <select v-model="imageActions[f.id]" :aria-label="f.label + 'の画像操作'">
                    <option value="keep" :disabled="!existingImage(f.id)">既存画像を保持</option>
                    <option value="replace">画像を差し替え</option>
                    <option value="remove" :disabled="f.required">登録から画像を削除</option>
                  </select>
                </template>
                <input
                  v-if="!answerId || imageActions[f.id] === 'replace'"
                  :id="`owner-form-${f.id}`"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  :required="answerId ? imageActions[f.id] === 'replace' : f.required"
                  @change="prepareImage(f, $event)"
                />
                <small>{{
                  answerId
                    ? "画像ファイル本体は削除しません。"
                    : "今回の登録に添付する画像を選択してください。過去の画像は保持されます。"
                }}</small>
                <span role="status">{{ imageStatus[f.id] }}</span>
              </template>
              <input
                v-else
                :id="`owner-form-${f.id}`"
                :value="values[f.id]"
                @input="values[f.id] = ($event.target as HTMLInputElement).value"
                :type="f.type"
                :required="f.required"
                :maxlength="f.max_length || 200"
                :step="f.type === 'number' ? 'any' : undefined"
              />
            </div>
          </fieldset>
        </form>
      </div>
      <footer class="mobile-data-footer actions">
        <button
          v-if="config"
          class="btn-close btn-save"
          type="submit"
          :form="formId"
          :disabled="
            saving ||
            loading ||
            !!preparing ||
            conflict ||
            (!!answerId && !!config?.body_info?.sync_required && !reconcileConfirmed)
          "
        >
          {{ saving ? "保存中…" : answerId ? "登録内容を更新" : "登録内容を保存" }}
        </button>
      </footer>
    </section>
  </BaseModal>
</template>
<style scoped>
.body-reconcile {
  padding: 12px;
  margin: 12px 0;
  border: 1px solid #b8892a;
  border-radius: 8px;
  min-width: 0;
}
.body-reconcile pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.existing-image {
  display: block;
  max-width: min(160px, 100%);
  max-height: 160px;
  object-fit: contain;
}
.form-input {
  color: #222;
  overflow-wrap: anywhere;
}
.mobile-data-body > :first-child {
  margin-top: 0;
}
h3 {
  margin: 20px 0 12px;
  font-size: 18px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.intro {
  margin: 0 0 16px;
  font-size: 14px;
  line-height: 1.6;
  color: #475569;
}
.description {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.error {
  color: #a02020;
  white-space: pre-wrap;
}
fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
  max-width: 100%;
}
form {
  min-width: 0;
  max-width: 100%;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 16px 0;
  min-width: 0;
  max-width: 100%;
}
.field > label {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.field > input:not([type="checkbox"]),
textarea,
select {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  min-height: 44px;
  padding: 10px;
  border: 1px solid #a9b5c6;
  border-radius: 8px;
  background: #fff;
  color: #222;
  font: inherit;
  font-size: 16px;
}
textarea {
  min-height: 100px;
  resize: vertical;
}
.choice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 8px 0;
  min-width: 0;
  max-width: 100%;
  line-height: 1.5;
}
.choice input {
  flex: 0 0 auto;
  margin: 4px 0 0;
}
.choice span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
}
.btn-close {
  background: #5f5f5f;
  color: white;
  border: 0;
  border-radius: 8px;
  padding: 10px 16px;
  margin: 0;
  font: inherit;
  cursor: pointer;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}
header > .compact-modal-close {
  border: 1px solid transparent;
}
.btn-save {
  background: #179b7e;
  width: 100%;
  min-height: 44px;
  font-weight: 600;
  font-size: 16px;
}
.btn-close:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
