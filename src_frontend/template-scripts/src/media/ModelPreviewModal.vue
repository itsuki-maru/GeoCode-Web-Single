<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from "vue";
import { mountModelPreview } from "../viewer/preview";

const props = defineProps<{ filename: string; baseUrl: string }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>();
let dispose: (() => void) | undefined;

onMounted(() => {
  dispose = mountModelPreview(dialog.value!, props.filename, props.baseUrl, () => emit("close"));
});
onBeforeUnmount(() => dispose?.());
</script>

<template>
  <dialog ref="dialog"></dialog>
</template>
