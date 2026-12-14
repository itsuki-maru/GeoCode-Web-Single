<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{
  label: string;
  title: string;
  enabled: boolean | undefined;
  reading: boolean;
  saving?: boolean;
  disabled?: boolean;
}>();
defineEmits<{ toggle: [] }>();

const status = computed(() => {
  if (props.reading) return "確認中";
  if (props.saving) return "保存中";
  if (props.enabled === undefined) return "未確認";
  return props.enabled ? "ON" : "OFF";
});
</script>

<template>
  <tr>
    <td class="mode">
      <strong>{{ label }}：{{ status }}</strong>
    </td>
    <td :title="title">
      <button
        v-if="enabled !== undefined"
        class="switch"
        type="button"
        role="switch"
        :aria-label="label"
        :aria-checked="enabled"
        :disabled="reading || saving || disabled"
        @click="$emit('toggle')"
      >
        <span class="base"></span>
        <span class="circle"></span>
      </button>
    </td>
  </tr>
</template>

<style scoped>
td {
  text-align: center;
}

.mode {
  font-size: 1em;
}

button.switch {
  display: block;
  position: relative;
  width: fit-content;
  margin-inline: auto;
  padding: 0;
  border: 0;
  background: transparent;
  box-shadow: none;
}

.switch:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.switch:focus-visible {
  outline: 2px solid #396cd8;
  outline-offset: 2px;
}

.base {
  display: block;
  width: 56px;
  border-radius: 16px;
  height: 32px;
  background-color: #ddd;
}

.circle {
  position: absolute;
  top: 4px;
  left: 4px;
  width: 24px;
  height: 24px;
  border-radius: 12px;
  background-color: white;
  transition: 0.5s;
}

.switch[aria-checked="true"] .base {
  background-color: rgb(219, 234, 254);
  transition: 0.5s;
}

.switch[aria-checked="true"] .circle {
  transform: translateX(100%);
  background-color: blue;
}
</style>
