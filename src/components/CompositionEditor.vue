<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import type { Composition, WiggleRenderer } from '@/core/wiggleRenderer';

const props = defineProps<{
  motion: NonNullable<ReturnType<WiggleRenderer['compositionPreview']>>;
  initial?: Composition; english: boolean;
}>();
const emit = defineEmits<{ cancel: []; apply: [value?: Composition] }>();
const t = (en: string, zh: string) => props.english ? en : zh;
const dialog = ref<HTMLDialogElement>();
const board = ref<HTMLDivElement>();
const picture = ref<HTMLDivElement>();
const grid = ref(true);
const {image, draw, count, initial, interval, swapped} = props.motion;
const aspect = image.width / image.height;
const playing = ref(false);
const phase = ref(initial);
const steps = count / 2;
// Both halves of a round trip map to the same left-to-right view slider.
const position = computed(() => {
  const view = Math.min(phase.value, count - phase.value);
  return swapped ? steps - view : view;
});
let raf = 0;
let last = 0;
function pause(){
  cancelAnimationFrame(raf);
  playing.value = false;
}
function tick(time:number){
  const elapsed = Math.floor((time-last)/interval);
  if(elapsed>0){
    last += elapsed*interval;
    phase.value = (phase.value+elapsed)%count;
    draw(phase.value);
  }
  raf=requestAnimationFrame(tick);
}
function play(){
  if(playing.value) return pause();
  last=performance.now();
  playing.value=true;
  raf=requestAnimationFrame(tick);
}
function seek(view:number){
  pause();
  phase.value=swapped ? steps-view : view;
  draw(phase.value);
}
onBeforeUnmount(pause);
const ratios = ['free','original','1:1','3:4','4:5','16:9','9:16'];
const preset = ref(props.initial?.preset ?? 'free');
const ratio = (key: string) => {
  const [a,b] = key.split(':').map(Number);
  return b ? a! / b : aspect;
};
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo,n));
const percent = (n: number) => n * 100 + '%';
const full = { x:0, y:0, width:1, height:1 };
const box = ref({ ...full });
const photo = ref({ x:0, y:0, zoom:1 });
type Point = { x:number; y:number };
const frame = computed(() => {
  const {x,y,width,height} = box.value;
  return { left:percent(x), top:percent(y), width:percent(width), height:percent(height) };
});
const transform = computed(() => ({
  left:percent(photo.value.x), top:percent(photo.value.y), width:percent(photo.value.zoom)
}));
const center = () => ({x:box.value.x+box.value.width/2,y:box.value.y+box.value.height/2});
function place(x:number, y:number, zoom:number) {
  const b = box.value;
  photo.value = { x:clamp(x,b.x+b.width-zoom,b.x), y:clamp(y,b.y+b.height-zoom,b.y), zoom };
}
function magnify(value:number, anchor = center()) {
  pause();
  const p = photo.value, zoom = clamp(value,1,5);
  place(anchor.x-(anchor.x-p.x)*zoom/p.zoom, anchor.y-(anchor.y-p.y)*zoom/p.zoom, zoom);
}
function select(key:string) {
  pause();
  preset.value = key;
  if (key==='free') return;
  const r = ratio(key)/aspect;
  const width = Math.min(1,r), height = Math.min(1,1/r);
  const c = center(), p = photo.value;
  box.value = { x:(1-width)/2, y:(1-height)/2, width, height };
  place(p.x+.5-c.x,p.y+.5-c.y,p.zoom);
}
function reset() {
  pause();
  preset.value='free';
  box.value={...full};
  photo.value={x:0,y:0,zoom:1};
}
function finish() {
  const b=box.value, p=photo.value;
  if (b.width===1 && b.height===1 && p.zoom===1 && preset.value==='free') return emit('apply');
  emit('apply',{x:(b.x-p.x)/p.zoom,y:(b.y-p.y)/p.zoom,width:b.width/p.zoom,
    height:b.height/p.zoom,preset:preset.value,zoom:p.zoom,frameX:b.x,frameY:b.y});
}
onMounted(()=>{
  const saved=props.initial;
  if(saved){
    const {zoom}=saved;
    const width=saved.width*zoom, height=saved.height*zoom;
    box.value={x:saved.frameX,y:saved.frameY,width,height};
    place(box.value.x-saved.x*zoom,box.value.y-saved.y*zoom,zoom);
  }
  picture.value!.append(image);
  dialog.value!.showModal();
});

// Normalized stage coordinates keep the selection stable across phone rotation.
const points = new Map<number,Point>();
let drag = '';
let start = {x:0,y:0}, initialBox={...full}, initialPhoto={...photo.value};
let span=0;
function point(e:MouseEvent){
  const rect=board.value!.getBoundingClientRect();
  return {x:(e.clientX-rect.left)/rect.width,y:(e.clientY-rect.top)/rect.height};
}
function distance(){
  const [a,b]=Array.from(points.values());
  return Math.hypot((a!.x-b!.x)*aspect,a!.y-b!.y);
}
function down(e:PointerEvent){
  if(e.button!==0 || points.size>=2) return;
  pause();
  board.value!.setPointerCapture(e.pointerId);
  start=point(e);
  points.set(e.pointerId,start);
  if(points.size===2){span=distance();return}
  initialBox={...box.value};
  initialPhoto={...photo.value};
  drag=(e.target as HTMLElement).dataset.edge ?? 'pan';
}
function end(e:PointerEvent){
  if(!points.delete(e.pointerId)) return;
  if(points.size){
    start=Array.from(points.values())[0]!;
    initialPhoto={...photo.value};
    drag='pan';
  }
}
function move(e:PointerEvent){
  if(!points.has(e.pointerId)) return;
  const pos=point(e);
  points.set(e.pointerId,pos);
  if(points.size===2){
    const next=distance();
    if(span>0) magnify(photo.value.zoom*next/span);
    span=next;
    return;
  }
  const dx=pos.x-start.x, dy=pos.y-start.y;
  const p=initialPhoto, b=initialBox;
  if(drag==='pan') return place(p.x+dx,p.y+dy,p.zoom);
  // Hold the opposite corner (or the opposite edge midpoint) stationary.
  const sx=drag.includes('w') ? -1 : drag.includes('e') ? 1 : 0;
  const sy=drag.includes('n') ? -1 : drag.includes('s') ? 1 : 0;
  const ax=b.x+b.width*(1-sx)/2, ay=b.y+b.height*(1-sy)/2;
  const limit=(a:number,s:number)=>s<0?a:s>0?1-a:2*Math.min(a,1-a);
  const maxW=limit(ax,sx), maxH=limit(ay,sy);
  const minW=Math.min(.3,48/board.value!.clientWidth), minH=Math.min(.3,48/board.value!.clientHeight);
  let w=b.width+sx*dx,h=b.height+sy*dy;
  if(preset.value==='free'){
    w=clamp(w,minW,maxW);h=clamp(h,minH,maxH);
  }else{
    const r=ratio(preset.value)/aspect;
    if(!sx || (sy && Math.abs(dy*r)>Math.abs(dx))) w=h*r;
    w=clamp(w,Math.max(minW,minH*r),Math.min(maxW,maxH*r));
    h=w/r;
  }
  box.value={x:ax-w*(1-sx)/2,y:ay-h*(1-sy)/2,width:w,height:h};
  place(p.x,p.y,p.zoom);
}
function nudge(e:KeyboardEvent) {
  const delta:Record<string,number[]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
  const step=delta[e.key];
  if(!step)return;
  pause();
  e.preventDefault();
  const p=photo.value;
  place(p.x+step[0]!/board.value!.clientWidth,p.y+step[1]!/board.value!.clientHeight,p.zoom);
}
</script>

<template>
  <dialog ref="dialog" class="compose" aria-labelledby="compose-title" @cancel.prevent="emit('cancel')">
    <header>
      <button @click="emit('cancel')">{{ t('Cancel','取消') }}</button>
      <strong id="compose-title">{{ t('Compose','构图') }}</strong>
      <button class="bright" @click="finish">{{ t('Done','完成') }}</button>
    </header>
    <main>
      <div ref="board" class="board" tabindex="0" :aria-label="t('Drag to reposition','拖动画面或用方向键移动')"
        :style="{aspectRatio:aspect,width:'min(100cqw, '+aspect*100+'cqh)'}"
        @keydown="nudge" @pointerdown.prevent="down" @pointermove="move" @lostpointercapture="end"
        @pointercancel="end" @pointerup="end" @wheel.prevent="magnify(photo.zoom*Math.exp(-$event.deltaY*.0015),point($event))">
        <div class="mask"><div ref="picture" class="picture" :style="transform"></div><div class="shade" :style="frame"></div></div>
        <div class="frame" :style="frame">
          <div v-if="grid" class="thirds"></div>
          <i v-for="edge in ['nw','n','ne','e','se','s','sw','w']" :key="edge" :data-edge="edge"
            :style="{left:edge.includes('w')?'0':edge.includes('e')?'100%':'50%',top:edge.includes('n')?'0':edge.includes('s')?'100%':'50%',cursor:edge+'-resize'}"></i>
        </div>
      </div>
    </main>
    <div class="viewbar">
      <button type="button" @click="play" :aria-pressed="playing">
        {{ playing ? t('Ⅱ Pause','Ⅱ 暂停') : t('▶ Play','▶ 播放') }}
      </button>
      <span>{{ t('Left','左视角') }}</span>
      <input type="range" :aria-label="t('Viewpoint','视角')" min="0" :max="steps" step="1"
        :value="position" @pointerdown="pause" @input="seek(($event.target as HTMLInputElement).valueAsNumber)" />
      <span>{{ t('Right','右视角') }}</span>
    </div>
    <footer>
      <nav :aria-label="t('Aspect ratio','画幅比例')">
        <button v-for="key in ratios" :key="key" :aria-pressed="key===preset" @click="select(key)">
          <span :style="{width:Math.min(22,18*ratio(key))+'px',height:Math.min(18,22/ratio(key))+'px'}"></span>
          {{ key==='free'?t('Free','自由'):key==='original'?t('Original','原比例'):key }}
        </button>
      </nav>
      <div class="tools">
        <button @click="reset">↺ {{t('Reset','重置')}}</button>
        <input type="range" :aria-label="t('Crop zoom','构图缩放')" min="1" max="5" step=".01" :value="photo.zoom" @pointerdown="pause"
          @input="magnify(($event.target as HTMLInputElement).valueAsNumber)" />
        <output>{{Math.round(photo.zoom*100)}}%</output>
        <button :aria-pressed="grid" @click="grid=!grid">⊞ {{t('Grid','网格')}}</button>
      </div>
    </footer>
  </dialog>
</template>

<style scoped>
.compose[open]{position:fixed;inset:0;margin:0;padding:0;width:100%;height:100dvh;max-width:none;max-height:none;border:0;
  background:#101315;color:#f4f5f6;display:grid;grid-template-rows:auto minmax(0,1fr) auto auto;overflow:hidden;user-select:none}
.viewbar{display:flex;gap:12px;align-items:center;width:min(560px,92vw);margin:0 auto 8px;color:#bdc5ca;font-size:13px}
.viewbar button{min-width:70px;color:#74f3ed;border-radius:7px;background:#173436}
.viewbar input{flex:1;min-width:0;accent-color:#74f3ed;cursor:pointer}
header,.tools,nav{display:flex;align-items:center;justify-content:space-between}
header{padding:calc(10px + env(safe-area-inset-top)) 4vw 10px;border-bottom:1px solid #ffffff20}
button{min-height:42px;font-size:15px;touch-action:manipulation}
header button{min-width:72px}
main{container-type:size;margin:26px;display:grid;place-items:center;grid-template-columns:minmax(0,1fr)}
.board{position:relative;touch-action:none;cursor:grab}
.board:active{cursor:grabbing}
.mask,.frame,.picture,.shade,.thirds,i{position:absolute}
.mask{inset:0;overflow:hidden}
.picture :deep(canvas){display:block;width:100%;height:auto}
.shade{box-shadow:0 0 0 100vmax #030609b5}
.frame{outline:1px solid #fffe}
.thirds{inset:0;background:linear-gradient(90deg,transparent calc(100% - 1px),#fffa 0) 0 0/33.333% 100%,linear-gradient(transparent calc(100% - 1px),#fffa 0) 0 0/100% 33.333%}
.thirds:after{content:'+';position:absolute;left:50%;top:50%;translate:-50% -50%;font:20px monospace;color:white;text-shadow:0 1px 2px black}
i{translate:-50% -50%;width:36px;height:36px;display:grid;place-items:center}
i:before{content:'';width:10px;height:10px;background:white;border-radius:2px;box-shadow:0 1px 5px #0006}
i[data-edge="n"]:before,i[data-edge="s"]:before{width:23px;height:4px}
i[data-edge="e"]:before,i[data-edge="w"]:before{height:23px;width:4px}
footer{border-top:1px solid #ffffff20;padding:12px 8px calc(10px + env(safe-area-inset-bottom))}
nav,.tools{max-width:580px;margin:auto;gap:4px}
nav button{display:grid;grid-template-rows:24px auto;place-items:center;flex:1;padding:6px 0;border-radius:7px;font-size:13px;color:#bdc5ca}
nav span{border:1.5px solid;border-radius:2px}
nav button:first-child span{border-style:dashed}
button[aria-pressed=true]{color:#74f3ed}
nav button[aria-pressed=true]{background:#173436}
.tools{gap:12px;padding:8px 10px 0;font-variant-numeric:tabular-nums}
.tools input{flex:1;min-width:0;accent-color:#74f3ed}
output{font-size:13px;width:4ch}
@media(max-width:760px) and (orientation:portrait){
  header{padding-block:calc(6px + env(safe-area-inset-top)) 6px}
  main{margin:22px}
  .viewbar{margin-bottom:4px;gap:9px}
  footer{padding-block:6px calc(6px + env(safe-area-inset-bottom))}
  .tools{padding-top:4px}
  input[type=range]{height:36px;margin:0}
  i{width:40px;height:40px}
}
@media(max-height:500px){header,footer{padding:2px 12px}footer{display:flex;gap:12px}nav,.tools{flex:1}.tools{padding:0}}
</style>
