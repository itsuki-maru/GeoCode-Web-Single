<script setup lang="ts">
import BaseModal from "./BaseModal.vue";
import ModalHeader from "../../../../template-scripts/src/common/ModalHeader.vue";

const props = withDefaults(
  defineProps<{
    isOpen: boolean;
    message: string;
    confirmLabel?: string;
    zIndex?: number;
    busy?: boolean;
  }>(),
  { zIndex: 30, busy: false },
);

const emit = defineEmits<{
  close: [];
  confirm: [];
}>();
</script>

<template>
  <BaseModal
    class="scrollable-modal"
    :isOpen="isOpen"
    :zIndex="zIndex"
    :closeOnOverlayClick="!busy"
    @close="!props.busy && emit('close')"
  >
    <div class="message-modal-content">
      <ModalHeader
        title="メッセージ"
        wrap-when-narrow
        :close-disabled="busy"
        @close="emit('close')"
      />
      <div class="input-text-zone">
        <p>
          <strong>{{ message }}</strong>
        </p>
      </div>
      <div v-if="confirmLabel" class="message-actions">
        <button type="button" :disabled="busy" @click="emit('confirm')">
          {{ confirmLabel }}
        </button>
      </div>
    </div>
  </BaseModal>
</template>

<style scoped>
.message-modal-content {
  width: max(16em, 30vw);
  max-width: calc(100vw - 64px);
  overflow-wrap: anywhere;
  text-align: center;
}

.input-text-zone {
  padding-block: 12px;
}

.input-text-zone p {
  margin: 0;
}

.message-actions {
  margin-top: 16px;
}

@media (orientation: portrait) {
  .message-modal-content {
    box-sizing: border-box;
    width: min(calc(100vw - 64px), 560px);
  }
}
</style>
