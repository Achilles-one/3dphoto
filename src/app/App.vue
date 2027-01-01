<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, shallowRef, toRaw, watch } from "vue";

import { renderEye, encodeStill, type PairOriginals, type EyeChoice, type StillFormat } from "@/core/stillExport";
import { getGifExportRenderPlan, getMp4ExportRenderPlan } from "@/core/exportFraming";
import { SMOOTH_COUNT, SMOOTH_STEPS } from "@/core/frameSequence";
import SubjectAlignment from "@/components/SubjectAlignment.vue";
import type { AlignmentMethod } from "@/core/pointAlignment";
import ControlPanel from "@/components/ControlPanel.vue";
import AlignmentPreviewPanel from "@/components/AlignmentPreviewPanel.vue";
import GifExportDialog from "@/components/GifExportDialog.vue";
import PrivacyModal from "@/components/PrivacyModal.vue";
import PreviewCanvas from "@/components/PreviewCanvas.vue";
import CompositionEditor from "@/components/CompositionEditor.vue";
import type { Composition } from "@/core/wiggleRenderer";
import UploadPanel from "@/components/UploadPanel.vue";
import MessageCenter from "@/components/MessageCenter.vue";
import SiteHeader from "@/components/SiteHeader.vue";
import {
  closeDecodedImage,
  createProcessedImageInfo,
  decodeImageFile,
  makePairView,
} from "@/core/imageLoader";
import { decodeMpoStereoPair } from "@/core/mpoDecoder";
import {
  ExportCanceledError,
  exportGif,
  type GifExportProgress,
} from "@/core/exportEngine";
import {
  createFramedGifExportSource,
  createFramedMp4ExportSource,
  getExportSettings,
  getStereoViewDimensions,
} from "@/core/exportSource";
import {
  compositionBounds,
  fitComposition,
  createFramedGifSource,
  createFramedMp4Source,
  getFramedGifOutputDimensions,
  getFramedMp4OutputDimensions,
} from "@/core/exportFraming";
import { canEncodeMp4, exportMp4 } from "@/core/mp4Encoding";
import { SbsDimensionsMismatchError, exportSbs, getSbsOutputDimensions } from "@/core/sbsExport";
import { getAlignmentLimit } from "@/core/alignment";
import { startAutoAlignment, type AutoAlignmentTask } from "@/core/autoAlignment";
import {
  isTooSmallForStereo,
  isTooSmallForStereoView,
} from "@/core/sizePolicy";
import { splitStereoImage } from "@/core/stereoSplitter";
import { MpoParseError } from "@/core/mpoParser";
import {
  releaseProcessedImage,
  releaseStereoSplit,
} from "@/core/resourceCleanup";
import {
  createFileReadMemoryPlan,
  createGifExportMemoryPlans,
  createMp4ExportMemoryPlans,
  createMpoDecodeMemoryPlan,
  createRasterDecodeMemoryPlan,
  createSbsExportMemoryPlan,
  getRuntimeMemoryBudget,
  MemoryBudgetExceededError,
} from "@/core/memoryBudget";
import { createFeedbackUrl, getBrowserLabel } from "@/core/feedback";
import { storeExportPreference } from "@/core/preferences";
import type {
  AppErrorCode,
  ExportFormat,
  ExportFraming,
  ExportSelectionSize,
  ExportSize,
  InputDetection,
  InputFormat,
  Mp4ExportSize,
} from "@/types/app";
import type { StereoSplitResult } from "@/types/stereo";
import {
  createGifFileName,
  createMp4FileName,
  createSbsFileName,
  downloadBlob,
} from "@/utils/download";
import {
  getSupportedImageFileType,
  isMpoFile,
  isMpoFileName,
} from "@/utils/file";
import { trackEvent } from "@/utils/analytics";

import { useAppState } from "./appState";
import { useMessageCenter } from "@/composables/useMessageCenter";

const {
  state,
  setUploadedFile,
  showPreview,
  showMpoPreview,
  setError,
  setRecoverableError,
  setUploadRejectedError,
  clearError,
  toggleLocale,
  startExporting,
  finishExporting,
  startCreatingWiggle,
  finishCreatingWiggle,
  setLayout,
  setSpeed,
  setMotion,
  setAlignment,
  setOverlayOpacity,
  resetAlignment,
  togglePlayback,
  toggleSwapEyes,
  showAlignPreview,
  resetUpload,
} = useAppState();
const { messages, dismiss: dismissMessage, showMessage } = useMessageCenter();

const smoothPending = ref(false);
const motionCount = computed(() => state.settings.smooth ? SMOOTH_COUNT :
  state.settings.intermediateFrames !== false ? 4 : 2);
function smoothFailed() {
  setMotion('classic');
  showMessage('warning', isEnglish.value ? 'Interpolation failed. Switched to Classic.' : '平滑计算失败，已切回经典模式。');
}
const isExportDialogOpen = ref(false);
const isPrivacyOpen = ref(false);
const exportProgress = ref<GifExportProgress>({
  stage: "preparing",
  progress: 0,
});
const lastDiagnosticCode = ref("none");
let uploadStartedAt = 0;
let currentSourceFile: File | null = null;
const pairOriginals = shallowRef<PairOriginals>();
let uploadGeneration = 0;
let wiggleCreationGeneration = 0;
let layoutChangeGeneration = 0;
let autoAlignmentGeneration = 0;
let activeAutoAlignmentTask: AutoAlignmentTask | null = null;
const autoAlignmentStatus = ref<"idle" | "running" | "success" | "failed">("idle");
const isLayoutChanging = ref(false);
const memoryBudget = getRuntimeMemoryBudget();
// Keep input validation and mobile limits unchanged. Only opt in to more
// working space for exports on desktops reporting at least 8 GiB of RAM.
const exportBudget = (navigator as Navigator & {deviceMemory?: number}).deviceMemory! >= 8 &&
  window.matchMedia('(pointer: fine)').matches
  ? {...memoryBudget, maxWorkingMemoryBytes: 512 * 1024 * 1024}
  : memoryBudget;
const appVersion = __APP_VERSION__;
const buildId = __BUILD_ID__;

interface ExportSession {
  id: number;
  canceled: boolean;
  cancelTask: (() => void) | null;
}

let nextExportSessionId = 0;
let activeExportSession: ExportSession | null = null;

const alignmentLimit = computed(() =>
  state.stereoSplit ? getAlignmentLimit(state.stereoSplit) : 500,
);
const isMpoInput = computed(() =>
  isMpoFileName(state.selectedFile?.name ?? "", state.selectedFile?.type ?? ""),
);
const isEnglish = computed(() => state.locale === "en");
const adding = ref(false);
watch(adding, () => window.scrollTo(0, 0), { flush: 'post' });
const reading = ref(false);
const viewpoint = ref(0);
const manualView = computed(() => state.previewMode === 'wiggle' && state.settings.smooth);
function seekView(event: Event) {
  if (!manualView.value || smoothPending.value || state.phase !== 'preview') return;
  if (state.settings.isPlaying) togglePlayback();
  viewpoint.value = (event.target as HTMLInputElement).valueAsNumber;
  preview.value?.seek(viewpoint.value);
}
function changeMotion(mode:'classic'|'blend'|'smooth') {
  if (mode === 'smooth' && !state.settings.smooth && !state.settings.isPlaying &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches) togglePlayback();
  setMotion(mode);
}
watch(() => [state.stereoSplit, state.previewMode, state.settings.smooth, state.settings.swapEyes], () => { viewpoint.value = 0; });
async function replaceDrop(event: DragEvent) {
  if (reading.value || isLayoutChanging.value || state.phase !== 'preview' || isExportDialogOpen.value || compositionPreview.value) return;
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (!files.length) return;
  adding.value = true;
  await nextTick();
  uploader.value?.acceptFiles(files);
}
const showStageInput = computed(
  () =>
    state.phase === "empty" ||
    state.phase === "loading" ||
    state.phase === "error",
);
const nextLayout = computed(() =>
  state.settings.layout === "top-bottom" ? "side-by-side" : "top-bottom",
);
const layoutToggleLabel = computed(() =>
  isEnglish.value
    ? `Switch to ${nextLayout.value === "top-bottom" ? "Top-Bottom" : "SBS"} layout`
    : `切换为${nextLayout.value === "top-bottom" ? "上下拼接" : "左右拼接"}布局`,
);
const feedbackInputFormat = computed<InputFormat | "not-loaded" | "unknown">(
  () => {
    if (state.detection) {
      return state.detection.format;
    }

    if (!state.selectedFile) {
      return "not-loaded";
    }

    if (isMpoInput.value) {
      return "mpo";
    }

    if (state.selectedFile.type === "image/png") {
      return "png";
    }

    if (
      state.selectedFile.type === "image/jpeg" ||
      state.selectedFile.type === "image/jpg"
    ) {
      return "jpeg";
    }

    return "unknown";
  },
);
const lastExportAttempt = ref<{
  format: ExportFormat;
  size: ExportSelectionSize;
  framing: ExportFraming | "not-applicable";
} | null>(null);
const feedbackHref = computed(() =>
  createFeedbackUrl({
    version: appVersion,
    buildId,
    locale: state.locale,
    browser: getBrowserLabel(navigator.userAgent),
    inputFormat: feedbackInputFormat.value,
    exportFormat: lastExportAttempt.value?.format ?? "not-applicable",
    exportSize: lastExportAttempt.value?.size ?? "not-applicable",
    exportFraming: lastExportAttempt.value?.framing ?? "not-applicable",
    errorCode: lastDiagnosticCode.value,
  }),
);
const gifSourceDimensions = computed(() => {
  if (!state.stereoSplit) {
    return null;
  }

  if (pairOriginals.value) {
    const {width,height} = pairOriginals.value;
    return {width,height};
  }
  if (state.processedImage) {
    return getStereoViewDimensions(
      state.processedImage.originalWidth,
      state.processedImage.originalHeight,
      state.stereoSplit.layout,
    );
  }

  return {
    width: state.stereoSplit.leftView.width,
    height: state.stereoSplit.leftView.height,
  };
});
const savedCrop = ref<{
  selection: Composition;
  bounds: ReturnType<typeof compositionBounds>;
  aspect: number;
}>();
const crop = computed(() => {
  const saved = savedCrop.value;
  if (!saved || !state.stereoSplit) return;
  const {selection, bounds, aspect} = saved;
  const current = compositionBounds(state.stereoSplit, state.settings);
  const fitted = fitComposition({
    x: bounds.x + selection.x * bounds.width,
    y: bounds.y + selection.y * bounds.height,
    width: selection.width * bounds.width,
    height: selection.height * bounds.height,
  }, current, aspect);
  const zoom = Math.min(selection.zoom, 1 / fitted.width, 1 / fitted.height);
  return {
    ...selection, ...fitted, aspect, zoom,
    frameX: Math.min(selection.frameX, 1 - fitted.width * zoom),
    frameY: Math.min(selection.frameY, 1 - fitted.height * zoom),
  };
});
const outputSettings = computed(() => ({ ...state.settings, exportCrop: crop.value }));
const gifFramingSource = computed(() => {
  if (!state.stereoSplit || !gifSourceDimensions.value) {
    return null;
  }

  if (!state.processedImage && !pairOriginals.value) {
    return { stereoSplit: state.stereoSplit, settings: outputSettings.value };
  }

  const rawStereoSplit = {
    layout: state.stereoSplit.layout,
    leftView: {
      width: gifSourceDimensions.value.width,
      height: gifSourceDimensions.value.height,
      dataUrl: "",
      canvas: null,
    },
    rightView: {
      width: gifSourceDimensions.value.width,
      height: gifSourceDimensions.value.height,
      dataUrl: "",
      canvas: null,
    },
  } as unknown as StereoSplitResult;

  return {
    stereoSplit: rawStereoSplit,
    settings: getExportSettings(
      state.stereoSplit,
      rawStereoSplit,
      outputSettings.value,
    ),
  };
});
function getGifMemoryPlans(framing: ExportFraming) {
  if (
    !state.stereoSplit ||
    !gifSourceDimensions.value ||
    !gifFramingSource.value
  ) {
    return null;
  }

  const splitPixels =
    state.stereoSplit.leftView.width * state.stereoSplit.leftView.height +
    state.stereoSplit.rightView.width * state.stereoSplit.rightView.height;
  const previewPixels = state.processedImage
    ? state.processedImage.previewCanvas.width *
      state.processedImage.previewCanvas.height
    : 0;
  const decodePixels = state.processedImage
    ? state.processedImage.originalWidth * state.processedImage.originalHeight
    : pairOriginals.value?.decodePixels ?? 0;

  return createGifExportMemoryPlans(
    {
      viewWidth: gifSourceDimensions.value.width,
      viewHeight: gifSourceDimensions.value.height,
      residentPixels: splitPixels + previewPixels,
      decodePixels,
    },
    exportBudget,
    {
      small: getFramedGifOutputDimensions(
        gifFramingSource.value.stereoSplit,
        gifFramingSource.value.settings,
        "small",
        framing,
      ),
      medium: getFramedGifOutputDimensions(
        gifFramingSource.value.stereoSplit,
        gifFramingSource.value.settings,
        "medium",
        framing,
      ),
      original: getFramedGifOutputDimensions(
        gifFramingSource.value.stereoSplit, gifFramingSource.value.settings, "original", framing,
      ),
      large: getFramedGifOutputDimensions(
        gifFramingSource.value.stereoSplit,
        gifFramingSource.value.settings,
        "large",
        framing,
      ),
    },
    state.settings.smooth,
  );
}
function getPhotoPlan(framing: ExportFraming) {
  const raw = gifFramingSource.value;
  const preview = state.stereoSplit;
  if (!raw || !preview) return null;
  const plan = getGifExportRenderPlan(raw.stereoSplit, raw.settings, 'original', framing);
  const {width,height} = plan.dimensions;
  const processed = state.processedImage;
  const resident = preview.leftView.width*preview.leftView.height + preview.rightView.width*preview.rightView.height
    + (processed ? processed.previewCanvas.width*processed.previewCanvas.height : 0);
  const decode = processed ? processed.originalWidth*processed.originalHeight : pairOriginals.value?.decodePixels ?? 0;
  const peak = 4*(resident + width*height + Math.max(decode,width*height));
  return {plan,width,height,allowed:peak <= exportBudget.maxWorkingMemoryBytes};
}
const photoPlan = computed(() => getPhotoPlan("crop-overlap"));
const fullPhotoPlan = computed(() => getPhotoPlan("full-frame"));
const cropOverlapGifMemoryPlans = computed(() =>
  getGifMemoryPlans("crop-overlap"),
);
const fullFrameGifMemoryPlans = computed(() => getGifMemoryPlans("full-frame"));
type Mp4SupportMap = Record<ExportFraming, Record<Mp4ExportSize, boolean | null>>;
const emptyMp4Support = (): Mp4SupportMap => ({
  "crop-overlap": { "1080": null, "1440": null, "2160": null, "2880": null, original: null },
  "full-frame": { "1080": null, "1440": null, "2160": null, "2880": null, original: null },
});
const mp4Support = ref<Mp4SupportMap>(emptyMp4Support());
let mp4SupportGeneration = 0;

function getMp4MemoryPlans(framing: ExportFraming) {
  if (
    !state.stereoSplit ||
    !gifSourceDimensions.value ||
    !gifFramingSource.value
  ) {
    return null;
  }

  const splitPixels =
    state.stereoSplit.leftView.width * state.stereoSplit.leftView.height +
    state.stereoSplit.rightView.width * state.stereoSplit.rightView.height;
  const previewPixels = state.processedImage
    ? state.processedImage.previewCanvas.width * state.processedImage.previewCanvas.height
    : 0;
  const decodePixels = state.processedImage
    ? state.processedImage.originalWidth * state.processedImage.originalHeight
    : pairOriginals.value?.decodePixels ?? 0;

  return createMp4ExportMemoryPlans(
    {
      viewWidth: gifSourceDimensions.value.width,
      viewHeight: gifSourceDimensions.value.height,
      residentPixels: splitPixels + previewPixels,
      decodePixels,
    },
    exportBudget,
    motionCount.value,
    state.settings.smooth ? (state.settings.smoothCycleMs ?? 800) / SMOOTH_COUNT : state.settings.speed,
    {
      "1080": getFramedMp4OutputDimensions(
        gifFramingSource.value.stereoSplit,
        gifFramingSource.value.settings,
        "1080",
        framing,
      ),
      "2880": getFramedMp4OutputDimensions(
        gifFramingSource.value.stereoSplit, gifFramingSource.value.settings, "2880", framing,
      ),
      "2160": getFramedMp4OutputDimensions(
        gifFramingSource.value.stereoSplit, gifFramingSource.value.settings, "2160", framing,
      ),
      original: getFramedMp4OutputDimensions(
        gifFramingSource.value.stereoSplit, gifFramingSource.value.settings, "original", framing,
      ),
      "1440": getFramedMp4OutputDimensions(
        gifFramingSource.value.stereoSplit,
        gifFramingSource.value.settings,
        "1440",
        framing,
      ),
    },
  );
}

function getMp4Plans(framing: ExportFraming) {
  const memoryPlans = getMp4MemoryPlans(framing);
  if (!memoryPlans) return null;
  return {
    "1080": {
      ...memoryPlans["1080"],
      codecSupported: mp4Support.value[framing]["1080"],
    },
    "2880": { ...memoryPlans["2880"], codecSupported: mp4Support.value[framing]["2880"] },
    "2160": { ...memoryPlans["2160"], codecSupported: mp4Support.value[framing]["2160"] },
    original: { ...memoryPlans.original, codecSupported: mp4Support.value[framing].original },
    "1440": {
      ...memoryPlans["1440"],
      codecSupported: mp4Support.value[framing]["1440"],
    },
  };
}

const cropOverlapMp4Plans = computed(() => getMp4Plans("crop-overlap"));
const fullFrameMp4Plans = computed(() => getMp4Plans("full-frame"));

async function refreshMp4Support() {
  const generation = ++mp4SupportGeneration;
  mp4Support.value = emptyMp4Support();
  const framings: ExportFraming[] = ["crop-overlap", "full-frame"];
  const sizes: Mp4ExportSize[] = ["1080", "1440", "2160", "2880", "original"];
  const rate = state.settings.smooth ? SMOOTH_COUNT * 1000 / (state.settings.smoothCycleMs ?? 800) : 25;
  const plans = framings.map(framing => ({ framing, plans:getMp4MemoryPlans(framing) }));
  const checks = new Map<string,boolean>();
  // A real encoder and frame can be large. Probe one at a time, smallest first.
  for (const size of sizes) {
    for (const {framing,plans: options} of plans) {
      if (generation !== mp4SupportGeneration || !isExportDialogOpen.value || activeExportSession) return;
      const plan = options?.[size];
      let supported = false;
      if (plan?.allowed) {
        const {width,height} = plan.dimensions;
        const key = [width,height,plan.bitrate].join('/');
        supported = checks.get(key) ?? await canEncodeMp4(width,height,size,rate);
        checks.set(key,supported);
      }
      if (generation !== mp4SupportGeneration || !isExportDialogOpen.value) return;
      mp4Support.value[framing][size] = supported;
    }
  }
}

function openExportDialog() {
  isExportDialogOpen.value = true;
  void refreshMp4Support();
}
const sbsMemoryPlan = computed(() =>
  state.stereoSplit
    ? createSbsExportMemoryPlan(state.stereoSplit, memoryBudget,
        getSbsOutputDimensions(state.stereoSplit, outputSettings.value) ?? undefined)
    : null,
);

function releaseCurrentResources() {
  releaseProcessedImage(state.processedImage);
  releaseStereoSplit(state.stereoSplit);
}

function invalidateActiveExportSession() {
  const session = activeExportSession;
  if (!session) {
    return;
  }

  session.canceled = true;
  session.cancelTask?.();
}

function cancelAutoAlignment() {
  autoAlignmentGeneration += 1;
  activeAutoAlignmentTask?.cancel();
  activeAutoAlignmentTask = null;
  autoAlignmentStatus.value = "idle";
}

async function runAutoAlignment(stereoSplit: StereoSplitResult) {
  cancelAutoAlignment();
  initialOffset.value = { x: 0, y: 0 };
  method.value = "drag";
  const generation = autoAlignmentGeneration;
  const task = startAutoAlignment(stereoSplit, getAlignmentLimit(stereoSplit), state.detection?.format === "pair");
  activeAutoAlignmentTask = task;
  autoAlignmentStatus.value = "running";
  const result = await task.promise;
  if (
    generation !== autoAlignmentGeneration ||
    activeAutoAlignmentTask !== task ||
    toRaw(state.stereoSplit) !== toRaw(stereoSplit)
  ) {
    if (activeAutoAlignmentTask === task) {
      activeAutoAlignmentTask = null;
      autoAlignmentStatus.value = "idle";
    }
    return;
  }

  activeAutoAlignmentTask = null;
  if (result.ok) {
    let scale = 1;
    if (result.correction) {
      const { a,b } = result.correction;
      const { width:w, height:h } = stereoSplit.leftView;
      // Zoom both eyes equally so the corrected corners never expose blank pixels.
      scale = Math.max(1,(Math.abs(a)+Math.abs(b)*Math.max(w/h,h/w))/(a*a+b*b));
      if (pairOriginals.value) pairOriginals.value.correction = {a,b,scale};
      for (const view of [stereoSplit.leftView,stereoSplit.rightView]) {
        const canvas = document.createElement("canvas");
        canvas.width=w; canvas.height=h;
        const ctx=canvas.getContext("2d")!;
        ctx.translate(w/2,h/2);
        ctx.scale(scale,scale);
        if (view===stereoSplit.rightView) ctx.transform(a,b,-b,a,0,0);
        ctx.drawImage(view.canvas,-w/2,-h/2);
        view.canvas.width=1;
        view.canvas=canvas;
      }
    }
    setAlignment(Math.round(result.alignmentX*scale),Math.round(result.alignmentY*scale));
    initialOffset.value = { x: state.settings.alignmentX, y: state.settings.alignmentY };
    autoAlignmentStatus.value = "success";
    await handleCreateWiggle();
  } else {
    autoAlignmentStatus.value = "failed";
    showMessage("warning", isEnglish.value
      ? "The subject could not be identified reliably. Please adjust manually."
      : "未能可靠识别主体，请手动调整");
  }
}

function handleAlignmentChanged(alignmentX: number, alignmentY: number) {
  cancelAutoAlignment();
  setAlignment(alignmentX, alignmentY);
}

function handleAlignmentReset() {
  cancelAutoAlignment();
  resetAlignment();
  setAlignment(initialOffset.value.x, initialOffset.value.y);
  if (alignmentLab) selectAlignment("drag");
}

function handleOverlayOpacityChanged(opacity: number) {
  cancelAutoAlignment();
  setOverlayOpacity(opacity);
}

function deleteImg() {
  invalidateActiveExportSession();
  activeExportSession = null;
  isExportDialogOpen.value = false;
  reading.value = false;
  adding.value = false;
  cancelAutoAlignment();
  uploadGeneration += 1;
  wiggleCreationGeneration += 1;
  layoutChangeGeneration += 1;
  isLayoutChanging.value = false;
  mp4SupportGeneration += 1;
  releaseCurrentResources();
  currentSourceFile = null;
  pairOriginals.value = undefined;
  resetUpload();
}

function createInputDetection(
  format: InputDetection["format"],
  stereoSplit: NonNullable<typeof state.stereoSplit>,
  extra: Pick<InputDetection, "totalImageCount" | "orientations"> = {},
): InputDetection {
  return {
    format,
    leftWidth: stereoSplit.leftView.width,
    leftHeight: stereoSplit.leftView.height,
    rightWidth: stereoSplit.rightView.width,
    rightHeight: stereoSplit.rightView.height,
    usedImageCount: 2,
    ...extra,
  };
}

async function toggleLayout() {
  const sourceFile = currentSourceFile;
  const previousProcessedImage = state.processedImage;
  const previousStereoSplit = state.stereoSplit;
  if (
    !sourceFile ||
    !previousProcessedImage ||
    !previousStereoSplit ||
    isLayoutChanging.value
  ) {
    return;
  }

  const generation = ++layoutChangeGeneration;
  cancelAutoAlignment();
  const layout = nextLayout.value;
  isLayoutChanging.value = true;
  let processedImage: ReturnType<typeof createProcessedImageInfo> | null = null;
  let stereoSplit: StereoSplitResult | null = null;

  try {
    const decodedImage = await decodeImageFile(sourceFile);
    try {
      if (generation !== layoutChangeGeneration) {
        return;
      }

      processedImage = createProcessedImageInfo(decodedImage);
      stereoSplit = splitStereoImage(processedImage.previewCanvas, layout);
      setLayout(layout);
      showPreview(
        processedImage,
        stereoSplit,
        state.detection ??
          createInputDetection(
            getSupportedImageFileType(sourceFile) ?? "jpeg",
            stereoSplit,
          ),
      );
      releaseProcessedImage(previousProcessedImage);
      releaseStereoSplit(previousStereoSplit);
      processedImage = null;
      stereoSplit = null;
      void runAutoAlignment(state.stereoSplit!);
    } finally {
      closeDecodedImage(decodedImage);
    }
  } catch {
    if (generation === layoutChangeGeneration) {
      setRecoverableError("file-read-failed");
    }
  } finally {
    releaseProcessedImage(processedImage);
    releaseStereoSplit(stereoSplit);
    if (generation === layoutChangeGeneration) {
      isLayoutChanging.value = false;
    }
  }
}

async function handleCreateWiggle() {
  if (isLayoutChanging.value) return;
  if (autoAlignmentStatus.value !== "success") cancelAutoAlignment();
  if (!startCreatingWiggle()) {
    return;
  }

  const generation = ++wiggleCreationGeneration;
  await nextTick();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  if (generation === wiggleCreationGeneration) {
    finishCreatingWiggle();
  }
}

let exportFailureMessage: number | undefined;
function showErrorMessage(code: AppErrorCode) {
  const error = state.error;
  if (!error) {
    return;
  }

  lastDiagnosticCode.value = `${error.diagnosticCode} (${error.code})`;
  const messageId = showMessage(
    code === "mpo-extra-images" ? "warning" : "error",
    `${error.message} ${error.action} [${error.diagnosticCode}]`,
  );
  if (code === "export-failed") exportFailureMessage = messageId;
  clearError();
}

watch(
  () => state.error?.code,
  (code) => {
    if (code) {
      showErrorMessage(code);
    }
  },
);

function getMpoErrorCode(error: unknown): AppErrorCode {
  if (error instanceof MpoParseError) {
    return error.code === "insufficient-images"
      ? "mpo-insufficient-views"
      : "mpo-invalid";
  }

  if (error instanceof Error && error.message.includes("Canvas 2D")) {
    return "browser-unsupported";
  }

  return "mpo-decode-failed";
}

function invalidPair() {
  showMessage("warning",isEnglish.value ? "Select two JPG or PNG photos, or one stereo file." : "请选择两张 JPG / PNG 照片，或一张立体文件。");
}

async function handleFileAccepted(file: File, second?: File, sample?: { x: number; y: number }) {
  if (reading.value || isLayoutChanging.value || activeExportSession) {
    return;
  }

  lastDiagnosticCode.value = "none";

  const fileMemoryPlan = createFileReadMemoryPlan(
    file.size + (second?.size ?? 0),
    memoryBudget,
    isMpoFile(file) ? "mpo" : "raster",
  );
  if (!fileMemoryPlan.allowed) {
    trackEvent("upload_failure", {
      format: getSupportedImageFileType(file) ?? "unknown",
      reason: "file_too_large",
      fileBytes: file.size,
      memoryProfile: memoryBudget.kind,
    });
    if (state.stereoSplit) {
      setRecoverableError("file-too-large");
    } else {
      setUploadedFile(file);
      setError("file-too-large");
    }
    return;
  }

  invalidateActiveExportSession();

  const generation = ++uploadGeneration;
  wiggleCreationGeneration += 1;
  layoutChangeGeneration += 1;
  uploadStartedAt = performance.now();
  reading.value = true;
  function fail(code: AppErrorCode) {
    if (state.stereoSplit) setRecoverableError(code);
    else setError(code);
  }
  // Keep the current editor and its files intact until the replacement is ready.
  function commitFile() {
    for (const message of [...messages]) {
      if (message.type === 'error' || message.type === 'warning') dismissMessage(message.id);
    }
    cancelAutoAlignment();
    releaseCurrentResources();
    currentSourceFile = null;
    pairOriginals.value = undefined;
    setUploadedFile(file);
    adding.value = false;
    zoom.value = 1;
  }

  try {
    if (second) {
      const views: StereoSplitResult["leftView"][] = [];
      let committed = false;
      const raw: PairOriginals = {files:[file,second],width:0,height:0,decodePixels:0};
      try {
        for (const input of [file, second]) {
          const image = await decodeImageFile(input);
          try {
            if (generation !== uploadGeneration) return;
            const limit = memoryBudget.kind === "conservative" ? 1080 : 1440;
            const ratio = Math.min(1, limit / Math.max(image.width, image.height));
            const width = views[0]?.width ?? Math.round(image.width * ratio);
            const height = views[0]?.height ?? Math.round(image.height * ratio);
            const resident = width * height * 4 * (views.length + 1);
            if (!createRasterDecodeMemoryPlan(input.size, image.width, image.height, memoryBudget).allowed ||
                image.width * image.height * 4 + resident + input.size > memoryBudget.maxWorkingMemoryBytes) {
              fail("decoded-image-too-large");
              return;
            }
            if (isTooSmallForStereoView(image.width,image.height) || isTooSmallForStereoView(width,height)) {
              fail("image-too-small");
              return;
            }
            raw.decodePixels = Math.max(raw.decodePixels, image.width * image.height);
            if (!views.length) {
              raw.width = image.width;
              raw.height = image.height;
            } else {
              // The shared canvas uses the first eye's aspect without enlarging either input.
              const common = Math.min(1, image.width/raw.width, image.height/raw.height);
              raw.width = Math.floor(raw.width*common);
              raw.height = Math.floor(raw.height*common);
            }
            views.push(makePairView(image,width,height));
          } finally {
            closeDecodedImage(image);
          }
        }
        const pair: StereoSplitResult = { layout:"side-by-side",leftView:views[0]!,rightView:views[1]! };
        commitFile();
        pairOriginals.value = raw;
        showMpoPreview(pair,createInputDetection("pair",pair));
        committed = true;
        void runAutoAlignment(pair);
        return;
      } finally {
        if (!committed) for (const view of views) view.canvas.width=1;
      }
    }
    if (isMpoFile(file)) {
      const mpoPair = await decodeMpoStereoPair(file);
      const stereoSplit = {
        layout: "side-by-side",
        leftView: mpoPair.leftView,
        rightView: mpoPair.rightView,
      } as const;

      if (generation !== uploadGeneration) {
        releaseStereoSplit(stereoSplit);
        return;
      }

      const decodeMemoryPlan = createMpoDecodeMemoryPlan(
        file.size,
        mpoPair.leftView.width,
        mpoPair.leftView.height,
        mpoPair.rightView.width,
        mpoPair.rightView.height,
        memoryBudget,
      );
      if (!decodeMemoryPlan.allowed) {
        releaseStereoSplit(stereoSplit);
        trackEvent("upload_failure", {
          format: "mpo",
          reason: "decoded_image_too_large",
          decodedPixels: decodeMemoryPlan.decodedPixels,
          estimatedPeakBytes: decodeMemoryPlan.estimatedPeakBytes,
          memoryProfile: memoryBudget.kind,
        });
        fail("decoded-image-too-large");
        return;
      }

      if (
        isTooSmallForStereoView(
          mpoPair.leftView.width,
          mpoPair.leftView.height,
        ) ||
        isTooSmallForStereoView(
          mpoPair.rightView.width,
          mpoPair.rightView.height,
        )
      ) {
        releaseStereoSplit(stereoSplit);
        trackEvent("upload_failure", { format: "mpo", reason: "too_small" });
        fail("image-too-small");
        return;
      }

      commitFile();
      showMpoPreview(
        stereoSplit,
        createInputDetection("mpo", stereoSplit, {
          totalImageCount: mpoPair.numberOfImages,
          orientations: mpoPair.orientations,
        }),
      );
      currentSourceFile = file;


      if (mpoPair.ignoredImageCount > 0) {
        setRecoverableError("mpo-extra-images");
      }

      trackEvent("upload_success", {
        format: "mpo",
        durationMs: Math.round(performance.now() - uploadStartedAt),
        leftWidth: mpoPair.leftView.width,
        leftHeight: mpoPair.leftView.height,
        rightWidth: mpoPair.rightView.width,
        rightHeight: mpoPair.rightView.height,
      });

      void runAutoAlignment(stereoSplit);

      return;
    }

    const decodedImage = await decodeImageFile(file);
    let processedImage: ReturnType<typeof createProcessedImageInfo> | null =
      null;
    let stereoSplit: StereoSplitResult | null = null;
    let committed = false;

    try {
      if (generation !== uploadGeneration) {
        return;
      }

      const decodeMemoryPlan = createRasterDecodeMemoryPlan(
        file.size,
        decodedImage.width,
        decodedImage.height,
        memoryBudget,
      );
      if (!decodeMemoryPlan.allowed) {
        trackEvent("upload_failure", {
          format: getSupportedImageFileType(file) ?? "unknown",
          reason: "decoded_image_too_large",
          decodedPixels: decodeMemoryPlan.decodedPixels,
          estimatedPeakBytes: decodeMemoryPlan.estimatedPeakBytes,
          memoryProfile: memoryBudget.kind,
        });
        fail("decoded-image-too-large");
        return;
      }

      if (isTooSmallForStereo(decodedImage.width, decodedImage.height)) {
        trackEvent("upload_failure", {
          format: getSupportedImageFileType(file) ?? "unknown",
          reason: "too_small",
        });
        fail("image-too-small");
        return;
      }

      processedImage = createProcessedImageInfo(decodedImage);
      stereoSplit = splitStereoImage(
        processedImage.previewCanvas,
        "auto",
      );
      const inputType = getSupportedImageFileType(file);
      if (!inputType) {
        fail("unsupported-file");
        return;
      }

      commitFile();
      showPreview(
        processedImage,
        stereoSplit,
        createInputDetection(inputType, stereoSplit),
      );
      currentSourceFile = file;
      committed = true;

      trackEvent("upload_success", {
        format: inputType,
        durationMs: Math.round(performance.now() - uploadStartedAt),
        leftWidth: stereoSplit.leftView.width,
        leftHeight: stereoSplit.leftView.height,
        rightWidth: stereoSplit.rightView.width,
        rightHeight: stereoSplit.rightView.height,
      });
      if (sample) {
        initialOffset.value = sample;
        setAlignment(sample.x, sample.y);
        setMotion('classic');
        await handleCreateWiggle();
      } else {
        void runAutoAlignment(stereoSplit);
      }
    } finally {
      closeDecodedImage(decodedImage);
      if (!committed) {
        releaseProcessedImage(processedImage);
        releaseStereoSplit(stereoSplit);
      }
    }
  } catch (error) {
    if (generation !== uploadGeneration) {
      return;
    }

    if (isMpoFile(file)) {
      const errorCode = getMpoErrorCode(error);
      trackEvent("upload_failure", { format: "mpo", reason: errorCode });
      trackEvent("mpo_decode_failure", { reason: errorCode });
      fail(errorCode);
      return;
    }

    trackEvent("upload_failure", {
      format: getSupportedImageFileType(file) ?? "unknown",
      reason: "file_read_failed",
    });
    fail("file-read-failed");
  } finally {
    if (generation === uploadGeneration) reading.value = false;
  }
}

async function handleExportConfirmed(
  format: ExportFormat,
  exportSize: ExportSelectionSize,
  framing: ExportFraming,
  eye: EyeChoice = "left",
  still: StillFormat = "jpg",
) {
  if (
    !state.stereoSplit ||
    activeExportSession ||
    state.phase === "exporting"
  ) {
    return;
  }

  const photo = photoPlan.value;
  if (format === "photo" && !photo?.allowed) {
    setRecoverableError("image-too-large");
    isExportDialogOpen.value = false;
    return;
  }
  const isGifSize = exportSize === "small" || exportSize === "medium" || exportSize === "large" || exportSize === "original";
  const isMp4Size = exportSize === "1080" || exportSize === "1440" || exportSize === "2160" || exportSize === "2880" || exportSize === "original";

  if (format === "gif" && (!isGifSize || !getGifMemoryPlans(framing)?.[exportSize].allowed)) {
    setRecoverableError("image-too-large");
    isExportDialogOpen.value = false;
    return;
  }

  const usesVideo = format === "mp4" || format === "live";
  if (usesVideo) {
    const plan = isMp4Size ? getMp4Plans(framing)?.[exportSize] : null;
    if (!plan?.allowed) {
      setRecoverableError("image-too-large");
      isExportDialogOpen.value = false;
      return;
    }
    if (plan.codecSupported !== true) {
      setRecoverableError("browser-unsupported");
      isExportDialogOpen.value = false;
      return;
    }
  }

  if (format === "sbs" && !sbsMemoryPlan.value?.allowed) {
    setRecoverableError(
      sbsMemoryPlan.value?.dimensions === null
        ? "sbs-dimensions-mismatch"
        : "image-too-large",
    );
    isExportDialogOpen.value = false;
    return;
  }

  lastExportAttempt.value = {
    format,
    size: exportSize,
    framing: format !== "sbs" ? framing : "not-applicable",
  };
  const previewSource = state.stereoSplit;
  if (format !== "photo") storeExportPreference({ format, size: exportSize });
  const originals = pairOriginals.value;
  const previewSettings = { ...outputSettings.value };
  const sourceFile = currentSourceFile;
  const selectedFileName = state.selectedFile?.name;
  const shouldUseOriginalImage = Boolean(state.processedImage);
  const session: ExportSession = {
    id: ++nextExportSessionId,
    canceled: false,
    cancelTask: null,
  };
  if (exportFailureMessage !== undefined) {
    dismissMessage(exportFailureMessage);
    exportFailureMessage = undefined;
  }
  activeExportSession = session;
  startExporting();
  const exportStartedAt = performance.now();
  exportProgress.value = { stage: "preparing", progress: 0 };
  let temporaryExportSource: StereoSplitResult | null = null;

  try {
    const onProgress = (progress: GifExportProgress) => {
      if (activeExportSession === session && !session.canceled) {
        exportProgress.value = progress;
      }
    };
    let exportSource: StereoSplitResult;
    const exportSettings = {
      ...previewSettings,
      alignmentX: 0,
      alignmentY: 0,
    };

    const checkCanceled = () => {
      if (session.canceled || session !== activeExportSession) throw new ExportCanceledError();
    };
    let liveCover: Blob | undefined;
    if (format === "live") {
      const cover = getPhotoPlan(framing);
      const video = getMp4Plans(framing)?.[exportSize as Mp4ExportSize];
      if (cover?.allowed && video &&
          (cover.width !== video.dimensions.width || cover.height !== video.dimensions.height)) {
        const view = await renderEye(previewSource, shouldUseOriginalImage ? sourceFile : null,
          originals, cover.plan, previewSettings.swapEyes, true);
        if (session.canceled) view.canvas.width = 1;
        checkCanceled();
        liveCover = await encodeStill(view.canvas, "jpg");
        checkCanceled();
      }
    }
    if (format === "photo" && photo) {
      const sides = eye === "both" ? ["left","right"] : [eye];
      const base = selectedFileName?.replace(/\.[^.]+$/, "") || "Wiggy";
      for (const [i,side] of sides.entries()) {
        checkCanceled();
        const view = await renderEye(previewSource, shouldUseOriginalImage ? sourceFile : null,
          originals, photo.plan, previewSettings.swapEyes, side === "left");
        if (session.canceled) view.canvas.width = 1;
        checkCanceled();
        onProgress({stage:"encoding",progress:(i+.5)/sides.length});
        const blob = await encodeStill(view.canvas,still);
        checkCanceled();
        downloadBlob(blob,base+"-"+side+"."+still);
      }
      showMessage("success", isEnglish.value ? "Download started" : "已开始下载");
      isExportDialogOpen.value = false;
      finishExporting();
      return;
    }
    if (format !== "sbs") {
      const animatedSize = format === "gif"
        ? exportSize as ExportSize
        : exportSize as Mp4ExportSize;
      if (originals) {
        const raw = gifFramingSource.value!;
        const plan = format === "gif"
          ? getGifExportRenderPlan(raw.stereoSplit,raw.settings,animatedSize as ExportSize,framing)
          : getMp4ExportRenderPlan(raw.stereoSplit,raw.settings,animatedSize as Mp4ExportSize,framing);
        const first = await renderEye(previewSource,null,originals,plan,previewSettings.swapEyes,true);
        try {
          checkCanceled();
          const second = await renderEye(previewSource,null,originals,plan,previewSettings.swapEyes,false);
          temporaryExportSource = { layout:previewSource.layout,
            leftView:previewSettings.swapEyes ? second : first,
            rightView:previewSettings.swapEyes ? first : second };
          checkCanceled();
        } catch (error) {
          first.canvas.width = 1;
          throw error;
        }
      } else if (shouldUseOriginalImage) {
        if (!sourceFile) {
          throw new Error("The original image source is unavailable.");
        }

        const decodedImage = await decodeImageFile(sourceFile);
        try {
          if (session.canceled || activeExportSession !== session) {
            throw new ExportCanceledError();
          }

          temporaryExportSource = format === "gif"
            ? createFramedGifExportSource(
                decodedImage,
                previewSource.layout,
                previewSource,
                previewSettings,
                animatedSize as ExportSize,
                framing,
              )
            : createFramedMp4ExportSource(
                decodedImage,
                previewSource.layout,
                previewSource,
                previewSettings,
                animatedSize as Mp4ExportSize,
                framing,
              );
        } finally {
          closeDecodedImage(decodedImage);
        }
      } else {
        temporaryExportSource = format === "gif"
          ? createFramedGifSource(
              previewSource,
              previewSettings,
              animatedSize as ExportSize,
              framing,
            )
          : createFramedMp4Source(
              previewSource,
              previewSettings,
              animatedSize as Mp4ExportSize,
              framing,
            );
      }

      exportSource = temporaryExportSource;
    } else {
      exportSource = previewSource;
    }

    const exportTask = format === "sbs"
      ? exportSbs(
            exportSource,
            previewSettings,
            onProgress,
            memoryBudget.maxWorkingMemoryBytes,
          )
      : usesVideo
        ? exportMp4(
            exportSource,
            exportSettings,
            exportSize as Mp4ExportSize,
            onProgress,
            format === "live",
            exportBudget.maxFileBytes,
            liveCover,
          )
        : exportGif(
            exportSource,
            exportSettings,
            exportSize as ExportSize,
            onProgress,
            exportBudget.maxWorkingMemoryBytes,
          );
    // All animation tasks have synchronously drawn their inputs before returning.
    if (usesVideo && temporaryExportSource) {
      releaseStereoSplit(temporaryExportSource);
      temporaryExportSource = null;
    }
    session.cancelTask = exportTask.cancel;
    const exportBlob = await exportTask.promise;

    if (session.canceled || activeExportSession !== session) {
      throw new ExportCanceledError();
    }

    downloadBlob(
      exportBlob,
      format === "sbs"
        ? createSbsFileName(selectedFileName)
        : format === "live"
          ? createMp4FileName(selectedFileName).replace(/\.mp4$/, ".MP.jpg")
          : format === "mp4"
          ? createMp4FileName(selectedFileName)
          : createGifFileName(selectedFileName),
    );
    showMessage("success", isEnglish.value ? "Download started" : "已开始下载");
    if (format === "gif") {
      state.settings.exportSize = exportSize as ExportSize;
      trackEvent("gif_export_success", {
        size: exportSize,
        durationMs: Math.round(performance.now() - exportStartedAt),
      });
    } else if (format === "mp4") {
      trackEvent("mp4_export_success", {
        size: exportSize,
        durationMs: Math.round(performance.now() - exportStartedAt),
      });
    } else if (format === "sbs") {
      trackEvent("sbs_export_success", {
        durationMs: Math.round(performance.now() - exportStartedAt),
      });
    }
    isExportDialogOpen.value = false;
    finishExporting();
  } catch (error) {
    if (error instanceof ExportCanceledError || session.canceled) {
      if (activeExportSession === session) {
        finishExporting();
      }
      return;
    }

    if (activeExportSession !== session) {
      return;
    }

    if (format !== "live" && format !== "photo") trackEvent(
      format === "gif"
        ? "gif_export_failure"
        : format === "mp4"
          ? "mp4_export_failure"
          : "sbs_export_failure",
      {
      reason: error instanceof Error ? error.name : "unknown",
      durationMs: Math.round(performance.now() - exportStartedAt),
      },
    );

    if (error instanceof SbsDimensionsMismatchError) {
      setRecoverableError("sbs-dimensions-mismatch");
    } else if (error instanceof MemoryBudgetExceededError) {
      setRecoverableError("image-too-large");
    } else {
      setRecoverableError("export-failed");
    }
    isExportDialogOpen.value = false;
  } finally {
    releaseStereoSplit(temporaryExportSource);
    session.cancelTask = null;
    if (activeExportSession === session) {
      activeExportSession = null;
      exportProgress.value = { stage: "preparing", progress: 0 };
    }
  }
}

function handleExportCanceled() {
  mp4SupportGeneration += 1;
  const session = activeExportSession;
  if (session) {
    invalidateActiveExportSession();
    activeExportSession = null;
    finishExporting();
    exportProgress.value = { stage: "preparing", progress: 0 };
    // The dialog stays open. Resume any high-resolution probes interrupted by export.
    if (Object.values(mp4Support.value).some(sizes => Object.values(sizes).includes(null))) {
      void refreshMp4Support();
    }
    return;
  }

  isExportDialogOpen.value = false;
}

function handlePlaybackToggle() {
  const wasPlaying = state.settings.isPlaying;
  if (manualView.value && wasPlaying) viewpoint.value = preview.value?.currentView() ?? 0;
  const wasWiggle = state.previewMode === "wiggle";
  togglePlayback();
  if (
    (!wasWiggle || !wasPlaying) &&
    state.previewMode === "wiggle" &&
    state.settings.isPlaying
  ) {
    trackEvent("wiggle_play");
  }
}

onUnmounted(() => {
  cancelAutoAlignment();
  uploadGeneration += 1;
  wiggleCreationGeneration += 1;
  layoutChangeGeneration += 1;
  invalidateActiveExportSession();
  releaseCurrentResources();
  currentSourceFile = null;
  pairOriginals.value = undefined;
});

const alignmentLab = import.meta.env.DEV && new URLSearchParams(location.search).get("alignment") === "1";
const method = ref<AlignmentMethod>("drag");
const initialOffset = ref({ x: 0, y: 0 });
const alignmentRevision = ref(0);
function selectAlignment(next: AlignmentMethod) {
  if (state.phase !== "preview") return;
  cancelAutoAlignment();
  if (state.previewMode === "wiggle") showAlignPreview();
  method.value = next;
  alignmentRevision.value++;
  zoom.value = 1;
}
const uploader = ref<InstanceType<typeof UploadPanel>>()
const guide = ref<HTMLDialogElement>()
const zoom = ref(1)
const preview = ref<InstanceType<typeof PreviewCanvas>>();
const compositionPreview = shallowRef<ReturnType<InstanceType<typeof PreviewCanvas>['compositionPreview']>>();
let resumeMotion = false;
watch(() => state.stereoSplit, () => { savedCrop.value = undefined; });
function openComposition() {
  if (smoothPending.value || state.phase !== "preview") return;
  const motion = preview.value?.compositionPreview();
  if (!motion) return;
  resumeMotion = state.settings.isPlaying;
  if (resumeMotion) togglePlayback();
  compositionPreview.value = motion;
}
function closeComposition() {
  compositionPreview.value = undefined;
  if (resumeMotion && !state.settings.isPlaying) togglePlayback();
}
function applyComposition(value?: Composition) {
  if (value && state.stereoSplit) {
    const bounds = compositionBounds(state.stereoSplit, state.settings);
    const [w,h] = value.preset.split(':').map(Number);
    const aspect = w && h ? w/h : (bounds.width*value.width)/(bounds.height*value.height);
    savedCrop.value = {selection:value, bounds, aspect};
  } else savedCrop.value = undefined;
  zoom.value = 1;
  closeComposition();
}
watch(showStageInput, () => { zoom.value = 1 })
</script>

<template>
  <main class="app-shell" @dragover.prevent @drop.prevent :class="{ editing: adding || !showStageInput }" :lang="isEnglish ? 'en' : 'zh-CN'">
    <SiteHeader :english="isEnglish" :editing="adding || !showStageInput" :adding="adding" :replacing="adding && !!state.stereoSplit" :motion="state.previewMode === 'wiggle'" :preparing="smoothPending"
      :busy="reading || isLayoutChanging || state.phase !== 'preview' && !showStageInput || state.phase === 'loading'"
      @toggle-locale="toggleLocale" @back="deleteImg" @resume="adding=false" @save="openExportDialog"
      @guide="guide?.showModal()" @open="adding=true" />
    <dialog class="guide" ref="guide">
      <button @click="guide?.close()" :aria-label="isEnglish ? 'Close' : '关闭'">×</button>
      <h2>{{ isEnglish ? 'Quick guide' : '使用指南' }}</h2>
      <p>{{ isEnglish ? 'Choose two JPG/PNG photos or one stereo file (MPO or a combined image). Processing stays in your browser.' : '点击「开始创作」，选择或拖入两张 JPG / PNG 照片，或单个 MPO 文件、左右或上下拼接的立体图。照片仅在浏览器内处理。' }}</p>
      <p>{{ isEnglish ? 'Open a sample and choose Smooth to explore different views with the slider. Adjust alignment to keep the subject steady, then choose a speed and export a GIF, MP4 or Android Motion Photo.' : '点击首页样片直接编辑。选择「平滑」后，拖动预览下方的视角滑块即可查看不同视角。在「调整对齐」中让主体重合，再选择播放速度，导出 GIF、MP4 或安卓实况照片。' }}</p>
    </dialog>
    <button v-if="alignmentLab && showStageInput && !adding" class="lab-entry" :disabled="state.phase==='loading'" @click="uploader?.demo()">
      {{ isEnglish ? 'Alignment lab · Try a sample →' : '对齐实验 · 试用样片 →' }}
    </button>
    <UploadPanel v-if="adding || showStageInput" ref="uploader" :disabled="reading || state.phase === 'loading'"
      :locale="state.locale" :adding="adding" :replacing="!!state.stereoSplit"
      @start="adding=true" @cancel="adding=false"
      @edit-sample="(file, offset) => handleFileAccepted(file, undefined, offset)"
      @file-accepted="handleFileAccepted" @pair-accepted="handleFileAccepted" @invalid-pair="invalidPair" @file-rejected="setUploadRejectedError"/>
    <section v-if="!showStageInput" v-show="!adding" class="lab-workspace" @dragover.prevent @drop.prevent="replaceDrop">
      <div class="workbench-zone">
        <section
          class="preview-workspace"
          :aria-label="isEnglish ? 'Preview stage' : '预览舞台'"
        >
          <div class="preview-stage-shell" :style="{ '--zoom': zoom }">
            <PreviewCanvas
              ref="preview" :crop="crop"
              v-if="state.previewMode === 'wiggle'"
              @preparing="smoothPending = $event" @failed="smoothFailed"
              :phase="state.phase"
              :selected-file="state.selectedFile"
              :processed-image="state.processedImage"
              :stereo-split="state.stereoSplit"
              :settings="state.settings"
              :locale="state.locale"
            />

            <div v-else class="alignment-preview-wrap">
              <SubjectAlignment v-if="alignmentLab && state.stereoSplit && autoAlignmentStatus !== 'running'"
                :key="alignmentRevision" :pair="state.stereoSplit" :english="isEnglish"
                :settings="state.settings" :method="method" :disabled="state.phase !== 'preview' || isLayoutChanging"
                @manual="cancelAutoAlignment" @change="handleAlignmentChanged"
                @preview="zoom = 1; handleCreateWiggle()" @overlay="selectAlignment('drag')" />
              <AlignmentPreviewPanel v-else
                :phase="state.phase"
                :stereo-split="state.stereoSplit"
                :settings="state.settings"
                :locale="state.locale"
                :auto-alignment-status="autoAlignmentStatus"
              />
              <button
                v-if="state.detection?.format !== 'pair'"
                class="layout-toggle"
                type="button"
                :disabled="
                  !state.processedImage ||
                  state.phase !== 'preview' ||
                  isLayoutChanging
                "
                :title="
                  state.processedImage
                    ? layoutToggleLabel
                    : isEnglish
                      ? 'Only for JPG/PNG combined images'
                      : '仅适用于 JPG/PNG 拼接图'
                "
                :aria-label="
                  state.processedImage
                    ? layoutToggleLabel
                    : isEnglish
                      ? 'Image layout is available for JPG/PNG only'
                      : '图片布局仅适用于 JPG/PNG'
                "
                @click="toggleLayout"
              >
                <svg
                  v-if="nextLayout === 'top-bottom'"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path d="M4 8h16M4 16h16M8 4l-4 4 4 4M16 12l4 4-4 4" />
                </svg>
                <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M8 4v16M16 4v16M4 8l4-4 4 4M12 16l4 4 4-4" />
                </svg>
              </button>
            </div>
          </div>
          <div class="transport">
            <button v-if="state.previewMode === 'wiggle'" :disabled="state.phase !== 'preview'" @click="handlePlaybackToggle">
              {{ state.settings.isPlaying ? (isEnglish ? 'Ⅱ  Pause' : 'Ⅱ  暂停') : (isEnglish ? '▶  Play' : '▶  播放') }}
            </button>
            <label v-if="manualView" class="view-scrub">
              {{ isEnglish ? 'L' : '左' }}
              <input type="range" min="0" :max="SMOOTH_STEPS" :value="viewpoint"
                :class="{automatic:state.settings.isPlaying}" :aria-label="isEnglish?'Viewpoint':'视角'"
                :disabled="smoothPending || state.phase !== 'preview'" @input="seekView" @click="seekView"/>
              {{ isEnglish ? 'R' : '右' }}
            </label>
            <span v-else-if="crop && state.previewMode === 'wiggle'">{{ isEnglish ? 'Crop applied' : '已应用构图' }} · {{ crop.preset === 'free' ? (isEnglish ? 'Free' : '自由') : crop.preset === 'original' ? (isEnglish ? 'Original' : '原比例') : crop.preset }}</span>
            <span v-else>{{ state.selectedFile?.name }}</span>
            <svg v-if="state.previewMode === 'wiggle'" class="zoom-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15 15l7 7M6 10h8M10 6v8"/></svg>
            <input type="range" min="1" max="3" step="0.1" v-model.number="zoom" :aria-label="isEnglish ? 'Zoom' : '缩放'"/>
            <button @click="zoom = 1">{{ Math.round(zoom * 100) }}%</button>
          </div>
        </section>

        <section
          class="controls-zone"
          :aria-label="isEnglish ? 'Controls' : '控制'"
        >
          <ControlPanel
            :preparing="smoothPending"
            @compose="openComposition"
            :settings="state.settings"
            :is-wiggle-mode="state.previewMode === 'wiggle'"
            :alignment-limit="alignmentLimit"
            :locale="state.locale"
            :disabled="state.phase !== 'preview' || isLayoutChanging"
            @alignment-changed="handleAlignmentChanged"
            @overlay-opacity-changed="handleOverlayOpacityChanged"
            @alignment-reset="handleAlignmentReset"
            :lab-method="alignmentLab ? method : undefined"
            @method="selectAlignment"
            @create-wiggle-requested="alignmentLab && (zoom = 1); handleCreateWiggle()"
            @swap-eyes-toggled="toggleSwapEyes"
            @speed-changed="setSpeed"
            @motion-changed="changeMotion"
            @align-preview-requested="showAlignPreview"
          />
        </section>

        <CompositionEditor v-if="compositionPreview" :motion="compositionPreview" :initial="crop" :english="isEnglish"
          @cancel="closeComposition" @apply="applyComposition" />
        <div
          v-if="state.phase === 'creating'"
          class="workspace-loading"
          role="status"
          aria-live="polite"
        >
          <span class="loading-indicator" aria-hidden="true" />
          {{ isEnglish ? "Preparing motion preview" : "正在准备动效预览" }}
        </div>
      </div>
    </section>

    <MessageCenter
      :messages="messages"
      :locale="state.locale"
      @dismissed="dismissMessage"
    />

    <GifExportDialog
      v-if="isExportDialogOpen"
      :initial-size="state.settings.exportSize"
      :is-exporting="state.phase === 'exporting'"
      :is-mpo="isMpoInput"
      :preview-crop="Boolean(crop)"
      :photo-plan="photoPlan"
      :full-photo-plan="fullPhotoPlan"
      :locale="state.locale"
      :gif-frame-count="motionCount"
      :gif-source-dimensions="gifSourceDimensions"
      :crop-overlap-gif-memory-plans="cropOverlapGifMemoryPlans"
      :full-frame-gif-memory-plans="fullFrameGifMemoryPlans"
      :crop-overlap-mp4-plans="cropOverlapMp4Plans"
      :full-frame-mp4-plans="fullFrameMp4Plans"
      :sbs-memory-plan="sbsMemoryPlan"
      :memory-profile="memoryBudget.kind"
      :progress="exportProgress"
      @canceled="handleExportCanceled"
      @confirmed="handleExportConfirmed"
    />

    <footer class="app-footer">
      <span>{{ isEnglish ? "Beta" : "测试版" }} v{{ appVersion }}</span>
      <button class="text-action" type="button" @click="isPrivacyOpen = true">
        {{ isEnglish ? "Privacy" : "隐私政策" }}
      </button>
      <a :href="feedbackHref" target="_blank" rel="noopener noreferrer">{{
        isEnglish ? "Feedback" : "反馈"
      }}</a>
    </footer>
    <PrivacyModal
      v-if="isPrivacyOpen"
      :locale="state.locale"
      @closed="isPrivacyOpen = false"
    />
  </main>
</template>
