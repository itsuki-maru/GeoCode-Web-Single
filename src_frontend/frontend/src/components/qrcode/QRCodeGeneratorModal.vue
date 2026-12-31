<script setup lang="ts">
import "../../../../template-scripts/src/common/modal-input-row.css";
import { ref, watch } from "vue";
import QRCode from "qrcode";
import BaseModal from "@/components/common/BaseModal.vue";
import ModalHeader from "../../../../template-scripts/src/common/ModalHeader.vue";

defineProps<{
  isOpen: boolean;
}>();

const emit = defineEmits<{
  close: [];
  message: [text: string];
}>();

const qrCodeText = ref("");
const isGenerateOk = ref(false);
const qrCodeCanvas = ref<HTMLCanvasElement | null>(null);
let generationId = 0;

watch(qrCodeText, async (text) => {
  const currentGenerationId = ++generationId;
  if (text === "") {
    isGenerateOk.value = false;
    clearQRCode();
    return;
  }

  try {
    await generateQRCode(text);
    if (currentGenerationId === generationId) {
      isGenerateOk.value = true;
    }
  } catch (error) {
    console.error(error);
    if (currentGenerationId === generationId) {
      clearQRCode();
      isGenerateOk.value = false;
      emit("message", "QRコードを生成できませんでした。");
    }
  }
});

async function generateQRCode(text: string): Promise<void> {
  const canvas = qrCodeCanvas.value;
  if (canvas === null) {
    throw new Error("QR code canvas is not mounted.");
  }

  await QRCode.toCanvas(canvas, text, {
    width: 128,
    margin: 0,
    errorCorrectionLevel: "H",
    color: {
      dark: "#000000",
      light: "#ffffff",
    },
  });
}

function clearQRCode(): void {
  const canvas = qrCodeCanvas.value;
  if (canvas !== null) {
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }
}

function saveQRCode(): void {
  const canvas = qrCodeCanvas.value;
  if (canvas !== null && isGenerateOk.value) {
    const imageUrl = canvas.toDataURL("image/png");
    const link = document.createElement("a");
    link.download = "qrcode.png";
    link.href = imageUrl;
    link.click();
  }
}
</script>

<template>
  <BaseModal :isOpen="isOpen" @close="emit('close')">
    <div class="qrcode-content">
      <ModalHeader title="QRコード生成" @close="emit('close')" />
      <canvas
        v-show="isGenerateOk"
        ref="qrCodeCanvas"
        class="qrcode"
        width="128"
        height="128"
      ></canvas>
      <div class="modal-input-row">
        <input
          type="text"
          maxlength="150"
          title=""
          placeholder="文字列を入力"
          class="input-textbox"
          required
          v-model="qrCodeText"
        />
        <button v-if="isGenerateOk" type="button" @click="saveQRCode()">保存</button>
      </div>
    </div>
  </BaseModal>
</template>

<style scoped>
.qrcode-content {
  width: max(360px, 30vw);
  max-width: calc(100vw - 64px);
}

.qrcode {
  display: block;
  margin: 0 auto 16px;
}

@media (orientation: portrait) {
  .qrcode-content {
    width: 560px;
  }
}
</style>
