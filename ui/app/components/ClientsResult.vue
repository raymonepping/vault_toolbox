<script setup lang="ts">
import { Download } from '@lucide/vue'
import { useApi } from '~/composables/useApi'
import type { Report } from '~/composables/useApi'
import { countBySeverity, plural } from '~/utils/verdict'

// A clients report as the Clients screen shows it. Live runs and saved reports both render through here.
const props = defineProps<{
  report: Report
  /** Target label for the hero sentence. */
  label: string
  /** With runId and files: download buttons for the run's rendered files. */
  runId?: string
  files?: string[]
}>()

interface Counts { clients: number, entity_clients: number, non_entity_clients: number, acme_clients: number, secret_syncs: number }
interface Data {
  totals?: { reported: Counts }
  namespaces?: Array<Counts & { namespace: string, non_production: boolean }>
  mounts?: Array<Counts & { namespace: string, mount_path: string, mount_type: string }>
  months?: Array<{ timestamp: string, clients: number, new_clients: number }>
}
const data = computed(() => props.report.data as Data)
const totals = computed(() => data.value.totals?.reported)
const target = computed(() => props.report.target as { start?: string, end?: string })
const range = computed(() => [(target.value.start ?? '').slice(0, 10), (target.value.end ?? '').slice(0, 10)] as const)
const windowText = computed(() => `${range.value[0]} to ${range.value[1]}`)
// The default window stops before the current month. Rule: say so only when this window ends before
// the month of the run (generated_at), which holds for the default window and any window that skips this month.
const endsBeforeThisMonth = computed(() => range.value[1] < props.report.generated_at.slice(0, 7))

// The instrument says what happened: a failed read, an empty window, or counts.
const unreadable = computed(() => props.report.findings.some((f) => f.id.startsWith('clients.') && f.severity === 'fail'))
const empty = computed(() => props.report.findings.some((f) => f.id === 'clients.no_activity'))
const sentence = computed(() =>
  unreadable.value ? `Client activity could not be read on ${props.label}.`
    : empty.value || !totals.value ? 'No client activity in this window.'
      : `${plural(totals.value.clients, 'client')} in ${windowText.value}`)
const detail = computed(() => {
  const t = totals.value
  if (unreadable.value) return `Window ${windowText.value}. The findings below say why.`
  if (empty.value || !t) {
    return endsBeforeThisMonth.value
      ? `Window ${windowText.value}. It ends before the current month, which Vault counts only once it has ended. Try This month.`
      : `Window ${windowText.value}. Vault has no client activity in it.`
  }
  return `${t.entity_clients} entity, ${t.non_entity_clients} non-entity, ${t.acme_clients} ACME, ${t.secret_syncs} secret sync.`
})

const counts = computed(() => countBySeverity(props.report.findings))
const shownData = computed(() => !unreadable.value && !empty.value && !!totals.value)
const CLIENT_COLS = [
  { key: 'clients', label: 'Clients', numeric: true }, { key: 'entity_clients', label: 'Entity', numeric: true },
  { key: 'non_entity_clients', label: 'Non-entity', numeric: true }, { key: 'acme_clients', label: 'ACME', numeric: true },
  { key: 'secret_syncs', label: 'Secret sync', numeric: true },
]
const nsCols = [{ key: 'namespace', label: 'Namespace', mono: true }, ...CLIENT_COLS]
const mountCols = [{ key: 'namespace', label: 'Namespace', mono: true }, { key: 'mount_path', label: 'Mount', mono: true }, { key: 'mount_type', label: 'Type' }, ...CLIENT_COLS]
const monthCols = [{ key: 'month', label: 'Month' }, { key: 'clients', label: 'Clients', numeric: true }, { key: 'new_clients', label: 'New clients', numeric: true }]
const months = computed(() => (data.value.months ?? []).map((m) => ({ ...m, month: m.timestamp.slice(0, 7) })))
const { downloadFile } = useApi()
</script>

<template>
  <div class="clients-result">
    <VerdictHero :detail="detail" :counts="counts">
      <template #sentence>
        <template v-if="shownData">{{ plural(totals!.clients, 'client') }} in <span class="nowrap">{{ range[0] }}</span> to <span class="nowrap">{{ range[1] }}</span></template>
        <template v-else>{{ sentence }}</template>
      </template>
    </VerdictHero>
    <slot name="notice" />
    <section class="vg-glass findings-pane" aria-label="Findings"><FindingList :findings="report.findings" fold /></section>
    <template v-if="shownData">
      <CountsTable title="Clients by namespace" noun="namespace" :rows="data.namespaces ?? []" :columns="nsCols" />
      <CountsTable title="Clients by mount" noun="mount" :rows="data.mounts ?? []" :columns="mountCols" />
      <CountsTable v-if="months.length" title="Clients by month" noun="month" :rows="months" :columns="monthCols" />
    </template>
    <nav v-if="runId && files?.length" class="downloads" aria-label="Downloads">
      <button v-for="f in files" :key="f" type="button" class="secondary-button" @click="downloadFile(runId, f)">
        <Download class="downloads__icon" aria-hidden="true" />{{ f }}
      </button>
    </nav>
  </div>
</template>

<style scoped>
.clients-result { display: flex; flex-direction: column; gap: 16px; }
.nowrap { white-space: nowrap; }
.findings-pane { padding: 10px 18px; }
.downloads { display: flex; gap: 8px; flex-wrap: wrap; }
.downloads__icon { width: 14px; height: 14px; }
</style>
