<script setup lang="ts">
import FileUploadDialog from "../../../../template-scripts/src/media/FileUploadDialog.vue";
import type { UploadProgressState } from "@/interface";
import { isMP4, savedModelFormat } from "@/composables/useFileTypeCheck";
import { baseUrl } from "@/setting";

const props = defineProps<{
  isOpen: boolean;
  modelMode?: boolean;
  isEditingMapObject: boolean;
  isHttpsProtocol: boolean;
}>();

const emit = defineEmits<{
  close: [];
  uploaded: [markdownLink: string, uniqueFileName?: string];
  message: [text: string];
  showUploadedUrl: [url: string, uniqueFileName: string];
  uploadProgressChange: [progress: UploadProgressState];
}>();

async function handleUploaded(markdown: string, filename: string) {
  if (props.isEditingMapObject) {
    if (savedModelFormat(filename)) {
      emit("uploaded", markdown, filename);
      emit("message", "3D空間のリンクを挿入しました。変更を保存すると反映されます。");
    } else {
      emit("uploaded", markdown);
      emit("message", isMP4(filename) ? "動画のリンクを挿入しました。" : "画像を挿入しました。");
    }
    return;
  }
  if (props.isHttpsProtocol) {
    try {
      await navigator.clipboard.writeText(markdown);
      emit("message", "アップロード完了。リンクをクリップボードにコピーしました。");
      return;
    } catch {
      // クリップボードの使用が許可されていなければ手動コピーを案内する。
    }
  }
  emit("showUploadedUrl", markdown, filename);
}
</script>

<template>
  <FileUploadDialog
    :isOpen="props.isOpen"
    :isEditingMapObject="props.isEditingMapObject"
    :modelMode="props.modelMode"
    :baseUrl="baseUrl"
    @close="emit('close')"
    @uploaded="handleUploaded"
    @message="emit('message', $event)"
    @uploadProgressChange="emit('uploadProgressChange', $event)"
  />
</template>
