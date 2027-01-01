<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { getAlignmentLimit } from '@/core/alignment';
import { matchSubject, type AlignmentMethod, type Point } from '@/core/pointAlignment';
import type { StereoSplitResult } from '@/types/stereo';
import type { WiggleSettings } from '@/types/app';

const props = defineProps<{
  pair: StereoSplitResult; settings: WiggleSettings; method: AlignmentMethod;
  english: boolean; disabled: boolean;
}>();
const emit = defineEmits<{
  change: [x: number, y: number]; preview: []; overlay: []; manual: [];
}>();
const text = (en: string, zh: string) => props.english ? en : zh;
const note = ref('');
const picks = ref<(Point | null)[]>([null, null]);
const canvases: HTMLCanvasElement[] = [];
const lens = ref<HTMLCanvasElement>();
const lensStyle = ref<{left:string;top:string}>();
const panes = computed(() => props.method === 'pair' ? 2 : 1);
const hint = computed(() => {
  if (props.method === 'point') return text('Click a distinct detail to hold it steady.', '点击要固定的细节，例如眼睛，匹配成功后自动预览。');
  if (props.method === 'drag') return text('Drag the right eye over the left. Arrow keys move 1 px.', '拖动右眼图，让主体重合。方向键每次微调 1 px。');
  if (picks.value[0]) return text('Select the same detail on the right.', '请在右眼图上点选同一处。');
  if (picks.value[1]) return text('Select the same detail on the left.', '请在左眼图上点选同一处。');
  return text('Mark the same detail in both views.', '分别点击两张图中的同一处，完成后查看叠图。');
});

function paint() {
  const {leftView, rightView} = props.pair;
  for (let i=0; i<panes.value; i++) {
    const c = canvases[i];
    if (!c) continue;
    const view = i ? rightView : leftView;
    if (c.width !== view.width) c.width = view.width;
    if (c.height !== view.height) c.height = view.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(view.canvas, 0, 0);
    if (props.method === 'drag') {
      ctx.globalAlpha = props.settings.overlayOpacity;
      ctx.drawImage(rightView.canvas, props.settings.alignmentX, props.settings.alignmentY);
      ctx.globalAlpha = 1;
    }
    const mark = picks.value[i];
    if (mark && props.method === 'pair') {
      ctx.beginPath();
      ctx.arc(mark.x, mark.y, Math.max(7,c.width*.018), 0, 2*Math.PI);
      ctx.strokeStyle = '#111';
      ctx.lineWidth = Math.max(4,c.width*.006);
      ctx.stroke();
      ctx.lineWidth *= .5;
      ctx.strokeStyle = '#74f3ed';
      ctx.stroke();
    }
  }
}

let drag: { id:number; start:Point; x:number; y:number } | null = null;
function position(e: PointerEvent, c: HTMLCanvasElement) {
  const box = c.getBoundingClientRect();
  const scale = Math.min(box.width/c.width, box.height/c.height);
  return {
    x: Math.floor((e.clientX-box.left-box.width/2)/scale+c.width/2),
    y: Math.floor((e.clientY-box.top-box.height/2)/scale+c.height/2),
  };
}
function inspect(e: PointerEvent, c: HTMLCanvasElement, p: Point) {
  if (!lens.value) return;
  const bounds = c.parentElement!.parentElement!.getBoundingClientRect();
  lensStyle.value = { left: e.clientX-bounds.left < bounds.width/2 ? 'calc(100% - 125px)' : '12px', top:'10px' };
  const ctx = lens.value.getContext('2d')!;
  ctx.fillStyle = '#111'; ctx.fillRect(0,0,200,200);
  const edge = Math.min(90,Math.max(30,c.width*.07));
  ctx.drawImage(c,p.x-edge/2,p.y-edge/2,edge,edge,0,0,200,200);
  ctx.strokeStyle = '#74f3ed';ctx.lineWidth=2;
  ctx.beginPath();ctx.moveTo(80,100);ctx.lineTo(120,100);ctx.moveTo(100,80);ctx.lineTo(100,120);ctx.stroke();
}
function pointer(e: PointerEvent, i: number) {
  if (!e.isPrimary || props.disabled) return;
  const c = canvases[i]!, p = position(e,c);
  const inside = p.x>=0 && p.y>=0 && p.x<c.width && p.y<c.height;
  if (e.type === 'pointerdown' && inside && e.button === 0) {
    emit('manual');
    note.value = '';
    c.setPointerCapture(e.pointerId);
    drag = { id:e.pointerId,start:p,x:props.settings.alignmentX,y:props.settings.alignmentY };
  }
  if (e.type === 'pointerup') {
    lensStyle.value = undefined;
    if (drag?.id !== e.pointerId) return;
    drag = null;
    if (props.method === 'drag' || !inside) return;
    if (props.method === 'point') {
      const offset = matchSubject(props.pair,p,props.settings.alignmentY);
      if (!offset) {
        note.value = text('No reliable match. Try a sharper detail or use two points.', '未找到可靠匹配，已保留原偏移。请换个细节或使用双点对齐。');
        return;
      }
      emit('change',offset.x,offset.y);
      emit('preview');
      return;
    }
    picks.value[i] = p;
    const [l,r] = picks.value;
    if (l && r) {
      const x=l.x-r.x, y=l.y-r.y;
      if (Math.max(Math.abs(x),Math.abs(y)) > getAlignmentLimit(props.pair)) {
        picks.value[i]=null;
        note.value=text('Outside alignment range. Pick the same detail again.', '两点超出对齐范围，请重新选择对应点。');
      } else {
        emit('change',x,y);
        emit('overlay');
      }
    }
    paint();
    return;
  }
  if (props.method==='drag' && drag?.id===e.pointerId) {
    emit('change',drag.x+p.x-drag.start.x,drag.y+p.y-drag.start.y);
  }
  if (inside) inspect(e,c,p);
  else lensStyle.value=undefined;
}
function nudge(e: KeyboardEvent) {
  if (props.disabled || props.method!=='drag' || !e.key.startsWith('Arrow')) return;
  e.preventDefault();
  const dx=Number(e.key==='ArrowRight')-Number(e.key==='ArrowLeft');
  const dy=Number(e.key==='ArrowDown')-Number(e.key==='ArrowUp');
  emit('change',props.settings.alignmentX+dx,props.settings.alignmentY+dy);
}
watch(()=>[props.method,props.pair],()=>{
  picks.value=[null,null];note.value='';drag=null;lensStyle.value=undefined;paint();
},{flush:'post'});
watch(()=>[props.settings.alignmentX,props.settings.alignmentY,props.settings.overlayOpacity],paint,{flush:'post'});
onMounted(paint);
</script>

<template>
  <section class="subject-lab" :class="method">
    <div v-for="i in panes" :key="i" class="eye-pane">
      <canvas :ref="el=>{ if(el) canvases[i-1]=el as HTMLCanvasElement }" tabindex="0"
        :aria-label="i===1 ? text('Left view','左眼图') : text('Right view','右眼图')"
        @pointerdown="pointer($event,i-1)" @pointermove="pointer($event,i-1)" @pointerup="pointer($event,i-1)"
        @pointercancel="drag=null;lensStyle=undefined" @pointerleave="lensStyle=undefined" @keydown="nudge"/>
      <small v-if="method==='pair'">{{ i===1 ? text('Left','左眼') : text('Right','右眼') }}</small>
    </div>
    <canvas v-show="lensStyle" ref="lens" class="loupe" width="200" height="200" :style="lensStyle" aria-hidden="true"/>
    <p role="status" :class="{warning:note}">{{ note || hint }}</p>
  </section>
</template>

<style scoped>
.subject-lab { height:100%; position:relative; display:grid; grid-template-rows:minmax(0,1fr) auto; gap:6px; }
.pair { grid-template-columns:repeat(2,minmax(0,1fr)); }
.eye-pane { position:relative; overflow:hidden; min-width:0; min-height:0; }
.eye-pane canvas { width:100%; height:100%; object-fit:contain; cursor:crosshair; touch-action:none; display:block; }
.drag .eye-pane canvas { cursor:grab; }
.drag .eye-pane canvas:active { cursor:grabbing; }
.eye-pane small { position:absolute; top:12px; left:14px; background:#101214bd; padding:4px 10px; pointer-events:none; }
.subject-lab .loupe { position:absolute; transform:none; width:108px; border:2px solid #74f3ed; border-radius:50%; pointer-events:none; }
p { grid-column:1/-1; text-align:center; padding:6px 12px 12px; margin:0; font-size:14px; color:#8aeee8; }
.warning { color:#ffd582; }
@media(max-width:760px){
  .pair { grid-template-columns:1fr; grid-template-rows:repeat(2,minmax(0,1fr)) auto; }
  p { font-size:12px; }
}
</style>
