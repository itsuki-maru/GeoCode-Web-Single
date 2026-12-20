<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import BaseModal from "@/components/common/BaseModal.vue";
import { isMP4, isPDF } from "@/composables/useFileTypeCheck";
import { useImageStore } from "@/stores/images";
import { modelFileMarkdown, modelFormat, savedModelFormat } from "./model";

const props = defineProps<{
  isOpen: boolean;
  isHttps: boolean;
  baseUrl: string;
  assetsUrl: string;
  mobile?: boolean;
  isEditingMapObject?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  preview: [filename: string, id: string];
  insert: [markdown: string];
  deleteRequest: [id: string];
  message: [text: string];
}>();

const imageStore = useImageStore();
const queryFormData = ref("");
const manualCopyId = ref("");

watch(
  () => props.isOpen,
  () => {
    manualCopyId.value = "";
  },
);

const rows = computed(() =>
  Array.from(imageStore.imageList.values(), ({ id, filename, uuid_filename: saved }) => {
    const format = savedModelFormat(saved);
    const prefix = isPDF(saved) ? "" : isMP4(saved) ? "?" : "!";
    // 保存名が不正な3D空間を画像として扱わない。削除はIDで引き続き行える。
    const markdown = format
      ? modelFileMarkdown(saved, filename)
      : modelFormat(saved) || modelFormat(filename)
        ? ""
        : `${prefix}[${filename}](${props.baseUrl}/static/images/${saved})`;
    return {
      id,
      filename,
      saved,
      markdown,
      manual: !props.isHttps || manualCopyId.value === id,
      icon:
        props.assetsUrl +
        (format ? "3d_24.png" : isPDF(saved) ? "picture_as_pdf_24.png" : "photo_camera_24.png"),
    };
  }),
);

const onSearch = async (reset = false) => {
  if (reset) queryFormData.value = "";
  try {
    await imageStore.queryImage(queryFormData.value);
  } catch (error) {
    console.error(error);
    emit("message", "ファイルの検索に失敗しました。");
  }
};

async function copyLink(row: (typeof rows.value)[number]) {
  if (!row.markdown) return;
  if (!row.manual) {
    try {
      await navigator.clipboard.writeText(row.markdown);
      emit("message", "クリップボードにコピーしました。");
      return;
    } catch {
      // クリップボード権限がない場合も、HTTP と同じ手動コピーを利用する。
      manualCopyId.value = row.id;
      await nextTick();
    }
  }
  const element = document.getElementById(row.saved);
  const selection = window.getSelection();
  if (!element || !selection) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}
</script>

<template>
  <BaseModal :isOpen="isOpen" @close="emit('close')">
    <div class="image-list-content" :class="{ mobile }">
      <h2 class="modal-h2">画像・動画・PDF・3D空間</h2>
      <div class="search-form">
        <input
          type="search"
          maxlength="100"
          aria-label="ファイル名を検索"
          class="query1"
          placeholder="ファイル名を検索"
          v-model="queryFormData"
          @keydown.enter.prevent="!$event.isComposing && onSearch()"
        />
        <button
          class="btn-search-start-reset-imagelist"
          type="button"
          title="検索実行"
          @click="onSearch()"
        >
          <img :src="`${assetsUrl}search_fill24.png`" class="btn-img" alt="検索" />
        </button>
        <button
          class="btn-search-start-reset-imagelist"
          type="button"
          title="検索結果をクリア"
          @click="onSearch(true)"
        >
          <img :src="`${assetsUrl}update_fill24.png`" class="btn-img" alt="検索結果をクリア" />
        </button>
      </div>
      <div class="table-sticky-imagelist">
        <table>
          <thead>
            <tr>
              <th>ファイル名</th>
              <th>表示</th>
              <th>削除</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id">
              <td v-if="!row.markdown">{{ row.filename }}（保存名が不正です）</td>
              <td v-else class="link-cell" @click="copyLink(row)">
                <div class="file-actions">
                  <code
                    v-if="row.manual"
                    :id="row.saved"
                    class="manual-link"
                    title="リンクを選択してコピー"
                    >{{ row.markdown }}</code
                  >
                  <button v-else class="file-name" type="button" title="リンクをコピー">
                    {{ row.filename }}
                  </button>
                  <button
                    v-if="isEditingMapObject"
                    type="button"
                    class="insert"
                    :aria-label="`${row.filename}を挿入`"
                    @click.stop="emit('insert', row.markdown)"
                  >
                    挿入
                  </button>
                </div>
              </td>
              <td class="td-img" @click="row.markdown && emit('preview', row.saved, row.id)">
                <button
                  v-if="row.markdown"
                  type="button"
                  title="プレビュー"
                  :aria-label="`${row.filename}のプレビュー`"
                >
                  <img :src="row.icon" class="btn-img-table" alt="" />
                </button>
              </td>
              <td @click="emit('deleteRequest', row.id)" class="td-img">
                <button type="button" title="削除" :aria-label="`${row.filename}を削除`">
                  <img :src="`${assetsUrl}delete_24.png`" class="btn-img-table" alt="" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="!rows.length" class="empty">ファイルがありません。</p>
      </div>
      <div class="btn-zone">
        <button type="button" :class="{ 'btn-standard': mobile }" @click="emit('close')">
          閉じる
        </button>
      </div>
    </div>
  </BaseModal>
</template>

<style scoped>
.image-list-content.mobile {
  width: 100%;
}
.image-list-content {
  width: min(60vw, 900px);
  max-height: calc(100dvh - 64px);
  overflow: auto;
}

.modal-h2 {
  border-bottom: solid 2px #acacac;
  text-align: center;
  font-size: clamp(18px, 5vw, 24px);
}

.search-form {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
}

.query1 {
  min-width: 0;
  padding: 8px 12px;
  width: min(100%, 340px);
  font-size: 16px;
  border: 1px solid #a7afbf;
  border-radius: 6px;
}

.btn-search-start-reset-imagelist {
  display: grid;
  place-items: center;
  flex: none;
  background: white;
  width: 44px;
  height: 44px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid #cfcfcf;
}

.table-sticky-imagelist {
  height: 40vh;
  overflow-y: auto;
}

.table-sticky-imagelist table {
  margin-top: 0;
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
}
.table-sticky-imagelist thead th {
  position: sticky;
  z-index: 1;
  top: 0;
  width: 58px;
  padding: 8px 0;
  text-align: center;
  font-size: 14px;
  background: rgb(44, 52, 78);
  color: whitesmoke;
}

.table-sticky-imagelist th:first-child {
  width: auto;
  text-align: left;
  padding-left: 10px;
}

.table-sticky-imagelist td {
  padding: 4px 10px;
  font-size: 14px;
  overflow-wrap: anywhere;
}

.table-sticky-imagelist .td-img {
  text-align: center;
  padding: 0;
}

.btn-img,
.btn-img-table {
  border: none;
  box-shadow: none;
  width: 24px;
  vertical-align: middle;
}

.td-img button,
.file-name {
  width: 100%;
  min-height: 44px;
  padding: 0;
  background: transparent;
  color: inherit;
  box-shadow: none;
}

.file-name {
  text-align: left;
  overflow-wrap: anywhere;
}

.link-cell,
.td-img {
  cursor: pointer;
}

.manual-link {
  display: block;
  padding: 6px 0;
  white-space: normal;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
  cursor: text;
  font-size: 13px;
}

.file-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.file-name,
.manual-link {
  flex: 1;
  min-width: 0;
}

.insert {
  flex: none;
  padding: 6px 9px;
  min-height: 36px;
  font-size: 13px;
  background: #234a9f;
  color: white;
  border: 1px solid #234a9f;
  box-shadow: none;
}
.btn-search-start-reset-imagelist:hover,
.td-img button:hover,
.file-name:hover {
  background: #e8eefb;
}
.insert:hover {
  background: #173574;
}
.empty {
  text-align: center;
  color: #5d6b83;
}
.btn-zone {
  margin-top: 20px;
  display: flex;
}
@media (max-width: 800px), (orientation: portrait) {
  .image-list-content {
    width: min(calc(100vw - 64px), 900px);
  }
  .table-sticky-imagelist thead th {
    width: 46px;
  }
  .table-sticky-imagelist td {
    padding: 6px;
  }
}
@media (max-width: 800px), (orientation: portrait), (pointer: coarse) {
  .insert {
    min-width: 44px;
    min-height: 44px;
    padding-inline: 7px;
  }
}
</style>
