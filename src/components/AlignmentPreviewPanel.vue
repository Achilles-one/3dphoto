<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { AlignmentRenderer } from '@/core/alignmentRenderer';
import type { AppPhase, Locale, WiggleSettings } from '@/types/app';
import type { StereoSplitResult } from '@/types/stereo';

const props = defineProps<{
  phase: AppPhase;
  stereoSplit: StereoSplitResult | null;
  settings: WiggleSettings;
  locale: Locale;
  autoAlignmentStatus: 'idle' | 'running' | 'success' | 'failed';
}>();

const stage = ref<HTMLDivElement | null>(null);
const canvasElement = ref<HTMLCanvasElement | null>(null);
const lens = ref<HTMLCanvasElement | null>(null);
const pinned = ref(false);
const target = ref<{x:number; y:number} | null>(null);
function drawLens() {
  const c=canvasElement.value, l=lens.value, p=target.value;
  if (!c || !l || !p || !c.clientWidth || !c.clientHeight) return;
  const ctx=l.getContext('2d')!;
  const edge=48*c.width/c.clientWidth;
  ctx.fillStyle='#101214'; ctx.fillRect(0,0,288,288);
  ctx.drawImage(c,p.x*c.width-edge/2,p.y*c.height-edge/2,edge,edge,0,0,288,288);
}
function inspect(event: MouseEvent) {
  if (pinned.value || !canvasElement.value) return;
  const rect=canvasElement.value.getBoundingClientRect();
  target.value={x:(event.clientX-rect.left)/rect.width,y:(event.clientY-rect.top)/rect.height};
  drawLens();
}
function pin(event: MouseEvent) {
  if (pinned.value) { pinned.value=false; target.value=null; return; }
  inspect(event);
  pinned.value=true;
}
watch(()=>props.stereoSplit,()=>{pinned.value=false;target.value=null});
let renderer: AlignmentRenderer | null = null;
let rendererCanvas: HTMLCanvasElement | null = null;
let resizeObserver: ResizeObserver | null = null;

function resizeCanvas() {
  if (!stage.value || !renderer) {
    return;
  }

  // The canvas has explicit pixel dimensions and may be zoomed or hidden.
  const { clientWidth: width, clientHeight: height } = stage.value;
  if (!width || !height) return;
  renderer.setSize(width, height);
  drawLens();
}

function initializeRenderer() {
  const canvas = canvasElement.value;
  if (!canvas || !stage.value) {
    return;
  }

  if (renderer && rendererCanvas === canvas) {
    return;
  }

  resizeObserver?.disconnect();
  renderer?.destroy();
  renderer = new AlignmentRenderer(canvas);
  rendererCanvas = canvas;
  resizeObserver = new ResizeObserver(resizeCanvas);
  resizeObserver.observe(stage.value);
  resizeCanvas();
}

function renderAlignment() {
  if (!renderer || !props.stereoSplit) {
    return;
  }

  renderer.render(props.stereoSplit, props.settings);
  drawLens();
}

onMounted(async () => {
  await nextTick();
  initializeRenderer();
  renderAlignment();
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  renderer?.destroy();
  renderer = null;
  rendererCanvas = null;
});

watch(
  () => [
    props.stereoSplit,
    props.settings.alignmentX,
    props.settings.alignmentY,
    props.settings.overlayOpacity,
  ],
  async () => {
    await nextTick();
    initializeRenderer();
    renderAlignment();
  },
  { deep: false, flush: 'post' },
);
</script>

<template>
  <section class="alignment-panel preview-stage-panel preview-state" :aria-label="locale === 'en' ? 'Alignment preview' : '对齐预览'">
    <div ref="stage" class="align-stage">
      <slot name="stage-input" />
      <template v-if="phase === 'loading'">{{ locale === 'en' ? 'Preparing alignment preview…' : '正在准备对齐预览…' }}</template>
      <template v-else-if="stereoSplit">
        <canvas
          ref="canvasElement"
          class="alignment-canvas"
          @pointermove="inspect" @pointerleave="!pinned && (target=null)" @click="pin"
          :title="locale==='en' ? 'Click to pin or release the magnifier' : '点击锁定或关闭放大镜'"
          :aria-label="locale === 'en' ? 'Overlapped left and right views' : '左右眼叠加画面'"
        />
        <div class="align-loupe" v-show="target" :class="{opposite:target && target.x<.5}">
          <canvas ref="lens" width="288" height="288"/>
          <button v-if="pinned" @click="pinned=false;target=null">{{ locale==='en'?'Unpin ×':'取消锁定 ×' }}</button>
        </div>
        <p
          v-if="autoAlignmentStatus !== 'idle'"
          class="auto-alignment-status"
          role="status"
          aria-live="polite"
        >
          {{
            autoAlignmentStatus === 'running'
              ? locale === 'en' ? 'Identifying the main subject…' : '正在识别主要主体…'
              : autoAlignmentStatus === 'success'
                ? locale === 'en' ? 'Automatically aligned. Fine-tuning is available.' : '已自动对齐，可继续微调'
                : locale === 'en' ? 'Subject not identified reliably. Adjust manually.' : '未能可靠识别主体，请手动调整'
          }}
        </p>
      </template>
      <template v-else>
        {{ locale === 'en' ? 'Upload a stereo photo to align the left and right views here.' : '上传立体照片后，可在这里对齐左右眼画面。' }}
      </template>
    </div>
  </section>
</template>
