<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from "vue";
import type { ShareLayerCheckList, LayersData } from "@/interface";
import BaseModal from "@/components/common/BaseModal.vue";
import ModalHeader from "../../../../template-scripts/src/common/ModalHeader.vue";
import { generateOnetimeMapUrl } from "@/router/urls";
import {
  shareSaveErrorMessage,
  type SharedUrlSummary,
} from "../../../../template-scripts/src/map/common/share-url";
import apiClient from "@/axiosClient";

const props = defineProps<{
  isOpen: boolean;
  target?: SharedUrlSummary | null;
  layerList: Map<string, LayersData>;
}>();

const emit = defineEmits<{
  close: [];
  generated: [url: string, uuid: string, updateUrl: boolean, expiration: string];
  message: [text: string];
}>();

type MapShareLayerCheckList = Map<string, ShareLayerCheckList>;
const rows = ref<MapShareLayerCheckList>(new Map());
const durationMinutes = ref(60);
const shareLabel = ref("");
const sharePassword = ref("");
const includeShapes = ref(false);
const includeTileOverlays = ref(false);

const submitting = ref(false);
let session = 0;

const initRows = (): void => {
  rows.value.clear();
  for (const [key, value] of props.layerList) {
    rows.value.set(key, {
      id: value.id,
      layerName: value.name,
      checked: false,
    });
  }
};

watch(
  () => props.isOpen,
  (open) => {
    ++session;
    if (!open) return;
    shareLabel.value = props.target?.label ?? "";
    durationMinutes.value = 60;
    sharePassword.value = "";
    includeShapes.value = false;
    includeTileOverlays.value = false;
    submitting.value = false;
    initRows();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  ++session;
});

const getCheckedLayersIds = () => {
  return Array.from(rows.value.values())
    .filter((row) => row.checked)
    .map((row) => row.id);
};

const genOnetimeMapUrl = async (): Promise<void> => {
  if (!props.isOpen || submitting.value) return;
  const requestSession = session;
  try {
    if (Number.isInteger(durationMinutes.value) === false) {
      emit("message", "数値を入力してください。");
      return;
    }
    if (durationMinutes.value < 10) {
      emit("message", "10分以上の設定が必要です。");
      return;
    }

    const checkedLayers = getCheckedLayersIds();
    if (checkedLayers.length === 0) {
      emit("message", "レイヤが選択されていません。");
      return;
    }

    const label = shareLabel.value.trim() || null;
    if (!props.target && !label) {
      emit("message", "ラベルを入力してください。");
      return;
    }
    const payload = {
      minutes: durationMinutes.value,
      layers: checkedLayers,
      update_url: Boolean(props.target),
      ...(props.target ? { target_id: props.target.id } : {}),
      label,
      share_password: sharePassword.value,
      include_shapes: includeShapes.value,
      include_tile_overlays: includeTileOverlays.value,
    };

    submitting.value = true;
    const response = await apiClient.post(generateOnetimeMapUrl, payload);

    if (requestSession !== session || !props.isOpen) return;
    emit(
      "generated",
      new URL(response.data["url"], window.location.origin).href,
      response.data["id"],
      Boolean(props.target),
      response.data["expiration"],
    );
  } catch (error) {
    if (requestSession !== session || !props.isOpen) return;
    emit("message", shareSaveErrorMessage(error, Boolean(props.target)));
  } finally {
    if (requestSession === session) submitting.value = false;
  }
};
</script>

<template>
  <BaseModal :isOpen="isOpen" :close-on-overlay-click="false" @close="!submitting && emit('close')">
    <div class="share-settings">
      <ModalHeader
        mobile
        inline-when-fits
        :title="target ? '共有マップの更新' : ['共有マップの', '新規発行']"
        :close-disabled="submitting"
        @close="emit('close')"
      />
      <div class="setting-contents">
        <p v-if="target" class="update-summary">
          「{{ target.label ?? "未設定" }}」（{{
            target.is_snapshot ? "全画面地図" : "レイヤ選択"
          }}）の内容を、今回選択するレイヤで更新します。有効期限とパスワードも以下の設定に変更します。
        </p>
        <div class="input-area-duration">
          <label class="field-label" for="share-label">{{
            target ? "ラベル" : "ラベル（必須）"
          }}</label>
          <input
            id="share-label"
            class="input-minits"
            type="text"
            v-model="shareLabel"
            :required="!target"
            :disabled="submitting"
            :placeholder="target?.label === null ? '未設定' : undefined"
          />
        </div>
        <div class="input-area-duration">
          <label for="minits" style="font-size: 16px">有効期限（分）</label>
          <input
            v-model="durationMinutes"
            type="number"
            step="10"
            class="input-minits"
            :disabled="submitting"
            id="minits"
          />
        </div>
        <div class="input-area-duration password-area">
          <label for="share-password" style="font-size: 16px">共有パスワード</label>
          <input
            v-model="sharePassword"
            type="text"
            name="share-password"
            spellcheck="false"
            maxlength="64"
            class="input-minits"
            :disabled="submitting"
            id="share-password"
            placeholder="未入力で保護なし"
          />
        </div>
        <div class="share-option-row">
          <label for="include-shapes" style="font-size: 16px">図形も共有する</label>
          <input
            v-model="includeShapes"
            type="checkbox"
            :disabled="submitting"
            id="include-shapes"
          />
        </div>
        <div class="share-option-row">
          <label for="include-tile-overlays" style="font-size: 16px"
            >重ねるタイルレイヤも共有する</label
          >
          <input
            v-model="includeTileOverlays"
            type="checkbox"
            :disabled="submitting"
            id="include-tile-overlays"
          />
        </div>
        <div class="table-sticky-layerlist">
          <table>
            <thead>
              <tr>
                <th id="copied-msg">LayerName</th>
                <th>Share</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="[id, layer] in rows" :key="id">
                <td>{{ layer.layerName }}</td>
                <td style="text-align: center">
                  <input
                    type="checkbox"
                    :disabled="submitting"
                    :name="layer.layerName"
                    v-model="layer.checked"
                    :id="`checkedLayer-${layer.id}`"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div class="btn-zone">
        <button class="share-submit" :disabled="submitting" @click="genOnetimeMapUrl()">
          {{ target ? "更新" : "新規発行" }}
        </button>
      </div>
    </div>
  </BaseModal>
</template>

<style scoped>
.share-settings {
  display: flex;
  flex-direction: column;
  max-height: 80dvh;
}

.setting-contents {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.setting-contents > :first-child {
  margin-top: 0;
}

.input-area-duration {
  margin-top: 3%;
  margin-bottom: 3%;
  display: flex;
  justify-content: center;
}

.input-minits {
  font-size: 18px;
  text-align: center;
}

.password-area {
  margin-top: 0;
}

#share-password {
  text-align: center;
}

.share-option-row {
  margin-top: 0;
  margin-bottom: 3%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid #c5cfdb;
  border-radius: 10px;
  background: white;
}

.table-sticky-layerlist table {
  margin-top: 0;
}

.table-sticky-layerlist {
  display: block;
  overflow-y: auto;
  max-height: 28vh;
  max-height: 28dvh;
}

.table-sticky-layerlist thead th {
  position: sticky;
  top: 0;
  width: 100%;
  z-index: 1;
  background: rgb(44, 52, 78);
  color: whitesmoke;
}

.table-sticky-layerlist td {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 50px;
}

.input-area-duration {
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.input-minits {
  max-width: 100%;
  box-sizing: border-box;
}
.btn-zone {
  flex-shrink: 0;
  margin-top: 18px;
  display: flex;
  justify-content: flex-end;
}
.update-summary {
  overflow-wrap: anywhere;
}
</style>
