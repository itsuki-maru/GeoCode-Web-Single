<script setup lang="ts">
import { ref, shallowRef, computed, watch, onBeforeUnmount } from "vue";
import type { Ref } from "vue";
import BaseModal from "@/components/common/BaseModal.vue";
import ModalHeader from "../../../../template-scripts/src/common/ModalHeader.vue";
import type { LayersData, ShareLayerCheckList } from "@/interface";
import { generateOnetimeMapUrl } from "@/router/urls";
import {
  shareSaveErrorMessage,
  type SharedUrlSummary,
} from "../../../../template-scripts/src/map/common/share-url";
import apiClient from "@/axiosClient";
import {
  isShareMapSnapshot,
  type ShareMapSnapshot,
} from "../../../../template-scripts/src/map/common/share-snapshot";

const props = defineProps<{
  isOpen: boolean;
  target?: SharedUrlSummary | null;
  layerList: Map<string, LayersData>;
  snapshot?: ShareMapSnapshot | null;
  zIndex?: number;
}>();

const emit = defineEmits<{
  close: [];
  generated: [
    url: string,
    uuid: string,
    updateUrl: boolean,
    expiration: string,
    backgroundReplaced: boolean,
  ];
  message: [text: string];
}>();

type MapShareLayerCheckList = Map<string, ShareLayerCheckList>;
const rows: Ref<MapShareLayerCheckList> = ref(new Map<string, ShareLayerCheckList>());
const durationMinutes = ref(60);
const shareLabel = ref("");
const sharePassword = ref("");
const includeShapes = ref(false);
const includeTileOverlays = ref(false);
const submitting = ref(false);
const snapshotMode = ref(false);
const frozenSnapshot = shallowRef<ShareMapSnapshot | null>(null);
const snapshotError = ref("");
let session = 0;

const initRows = (): void => {
  rows.value.clear();
  for (let [key, value] of props.layerList) {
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
    frozenSnapshot.value = null;
    if (!open) return;
    shareLabel.value = props.target?.label ?? "";
    durationMinutes.value = 60;
    sharePassword.value = "";
    includeShapes.value = false;
    includeTileOverlays.value = false;
    submitting.value = false;
    initRows();
    snapshotMode.value = props.snapshot != null;
    snapshotError.value = "";
    if (!snapshotMode.value) return;
    if (isShareMapSnapshot(props.snapshot)) {
      frozenSnapshot.value = props.snapshot;
    } else {
      snapshotError.value =
        "共有する地図を取得できませんでした。地図からもう一度共有してください。";
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  ++session;
});

const snapshotSummary = computed(() => {
  const snapshot = frozenSnapshot.value;
  if (!snapshot) return null;
  return {
    layers: Object.values(snapshot.layers).map((layer) => layer.layer_name),
    markers: Object.keys(snapshot.markers).length,
    shapes: snapshot.shapes.length,
    coloring: Boolean(snapshot.state.coloring),
    background: snapshot.tileServers[snapshot.state.tileServerId]?.label || "選択中の背景地図",
    tiles: snapshot.tileOverlays
      .filter((tile) => snapshot.state.overlays[tile.id])
      .map((tile) => tile.name),
    view: snapshot.state.view,
  };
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

    const snapshot = frozenSnapshot.value;
    if (snapshotMode.value && !snapshot) {
      emit("message", snapshotError.value);
      return;
    }
    const checkedLayers = snapshot ? Object.keys(snapshot.layers) : getCheckedLayersIds();

    if (!snapshot && checkedLayers.length === 0) {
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
      include_shapes: snapshot ? snapshot.shapes.length > 0 : includeShapes.value,
      include_tile_overlays: snapshot
        ? snapshot.tileOverlays.length > 0
        : includeTileOverlays.value,
      ...(snapshot ? { snapshot } : {}),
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
      response.data["background_replaced"] === true,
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
  <BaseModal
    :isOpen="isOpen"
    :zIndex="zIndex ?? 3"
    :close-on-overlay-click="false"
    @close="!submitting && emit('close')"
  >
    <div class="onetime-setting-content">
      <ModalHeader
        :title="
          target
            ? '共有マップの更新'
            : snapshotMode
              ? '現在の地図を共有する'
              : '共有マップの新規発行'
        "
        :close-disabled="submitting"
        @close="emit('close')"
      />
      <div class="setting-contents">
        <p v-if="target" class="update-summary">
          「{{ target.label ?? "未設定" }}」（{{
            target.is_snapshot ? "全画面地図" : "レイヤ選択"
          }}）の内容を、{{
            snapshotMode ? "現在の全画面地図" : "今回選択するレイヤ"
          }}で更新します。有効期限とパスワードも以下の設定に変更します。
        </p>
        <div class="setting-layout">
          <div class="setting-side-panel">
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
              <label for="minits" class="field-label">有効期限（分）</label>
              <input
                v-model="durationMinutes"
                type="number"
                step="10"
                class="input-minits"
                id="minits"
                :disabled="submitting"
              />
            </div>
            <div class="input-area-duration password-area">
              <label for="share-password" class="field-label">共有パスワード</label>
              <input
                v-model="sharePassword"
                type="text"
                name="share-password"
                spellcheck="false"
                maxlength="64"
                class="input-minits"
                id="share-password"
                placeholder="未入力で保護なし"
                :disabled="submitting"
              />
            </div>
            <div v-if="!snapshotMode" class="share-option-row">
              <label for="include-shapes" class="field-label">図形も共有する</label>
              <input
                v-model="includeShapes"
                type="checkbox"
                id="include-shapes"
                :disabled="submitting"
              />
            </div>
            <div v-if="!snapshotMode" class="share-option-row">
              <label for="include-tile-overlays" class="field-label"
                >重ねるタイルレイヤも共有する</label
              >
              <input
                v-model="includeTileOverlays"
                type="checkbox"
                id="include-tile-overlays"
                :disabled="submitting"
              />
            </div>
          </div>
          <div v-if="snapshotMode" class="setting-layer-panel snapshot-summary">
            <div class="layer-table-title">共有する地図の内容</div>
            <p v-if="snapshotError" role="alert">{{ snapshotError }}</p>
            <template v-if="snapshotSummary">
              <p>
                共有ボタンを押した時点の地図を保存します。絞り込みや検索で除外されたデータは含まれません。
              </p>
              <dl>
                <dt>共有対象</dt>
                <dd>
                  マーカー {{ snapshotSummary.markers }}件・図形 {{ snapshotSummary.shapes }}件
                </dd>
                <dt>色分け</dt>
                <dd>{{ snapshotSummary.coloring ? "あり" : "なし" }}</dd>
                <dt>背景地図</dt>
                <dd>{{ snapshotSummary.background }}</dd>
                <dt>地図の中心</dt>
                <dd>
                  {{ snapshotSummary.view.latitude.toFixed(6) }},
                  {{ snapshotSummary.view.longitude.toFixed(6) }}
                </dd>
                <dt>ズーム</dt>
                <dd>{{ snapshotSummary.view.zoom }}</dd>
                <dt>表示中の重ねるタイルレイヤ</dt>
                <dd>{{ snapshotSummary.tiles.join("、") || "なし" }}</dd>
                <dt>選択中のレイヤグループ</dt>
                <dd>{{ snapshotSummary.layers.join("、") || "なし" }}</dd>
              </dl>
              <p>地図画面の外にある対象も含めます。背景地図やタイル画像は閲覧時に読み込みます。</p>
            </template>
          </div>
          <div v-else class="setting-layer-panel">
            <div class="layer-table-title">共有するレイヤ</div>
            <div class="table-sticky-layerlist">
              <table>
                <thead>
                  <tr>
                    <th>LayerName</th>
                    <th>Share</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="[id, layer] in rows" :key="id">
                    <td>{{ layer.layerName }}</td>
                    <td style="text-align: center">
                      <input
                        type="checkbox"
                        :name="layer.layerName"
                        v-model="layer.checked"
                        :id="`checkedLayer-${layer.id}`"
                        :disabled="submitting"
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
      <div class="btn-zone">
        <button
          class="share-submit"
          :disabled="submitting || !!snapshotError"
          @click="genOnetimeMapUrl()"
        >
          {{ target ? "更新" : "新規発行" }}
        </button>
      </div>
    </div>
  </BaseModal>
</template>

<style scoped>
.onetime-setting-content {
  display: flex;
  flex-direction: column;
  width: min(78vw, 980px);
  max-width: calc(100vw - 64px);
  max-height: calc(100dvh - 64px);
}

.setting-contents {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.setting-layout {
  display: grid;
  grid-template-columns: minmax(280px, 340px) minmax(0, 1fr);
  gap: 22px;
  align-items: start;
}

.setting-side-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.setting-layer-panel {
  min-width: 0;
}

.snapshot-summary {
  padding: 12px 16px;
  border: 1px solid #c9d8ea;
  border-radius: 10px;
  background: #f4f8fc;
  overflow-wrap: anywhere;
}

.snapshot-summary p {
  font-size: 14px;
  line-height: 1.6;
}

.snapshot-summary dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px 14px;
  font-size: 14px;
}

.snapshot-summary dt {
  font-weight: 600;
}

.snapshot-summary dd {
  margin: 0;
}

.snapshot-summary [role="alert"] {
  color: #b91c1c;
}

.layer-table-title {
  font-size: 16px;
  font-weight: 600;
  margin-bottom: 10px;
}

.input-area-duration {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}

.field-label {
  font-size: 16px;
}

.input-minits {
  font-size: 16px;
  text-align: center;
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid #c5cfdb;
  border-radius: 10px;
}

.password-area {
  margin-top: 0;
}

#share-password {
  text-align: center;
}

.share-option-row {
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
  width: 100%;
}

.table-sticky-layerlist {
  display: block;
  overflow-y: auto;
  height: 46vh;
  border: 1px solid #d6dce5;
  border-radius: 10px;
  background: white;
}

.table-sticky-layerlist thead th {
  position: sticky;
  top: 0;
  width: 100%;
  z-index: 1;
  background: rgb(44, 52, 78);
  color: whitesmoke;
}

.table-sticky-layerlist table tbody tr:hover {
  background-color: #69a5b8;
}

.update-summary {
  margin-top: 0;
  overflow-wrap: anywhere;
}

.btn-zone {
  flex-shrink: 0;
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 900px) {
  .onetime-setting-content {
    width: min(88vw, 720px);
  }

  .setting-layout {
    grid-template-columns: 1fr;
  }

  .table-sticky-layerlist {
    height: 34vh;
  }
}
</style>
