<script setup lang="ts">
defineProps<{ english: boolean; editing: boolean; adding:boolean; replacing:boolean; busy: boolean; motion: boolean; preparing: boolean }>()
defineEmits(['toggleLocale','back','resume','save','guide','open'])
</script>

<template>
  <header class="mast">
    <component :is="editing ? 'button' : 'div'" class="signature" :disabled="editing && busy"
      :aria-label="editing ? (english ? 'Wiggy · Home' : 'Wiggy · 返回首页') : undefined"
      @click="editing && $emit('back')">
      <img src="/favicon.svg?wiggy" alt="" /> Wiggy
    </component>
    <button v-if="replacing" class="resume" :disabled="busy" @click="$emit('resume')">← {{ english ? 'Resume editing' : '返回编辑' }}</button>
    <button v-else-if="editing" :disabled="busy" @click="$emit('back')" :aria-label="english?'Home':'返回首页'">← <span>{{ english ? 'Home' : '首页' }}</span></button>
    <button v-if="editing && !adding" :disabled="busy" @click="$emit('open')" :aria-label="english?'Start creating':'开始创作'">＋ <span>{{ english ? 'Start creating' : '开始创作' }}</span></button>
    <nav>
      <button v-if="!editing || (adding && !replacing)" @click="$emit('guide')">{{ english ? 'Guide' : '使用指南' }}</button>
      <button @click="$emit('toggleLocale')">{{ english ? '中文' : 'EN' }}</button>
      <button v-if="editing && !adding && motion" class="bright" :disabled="busy || preparing" @click="$emit('save')">↑ {{ english ? 'Export' : '导出' }}</button>
    </nav>
  </header>
</template>

<style scoped>
@media(max-width:760px) {
  .editing .mast > button:not(.signature,.resume) { font-size:21px; min-width:32px; }
  .mast .resume { font-size:14px; color:var(--color-accent); }
  .mast > button span { display:none; }
  .mast nav { gap:10px; }
}
@media(max-width:380px) {
  .editing .mast { gap:6px; }
  .editing .signature { font-size:19px; }
}
</style>
