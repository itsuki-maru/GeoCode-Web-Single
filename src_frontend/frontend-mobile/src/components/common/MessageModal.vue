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
    :isOpen="isOpen"
    :zIndex="zIndex"
    :closeOnOverlayClick="!busy"
    @close="!props.busy && emit('close')"
  >
    <ModalHeader
      mobile
      inline-when-fits
      title="メッセージ"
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
  </BaseModal>
</template>

<style scoped>
.input-text-zone {
  padding-block: 12px;
  overflow-wrap: anywhere;
  text-align: center;
}

.input-text-zone p {
  margin: 0;
}

.message-actions {
  margin-top: 16px;
  text-align: center;
}
</style>
