<script setup lang="ts">
import FileUploadDialog from "../../../../template-scripts/src/media/FileUploadDialog.vue";
import type { UploadProgressState } from "@/interface";
import { baseUrl } from "@/settingMobile";

const props = defineProps<{
  isOpen: boolean;
  modelMode?: boolean;
  isEditingMapObject: boolean;
}>();

const emit = defineEmits<{
  close: [];
  uploaded: [markdownLink: string, uniqueFileName: string];
  message: [text: string];
  uploadProgressChange: [progress: UploadProgressState];
}>();
</script>

<template>
  <FileUploadDialog
    :isOpen="props.isOpen"
    :isEditingMapObject="props.isEditingMapObject"
    :modelMode="props.modelMode"
    mobile
    :baseUrl="baseUrl"
    @close="emit('close')"
    @uploaded="(link, filename) => emit('uploaded', link, filename)"
    @message="emit('message', $event)"
    @uploadProgressChange="emit('uploadProgressChange', $event)"
  />
</template>
