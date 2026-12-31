<script setup lang="ts">
import { nextTick, ref } from "vue";
import ModalHeader from "../common/ModalHeader.vue";
import { canCopyUploadedLink, tryCopyUploadedLink } from "./upload-link";

const props = defineProps<{
  markdown: string;
  isHttps: boolean;
  mobile?: boolean;
}>();
const emit = defineEmits<{ close: []; message: [text: string] }>();

const manual = ref(!canCopyUploadedLink(props.isHttps));
const copying = ref(false);
const code = ref<HTMLElement | null>(null);

function selectLink() {
  if (code.value) window.getSelection()?.selectAllChildren(code.value);
}

async function copyLink() {
  copying.value = true;
  const copied = await tryCopyUploadedLink(props.markdown, props.isHttps);
  copying.value = false;
  if (copied) {
    emit("message", "クリップボードにコピーしました。");
    return;
  }
  manual.value = true;
  await nextTick();
  selectLink();
}
</script>

<template>
  <ModalHeader
    title="メッセージ"
    :mobile="mobile"
    inline-when-fits
    :wrap-when-narrow="!mobile"
    @close="emit('close')"
  />
  <div class="uploaded-link">
    <p>
      <strong>アップロード完了。</strong>
      <template v-if="manual">
        <br />
        <strong>次のテキストリンクをコピーして使用してください。</strong>
      </template>
    </p>
    <pre v-if="manual"><code ref="code" @click="selectLink">{{ markdown }}</code></pre>
    <button v-else type="button" class="upload-copy-button" :disabled="copying" @click="copyLink">
      リンクをコピー
    </button>
  </div>
</template>

<style scoped>
.uploaded-link {
  overflow: auto;
  text-align: center;
}

.uploaded-link p {
  margin: 0 0 16px;
  padding-block: 12px;
}

.uploaded-link pre {
  margin: 0;
}

.upload-copy-button {
  width: min(200px, 100%);
  min-height: 45px;
  margin: 0;
  padding: 10px 7px;
  background: rgb(27, 168, 161);
  color: white;
  font-size: 16px;
}
</style>
