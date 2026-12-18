<script setup lang="ts">
import type { Target } from '~/composables/useApi'

import { last12, thisMonth } from '~/utils/window'
import type { Win } from '~/utils/window'

const props = defineProps<{ target?: Target, disabled?: boolean }>()
const win = defineModel<Win>({ required: true })

const quick = (mode: 'last12' | 'month') => { win.value = { ...win.value, mode, ...(mode === 'last12' ? last12() : thisMonth()) } }
const edit = (k: 'start' | 'end', v: string) => { win.value = { ...win.value, mode: 'custom', [k]: v } }
</script>

<template>
  <form class="vg-glass wp" aria-label="Window" @submit.prevent>
    <div class="wp__group" role="group" aria-label="Quick choices">
      <button type="button" class="secondary-button wp__quick" :aria-pressed="win.mode === 'last12'" :disabled="disabled" @click="quick('last12')">Last 12 months</button>
      <button type="button" class="secondary-button wp__quick" :aria-pressed="win.mode === 'month'" :disabled="disabled" @click="quick('month')">This month</button>
    </div>
    <label class="form-field wp__field">Start (UTC)
      <input type="date" :value="win.start" :disabled="disabled" @input="edit('start', ($event.target as HTMLInputElement).value)">
    </label>
    <label class="form-field wp__field">End (UTC)
      <input type="date" :value="win.end" :disabled="disabled" @input="edit('end', ($event.target as HTMLInputElement).value)">
    </label>
    <label v-if="props.target && props.target.addrs.length > 1" class="form-field wp__field">Cluster
      <select :value="win.addr" :disabled="disabled" @change="win = { ...win, addr: ($event.target as HTMLSelectElement).value }">
        <option v-for="a in props.target.addrs" :key="a" :value="a">{{ a.replace(/^https?:\/\//, '') }}</option>
      </select>
    </label>
    <label class="form-field wp__field wp__field--narrow">Entitlement
      <input :value="win.entitlement" type="number" min="1" step="1" inputmode="numeric" placeholder="optional" :disabled="disabled" @input="win = { ...win, entitlement: ($event.target as HTMLInputElement).value }">
    </label>
  </form>
</template>

<style scoped>
.wp { display: flex; align-items: flex-end; gap: 12px 16px; flex-wrap: wrap; padding: 14px 18px; }
.wp__group { display: flex; gap: 8px; }
.wp__quick[aria-pressed='true'] { box-shadow: inset 0 0 0 2px var(--vg-text-primary); }
/* .form-field carries the input look; here only the row fit. */
.wp__field { margin-bottom: 0; min-width: 0; }
.wp__field--narrow { width: 130px; }
.wp__field :is(input, select) { height: 36px; box-sizing: border-box; padding: 7px 10px; font-weight: 500; font-variant-numeric: tabular-nums; }
.wp__field :is(input, select):focus-visible { outline: 2px solid var(--vg-focus); outline-offset: 1px; }
.wp__field :is(input, select):disabled { color: var(--vg-text-muted); cursor: not-allowed; }
@media (max-width: 640px) { .wp__field { flex: 1 1 140px; } .wp__field--narrow { width: auto; } }
</style>
