<script setup lang="ts">
import { FileJson, X } from '@lucide/vue'

// One JSON file, read in the browser and kept in memory. A file over 32 MiB or that does not parse is refused here
// and never sent. The API's verdict on a file is shown by the screen.
export interface Picked { name: string, data: unknown }
defineProps<{ label: string, hint: string, disabled?: boolean, optional?: boolean }>()
const picked = defineModel<Picked | null>({ required: true })

const id = useId()
const over = ref(false)
const parseError = ref('')
const input = ref<HTMLInputElement | null>(null)

// The server caps each document at 32 MiB; refuse a bigger file here, before reading it, so no request is sent.
const MAX_BYTES = 32 * 1024 * 1024
async function take(file: File | undefined) {
  parseError.value = ''
  if (!file) return
  if (file.size > MAX_BYTES) {
    picked.value = null
    parseError.value = `${file.name} is larger than 32 MiB.`
    return
  }
  try {
    picked.value = { name: file.name, data: JSON.parse(await file.text()) }
  } catch {
    picked.value = null
    parseError.value = `${file.name} is not valid JSON. Pick a Vault activity export.`
  }
}
const clear = () => { picked.value = null; parseError.value = ''; if (input.value) input.value.value = '' }
</script>

<template>
  <div class="dz">
    <label
      class="dz__zone"
      :class="{ 'dz__zone--over': over, 'dz__zone--set': picked, 'dz__zone--bad': parseError }"
      :for="id"
      @dragover.prevent="over = !disabled"
      @dragleave="over = false"
      @drop.prevent="over = false; if (!disabled) take($event.dataTransfer?.files[0])"
    >
      <FileJson class="dz__icon" aria-hidden="true" />
      <span class="dz__text">
        <span class="dz__label"><span :id="`${id}-label`">{{ label }}</span><span v-if="optional" class="dz__opt"> (optional)</span></span>
        <span class="dz__hint">{{ picked ? picked.name : hint }}</span>
      </span>
      <input
        :id="id"
        ref="input"
        class="dz__input"
        type="file"
        accept=".json,application/json"
        :disabled="disabled"
        :aria-labelledby="`${id}-label`"
        :aria-describedby="parseError ? `${id}-err` : undefined"
        @change="take(($event.target as HTMLInputElement).files?.[0])"
      >
    </label>
    <button v-if="picked" type="button" class="secondary-button dz__clear" :disabled="disabled" @click="clear">
      <X class="dz__x" aria-hidden="true" />Remove<span class="sr-only"> {{ picked.name }}</span>
    </button>
    <p v-if="parseError" :id="`${id}-err`" class="dz__error" role="alert">{{ parseError }}</p>
  </div>
</template>

<style scoped>
/* Remove sits on the zone's right edge (a sibling, not nested in the label), the same in every mode and width. */
.dz { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; min-width: 0; }
.dz__zone {
  flex: 1 1 260px; display: flex; align-items: center; gap: 12px; min-width: 0; cursor: pointer;
  padding: 12px 14px; border-radius: 12px; position: relative;
  border: 1.5px dashed var(--vg-text-muted);
  background: var(--vg-hover);
  transition: background 0.18s var(--vg-ease-out), border-color 0.18s var(--vg-ease-out);
}
.dz__zone:hover, .dz__zone--over { background: color-mix(in srgb, var(--vg-text-primary) 9%, transparent); border-color: var(--vg-text-primary); }
.dz__zone--set { border-style: solid; padding-right: 116px; }
.dz__zone--bad { border-color: var(--vg-critical); }
.dz__zone:focus-within { outline: 2px solid var(--vg-focus); outline-offset: 2px; }
.dz__icon { width: 20px; height: 20px; flex-shrink: 0; color: var(--vg-info); }
.dz__text { display: flex; flex-direction: column; min-width: 0; }
.dz__label { font-size: 13px; font-weight: 650; color: var(--vg-text-primary); }
.dz__opt { font-weight: 500; color: var(--vg-text-secondary); }
.dz__hint { font-size: 12.5px; color: var(--vg-text-secondary); overflow-wrap: anywhere; }
/* Visually hidden but focusable and clickable through its label. */
.dz__input { position: absolute; inset: 0; opacity: 0; width: 100%; height: 100%; cursor: pointer; }
.dz__clear { position: absolute; z-index: 1; top: 0; bottom: 0; right: 12px; height: max-content; margin-block: auto; }
.dz__x { width: 14px; height: 14px; }
.dz__error { flex-basis: 100%; margin: 0; font-size: 13px; font-weight: 600; color: var(--vg-critical); overflow-wrap: anywhere; }
</style>
