<script setup lang="ts">
import FileListDialog from "../../../../template-scripts/src/media/FileListDialog.vue";
import { baseUrl, assetsUrl } from "@/setting";

const props = defineProps<{
  isOpen: boolean;
  isHttps: boolean;
  isEditingMapObject?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  preview: [filename: string, id: string];
  insert: [markdown: string];
  deleteRequest: [id: string];
  message: [text: string];
}>();
</script>

<template>
  <FileListDialog
    v-bind="props"
    :baseUrl="baseUrl"
    :assetsUrl="assetsUrl"
    @close="emit('close')"
    @preview="(name, id) => emit('preview', name, id)"
    @insert="emit('insert', $event)"
    @deleteRequest="emit('deleteRequest', $event)"
    @message="emit('message', $event)"
  />
</template>
