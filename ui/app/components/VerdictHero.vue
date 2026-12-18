<script setup lang="ts">
import type { Counts } from '~/utils/verdict'

defineProps<{
  sentence?: string
  detail?: string
  /** Findings by severity; leave out for heroes that state no verdict (empty, running, error). */
  counts?: Counts
  /** The live dot: only while a run is in flight. */
  live?: boolean
}>()
const ORDER = ['fail', 'warn', 'info', 'ok'] as const
</script>

<template>
  <section class="vg-hero verdict" aria-labelledby="verdict-sentence" data-testid="verdict">
    <div class="verdict__text">
      <h2 id="verdict-sentence" class="verdict__sentence">
        <span v-if="live" class="vg-live-dot verdict__dot" aria-hidden="true" /><slot name="sentence">{{ sentence }}</slot>
      </h2>
      <p v-if="detail" class="verdict__detail" data-testid="verdict-detail">{{ detail }}</p>
      <slot />
    </div>
    <dl v-if="counts" class="verdict__counts">
      <div v-for="s in ORDER" :key="s" class="verdict__count" :class="counts[s] ? `verdict__count--${s}` : ''">
        <dt>{{ s }}</dt>
        <dd>{{ counts[s] }}</dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.verdict {
  display: flex; align-items: flex-end; justify-content: space-between; gap: 18px 32px; flex-wrap: wrap;
  padding: 24px 28px;
}
.verdict__text { min-width: 0; flex: 1 1 360px; }
.verdict__sentence {
  margin: 0; font-size: 26px; font-weight: 750; line-height: 1.2; letter-spacing: -0.025em;
  color: var(--vg-text-primary); overflow-wrap: anywhere; font-variant-numeric: tabular-nums;
}
.verdict__dot { display: inline-block; margin-right: 12px; vertical-align: middle; transform: translateY(-2px); }
.verdict__detail { margin: 6px 0 0; font-size: 13.5px; color: var(--vg-text-secondary); font-variant-numeric: tabular-nums; }
.verdict__counts { display: flex; gap: 22px; margin: 0; }
.verdict__count { display: flex; flex-direction: column-reverse; align-items: flex-end; }
.verdict__count dt { font-size: 12px; font-weight: 600; color: var(--vg-text-muted); }
.verdict__count dd {
  margin: 0; font-size: 26px; font-weight: 750; line-height: 1.1; letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums; color: var(--vg-text-dim);
}
.verdict__count--fail dd { color: var(--vg-critical); }
.verdict__count--warn dd { color: var(--vg-pending); }
.verdict__count--info dd { color: var(--vg-info); }
.verdict__count--ok dd { color: var(--vg-healthy); }

@media (max-width: 640px) {
  .verdict { padding: 20px; }
  .verdict__sentence { font-size: 21px; }
  .verdict__count { align-items: flex-start; }
}
</style>
