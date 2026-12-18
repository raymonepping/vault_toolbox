<script setup lang="ts">
import { ChevronRight, CornerDownRight } from '@lucide/vue'
import type { Finding } from '~/composables/useApi'
import { plural } from '~/utils/verdict'

const props = defineProps<{
  findings: Finding[]
  /** Show each finding's subject (node address or cluster) at the end of its row. */
  showSubject?: boolean
  /** A subject the surrounding pane already names (e.g. `cluster:<name>`): shown as nothing. */
  ownSubject?: string
  /** Fail and warn in the open; ok and info folded into one closed "<n> checks passed" disclosure. */
  fold?: boolean
}>()

// fail and warn first; the engine's own order (subject, id) stays within a severity.
const RANK = { fail: 0, warn: 1, info: 2, ok: 3 } as const
const groups = computed(() => {
  const sorted = [...props.findings].sort((a, b) => RANK[a.severity] - RANK[b.severity])
  if (!props.fold) return [{ key: 'all', folded: false, items: sorted, summary: '' }]
  const lead = sorted.filter((f) => f.severity === 'fail' || f.severity === 'warn')
  const quiet = sorted.filter((f) => f.severity === 'ok' || f.severity === 'info')
  const ok = quiet.filter((f) => f.severity === 'ok').length
  return [
    { key: 'lead', folded: false, items: lead, summary: '' },
    { key: 'quiet', folded: true, items: quiet, summary: `${plural(quiet.length, 'check')} passed (${ok} ok, ${quiet.length - ok} info)` },
  ].filter((g) => g.items.length)
})
const subjectText = (s: string) => (s === props.ownSubject ? '' : s.startsWith('cluster:') ? 'cluster' : s)
</script>

<template>
  <div class="finding-groups">
    <component :is="g.folded ? 'details' : 'div'" v-for="g in groups" :key="g.key" :class="{ quiet: g.folded }">
      <summary v-if="g.folded" class="quiet__summary">
        <ChevronRight class="quiet__chevron" aria-hidden="true" />{{ g.summary }}
      </summary>
      <ul class="findings">
        <li
          v-for="f in g.items"
          :key="`${f.subject} ${f.id} ${f.detail}`"
          class="finding"
          :class="`finding--${f.severity}`"
          :data-finding="f.id"
        >
          <SeverityPill :severity="f.severity" class="finding__pill" />
          <span class="finding__title">{{ f.title }}</span>
          <div class="finding__body">
            <p class="finding__detail">{{ f.detail }}</p>
            <p v-if="f.hint" class="finding__hint">
              <CornerDownRight class="finding__hint-icon" aria-hidden="true" />{{ f.hint }}
            </p>
          </div>
          <span v-if="showSubject && subjectText(f.subject)" class="finding__subject">{{ subjectText(f.subject) }}</span>
        </li>
      </ul>
    </component>
  </div>
</template>

<style scoped>
.finding-groups { display: flex; flex-direction: column; gap: 6px; }
.findings { list-style: none; margin: 0; padding: 0; }
.quiet__summary {
  display: inline-flex; align-items: center; gap: 6px; cursor: pointer; list-style: none;
  padding: 6px 10px; border-radius: 8px; font-size: 13px; font-weight: 600; color: var(--vg-text-secondary);
  font-variant-numeric: tabular-nums;
  transition: background 0.18s var(--vg-ease-out);
}
.quiet__summary::-webkit-details-marker { display: none; }
.quiet__summary:hover { background: var(--vg-hover); color: var(--vg-text-primary); }
.quiet__chevron { width: 14px; height: 14px; color: var(--vg-text-muted); transition: transform 0.18s var(--vg-ease-out); }
.quiet[open] .quiet__chevron { transform: rotate(90deg); }
.quiet[open] .quiet__summary { margin-bottom: 4px; }
.finding {
  display: grid;
  grid-template-columns: 64px minmax(120px, 170px) 1fr minmax(0, auto);
  gap: 2px 14px;
  align-items: baseline;
  padding: 5px 10px;
  border-radius: 8px;
}
/* A faint wash, never a coloured rail, marks what needs a look. */
.finding--fail { background: color-mix(in srgb, var(--vg-hue-red) 6%, transparent); padding: 8px 10px; }
.finding--warn { background: color-mix(in srgb, var(--vg-hue-amber) 7%, transparent); padding: 8px 10px; }
.finding--fail + .finding, .finding--warn + .finding { margin-top: 2px; }
.finding__pill { align-self: center; }
.finding__title { font-size: 13px; font-weight: 650; color: var(--vg-text-primary); }
.finding__body { min-width: 0; }
.finding__detail { margin: 0; font-size: 13px; color: var(--vg-text-secondary); overflow-wrap: anywhere; }
.finding__subject {
  justify-self: end; text-align: right;
  font-family: var(--font-mono); font-size: 11.5px; color: var(--vg-text-muted);
  overflow-wrap: anywhere;
}
.finding__hint {
  display: flex; gap: 6px; align-items: baseline;
  margin: 2px 0 0; font-size: 12.5px; font-weight: 550; color: var(--vg-text-primary);
}
.finding__hint-icon { width: 13px; height: 13px; flex-shrink: 0; color: var(--vg-text-muted); transform: translateY(2px); }

@media (max-width: 640px) {
  .finding { grid-template-columns: 64px 1fr; padding: 7px 8px; }
  .finding__body, .finding__subject { grid-column: 2; justify-self: start; text-align: left; }
}
</style>
