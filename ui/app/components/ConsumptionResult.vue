<script setup lang="ts">
import { Check, Copy, Download } from '@lucide/vue'
import { useApi } from '~/composables/useApi'
import type { Report } from '~/composables/useApi'
import { countBySeverity, plural } from '~/utils/verdict'

// A consumption report (count, diff or namespaces). Live runs and saved reports both render through here.
const props = defineProps<{
  report: Report
  /** Unused by consumption heroes (no target); kept so every result takes the same props. */
  label?: string
  runId?: string
  files?: string[]
}>()

interface Period { start: string, end: string }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const data = computed(() => props.report.data as Record<string, any>)
const kind = computed(() => props.report.kind)
const day = (iso: string) => (iso ?? '').slice(0, 10)
const signed = (n: number) => (n > 0 ? `+${n}` : String(n))

const total = computed(() => props.report.findings.find((f) => f.id === 'consumption.total'))
const summary = computed(() => data.value.summary as { old_clients: number, new_clients: number, delta: number, pct_change: number | null } | undefined)
const periodText = (p?: Period) => (p ? `${day(p.start)} to ${day(p.end)}` : '')

// Count: with a filter the finding's evidence carries filtered_clients, and its detail the unfiltered note.
const countN = computed(() => (total.value?.evidence?.filtered_clients ?? total.value?.evidence?.clients ?? data.value.totals?.reported?.clients ?? 0) as number)
const prefixes = computed(() => (data.value.prefixes ?? []) as Array<{ prefix: string, namespaces_count: number, clients_sum: number, share_of_total: number }>)
const excludes = computed(() => (data.value.suggested_excludes ?? []) as string[])

const detail = computed(() => {
  if (kind.value === 'consumption.count') return total.value?.detail
  if (kind.value === 'consumption.diff') return `Old export ${periodText(data.value.old_period)}. New export ${periodText(data.value.new_period)}.`
  return 'Client share by namespace prefix. A small prefix can be left out of a count with an exclude pattern.'
})
const counts = computed(() => countBySeverity(props.report.findings))

const CLIENT_COLS = [
  { key: 'clients', label: 'Clients', numeric: true }, { key: 'entity_clients', label: 'Entity', numeric: true },
  { key: 'non_entity_clients', label: 'Non-entity', numeric: true }, { key: 'acme_clients', label: 'ACME', numeric: true },
  { key: 'secret_syncs', label: 'Secret sync', numeric: true },
]
const countNsCols = [{ key: 'namespace', label: 'Namespace', mono: true }, { key: 'non_production', label: 'Non-production' }, ...CLIENT_COLS]
const countMountCols = [{ key: 'namespace', label: 'Namespace', mono: true }, { key: 'mount_path', label: 'Mount', mono: true }, { key: 'mount_type', label: 'Type' }, ...CLIENT_COLS]
const monthCols = [{ key: 'month', label: 'Month' }, { key: 'clients', label: 'Clients', numeric: true }, { key: 'new_clients', label: 'New clients', numeric: true }]
const diffCols = [
  { key: 'namespace', label: 'Namespace', mono: true }, { key: 'old_clients', label: 'Old', numeric: true }, { key: 'new_clients', label: 'New', numeric: true },
  { key: 'delta', label: 'Change', numeric: true }, { key: 'old_mounts', label: 'Old mounts', numeric: true }, { key: 'new_mounts', label: 'New mounts', numeric: true },
]
const prefixCols = [
  { key: 'prefix', label: 'Prefix', mono: true }, { key: 'namespaces_count', label: 'Namespaces', numeric: true },
  { key: 'clients_sum', label: 'Clients', numeric: true }, { key: 'share', label: 'Share', numeric: true },
]
const yesNo = (v: unknown) => (v ? 'yes' : 'no')
const countNs = computed(() => (data.value.namespaces ?? []).map((n: any) => ({ ...n, non_production: yesNo(n.non_production) })))
const months = computed(() => (data.value.months ?? []).map((m: any) => ({ month: String(m.timestamp).slice(0, 7), clients: m.clients, new_clients: m.new_clients })))
const diffNs = computed(() => (data.value.namespaces ?? []).map((n: any) => ({ ...n, delta: signed(n.delta_clients) })))
const prefixRows = computed(() => prefixes.value.map((p) => ({ ...p, share: `${(p.share_of_total * 100).toFixed(2)}%` })))

const copied = ref('')
const copyFailed = ref(false)
async function copy(pattern: string) {
  copyFailed.value = false
  try {
    await navigator.clipboard.writeText(pattern)
    copied.value = pattern
    setTimeout(() => { if (copied.value === pattern) copied.value = '' }, 2000)
  } catch { copied.value = ''; copyFailed.value = true }
}
const { downloadFile } = useApi()
</script>

<template>
  <div class="consumption-result">
    <VerdictHero :detail="detail" :counts="counts">
      <template #sentence>
        <template v-if="kind === 'consumption.count'">{{ plural(countN, 'client') }}</template>
        <template v-else-if="kind === 'consumption.diff' && summary">
          <span class="nowrap">{{ summary.old_clients }}</span> to <span class="nowrap">{{ summary.new_clients }}</span> clients
          <span class="nowrap">({{ signed(summary.delta) }}{{ summary.pct_change === null ? '' : `, ${signed(summary.pct_change)}%` }})</span>
        </template>
        <template v-else>{{ plural(prefixes.length, 'prefix') }}, {{ plural(excludes.length, 'suggested exclude') }}</template>
      </template>
    </VerdictHero>
    <slot name="notice" />
    <section class="vg-glass findings-pane" aria-label="Findings"><FindingList :findings="report.findings" fold /></section>

    <template v-if="kind === 'consumption.count'">
      <CountsTable title="Clients by namespace" noun="namespace" :rows="countNs" :columns="countNsCols" />
      <CountsTable title="Clients by mount" noun="mount" :rows="data.mounts ?? []" :columns="countMountCols" />
      <CountsTable v-if="months.length" title="Clients by month" noun="month" :rows="months" :columns="monthCols" />
    </template>
    <template v-else-if="kind === 'consumption.diff'">
      <CountsTable title="Change by namespace" noun="namespace" :rows="diffNs" :columns="diffCols" />
    </template>
    <template v-else>
      <CountsTable title="Namespace prefixes" noun="prefix" :rows="prefixRows" :columns="prefixCols" />
      <section v-if="excludes.length" class="vg-glass excludes" aria-labelledby="excludes-title">
        <h3 id="excludes-title" class="excludes__title">Suggested excludes</h3>
        <p class="excludes__note">Add these to <code>exclude_namespaces</code> in a filter file.</p>
        <ul class="excludes__list">
          <li v-for="p in excludes" :key="p" class="excludes__item">
            <code class="excludes__pattern">{{ p }}</code>
            <button type="button" class="secondary-button" :aria-label="`Copy ${p}`" @click="copy(p)">
              <component :is="copied === p ? Check : Copy" class="excludes__icon" aria-hidden="true" />{{ copied === p ? 'Copied' : 'Copy' }}
            </button>
          </li>
        </ul>
        <p v-if="copyFailed" class="excludes__fail" role="alert">Copy failed. Select the pattern and copy it by hand.</p>
      </section>
    </template>

    <nav v-if="runId && files?.length" class="downloads" aria-label="Downloads">
      <button v-for="f in files" :key="f" type="button" class="secondary-button" @click="downloadFile(runId, f)">
        <Download class="excludes__icon" aria-hidden="true" />{{ f }}
      </button>
    </nav>
  </div>
</template>

<style scoped>
.consumption-result { display: flex; flex-direction: column; gap: 16px; }
.nowrap { white-space: nowrap; }
.findings-pane { padding: 10px 18px; }
.downloads { display: flex; gap: 8px; flex-wrap: wrap; }
.excludes { padding: 16px 18px; }
.excludes__title { margin: 0; font-size: 15px; font-weight: 700; color: var(--vg-text-primary); }
.excludes__note { margin: 4px 0 10px; font-size: 13px; color: var(--vg-text-secondary); }
.excludes__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.excludes__item { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 4px 4px 10px; border-radius: 8px; background: var(--vg-hover); }
.excludes__pattern { font-family: var(--font-mono); font-size: 12.5px; color: var(--vg-text-primary); overflow-wrap: anywhere; }
.excludes__fail { margin: 8px 0 0; font-size: 13px; font-weight: 600; color: var(--vg-critical); }
.excludes__icon { width: 14px; height: 14px; }
</style>
