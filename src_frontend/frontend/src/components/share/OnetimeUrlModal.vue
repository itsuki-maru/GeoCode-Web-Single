<script setup lang="ts">
import { ref } from "vue";
import ModalHeader from "../../../../template-scripts/src/common/ModalHeader.vue";
import { formatShareExpiration } from "../../../../template-scripts/src/map/common/share-url";
import BaseModal from "@/components/common/BaseModal.vue";
import { invalidateOntimeMapUrl } from "@/router/urls";
import apiClient from "@/axiosClient";

const props = defineProps<{
  isOpen: boolean;
  url: string;
  uuid: string;
  isHttps: boolean;
  expiration?: string;
  updated?: boolean;
  backgroundReplaced?: boolean;
  zIndex?: number;
}>();

const emit = defineEmits<{
  close: [];
  invalidated: [];
  message: [text: string];
}>();
const invalidating = ref(false);

function selectTextOrClipboardCopy(elementId: string) {
  let element = document.getElementById(elementId);
  if (!element || !element.textContent) {
    return;
  }

  if (props.isHttps) {
    navigator.clipboard.writeText(element.textContent);
    emit("message", "クリップボードにコピーしました。");
  } else {
    if (window.getSelection) {
      let selection = window.getSelection();
      let range = document.createRange();
      try {
        range.selectNodeContents(element);
      } catch (e) {
        console.error(`Error selecting contents of element: ${e}`);
      }
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  }
}

const invalidateOneTimeMap = async (): Promise<void> => {
  if (invalidating.value) return;
  invalidating.value = true;
  try {
    const deleteUrl = invalidateOntimeMapUrl + `${props.uuid}`;
    await apiClient.delete(deleteUrl);
    emit("close");
    emit("message", "共有を停止しました。");
    emit("invalidated");
  } catch (_error) {
    emit("message", "共有を停止できませんでした。通信状態を確認してもう一度実行してください。");
  } finally {
    invalidating.value = false;
  }
};
</script>

<template>
  <BaseModal
    class="scrollable-modal"
    :isOpen="isOpen"
    :zIndex="zIndex ?? 3"
    :close-on-overlay-click="false"
    @close="emit('close')"
  >
    <div class="onetime-url-content">
      <ModalHeader
        title="メッセージ"
        wrap-when-narrow
        :close-disabled="invalidating"
        @close="emit('close')"
      />
      <div class="input-text-zone">
        <p>
          <strong>{{
            updated ? "共有マップを更新しました。" : "共有マップを作成しました。"
          }}</strong>
        </p>
        <p v-if="backgroundReplaced">
          選択中の背景地図は共有できないため、共有用の既定の背景地図に切り替えました。
        </p>
        <p v-if="expiration" class="expiration-text">
          有効期限: {{ formatShareExpiration(expiration) }}
        </p>
        <template v-if="isHttps">
          <pre class="hidden-code-text"><code :id="uuid">{{ url }}</code></pre>
          <button id="link-copy-btn" @click="selectTextOrClipboardCopy(uuid)">リンクを取得</button>
        </template>
        <pre v-else><code :id="uuid" @click="selectTextOrClipboardCopy(uuid)">{{ url }}</code></pre>
      </div>
      <div class="btn-zone">
        <button :disabled="invalidating" @click="invalidateOneTimeMap()">共有停止</button>
      </div>
    </div>
  </BaseModal>
</template>

<style scoped>
.onetime-url-content {
  display: flex;
  flex-direction: column;
  width: max(260px, 35vw);
  max-width: calc(100vw - 64px);
  max-height: calc(100dvh - 64px);
}

.input-text-zone {
  overflow: auto;
  min-height: 64px;
  text-align: center;
}

.input-text-zone > p:first-child {
  margin: 0;
  padding-block: 12px;
}

.expiration-text {
  font-size: 13px;
  color: #4a5b73;
}

.hidden-code-text {
  display: none;
}

pre code {
  margin: 0;
  padding: 0;
  white-space: pre;
  border: none;
  background: transparent;
}

pre {
  background-color: #e6e6e6;
  color: black;
  border: 1px solid #5e5e5e;
  font-size: 13px;
  line-height: 19px;
  overflow: auto;
  padding: 6px 10px;
  border-radius: 3px;
}

pre code,
pre tt {
  white-space: pre-wrap;
  background-color: transparent;
  border: none;
}

#link-copy-btn {
  width: 250px;
  max-width: calc(100% - 10px);
  background: rgb(27, 168, 161);
  height: 45px;
  font-size: 20px;
  color: #fff;
  padding: 7px 7px;
  text-decoration: none;
  border: 1px;
  border-radius: 14px;
  margin: 5px;
}

#link-copy-btn:hover {
  opacity: 0.7;
}

.btn-zone {
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}

@media (orientation: portrait) {
  .onetime-url-content {
    box-sizing: border-box;
    width: min(calc(100vw - 64px), 680px);
  }
}
</style>
