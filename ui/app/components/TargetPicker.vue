<script setup lang="ts">
import type { Target } from '~/composables/useApi'

const props = defineProps<{
  targets: Target[]
  disabled?: boolean
  /** Screens that cannot run without a token (Clients) make missing-token targets unselectable. */
  requireToken?: boolean
}>()
const model = defineModel<string>({ required: true })
const selected = computed(() => props.targets.find((t) => t.id === model.value))
</script>

<template>
  <div class="picker">
    <label for="target-picker" class="picker__label max-[640px]:sr-only">Target</label>
    <select id="target-picker" v-model="model" class="picker__select" :disabled="disabled || !targets.length">
      <option v-if="!targets.length" value="">No targets</option>
      <option v-for="t in targets" :key="t.id" :value="t.id" :disabled="requireToken && t.token === 'missing'">
        {{ t.label }}{{ t.token === 'missing' ? ' (token missing)' : '' }}
      </option>
    </select>
    <span v-if="selected?.token === 'missing'" class="vg-pill vg-pill--pending picker__flag" data-testid="token-missing">
      token missing
    </span>
  </div>
</template>

<style scoped>
.picker { display: flex; align-items: center; gap: 8px; min-width: 0; }
.picker__label { font-size: 12px; font-weight: 600; color: var(--vg-text-muted); }
.picker__select {
  min-width: 0; max-width: 240px;
  background: var(--vg-bg-shell); border: 1px solid transparent;
  box-shadow: inset 0 0 0 1px var(--vg-border-strong), inset 0 1px 2px var(--vg-hover);
  border-radius: 9px; padding: 7px 10px; font: inherit; font-size: 13px; font-weight: 600;
  color: var(--vg-text-primary); outline: none;
}
.picker__select:focus { background: var(--vg-bg-elevated); box-shadow: inset 0 0 0 2px var(--vg-focus); }
.picker__select:focus-visible { outline: 2px solid var(--vg-focus); outline-offset: 1px; }
.picker__select:disabled { color: var(--vg-text-muted); cursor: not-allowed; }

@media (max-width: 640px) {
  .picker__flag { display: none; }
  .picker__select { max-width: 150px; }
}
</style>
