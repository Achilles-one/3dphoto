<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { useDialogFocus } from "@/composables/useDialogFocus";
import { estimateGifFileBytes, estimatePngFileBytes } from "@/core/exportEstimate";
import { getExportPreference } from "@/core/preferences";
import { getRecommendedGifSize, type GifExportMemoryPlans, type MemoryBudgetKind, type SbsExportMemoryPlan } from "@/core/memoryBudget";
import { getExportDimensions } from "@/core/sizePolicy";
import type { ExportFormat, ExportFraming, ExportSelectionSize, ExportSize, Locale, Mp4ExportSize } from "@/types/app";
import { formatFileSize } from "@/utils/file";
import type { EyeChoice, StillFormat } from "@/core/stillExport";

interface Mp4OptionPlan {
  dimensions: { width: number; height: number };
  durationMs: number;
  outputBytes: number;
  allowed: boolean;
  codecSupported: boolean | null;
}
type Mp4OptionPlans = Record<Mp4ExportSize, Mp4OptionPlan>;

const props = defineProps<{
  previewCrop?: boolean;
  fullPhotoPlan: {width:number; height:number; allowed:boolean} | null;
  photoPlan: {width:number; height:number; allowed:boolean} | null;
  initialSize: ExportSize;
  isExporting: boolean;
  isMpo: boolean;
  locale: Locale;
  gifFrameCount: number;
  gifSourceDimensions: { width: number; height: number } | null;
  cropOverlapGifMemoryPlans: GifExportMemoryPlans | null;
  fullFrameGifMemoryPlans: GifExportMemoryPlans | null;
  cropOverlapMp4Plans: Mp4OptionPlans | null;
  fullFrameMp4Plans: Mp4OptionPlans | null;
  sbsMemoryPlan: SbsExportMemoryPlan | null;
  memoryProfile: MemoryBudgetKind;
  progress: { stage: "preparing" | "encoding" | "ready"; progress: number };
}>();

const emit = defineEmits<{ canceled: []; confirmed: [format: ExportFormat, exportSize: ExportSelectionSize, framing: ExportFraming, eye: EyeChoice, still: StillFormat] }>();
const eye = ref<EyeChoice>("left");
const still = ref<StillFormat>("jpg");
const sides = ["left","right","both"] as const;
const preference = getExportPreference();
const preferredSize = props.cropOverlapGifMemoryPlans
  ? getRecommendedGifSize(
      props.cropOverlapGifMemoryPlans,
      preference.size === "small" || preference.size === "medium" || preference.size === "large" || (preference.format === "gif" && preference.size === "original")
        ? preference.size
        : props.initialSize,
    )
  : props.initialSize;
const selectedSize = ref<ExportSize>(preference.format === "gif" && preference.size === "original"
  ? "original" : preferredSize ?? props.initialSize);
const selectedMp4Size = ref<Mp4ExportSize>(preference.size === "1440" || preference.size === "2160" || preference.size === "2880" || (preference.format !== "gif" && preference.size === "original") ? preference.size : "1080");
const selectedFormat = ref<ExportFormat>(
  props.isMpo && preference.format === "sbs" && props.sbsMemoryPlan?.allowed
    ? "sbs"
    : preference.format === "mp4" || preference.format === "live"
      ? preference.format
      : "gif",
);
const usesVideo = computed(() => selectedFormat.value === "mp4" || selectedFormat.value === "live");
const selectedFraming = ref<ExportFraming>("crop-overlap");
const dialogElement = ref<HTMLElement | null>(null);
useDialogFocus(dialogElement, () => emit("canceled"));

const isEn = computed(() => props.locale === "en");
const copy = computed(() => isEn.value ? {
  title: "Export", format: "Format", gif: "Looping animation", mp4: "High-quality video", sbs: "Original SBS PNG", framing: "Export framing",
  cropOverlap: "Crop overlap", fullFrame: "Full frame", cropHint: "Trim edges to avoid gaps.", fullHint: "Keep all content. Gaps may appear.",
  size: "GIF size (maximum edge)", estimated: "Estimated", unavailable: "Unavailable on this device",
  small: "720", medium: "1080", large: "1440", original: "Original",
  mp4Size: "MP4 size (maximum edge)", seconds: "seconds", localMp4Unavailable: "Local MP4 encoding is unavailable in this browser.", checkingMp4: "Checking encoder…",
  noUpscale: "No upscaling", preparing: "Preparing frames", encoding: "Encoding", progress: "Keep this window open while the file is created.",
  cancel: "Cancel", cancelExport: "Cancel export", confirm: "Export", creating: "Creating file…",
  conservative: "A conservative memory limit is active for this device.", none: "No GIF size fits the current device memory budget.",
} : {
  title: "导出作品", format: "输出格式", gif: "自动循环的动图", mp4: "高清无声视频", sbs: "原始 SBS PNG", framing: "导出取景",
  cropOverlap: "去除白边", fullFrame: "完整画面", cropHint: "裁掉两张照片未重叠的边缘", fullHint: "保留全部内容，边缘可能留白",
  size: "GIF 尺寸（最长边）", estimated: "预计", unavailable: "当前设备不可用",
  small: "720", medium: "1080", large: "1440", original: "原始",
  mp4Size: "MP4 尺寸（最长边）", seconds: "秒", localMp4Unavailable: "当前浏览器不支持本地 MP4 编码。", checkingMp4: "正在检测编码器…",
  noUpscale: "不放大源图", preparing: "正在准备帧", encoding: "正在编码", progress: "文件创建期间请保持此窗口打开。",
  cancel: "取消", cancelExport: "取消导出", confirm: "导出", creating: "正在创建文件…",
  conservative: "当前设备使用保守内存限制。", none: "当前设备没有可执行的 GIF 尺寸。",
});

const formatLabel = computed(() => ({
  gif: 'GIF', mp4: 'MP4', live: isEn.value ? 'Motion Photo' : '实况照片',
  photo: still.value.toUpperCase(), sbs: 'SBS PNG',
})[selectedFormat.value]);
const activeGifMemoryPlans = computed(() =>
  selectedFraming.value === "crop-overlap"
    ? props.cropOverlapGifMemoryPlans
    : props.fullFrameGifMemoryPlans,
);
const activeMp4Plans = computed(() =>
  selectedFraming.value === "crop-overlap"
    ? props.cropOverlapMp4Plans
    : props.fullFrameMp4Plans,
);
const mp4FormatDisabled = computed(() => {
  const plans = [props.cropOverlapMp4Plans, props.fullFrameMp4Plans]
    .filter((value): value is Mp4OptionPlans => Boolean(value));
  return plans.length > 0 && plans.every((plan) =>
    Object.values(plan).every((option) => !option.allowed || option.codecSupported === false),
  );
});
watch(mp4FormatDisabled, (disabled) => {
  if (disabled && usesVideo.value) selectedFormat.value = "gif";
});
watch(activeGifMemoryPlans, (plans) => {
  if (!plans || selectedSize.value === "original" || plans[selectedSize.value].allowed) {
    return;
  }

  const recommended = getRecommendedGifSize(plans, selectedSize.value);
  if (recommended) {
    selectedSize.value = recommended;
  }
}, { immediate: true });
const exportSizes = computed(() => (["small", "medium", "large", "original"] as ExportSize[]).map((value) => {
  const plan = activeGifMemoryPlans.value?.[value];
  const dimensions = plan?.dimensions ?? (props.gifSourceDimensions ? getExportDimensions(props.gifSourceDimensions, value) : null);
  const isSourceSize = Boolean(dimensions && props.gifSourceDimensions && dimensions.width === props.gifSourceDimensions.width && dimensions.height === props.gifSourceDimensions.height);
  const description = [
    dimensions ? `${dimensions.width} × ${dimensions.height}` : null,
    dimensions ? `${copy.value.estimated} ${formatFileSize(estimateGifFileBytes(dimensions.width, dimensions.height, props.gifFrameCount))}` : null,
    isSourceSize ? copy.value.noUpscale : null,
    plan && !plan.allowed ? (isEn.value ? "Memory limit" : "超出内存预算") : null,
  ].filter(Boolean).join(" · ");
  return { value, label: copy.value[value], disabled: Boolean(plan && !plan.allowed), description };
}));
const liveCover = computed(() => {
  const photo = selectedFraming.value === "crop-overlap" ? props.photoPlan : props.fullPhotoPlan;
  const video = activeMp4Plans.value?.[selectedMp4Size.value]?.dimensions;
  return photo?.allowed ? photo : video;
});
const mp4Sizes = computed(() => (["1080", "1440", "2160", "2880", "original"] as Mp4ExportSize[]).map((value) => {
  const plan = activeMp4Plans.value?.[value];
  const description = plan
    ? [
        `${plan.dimensions.width} × ${plan.dimensions.height}`,
        selectedFormat.value === "live" ? null : `${copy.value.estimated} ${formatFileSize(plan.outputBytes)}`,
        `${(plan.durationMs / 1000).toFixed(2).replace(/\.00$/, "")} ${copy.value.seconds}`,
        !plan.allowed ? (isEn.value ? "Memory or file size limit" : "超出内存或文件大小限制")
          : plan.codecSupported === null ? copy.value.checkingMp4
          : plan.codecSupported === false ? (isEn.value ? "Encoder unavailable" : "编码器不支持此尺寸") : null,
      ].filter(Boolean).join(" · ")
    : copy.value.checkingMp4;
  return {
    value,
    label: value === "original" ? copy.value.original : value,
    description,
    disabled: Boolean(plan && (!plan.allowed || plan.codecSupported === false)),
  };
}));

const memoryGuidance = computed(() => {
  if (!activeGifMemoryPlans.value) return null;
  const recommended = getRecommendedGifSize(activeGifMemoryPlans.value, selectedSize.value);
  if (!recommended) return copy.value.none;
  return props.memoryProfile === "conservative" ? copy.value.conservative : null;
});
const canConfirm = computed(() => {
  if (props.isExporting) return false;
  if (selectedFormat.value === "photo") return Boolean(props.photoPlan?.allowed);
  if (selectedFormat.value === "sbs") return Boolean(props.sbsMemoryPlan?.allowed);
  if (selectedFormat.value === "gif") return activeGifMemoryPlans.value?.[selectedSize.value].allowed ?? true;
  const plan = activeMp4Plans.value?.[selectedMp4Size.value];
  return Boolean(plan?.allowed && plan.codecSupported === true);
});
const sbsDescription = computed(() => {
  const dimensions = props.sbsMemoryPlan?.dimensions;
  if (!dimensions) return props.sbsMemoryPlan ? copy.value.unavailable : "";
  return `${dimensions.width} × ${dimensions.height} · ${copy.value.estimated} ${formatFileSize(estimatePngFileBytes(dimensions.width, dimensions.height))}`;
});
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" role="presentation" @click.self="emit('canceled')">
      <section
        ref="dialogElement"
        class="export-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
      >
        <header class="dialog-header export-dialog-header">
          <h2 id="export-title">{{ copy.title }}</h2>
          <button v-if="!isExporting" type="button" :aria-label="isEn ? 'Close' : '关闭'" @click="emit('canceled')">×</button>
        </header>

        <p v-if="previewCrop" class="memory-guidance">{{ isEn ? 'Using your composition' : '按当前构图导出' }}</p>
        <fieldset class="export-format-options" :disabled="isExporting">
          <legend>{{ copy.format }}</legend>
          <label :class="{ active: selectedFormat === 'gif' }">
            <input v-model="selectedFormat" type="radio" name="export-format" value="gif" />
            <span><strong>GIF</strong><small>{{ copy.gif }}</small></span>
          </label>
          <label :class="{ active: selectedFormat === 'mp4', unavailable: mp4FormatDisabled }">
            <input v-model="selectedFormat" type="radio" name="export-format" value="mp4" :disabled="mp4FormatDisabled" />
            <span><strong>MP4</strong><small>{{ mp4FormatDisabled ? copy.localMp4Unavailable : copy.mp4 }}</small></span>
          </label>
          <label :class="{ active: selectedFormat === 'live', unavailable: mp4FormatDisabled }">
            <input v-model="selectedFormat" type="radio" name="export-format" value="live" :disabled="mp4FormatDisabled" />
            <span><strong>{{ isEn ? 'Motion Photo' : '实况照片' }}</strong><small>{{ mp4FormatDisabled ? (isEn ? 'Unavailable in this browser' : '当前浏览器暂不支持') : (isEn ? 'Android · Album support varies' : '安卓 · 部分相册仅显示静态图') }}</small></span>
          </label>
          <label v-if="isMpo" :class="{ active: selectedFormat === 'sbs' }">
            <input v-model="selectedFormat" type="radio" name="export-format" value="sbs" :disabled="!sbsMemoryPlan?.allowed" />
            <span><strong>SBS PNG</strong><small>{{ sbsDescription }}</small></span>
          </label>
        </fieldset>

        <details class="professional">
          <summary>{{ isEn ? 'Professional export' : '专业导出' }} <span v-if="selectedFormat==='photo'">{{ isEn ? 'Single-eye photo' : '单眼静态照片' }} · {{ formatLabel }}</span></summary>
          <fieldset class="export-format-options" :disabled="isExporting">
            <label :class="{active:selectedFormat==='photo'}">
              <input v-model="selectedFormat" type="radio" name="export-format" value="photo" />
              <span><strong>{{ isEn ? 'Single-eye photo' : '单眼静态照片' }}</strong>
                <small v-if="photoPlan">{{ copy.original }} · {{photoPlan.width}} × {{photoPlan.height}}</small>
              </span>
            </label>
          </fieldset>
          <fieldset v-if="selectedFormat==='photo'" class="photo-options" :disabled="isExporting">
            <legend>{{ isEn ? 'Current eye order' : '按当前左右眼顺序' }}</legend>
            <div>
              <button v-for="(side,i) in sides" :key="side" type="button" :aria-pressed="eye===side" @click="eye=side">
                {{ (isEn ? ['Left','Right','Both files'] : ['左眼','右眼','分别保存'])[i] }}
              </button>
            </div>
            <div>
              <button type="button" :aria-pressed="still==='jpg'" @click="still='jpg'">JPG</button>
              <button type="button" :aria-pressed="still==='png'" @click="still='png'">PNG</button>
            </div>
            <small v-if="!photoPlan?.allowed">{{ isEn ? 'Not enough memory at original size.' : '当前内存预算不足以导出原始尺寸。' }}</small>
            <small v-else-if="eye==='both'">{{ isEn ? 'Allow two downloads in your browser.' : '将下载两个文件，请允许浏览器连续下载。' }}</small>
          </fieldset>
        </details>

        <p v-if="selectedFormat === 'gif' && memoryGuidance" class="memory-guidance" aria-live="polite">{{ memoryGuidance }}</p>

        <p v-if="usesVideo && activeMp4Plans && Object.values(activeMp4Plans).every((plan) => plan.codecSupported === false)" class="memory-guidance" aria-live="polite">{{ copy.localMp4Unavailable }}</p>

        <details v-if="!previewCrop && selectedFormat !== 'sbs' && selectedFormat !== 'photo'" class="framing">
          <summary>{{ copy.framing }} <span>{{ selectedFraming === 'crop-overlap' ? copy.cropOverlap : copy.fullFrame }}</span></summary>
          <fieldset class="export-format-options" :aria-label="copy.framing" :disabled="isExporting">
          <label :class="{ active: selectedFraming === 'crop-overlap' }">
            <input v-model="selectedFraming" type="radio" name="export-framing" value="crop-overlap" />
            <span><strong>{{ copy.cropOverlap }}</strong><small>{{ copy.cropHint }}</small></span>
          </label>
          <label :class="{ active: selectedFraming === 'full-frame' }">
            <input v-model="selectedFraming" type="radio" name="export-framing" value="full-frame" />
            <span><strong>{{ copy.fullFrame }}</strong><small>{{ copy.fullHint }}</small></span>
          </label>
          </fieldset>
        </details>

        <fieldset v-if="selectedFormat === 'gif'" class="export-size-options" :disabled="isExporting">
          <legend>{{ copy.size }}</legend>
          <label
            v-for="size in exportSizes"
            :key="size.value"
            :class="{ active: selectedSize === size.value, unavailable: size.disabled }"
          >
            <input v-model="selectedSize" type="radio" name="gif-size" :value="size.value" :disabled="size.disabled" />
            <span><strong>{{ size.label }}</strong><small>{{ size.description }}</small></span>
          </label>
        </fieldset>

        <fieldset v-if="usesVideo" class="export-size-options" :disabled="isExporting">
          <legend>{{ selectedFormat === 'live' ? (isEn ? 'Video (longest edge)' : '视频尺寸（最长边）') : copy.mp4Size }}</legend>
          <label
            v-for="size in mp4Sizes"
            :key="size.value"
            :class="{ active: selectedMp4Size === size.value, unavailable: size.disabled }"
          >
            <input v-model="selectedMp4Size" type="radio" name="mp4-size" :value="size.value" :disabled="size.disabled" />
            <span><strong>{{ size.label }}</strong><small>{{ size.description }}</small></span>
          </label>
        </fieldset>

        <small v-if="selectedFormat === 'live' && liveCover" aria-live="polite">
          {{ isEn ? 'Cover' : '静态封面' }} · {{ liveCover.width }} × {{ liveCover.height }}
          · {{ 'allowed' in liveCover ? copy.original : (isEn ? 'Matches video due to memory limit' : '内存受限，跟随视频尺寸') }}
        </small>

        <div v-if="isExporting" class="export-progress" aria-live="polite" aria-busy="true">
          <div class="export-progress-heading">
            <strong>{{ progress.stage === 'preparing' ? copy.preparing : copy.encoding }}</strong>
            <span>{{ Math.round(progress.progress * 100) }}%</span>
          </div>
          <div class="export-progress-track" aria-hidden="true">
            <span :style="{ width: `${Math.max(4, progress.progress * 100)}%` }" />
          </div>
          <p>{{ copy.progress }}</p>
        </div>

        <div class="dialog-actions">
          <button type="button" @click="emit('canceled')">{{ isExporting ? copy.cancelExport : copy.cancel }}</button>
          <button
            class="primary-action"
            :class="{ 'is-loading': isExporting }"
            type="button"
            :disabled="!canConfirm"
            :aria-busy="isExporting"
            @click="emit('confirmed', selectedFormat, selectedFormat==='photo' ? 'original' : usesVideo ? selectedMp4Size : selectedSize, selectedFraming, eye, still)"
          >{{ isExporting ? copy.creating : copy.confirm + " " + formatLabel }}</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.export-dialog-header { display:flex; align-items:center; justify-content:space-between; }
.export-dialog-header h2 { margin:0; font-size:1.25rem; font-weight:600; }
.export-dialog-header button { width:44px; height:44px; margin:-6px -8px; font-size:24px; }
.export-dialog-header button:hover { color:var(--color-accent); }
details { border-bottom:1px solid var(--color-rule); }
summary span { float:right; color:var(--color-ink-body); font-size:13px; }
.export-dialog details fieldset.export-format-options { margin:0; }
.export-dialog fieldset { min-width:0; }
.export-dialog fieldset label { padding-inline:8px; cursor:pointer; min-height:44px; }
.export-dialog fieldset label:hover:not(:has(:disabled)) { background:var(--color-surface-muted); }
.export-dialog fieldset label.active:not(:has(:disabled)) { background:var(--color-accent-soft); }
.export-dialog label.active strong { color:var(--color-accent); }
.export-dialog label:has(:disabled) { cursor:not-allowed; }
.export-dialog label:has(:disabled) strong { color:var(--color-ink-muted); }
.export-dialog { scroll-padding-bottom:88px; }
@media (min-width: 761px) {
  .export-dialog .dialog-actions { position:sticky; bottom:-28px; margin-bottom:-28px; padding-bottom:20px; background:var(--color-surface); }
}
summary { cursor:pointer; padding:12px 0; font-size:14px; color:var(--color-accent); }
.professional .export-format-options { margin:0; }
.photo-options { border:0; padding:0 0 14px; margin:12px 0 0; min-width:0; }
.photo-options legend,.photo-options small { color:#bfcacb; font-size:13px; }
.photo-options div { display:flex; gap:8px; margin:8px 0; }
.photo-options button { flex:1; border:1px solid var(--color-rule-strong); font-size:14px; border-radius:6px; min-height:42px; }
.photo-options button[aria-pressed=true] { border-color:currentColor; color:var(--color-accent); background:var(--color-accent-soft); }
</style>
