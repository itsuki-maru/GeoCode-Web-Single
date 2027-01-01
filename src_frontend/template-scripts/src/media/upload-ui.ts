import { inspectSpzUpload } from "../spz-viewer/media";
import { inspectGlbUpload, modelFormat } from "./model";
import { convertMovToMp4, isMovFile } from "./mov";
import { uploadSizeError } from "./upload-limit";

interface Poster {
  blob: Blob;
  fileName: string;
}

type ModelSelection =
  | { file: File; kind: "spz"; version: number; numSplats: number }
  | { file: File; kind: "glb"; triangles: number; textures: number };

type Selection =
  | ModelSelection
  | { file: File; kind: "image"; resized: Blob }
  | { file: File; kind: "video"; poster?: Poster }
  | { file: File; kind: "pdf" };

export function isModelSelection(selection: Selection | null): selection is ModelSelection {
  return selection?.kind === "spz" || selection?.kind === "glb";
}

export function initialUploadState() {
  return {
    selection: null as Selection | null,
    conversion: null as { fileName: string; message: string; percent: number | null } | null,
    inspecting: false,
    isPrivate: undefined as boolean | undefined,
    checkingPrivacy: false,
    uploading: false,
    error: "",
  };
}

export function formatUploadSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KiB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

export function uploadPayload(selection: Selection) {
  const payload = new FormData();
  if (selection.kind === "image") {
    payload.append("upload_file", selection.resized, selection.file.name);
  } else {
    payload.append("upload_file", selection.file);
  }
  payload.append("asset_kind", selection.kind);
  if (selection.kind === "video" && selection.poster) {
    payload.append("poster_file", selection.poster.blob, selection.poster.fileName);
  }
  return payload;
}

export function uploadErrorMessage(error: unknown, model: boolean) {
  const response = (error as { response?: { status: number; data?: { error?: unknown } } })
    ?.response;
  const detail = response?.data?.error;
  if (response?.status === 413) {
    return typeof detail === "string"
      ? detail.replace(/^payload too large: /, "")
      : "ファイルがアップロード容量の上限を超えています。";
  }
  if (!model) {
    return "アップロードエラー。ファイルのサイズが大きすぎる、又はサポート対象外のファイルです。";
  }
  if (response && typeof detail === "string" && [400, 429].includes(response.status)) {
    return detail.replace(/^(validation error|too many requests): /, "");
  }
  if (response?.status === 429) return "ほかの3D空間を検査中です。時間をおいてお試しください。";
  return "3D空間をアップロードできませんでした。通信状況を確認して、もう一度お試しください。";
}

// Vue に依存しない選択処理。PC・モバイルでファイル選択と公開範囲確認の順序を揃える。
export function uploadSelection(
  state: ReturnType<typeof initialUploadState>,
  deps: {
    allowedTypes: readonly string[];
    resize: (file: File) => Promise<Blob>;
    poster: (file: File) => Promise<Poster>;
    readPrivacy: () => Promise<unknown>;
    progress: (fileName?: string, message?: string) => void;
    notify: (message: string) => void;
  },
) {
  let generation = 0;
  let preparing = false;
  let converter: AbortController | undefined;
  function clear() {
    ++generation;
    converter?.abort();
    converter = undefined;
    if (preparing) deps.progress();
    preparing = false;
    Object.assign(state, initialUploadState());
  }

  // 選び直しや画面を閉じた後の応答は破棄する。取得失敗を非公開として扱わない。
  async function checkPrivacy() {
    if (state.checkingPrivacy || !isModelSelection(state.selection)) return false;
    const id = generation;
    const previous = state.isPrivate;
    state.checkingPrivacy = true;
    state.error = "";
    let value: unknown;
    try {
      value = await deps.readPrivacy();
    } catch {
      value = undefined;
    }
    if (id !== generation) return false;
    state.checkingPrivacy = false;
    state.isPrivate = typeof value === "boolean" ? value : undefined;
    if (state.isPrivate === undefined) return false;
    if (previous !== undefined && previous !== state.isPrivate) {
      state.error =
        "公開範囲が変更されました。現在の設定を確認してから、もう一度アップロードしてください。";
      return false;
    }
    return true;
  }

  async function select(file: File, modelOnly: boolean, limitMb: number) {
    if (state.uploading) return;
    clear();
    const id = generation;
    const kind = modelFormat(file.name);
    if (modelOnly && !kind)
      return deps.notify("拡張子が .spz または .glb のファイルを選んでください。");
    if (kind) {
      state.inspecting = true;
      try {
        const selected: ModelSelection =
          kind === "glb"
            ? { kind, file, ...(await inspectGlbUpload(file, limitMb)) }
            : { kind, file, ...(await inspectSpzUpload(file, limitMb)) };
        if (id !== generation) return;
        state.selection = selected;
      } catch (error) {
        if (id !== generation) return;
        state.error =
          error instanceof Error ? error.message : "3D空間のファイルを読み取れませんでした。";
        return;
      } finally {
        if (id === generation) state.inspecting = false;
      }
      await checkPrivacy();
      return;
    }
    const mov = isMovFile(file);
    if (!mov && !deps.allowedTypes.includes(file.type)) {
      return deps.notify("許可されていない形式のファイルです。");
    }
    const sizeError = uploadSizeError(file, limitMb);
    if (sizeError) return deps.notify(sizeError);
    // MOV原本は選択状態に入れない。ポスター生成の失敗時にも変換済みMP4のみを扱う。
    if (mov) {
      converter = new AbortController();
      state.conversion = {
        fileName: file.name,
        message: "MP4への変換を準備しています。",
        percent: null,
      };
      try {
        file = await convertMovToMp4(file, {
          limitMb,
          signal: converter.signal,
          onProgress(message, percent) {
            if (id !== generation || !state.conversion) return;
            state.conversion.message = message;
            state.conversion.percent = percent;
          },
        });
        if (id !== generation) return;
        if (uploadSizeError(file, limitMb)) {
          state.error = `変換後のMP4が上限の${limitMb} MiBを超えています。`;
          return;
        }
      } catch (error) {
        if (id !== generation) return;
        state.error = error instanceof Error ? error.message : "MOVをMP4に変換できませんでした。";
        return;
      } finally {
        if (id === generation) {
          converter = undefined;
          state.conversion = null;
        }
      }
    }
    if (file.type === "application/pdf") {
      state.selection = { kind: "pdf", file };
      return;
    }
    const video = file.type === "video/mp4";
    preparing = true;
    deps.progress(
      file.name,
      video ? "動画のposter画像を生成しています。" : "画像をアップロード用に最適化しています。",
    );
    try {
      const selected: Selection = video
        ? { kind: "video", file, poster: await deps.poster(file) }
        : { kind: "image", file, resized: await deps.resize(file) };
      if (id === generation) state.selection = selected;
    } catch {
      if (id !== generation) return;
      if (video) {
        state.selection = { kind: "video", file };
        deps.notify("動画のposter画像生成に失敗したため、動画のみアップロードします。");
      } else {
        deps.notify("画像を読み取れませんでした。");
      }
    } finally {
      if (id === generation) {
        preparing = false;
        deps.progress();
      }
    }
  }

  return { select, clear, checkPrivacy };
}
