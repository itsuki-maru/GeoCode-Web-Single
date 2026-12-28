<script setup lang="ts">
import CommonFormsModal from "@/components/map-object/CommonFormsModal.vue";
import { ref, computed, watch } from "vue";
import type { LayersData, QueryForm } from "@/interface";
import { baseUrl, assetsUrl } from "@/setting";
import { useWindowSize } from "@/composables/useWindowSize";

const commonFormsOpen = ref(false);

const props = defineProps<{
  portableRecords?: boolean;
  portableRecordsBlocked?: boolean;
  attributeSearchActive?: boolean;
  activeLayer: string;
  masterLayerId: string;
  layerList: Map<string, LayersData>;
  isMasterLayer: boolean;
  isHttpsProtocol: boolean;
  mapObjectQueryFormData: QueryForm;
}>();

const emit = defineEmits<{
  advancedSearch: [];
  newLayer: [];
  imageUpload: [];
  imageList: [];
  qrCode: [];
  onetimeSetting: [];
  fullScreenMap: [];
  printMap: [];
  exportJson: [];
  importJson: [];
  reloadMap: [url: string, absolute: boolean];
  layerList: [];
  mapObjectSearch: [query: QueryForm, reset: boolean];
  "update:mapObjectQueryFormData": [query: QueryForm];
  "update:activeLayer": [id: string];
}>();

const mapObjectQueryFormData = ref<QueryForm>({ ...props.mapObjectQueryFormData });
const { width, height } = useWindowSize();
const isPortrait = computed((): boolean => height.value >= width.value);
let suppressNextWatchSearch = false;

const isSameQuery = (a: QueryForm, b: QueryForm): boolean => {
  return a.query1 === b.query1 && a.query2 === b.query2;
};

const onMapObjectSearch = (reset: boolean = false): void => {
  if (reset) {
    suppressNextWatchSearch = true;
    mapObjectQueryFormData.value = { query1: "", query2: "" };
  }
  emit("mapObjectSearch", { ...mapObjectQueryFormData.value }, reset);
};

watch(
  () => props.mapObjectQueryFormData,
  (query) => {
    if (isSameQuery(query, mapObjectQueryFormData.value)) return;
    suppressNextWatchSearch = true;
    mapObjectQueryFormData.value = { ...query };
  },
);

watch(
  mapObjectQueryFormData,
  () => {
    emit("update:mapObjectQueryFormData", { ...mapObjectQueryFormData.value });
    if (suppressNextWatchSearch) {
      suppressNextWatchSearch = false;
      return;
    }
    onMapObjectSearch();
  },
  { deep: true },
);

watch(
  isPortrait,
  (portrait) => {
    if (!portrait || mapObjectQueryFormData.value.query2 === "") return;
    mapObjectQueryFormData.value.query2 = "";
  },
  { immediate: true },
);

const selectedLayer = computed({
  get: () => props.activeLayer,
  set: (val: string) => emit("update:activeLayer", val),
});

function confirmPortableRecords(event: MouseEvent): void {
  if (
    props.portableRecordsBlocked ||
    !window.confirm(
      "添付を含む記録の持ち運び画面に移動します。未保存のメモや編集中の内容は失われます。移動しますか？",
    )
  ) {
    event.preventDefault();
  }
}

defineExpose({ mapObjectQueryFormData, onMapObjectSearch });
</script>

<template>
  <div class="header-btn-zone">
    <div class="left-btn-header-zone">
      <button
        @click="emit('newLayer')"
        class="btn-head-image"
        title="新規レイヤの追加&#10;マーカーを保存するグループを作成します。"
      >
        <img
          :src="`${assetsUrl}layer_add_combined_24.png`"
          class="btn-img"
          alt="layer_add_combined_24.png"
        />
      </button>
      <button
        @click="emit('imageUpload')"
        class="btn-head-image"
        title="ファイルの追加&#10;画像・動画・PDF・3D空間（SPZ・GLB）を登録できます。"
      >
        <img
          :src="`${assetsUrl}smartphone_line24.png`"
          class="btn-img"
          alt="smartphone_line24.png"
        />
      </button>
      <button
        @click="emit('imageList')"
        class="btn-head-image"
        title="ファイル一覧&#10;登録した画像・動画・PDF・3D空間を検索・プレビューできます。"
      >
        <img :src="`${assetsUrl}documents_line24.png`" class="btn-img" alt="documents_line24.png" />
      </button>
      <button
        @click="emit('qrCode')"
        class="btn-head-image"
        title="QRコード生成&#10;文字列からQRコードを生成します。"
      >
        <img
          :src="`${assetsUrl}code_reader_line24.png`"
          class="btn-img"
          alt="code_reader_line24.png"
        />
      </button>
      <button @click="emit('onetimeSetting')" class="btn-head-image" title="共有マップ一覧">
        <img :src="`${assetsUrl}family_line24.png`" class="btn-img" alt="family_line24.png" />
      </button>
      <button @click="emit('fullScreenMap')" class="btn-head-image" title="フルスクリーンマップ">
        <img
          :src="`${assetsUrl}new_window_fill24.png`"
          class="btn-img"
          alt="new_window_fill24.png"
        />
      </button>
      <button
        @click="emit('exportJson')"
        class="btn-head-image"
        title="JSONエクスポート&#10;レイヤ・フォーム・登録履歴を出力します。version 3形式（20MiBまで）です。画像は参照のみです。"
      >
        <img :src="`${assetsUrl}download_24.png`" class="btn-img" alt="download_24.png" />
      </button>
      <button
        @click="emit('importJson')"
        class="btn-head-image"
        title="インポート&#10;マーカーやレイヤ情報をインポートします。"
      >
        <img :src="`${assetsUrl}upload_24.png`" class="btn-img" alt="upload_24.png" />
      </button>
      <a
        v-if="portableRecords === true"
        class="btn-head-image"
        :href="portableRecordsBlocked ? undefined : `${baseUrl || ''}/file/portable`"
        target="_self"
        :aria-disabled="portableRecordsBlocked"
        aria-label="添付を含む記録の持ち運び"
        title="添付を含む記録の持ち運び&#10;記録と添付ファイルをまとめて書き出し・取り込みできます。"
        @click="confirmPortableRecords"
      >
        <svg
          class="btn-img"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
          <rect x="2" y="6" width="20" height="15" rx="2" />
          <path d="M7 11h10l-2-2m2 7H7l2 2" />
        </svg>
      </a>
      <button
        type="button"
        @click="emit('printMap')"
        class="btn-head-image"
        title="地図を印刷（Ctrl+P / ⌘P）"
        aria-keyshortcuts="Control+p Meta+p"
        aria-label="地図を印刷"
      >
        <img :src="`${assetsUrl}print_24.png`" class="btn-img" alt="" />
      </button>
      <button
        type="button"
        class="btn-head-image"
        title="共通フォーム作成・管理"
        @click="commonFormsOpen = true"
      >
        <img :src="`${assetsUrl}form_24.png`" class="btn-img" alt="共通フォーム作成・管理" />
      </button>
    </div>
    <div class="right-btn-header-zone" role="search" aria-label="地図オブジェクト検索">
      <input
        type="text"
        name="map-object-search-query-1"
        autocomplete="off"
        aria-label="検索ワード1"
        maxlength="15"
        title="15字以内で入力してください。"
        :placeholder="isPortrait ? '検索ワード' : '検索ワード1'"
        id="search-textbox1"
        class="search-box"
        required
        v-model="mapObjectQueryFormData.query1"
      />
      <input
        v-show="!isPortrait"
        type="text"
        name="map-object-search-query-2"
        autocomplete="off"
        aria-label="検索ワード2"
        maxlength="15"
        title="15字以内で入力してください。"
        placeholder="検索ワード2"
        id="search-textbox2"
        class="search-box"
        required
        v-model="mapObjectQueryFormData.query2"
      />
      <button
        type="button"
        class="btn-head-image-search advanced-search-button"
        :title="attributeSearchActive ? '詳しい検索と色分け（適用中）' : '詳しい検索と色分け'"
        aria-label="詳しい検索と色分け"
        :aria-pressed="!!attributeSearchActive"
        @click="emit('advancedSearch')"
      >
        <img :src="`${assetsUrl}search_fill24.png`" class="btn-img" alt="" />
      </button>
      <button
        v-if="isMasterLayer"
        @click="emit('reloadMap', `${baseUrl}/map?layer=${activeLayer}&is_master=true`, true)"
        class="btn-head-image-search"
        title="リロード&#10;検索結果や地図の状態をリセットします。"
      >
        <img :src="`${assetsUrl}update_fill24.png`" class="btn-img" alt="update_fill24.png" />
      </button>
      <button
        v-if="!isMasterLayer"
        @click="emit('reloadMap', `${baseUrl}/map?layer=${activeLayer}&is_master=false`, true)"
        class="btn-head-image-search"
        title="リロード&#10;検索結果や地図の状態をリセットします。"
      >
        <img :src="`${assetsUrl}update_fill24.png`" class="btn-img" alt="update_fill24.png" />
      </button>
      <button
        @click="emit('layerList')"
        class="btn-head-image-search"
        title="レイヤ一覧&#10;作成したレイヤ一覧を確認したり、マーカーを変更したりできます。"
      >
        <img :src="`${assetsUrl}layer_add_24.png`" class="btn-img" alt="layer_add_24.png" />
      </button>
      <select
        class="select-elm"
        id="layer-select-elm"
        title="レイヤ変更&#10;表示するレイヤを変更します。"
        v-model="selectedLayer"
      >
        <option v-for="[id, obj] in layerList" :key="id" :value="obj.id">
          {{ obj.name }}
        </option>
      </select>
    </div>
  </div>
  <CommonFormsModal :isOpen="commonFormsOpen" @close="commonFormsOpen = false" />
</template>

<style scoped>
.btn-head-image-search[aria-pressed="true"] {
  border-color: #2165bb;
  background: #eaf2ff;
}

.header-btn-zone {
  display: flex;
  justify-content: space-between;
  margin-bottom: -7px;
}

.header-btn-zone a {
  text-align: center;
}

.btn-head-image {
  box-sizing: border-box;
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 53px;
  height: 40px;
  font-size: 16px;
  background: white;
  color: #000000;
  padding: 8px 5px;
  text-decoration: none;
  border: 1px;
  border-radius: 15px;
  transition: background-color 0.3s;
  margin-right: 10px;
  margin-left: 5px;
  text-align: center;
}

.btn-head-image:hover {
  background: rgb(192, 192, 192);
}

.btn-head-image[aria-disabled="true"] {
  cursor: not-allowed;
  opacity: 0.5;
}

.btn-head-image-search {
  box-sizing: border-box;
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  font-size: 16px;
  background: white;
  color: #000000;
  padding: 8px 5px;
  text-decoration: none;
  border: 1px;
  border-radius: 15px;
  transition: background-color 0.3s;
  margin-right: 10px;
  margin-left: 5px;
  text-align: center;
}

.btn-head-image-search:hover {
  background: rgb(192, 192, 192);
}

.btn-img {
  display: block;
  border: none;
  box-shadow: none;
  width: 24px;
}
.left-btn-header-zone {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
  justify-content: flex-start;
  overflow-x: auto;
  overflow-y: hidden;
  white-space: nowrap;
}

.right-btn-header-zone {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  width: max-content;
  /* 狭い画面でも左のボタン1個（幅53px・左右余白15px）を操作できるようにする。 */
  max-width: calc(100% - 68px);
  overflow-x: auto;
  overflow-y: hidden;
}

.right-btn-header-zone .select-elm {
  box-sizing: border-box;
  flex: 0 0 auto;
  width: auto;
  max-width: 130px;
  height: 40px;
  overflow-x: hidden;
  font-size: 16px;
  background: white;
  color: #000000;
  padding: 8px 5px;
  text-decoration: none;
  border: 1px;
  border-radius: 15px;
  transition: background-color 0.3s;
  margin-right: 10px;
  margin-left: 5px;
  text-align: center;
}

.select-elm:hover {
  background: rgb(236, 236, 236);
}

.search-box {
  box-sizing: border-box;
  flex: 0 0 150px;
  font-size: 18px;
  width: 150px;
  height: 40px;
  text-align: center;
  border-radius: 11px;
  margin-right: 10px;
}

.search-box:focus {
  outline: none;
  border-color: #007bff;
  box-shadow: 0 0 5px rgba(0, 123, 255, 0.5);
}

@media (orientation: portrait) {
  .header-btn-zone {
    align-items: flex-start;
    margin-bottom: 0;
  }

  .left-btn-header-zone {
    padding-bottom: 7px;
  }
}

@media (max-width: 1400px) {
  .search-box {
    width: clamp(100px, 10vw, 150px);
    flex-basis: clamp(100px, 10vw, 150px);
    margin-right: 6px;
  }
}
</style>
