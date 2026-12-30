<script setup lang="ts">
import { ref } from "vue";
import { formatShareExpiration } from "../../../../template-scripts/src/map/common/share-url";
import BaseModal from "@/components/common/BaseModal.vue";
import ModalHeader from "../../../../template-scripts/src/common/ModalHeader.vue";
import { invalidateOntimeMapUrl } from "@/router/urls";
import apiClient from "@/axiosClient";

const props = defineProps<{
  isOpen: boolean;
  url: string;
  uuid: string;
  isHttps: boolean;
  expiration?: string;
  updated?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  invalidated: [];
  message: [text: string];
}>();

function selectTextOrClipboardCopy(elementId: string) {
  const element = document.getElementById(elementId);
  if (!element || !element.textContent) return;

  if (props.isHttps) {
    navigator.clipboard.writeText(element.textContent);
    emit("message", "クリップボードにコピーしました。");
  } else {
    if (window.getSelection) {
      const selection = window.getSelection();
      const range = document.createRange();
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

const invalidating = ref(false);
const invalidateOneTimeMap = async (): Promise<void> => {
  if (invalidating.value) return;
  invalidating.value = true;
  try {
    await apiClient.delete(invalidateOntimeMapUrl + `${props.uuid}`);
    emit("invalidated");
    emit("message", "共有を停止しました。");
  } catch (error) {
    console.error("共有を停止できませんでした。");
  } finally {
    invalidating.value = false;
  }
};
</script>

<template>
  <BaseModal
    :isOpen="isOpen"
    :zIndex="15"
    :close-on-overlay-click="false"
    @close="!invalidating && emit('close')"
  >
    <ModalHeader
      mobile
      inline-when-fits
      title="メッセージ"
      :close-disabled="invalidating"
      @close="emit('close')"
    />
    <div class="input-text-zone" v-if="isHttps">
      <p>
        <strong>{{ updated ? "共有マップを更新しました。" : "共有マップを作成しました。" }}</strong>
      </p>
      <p v-if="expiration" class="expiration-text">
        有効期限: {{ formatShareExpiration(expiration) }}
      </p>
      <pre class="hidden-code-text"><code :id="uuid">{{ url }}</code></pre>
      <button id="link-copy-btn" @click="selectTextOrClipboardCopy(`${uuid}`)">リンクを取得</button>
    </div>
    <div class="input-text-zone" v-else>
      <p>
        <strong>{{ updated ? "共有マップを更新しました。" : "共有マップを作成しました。" }}</strong>
      </p>
      <p v-if="expiration" class="expiration-text">
        有効期限: {{ formatShareExpiration(expiration) }}
      </p>
      <pre><code :id="uuid" @click="selectTextOrClipboardCopy(`${uuid}`)">{{ url }}</code></pre>
    </div>
    <div class="btn-zone">
      <button :disabled="invalidating" @click="invalidateOneTimeMap()" class="btn-standard">
        共有停止
      </button>
    </div>
  </BaseModal>
</template>

<style scoped>
.input-text-zone {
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

.btn-zone {
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}

.btn-standard {
  min-width: 90px;
}

#link-copy-btn {
  width: 200px;
  background: rgb(27, 168, 161);
  height: 45px;
  font-size: 16px;
  color: #fff;
  padding: 7px 7px;
  text-decoration: none;
  border: 1px;
  border-radius: 8px;
  margin: 5px 5px 10px 5px;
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
</style>
