<script setup lang="ts">
withDefaults(defineProps<{ allowed: boolean; offLabel?: string }>(), { offLabel: "禁止" });
</script>

<template>
  <button type="button" class="policy-switch" role="switch" :aria-checked="allowed">
    <span class="switch-label">{{ allowed ? "許可" : offLabel }}</span>
    <span class="switch-track" aria-hidden="true"></span>
  </button>
</template>

<style scoped>
button.policy-switch {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  box-shadow: none;
  color: inherit;
  font: inherit;
}
.policy-switch:focus-visible {
  outline: 2px solid #396cd8;
  outline-offset: 2px;
}
.switch-label {
  min-width: var(--switch-label-width, 2em);
  text-align: left;
}
/* ユーザー設定の2段階認証スイッチと同じサイズ・配色。 */
.switch-track {
  position: relative;
  width: 56px;
  height: 32px;
  border-radius: 16px;
  background: #ddd;
}
.switch-track::before {
  content: "";
  position: absolute;
  top: 4px;
  left: 4px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: white;
}
.policy-switch[aria-checked="true"] .switch-track {
  background: #dbeafe;
}
.policy-switch[aria-checked="true"] .switch-track::before {
  transform: translateX(100%);
  background: blue;
}
</style>
