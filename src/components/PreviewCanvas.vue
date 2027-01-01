<script setup lang="ts">
import { computed, shallowRef, nextTick, onBeforeUnmount, ref, watch } from 'vue';

import { WiggleRenderer, type Composition } from '@/core/wiggleRenderer';
import type { AppPhase, Locale, UploadedFileInfo, WiggleSettings } from '@/types/app';
import type { ProcessedImageInfo } from '@/types/image';
import type { StereoSplitResult } from '@/types/stereo';

const props = defineProps<{
  phase: AppPhase;
  selectedFile: UploadedFileInfo | null;
  processedImage: ProcessedImageInfo | null;
  stereoSplit: StereoSplitResult | null;
  settings: WiggleSettings;
  locale: Locale;
  crop?: Composition;
}>();

const canvasElement = ref<HTMLCanvasElement | null>(null);
const canvasShell = ref<HTMLDivElement | null>(null);
const previewStage = ref<HTMLDivElement | null>(null);
const emit = defineEmits<{ preparing: [busy: boolean]; failed: [] }>();
const preparing = ref(false);
const renderer = shallowRef<WiggleRenderer | null>(null);
defineExpose({
  seek: (index:number) => renderer.value?.seek(index),
  currentView: () => renderer.value?.currentView(),
  compositionPreview: () => renderer.value?.compositionPreview() });
watch(() => props.crop, crop => renderer.value?.setComposition(crop));
let resizeObserver: ResizeObserver | null = null;

const hasPreview = computed(() => Boolean(props.selectedFile && props.stereoSplit));

function ensureRenderer() {
  if (!canvasElement.value) {
    return null;
  }

  renderer.value ??= new WiggleRenderer(canvasElement.value, status => {
    preparing.value = status === 'preparing';
    emit('preparing', preparing.value);
    if (status === 'failed') emit('failed');
  });
  return renderer.value;
}

function resizeCanvas() {
  const activeRenderer = ensureRenderer();
  const shell = canvasShell.value;
  const stage = previewStage.value;

  if (!activeRenderer || !shell || !stage) {
    return;
  }

  const { clientWidth: width, clientHeight: height } = stage;
  if (!width || !height) return;
  shell.style.width = "100%";
  shell.style.height = "100%";
  activeRenderer.setSize(width, height);
}

async function renderPreview() {
  await nextTick();
  const activeRenderer = ensureRenderer();

  if (!activeRenderer || !props.stereoSplit) {
    return;
  }

  resizeCanvas();
  resizeObserver?.disconnect();
  resizeObserver = previewStage.value ? new ResizeObserver(resizeCanvas) : null;
  if (resizeObserver && previewStage.value) {
    resizeObserver.observe(previewStage.value);
  }
  activeRenderer.render(props.stereoSplit, props.settings);
  activeRenderer.setComposition(props.crop);
}

watch(
  () => [props.stereoSplit, props.settings.swapEyes, props.settings.isPlaying, props.settings.intermediateFrames, props.settings.smooth] as const,
  () => {
    if (props.stereoSplit) {
      void renderPreview();
    } else {
      renderer.value?.destroy();
      renderer.value = null;
    }
  },
  { immediate: true },
);

watch(
  () => [props.settings.speed, props.settings.smoothCycleMs] as const,
  () => {
    if (props.stereoSplit) {
      void renderPreview();
    }
  },
);

watch(
  () => [props.settings.alignmentX, props.settings.alignmentY] as const,
  () => {
    if (props.stereoSplit) {
      void renderPreview();
    }
  },
);

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  renderer.value?.destroy();
});
</script>

<template>
  <section class="preview-panel preview-stage-panel preview-state" :aria-label="locale === 'en' ? 'Motion preview' : '动效预览'">
    <div
      ref="previewStage"
      class="preview-stage"
      :class="{ 'has-wiggle-canvas': hasPreview }"
    >
      <template v-if="phase === 'loading'">{{ locale === 'en' ? 'Preparing Motion preview…' : '正在准备 动效预览…' }}</template>
      <template v-else-if="selectedFile && stereoSplit">
        <div
          ref="canvasShell"
          class="wiggle-canvas-shell"
        >
          <canvas
            v-if="hasPreview"
            ref="canvasElement"
            class="wiggle-canvas"
            :aria-label="locale === 'en' ? 'Motion preview' : '动效预览'"
          />
        </div>
        <p v-if="preparing" class="smooth-progress" role="status">
          {{ locale === 'en' ? 'Generating smooth motion…' : '正在生成平滑动效…' }}
        </p>
      </template>
      <template v-else>{{ locale === 'en' ? 'Your motion preview will appear here.' : '动效预览会显示在这里。' }}</template>
    </div>
  </section>
</template>
