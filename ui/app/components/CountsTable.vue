<script setup lang="ts">
import { plural } from '~/utils/verdict'

// A numbered table that shows the top rows first and the rest on request. Rows arrive sorted from the engine.
const props = withDefaults(defineProps<{
  title: string
  rows: object[]
  columns: Array<{ key: string, label: string, numeric?: boolean, mono?: boolean }>
  top?: number
  noun: string
}>(), { top: 10 })

const all = ref(false)
const shown = computed(() => (all.value ? props.rows : props.rows.slice(0, props.top)))
const id = `counts-${props.title.replace(/\W+/g, '-').toLowerCase()}`
</script>

<template>
  <section class="vg-glass counts" :aria-labelledby="id">
    <header class="counts__head">
      <h3 :id="id" class="counts__title">{{ title }}</h3>
      <span class="counts__sub">{{ plural(rows.length, noun) }}</span>
    </header>
    <div class="vg-table-wrap counts__wrap" tabindex="0" role="region" :aria-label="`${title}, scrollable`">
      <table class="vg-table counts__table">
        <thead>
          <tr>
            <th v-for="c in columns" :key="c.key" scope="col" :class="{ 'counts__num': c.numeric }">{{ c.label }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(r, i) in shown" :key="i">
            <td v-for="c in columns" :key="c.key" :class="{ 'counts__num': c.numeric, 'counts__mono': c.mono }">{{ (r as Record<string, unknown>)[c.key] }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <button
      v-if="rows.length > top"
      type="button"
      class="secondary-button counts__more"
      :aria-expanded="all"
      @click="all = !all"
    >{{ all ? `Show top ${top}` : `Show all ${rows.length}` }}</button>
  </section>
</template>

<style scoped>
.counts { padding: 16px 18px; }
.counts__head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px 16px; flex-wrap: wrap; margin-bottom: 10px; }
.counts__title { margin: 0; font-size: 15px; font-weight: 700; color: var(--vg-text-primary); }
.counts__sub { font-size: 12.5px; color: var(--vg-text-muted); font-variant-numeric: tabular-nums; }
.counts__wrap { overflow-x: auto; }
.counts__table :is(th, td) { white-space: nowrap; }
.counts__table tbody tr { cursor: default; }
.counts__num { text-align: right; font-variant-numeric: tabular-nums; }
.counts__mono { font-family: var(--font-mono); font-size: 12px; }
.counts__more { margin-top: 10px; }
</style>
