<script lang="ts">
export type LiveMapGroup = { id: string; name: string };
</script>

<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import BaseModal from "@/components/common/BaseModal.vue";
import { createRandomUuid } from "../../../../template-scripts/src/random-uuid";

const props = defineProps<{
  groups: LiveMapGroup[];
  memberCounts: ReadonlyMap<string, number>;
  saveLabel: string;
}>();
const emit = defineEmits<{ apply: [groups: LiveMapGroup[]]; close: [] }>();
const draft = ref(props.groups.map((group) => ({ ...group })));
const error = ref("");
const unassignedCount = computed(() => {
  const retained = new Set(draft.value.map((group) => group.id));
  return props.groups.reduce(
    (sum, group) => sum + (retained.has(group.id) ? 0 : (props.memberCounts.get(group.id) ?? 0)),
    0,
  );
});

async function addGroup() {
  try {
    const id = createRandomUuid();
    draft.value.push({ id, name: "" });
    await nextTick();
    document.getElementById(`live-group-name-${id}`)?.focus();
  } catch {
    error.value = "グループIDを作成できませんでした。対応ブラウザーで開いてください。";
  }
}

function apply() {
  const groups = draft.value.map(({ id, name }) => ({ id, name: name.trim() }));
  const names = new Set<string>();
  for (const group of groups) {
    if (!group.name || [...group.name].length > 100) {
      error.value = "グループ名は1〜100文字で入力してください。";
    } else if (names.has(group.name)) {
      error.value = "同じグループ名があります。別の名前を入力してください。";
    } else {
      names.add(group.name);
      continue;
    }
    document.getElementById(`live-group-name-${group.id}`)?.focus();
    return;
  }
  emit("apply", groups);
}
</script>

<template>
  <BaseModal is-open title-id="live-groups-title" @close="emit('close')">
    <h2 id="live-groups-title">グループを管理</h2>
    <p>適用後、アカウント一覧で所属を選び、「{{ saveLabel }}」で保存します。</p>
    <form @submit.prevent="apply">
      <div v-if="draft.length" class="group-list">
        <span class="field-label">グループ名</span>
        <div v-for="(group, index) in draft" :key="group.id" class="group-row">
          <input
            :id="`live-group-name-${group.id}`"
            v-model="group.name"
            type="text"
            :aria-label="`グループ名（${index + 1}件目）`"
            @input="error = ''"
          />
          <span class="member-count">所属 {{ memberCounts.get(group.id) ?? 0 }}件</span>
          <button
            type="button"
            class="button-secondary"
            :aria-label="`${group.name || 'グループ'}を削除`"
            @click="
              draft.splice(index, 1);
              error = '';
            "
          >
            削除
          </button>
        </div>
      </div>
      <button type="button" class="button-secondary" @click="addGroup">グループを追加</button>
      <p v-if="unassignedCount" class="group-note" role="status">
        グループの削除により、所属する{{ unassignedCount }}件は未所属になります。
      </p>
      <p v-if="error" class="group-error" role="alert">{{ error }}</p>
      <div class="button-row group-actions">
        <button type="button" class="button-secondary" @click="emit('close')">キャンセル</button>
        <button type="submit" class="button-primary">適用</button>
      </div>
    </form>
  </BaseModal>
</template>

<style scoped>
.group-list {
  display: grid;
  gap: 8px;
  margin-bottom: 12px;
}
.group-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
}
.member-count {
  color: var(--admin-text-muted);
  font-size: 0.85rem;
}
.group-actions,
.group-note,
.group-error {
  margin-top: 1rem;
}
.group-error {
  color: var(--admin-danger);
}
</style>
