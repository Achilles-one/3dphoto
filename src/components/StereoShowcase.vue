<script setup lang="ts">
import { ref } from 'vue';
defineProps<{ english:boolean; disabled:boolean }>();
const emit = defineEmits<{ select:[id:number, offset:{x:number;y:number}] }>();
const offsets = [{x:37,y:2},{x:35,y:1}];
const paused = ref(typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
function draw(event:Event, offset:{x:number;y:number}) {
  const img = event.target as HTMLImageElement;
  const w = img.naturalWidth / 2, h = img.naturalHeight;
  const x = offset.x * w / 600, y = offset.y * w / 600;
  img.parentElement!.querySelectorAll('canvas').forEach((canvas,i) => {
    canvas.width = 320;
    canvas.height = Math.round(320 * (h-y) / (w-x));
    canvas.getContext('2d')!.drawImage(img,i ? w : x,i ? 0 : y,w-x,h-y,0,0,320,canvas.height);
  });
}
</script>

<template>
  <section class="showcase" :aria-label="english ? 'Samples' : '示例'">
    <label class="cover-view">
      <span aria-hidden="true">⊙</span>{{ english ? 'Pan' : '平移' }} <b>0°</b>
      <input type="range" min="-6" max="6" value="0" disabled :aria-label="english ? 'Cover pan' : '首页平移'"/>
    </label>
    <div class="samples" :class="{ paused }">
      <span class="sample-title">{{ english ? 'Samples' : '示例' }}</span>
      <button class="sample-toggle" @click="paused=!paused" :aria-label="paused ? (english?'Play samples':'播放样片') : (english?'Pause samples':'暂停样片')">
        <span aria-hidden="true">{{ paused ? '▶' : 'Ⅱ' }}</span>
      </button>
      <button v-for="(offset,i) in offsets" :key="i" class="sample"
        :disabled="disabled" :aria-label="(english ? 'Edit sample ' : '编辑样片 ') + (i+1)"
        @click="emit('select',i+1,offset)">
        <canvas/><canvas/>
        <img hidden alt="" :src="'stereo-'+(i+1)+'.jpg'" @load="draw($event,offset)"/>
      </button>
    </div>
  </section>
</template>

<style scoped>
.showcase { justify-content:space-between; font-size:14px; }
.cover-view { display:flex; align-items:center; gap:16px; flex:1; min-width:0; white-space:nowrap; }
.cover-view span { font-size:12px; }
.cover-view b { color:var(--color-accent); font:600 18px var(--font-mono); }
.cover-view input {
  appearance:none; flex:1; min-width:0; width:0; height:26px; opacity:1; cursor:default;
  margin:0 clamp(4px,3vw,52px);
  background:
    linear-gradient(#ffffffbb,#ffffffbb) center/100% 1px no-repeat,
    linear-gradient(90deg,#ffffffbb 1px,transparent 1px) left center/10% 21px repeat-x,
    linear-gradient(90deg,#ffffff88 1px,transparent 1px) left center/2% 9px repeat-x;
}
.cover-view input::-webkit-slider-thumb { appearance:none; width:19px; height:19px; border-radius:50%; border:3px solid var(--color-accent); background:#162626; }
.cover-view input::-moz-range-thumb { width:13px; height:13px; border-radius:50%; border:3px solid var(--color-accent); background:#162626; }
.samples { margin-left:auto; gap:12px; }
.sample-toggle { min-height:44px; font-size:14px; }
.sample-toggle span { color:var(--color-accent); display:inline-block; min-width:28px; }
.sample { position:relative; width:clamp(104px,9vw,156px); aspect-ratio:1.55; overflow:hidden; border:1px solid #ffffff90; border-radius:6px; }
.sample:hover { outline:2px solid var(--color-accent); }
canvas { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; }
canvas+canvas { opacity:0; }
.samples:not(.paused) canvas+canvas { animation:eye 400ms steps(1,end) infinite; }
.samples:not(.paused) .sample:last-child canvas+canvas { animation-delay:-100ms; }
@keyframes eye { 50% { opacity:1; } }
@media(max-width:760px) {
  .showcase { flex-direction:column; gap:6px; }
  .cover-view input { margin:0; background-size:100% 1px,20% 19px,4% 8px; }
  .cover-view { width:100%; font-size:13px; gap:10px; }
  .samples { width:100%; gap:8px; }
  .sample-title { font-size:13px; }
  .sample-toggle { margin-right:auto; font-size:13px; }
  .sample { width:min(26vw,110px); }
}
</style>
