<script setup lang="ts">
defineProps<{
  /** 折り返し位置を指定する場合は、語句ごとに分けて渡す。 */
  title: string | string[];
  titleId?: string;
  mobile?: boolean;
  inlineWhenFits?: boolean;
  wrapWhenNarrow?: boolean;
  closeDisabled?: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();
</script>

<template>
  <header
    class="modal-header"
    :class="{
      'mobile-modal-header': mobile,
      'mobile-inline-header': mobile && inlineWhenFits,
      'wrap-when-narrow': wrapWhenNarrow,
    }"
  >
    <h2 :id="titleId" class="modal-h2">
      <template v-if="Array.isArray(title)">
        <span v-for="part in title" :key="part">{{ part }}</span>
      </template>
      <template v-else>{{ title }}</template>
    </h2>
    <slot>
      <button
        type="button"
        class="modal-close-button compact-modal-close"
        :disabled="closeDisabled"
        @click="emit('close')"
      >
        閉じる
      </button>
    </slot>
  </header>
</template>

<style scoped>
.modal-header {
  display: grid;
  /* 閉じるボタンの幅と同じスペースを左にも確保し、見出しをモーダルの中央に置く。 */
  grid-template-columns: minmax(0, 6.25em) minmax(0, 1fr) minmax(0, 6.25em);
  align-items: center;
  flex-shrink: 0;
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: solid 2px #acacac;
}

.modal-h2 {
  grid-area: 1 / 2;
  margin: 0;
  border: 0;
  text-align: center;
  text-wrap: balance;
  overflow-wrap: anywhere;
}

.modal-h2 > span {
  display: inline-block;
}

.modal-close-button,
.modal-header :slotted(button) {
  grid-area: 1 / 3;
  justify-self: end;
  align-self: start;
  margin: 0;
  white-space: nowrap;
}

/* 画面が広くても、幅の狭いダイアログでは見出しをボタンの下に置く。 */
.wrap-when-narrow {
  container-type: inline-size;
}

@container (width < 21em) {
  .wrap-when-narrow .modal-h2 {
    grid-area: 2 / 1 / auto / -1;
    margin-top: 8px;
  }
}

@media (max-width: 600px) {
  .modal-h2 {
    grid-area: 2 / 1 / auto / -1;
    margin-top: 8px;
    font-size: clamp(1.125rem, 5.5vw, 1.5rem);
  }

  .mobile-inline-header {
    container-type: inline-size;
    grid-template-columns: 4.75em minmax(0, 1fr) 4.75em;
  }

  /* ボタンと間隔を左右に確保し、中央に全角7文字分の幅が残るときは同じ段に置く。 */
  @container (min-width: 17em) {
    .mobile-inline-header .modal-h2 {
      grid-area: 1 / 2;
      margin-top: 0;
      font-size: clamp(1rem, 5cqi, 1.5rem);
      line-height: 1.25;
      line-break: strict;
    }
  }
}
</style>
