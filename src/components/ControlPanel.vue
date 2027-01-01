<script setup lang="ts">
import type { AlignmentMethod } from "@/core/pointAlignment";
import type { WiggleSettings } from "@/types/app";
import { computed } from "vue";

const props = defineProps<{
  settings: WiggleSettings;
  disabled: boolean;
  isWiggleMode: boolean;
  preparing?: boolean;
  labMethod?: AlignmentMethod;
  alignmentLimit: number;
  locale: "zh-CN" | "en";
}>();

const emit = defineEmits<{
  method: [value: AlignmentMethod];
  alignmentChanged: [alignmentX: number, alignmentY: number];
  overlayOpacityChanged: [overlayOpacity: number];
  alignmentReset: [];
  createWiggleRequested: [];
  speedChanged: [speed: number];
  swapEyesToggled: [];
  alignPreviewRequested: [];
  compose: [];
  motionChanged: [mode: 'classic' | 'blend' | 'smooth'];
}>();

const axes = ['alignmentX','alignmentY'] as const;
type Axis = typeof axes[number];
function setOffset(axis: Axis, value: number) {
  const v = Number.isFinite(value)
    ? Math.max(-props.alignmentLimit, Math.min(props.alignmentLimit, Math.round(value)))
    : props.settings[axis];
  emit('alignmentChanged', axis === 'alignmentX' ? v : props.settings.alignmentX,
    axis === 'alignmentY' ? v : props.settings.alignmentY);
  return v;
}
function commitOffset(axis: Axis, event: Event) {
  const input = event.target as HTMLInputElement;
  input.value = String(setOffset(axis, input.valueAsNumber));
}
function sliderValue(event: Event): number {
  return Number((event.target as HTMLInputElement).value);
}

const methods = ['point','pair','drag'] as const;
const modes = ['classic', 'blend', 'smooth'] as const;
const selectedMode = computed(() => props.settings.smooth ? 'smooth' :
  props.settings.intermediateFrames ? 'blend' : 'classic');
const interval = computed(() => props.settings.smooth ? props.settings.smoothCycleMs ?? 800 : props.settings.speed);
const timingLabel = computed(() => props.settings.smooth ?
  (props.locale === 'en' ? 'Round trip' : '往返周期') :
  (props.locale === 'en' ? 'Frame interval' : '每帧间隔'));

function emitSpeed(event: Event) {
  const input = event.target as HTMLInputElement;
  emit("speedChanged", input.valueAsNumber);
  input.value = String(interval.value);
}
</script>

<template>
  <section
    class="controls-panel"
    :aria-label="props.locale === 'en' ? 'Preview controls' : '预览控制'"
  >
    <div class="inspector-title">
      <svg viewBox="0 0 32 26" width="30" fill="none" stroke="#72eee9" stroke-width="2"><path d="M0 13H7L12 3L20 23L25 13H32"/></svg>
      {{ isWiggleMode ? (locale === 'en' ? 'Motion' : '动态效果') : (locale === 'en' ? 'Alignment' : '画面对齐') }}
    </div>
    <div v-if="labMethod" class="subject-tools">
      <p>{{ locale==='en' ? 'Fix subject · Lab' : '固定主体 · 对齐实验' }}</p>
      <div class="rhythms">
        <button v-for="(item,i) in methods" :key="item" :disabled="disabled"
          :aria-pressed="!isWiggleMode && labMethod===item" @click="emit('method',item)">
          {{ (locale==='en'? ['Single','Pair','Drag']:['单击定位','双点对齐','拖动叠图'])[i] }}
        </button>
      </div>
    </div>
    <template v-if="!isWiggleMode">
      <template v-if="!labMethod || labMethod==='drag'">
      <div class="control-group">
        <header class="control-group-header">
          <span class="control-group-label">{{
            props.locale === "en" ? "ALIGN" : "对齐"
          }}</span>
          <span class="control-group-note">{{
            props.locale === "en" ? "Calibration" : "校准"
          }}</span>
        </header>
        <div class="align-control-stack">
          <div class="slider-grid align-slider-grid">
            <div v-for="(axis,i) in axes" :key="axis" class="slider-control">
              <span class="slider-label" :id="axis">{{ (locale==='en' ? ['Horizontal','Vertical'] : ['水平偏移','垂直偏移'])[i] }}</span>
              <div class="nudge">
                <button v-for="step in [-1,1]" :key="step" type="button"
                  :aria-labelledby="axis+' '+axis+step" :id="axis+step"
                  :disabled="disabled || settings[axis]*step>=alignmentLimit"
                  @click="setOffset(axis,settings[axis]+step)">
                  {{ step<0?'−':'+' }}<span class="visually-hidden">1 px</span>
                </button>
                <label><input type="number" :aria-labelledby="axis" :value="settings[axis]"
                  :min="-alignmentLimit" :max="alignmentLimit" :disabled="disabled"
                  @change="commitOffset(axis,$event)" @keydown.enter="commitOffset(axis,$event)"/> px</label>
              </div>
              <input type="range" :aria-labelledby="axis" :min="-alignmentLimit" :max="alignmentLimit"
                :value="settings[axis]" :disabled="disabled" @input="setOffset(axis,sliderValue($event))"/>
            </div>
            <label class="slider-control"
              ><span class="slider-label">{{
                props.locale === "en" ? "Overlay" : "叠加强度"
              }}</span
              ><input
                type="range"
                min="10"
                max="90"
                :value="Math.round(settings.overlayOpacity * 100)"
                :disabled="disabled"
                :aria-label="
                  props.locale === 'en' ? 'Overlay opacity' : '叠加强度'
                "
                @input="
                  emit('overlayOpacityChanged', sliderValue($event) / 100)
                "
              /><strong
                >{{ Math.round(settings.overlayOpacity * 100) }}%</strong
              ></label
            >
            <button
              class="secondary-action reset-action"
              type="button"
              :disabled="disabled"
              @click="emit('alignmentReset')"
            >
              {{ locale==='en' ? 'Restore initial alignment' : '恢复初始对齐' }}
            </button>
          </div>
        </div>
      </div>
      </template>
      <div class="control-group control-group-action">
        <header class="control-group-header">
          <span class="control-group-label">{{
            props.locale === "en" ? "MOTION" : "运动"
          }}</span>
          <span class="control-group-note">{{
            props.locale === "en" ? "Create" : "创建"
          }}</span>
        </header>
        <button
          class="primary-action workspace-action"
          type="button"
          :disabled="disabled"
          @click="emit('createWiggleRequested')"
        >
          {{ props.locale === "en" ? "Preview motion" : "预览动效" }}
        </button>
      </div>
    </template>
    <template v-else>
      <div class="control-group">
        <div class="wiggle-control-grid">
          <p>{{ locale === 'en' ? 'Motion style' : '运动方式' }}</p>
          <div class="rhythms">
            <button v-for="(mode,i) in modes" :key="mode" :disabled="disabled"
              :aria-pressed="selectedMode === mode" @click="emit('motionChanged', mode)">
              <svg aria-hidden="true" viewBox="0 0 80 48" fill="none" stroke="currentColor" stroke-width="2">
                <path :d="['M6 36H40V12H74','M6 36H23V24H57V12H74','M6 36C40 36 40 12 74 12'][i]"/>
              </svg>
              {{ (locale === 'en' ? ['Classic','Blend','Smooth'] : ['经典','叠化','平滑'])[i] }}
              <small aria-hidden="true">{{ (locale === 'en' ? ['Direct cuts','Crossfade','In-between views'] : ['直接切换','渐变过渡','连续往返'])[i] }}</small>
            </button>
          </div>
          <label class="control-row">
            <span class="control-row-label">{{
              timingLabel
            }}</span>
            <span class="control-value">
              <input
                type="number"
                :min="settings.smooth ? 480 : 100" :max="settings.smooth ? 8000 : 2000" :step="settings.smooth ? 10 : 1" :value="interval"
                :disabled="disabled"
                :aria-label="timingLabel"
                @change="emitSpeed"
              />
              <span aria-hidden="true">ms</span>
            </span>
          </label>
          <input type="range" :min="settings.smooth ? 480 : 100" :max="settings.smooth ? 8000 : 2000" :step="settings.smooth ? 10 : 1" :value="interval" :disabled="disabled"
            :aria-label="timingLabel" @input="emitSpeed"/>
          <div class="control-row">
            <span class="control-row-label">{{
              props.locale === "en" ? "Swap Eyes" : "交换左右眼"
            }}</span>
            <button
              class="toggle-control"
              type="button"
              :disabled="disabled"
              :aria-pressed="settings.swapEyes"
              :aria-label="props.locale === 'en' ? 'Swap eyes' : '交换左右眼'"
              @click="emit('swapEyesToggled')"
            >
              <span class="toggle-track" aria-hidden="true"
                ><span class="toggle-thumb"
              /></span>
            </button>
          </div>
          <div v-if="!labMethod" class="edit-tools">
            <button type="button" class="secondary-action reset-action"
              :disabled="disabled" @click="emit('alignPreviewRequested')">
              {{ props.locale === "en" ? "Adjust Alignment" : "调整对齐" }}
            </button>
            <button type="button" class="secondary-action reset-action"
              :disabled="disabled || preparing" @click="emit('compose')">
              <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 2v16h16M2 6h16v16"/></svg>
              {{ locale === 'en' ? 'Compose' : '构图' }}
            </button>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.edit-tools{display:flex;gap:10px}
.edit-tools button{flex:1;display:flex;gap:7px;align-items:center;justify-content:center}
</style>
