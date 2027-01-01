<script setup lang="ts">
import BaseModal from "./BaseModal.vue";
import ModalHeader from "../../../../template-scripts/src/common/ModalHeader.vue";

defineProps<{
  isOpen: boolean;
  title: string;
  message: string;
}>();

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();
</script>

<template>
  <BaseModal class="scrollable-modal" :isOpen="isOpen" :zIndex="2" @close="emit('cancel')">
    <div class="confirm-modal-content">
      <ModalHeader :title="title" wrap-when-narrow @close="emit('cancel')" />
      <div class="input-text-zone">
        <p>
          <strong>{{ message }}</strong>
        </p>
      </div>
      <div class="btn-zone">
        <button @click="emit('confirm')">削除</button>
      </div>
    </div>
  </BaseModal>
</template>

<style scoped>
.confirm-modal-content {
  width: max(16em, 20vw);
  max-width: calc(100vw - 64px);
  overflow-wrap: anywhere;
}

.input-text-zone {
  text-align: center;
}

.btn-zone {
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}

@media (orientation: portrait) {
  .confirm-modal-content {
    box-sizing: border-box;
    width: min(calc(100vw - 64px), 480px);
  }
}
</style>
