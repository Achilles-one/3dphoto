<script setup lang="ts">
import { ref, onBeforeUnmount } from "vue";

import StereoShowcase from './StereoShowcase.vue';
import { isAcceptedImageFile, isMpoFile } from "@/utils/file";

const props = defineProps<{
  disabled?: boolean;
  adding:boolean;
  replacing:boolean;
  locale: 'zh-CN' | 'en';
  selectedFile?: { name: string } | null;
}>();

const emit = defineEmits<{
  start: [];
  cancel: [];
  fileAccepted: [file: File];
  editSample: [file:File,offset:{x:number;y:number}];
  fileRejected: [];
  pairAccepted: [left: File, right: File];
  invalidPair: [];
}>();

const fileInput = ref<HTMLInputElement | null>(null);
const isDragging = ref(false);

function openFilePicker() {
  if (props.disabled) {
    return;
  }

  fileInput.value?.click();
}

function handleCandidate(file: File | undefined) {
  if (!file || props.disabled) {
    return;
  }

  if (!isAcceptedImageFile(file)) {
    emit("fileRejected");
    return;
  }

  emit("fileAccepted", file);
}

const dialog = ref<HTMLDialogElement>();
const slots = ref<Array<{file:File;url:string}|null>>([null,null]);
function clearPair() {
  for(const item of slots.value) if(item) URL.revokeObjectURL(item.url);
  slots.value=[null,null];
}
onBeforeUnmount(clearPair);
function acceptFiles(files: FileList|File[]|null|undefined, slot?: number) {
  if (!files?.length || props.disabled || demoPending.value) return;
  const list=Array.from(files);
  if (list.length===1 && slot===undefined) { handleCandidate(list[0]); return; }
  if (list.length>2 || list.some(f=>!isAcceptedImageFile(f)||isMpoFile(f))) {
    if(dialog.value?.open) dialog.value.close();
    emit('invalidPair');return;
  }
  list.forEach((file,index)=>{
    const at=list.length===2?index:slot!;
    const old=slots.value[at];
    if(old) URL.revokeObjectURL(old.url);
    slots.value[at]={file,url:URL.createObjectURL(file)};
  });
  if(!dialog.value?.open)dialog.value?.showModal();
}
function chooseEye(e:Event,i:number){
  const input=e.target as HTMLInputElement;
  acceptFiles(input.files,i);
  input.value='';
}
function submitPair(){
  const [left,right]=slots.value;
  if(!left||!right)return;
  dialog.value?.close();
  emit('pairAccepted',left.file,right.file);
}
function handleFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  acceptFiles(input.files);
  input.value = "";
}

function handleDrop(event: DragEvent) {
  isDragging.value = false;
  if (props.disabled) {
    return;
  }

  acceptFiles(event.dataTransfer?.files);
}
const demoPending = ref(false)
const pairInput = ref<HTMLInputElement>();
const en = () => props.locale === 'en'
async function demo(id = 1, offset?:{x:number;y:number}) {
  if (demoPending.value || props.disabled) return
  demoPending.value = true
  try {
    const name = 'stereo-' + id + '.jpg'
    const response = await fetch(import.meta.env.BASE_URL + name)
    if (!response.ok) throw new Error()
    const file = new File([await response.blob()], name, { type: 'image/jpeg' });
    if (offset) emit('editSample',file,offset);
    else handleCandidate(file);
  } catch {
    emit('fileRejected')
  } finally {
    demoPending.value = false
  }
}
defineExpose({ demo, acceptFiles })
</script>

<template>
  <section v-if="!adding" class="landing">
    <div class="garden">
      <svg class="focus-mark" viewBox="0 0 80 80" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <path d="M14 1H1V14 M66 1H79V14 M1 66V79H14 M79 66V79H66 M33 40H47 M40 33V47"/>
      </svg>
    </div>
    <div class="pitch">
      <h1>{{ en() ? 'Photos' : '让照片，' }}<br>{{ en() ? 'in motion.' : '动起来。' }}</h1>
      <p>{{ en() ? 'Make GIFs, videos and Motion Photos from stereo pairs.' : '用立体照片制作动图、视频和实况照片。' }}</p>
      <div class="launch">
        <button class="bright" :disabled="disabled || demoPending" @click="emit('start')">
          {{ disabled || demoPending ? (en() ? 'Loading…' : '读取中…') : (en() ? 'Start creating ↗' : '开始创作 ↗') }}
        </button>
      </div>
    </div>
    <StereoShowcase :english="en()" :disabled="!!disabled || demoPending" @select="demo"/>
  </section>
  <section v-else class="import-stage" :class="{dragging:isDragging}"
    @dragover.prevent="isDragging=true" @dragleave.prevent="isDragging=false" @drop.prevent="handleDrop">
    <h1>{{ disabled ? (en()?'Opening…':'读取中…') : (en()?'Add your photos':'添加你的照片') }}</h1>
    <div class="choices">
      <button :disabled="disabled" @click="openFilePicker">
        <svg viewBox="0 0 80 52" aria-hidden="true"><rect x="5" y="5" width="70" height="42" rx="5"/><path d="M40 5v42M10 37l12-14 12 14m12 0 12-14 12 14"/></svg>
        <strong>{{ en()?'One stereo photo':'一张立体照片' }}</strong>
        <small>{{ en()?'MPO · Side by side · Top/bottom':'MPO · 左右拼接 · 上下拼接' }}</small>
      </button>
      <button :disabled="disabled" @click="dialog?.showModal()">
        <svg viewBox="0 0 80 52" aria-hidden="true"><rect x="2" y="5" width="33" height="42" rx="5"/><rect x="45" y="5" width="33" height="42" rx="5"/><path d="M7 37l12-14 11 14m20 0 12-14 11 14"/></svg>
        <strong>{{ en()?'Two regular photos':'两张普通照片' }}</strong>
        <small>{{ en()?'Left and right views · JPG or PNG':'同一场景的左右视角 · JPG / PNG' }}</small>
      </button>
    </div>
    <input ref="fileInput" hidden type="file" accept="image/jpeg,image/png,image/mpo,.mpo" :disabled="disabled" @change="handleFileChange"/>
    <p><span>{{ en()?'Or drop files here · ':'也可拖放照片到这里 · ' }}</span>{{ en()?'Processed locally':'仅在本机处理' }}</p>
    <details><summary>{{ en()?'How do I take a stereo pair?':'如何拍摄立体照片？' }}</summary>
      <p>{{ en()?'Take a photo, move the camera a few centimetres to the right without turning it, then shoot again. Keep the subject still.':'选择静止的主体，拍好第一张后，保持镜头朝向不变，向右平移几厘米再拍一张。第一张为左眼，第二张为右眼。' }}</p>
    </details>
    <button v-if="replacing" class="return" :disabled="disabled" @click="emit('cancel')">{{ en()?'Cancel and resume editing':'取消，继续编辑当前照片' }}</button>
    <dialog ref="dialog" class="guide pair-picker" @close="clearPair" @drop.stop.prevent="acceptFiles($event.dataTransfer?.files,0)" @dragover.stop.prevent>
      <button :aria-label="en()?'Close':'关闭'" @click="dialog?.close()">×</button>
      <h2>{{ en()?'Two photos':'两张照片' }}</h2>
      <p>{{ en()?'Take a photo, then move the camera a few centimetres to the right. Keep the subject still and the lens level.':'拍好第一张后，保持镜头朝向不变，向右平移几厘米再拍一张。尽量选择静止的主体。' }}</p>
      <input hidden ref="pairInput" type="file" multiple accept="image/jpeg,image/png" @change="chooseEye($event,0)">
      <button class="pick-both" @click="pairInput?.click()">{{ en()?'Select both photos':'一次选择两张照片' }}</button>
      <div class="eye-files">
        <label v-for="(item,i) in slots" :key="i" @drop.prevent.stop="acceptFiles($event.dataTransfer?.files,i)">
          <input class="visually-hidden" type="file" accept="image/jpeg,image/png" @change="chooseEye($event,i)"/>
          <img v-if="item" :src="item.url" alt=""/><span v-else>＋</span>
          <b>{{ (en()?['Left','Right']:['左眼照片','右眼照片'])[i] }}</b>
          <small>{{ item?.file.name || 'JPG / PNG' }}</small>
        </label>
      </div>
      <p>{{ en()?'Images are center-cropped to a common frame.':'两张照片会居中裁剪为相同画幅，仅在本机处理。' }}</p>
      <div class="pair-actions">
        <button :disabled="!slots[0] && !slots[1]" @click="slots.reverse()">{{ en()?'⇄ Swap':'⇄ 交换左右' }}</button>
        <button class="bright" :disabled="!slots[0]||!slots[1]" @click="submitPair">{{ en()?'Create →':'开始创作 →' }}</button>
      </div>
    </dialog>

  </section>
</template>

<style scoped>
.import-stage { min-height:calc(100svh - 68px); padding:40px 5vw; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:18px; text-align:center; }
.import-stage h1 { margin:0 0 14px; font-size:clamp(28px,3vw,44px); }
.choices { display:grid; grid-template-columns:1fr 1fr; gap:20px; width:min(680px,100%); }
.choices button { display:grid; justify-items:center; gap:10px; border:1px solid var(--color-rule-strong); background:var(--color-surface); border-radius:12px; padding:42px 12px; }
.choices button:hover:enabled { background:var(--color-accent-soft); border-color:var(--color-accent); }
.choices strong { font-size:19px; }
.choices svg { width:72px; fill:none; stroke:var(--color-accent); stroke-width:2; margin-bottom:12px; }
.choices small,.import-stage>p,details p { margin:0; font-size:14px; color:var(--color-ink-muted); }
details { max-width:490px; font-size:14px; }
summary,.guide .pick-both { cursor:pointer; color:var(--color-accent); padding:10px 0; }
.guide .pick-both { float:none; font-size:15px; }
.return { min-height:44px; }
dialog { text-align:left; }
@media(pointer:coarse) { .import-stage>p span { display:none; } }
@media(max-width:650px) {
  .import-stage { min-height:calc(100svh - 56px); gap:12px; }
  .choices { grid-template-columns:1fr; gap:12px; }
  .choices button { grid-template-columns:50px 1fr; text-align:left; justify-items:start; align-items:center; padding:20px 14px; gap:5px 12px; }
  .choices svg { grid-row:span 2; width:48px; margin:0; }
  .choices small { font-size:12px; }
}
</style>
