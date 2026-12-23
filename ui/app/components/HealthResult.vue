<script setup lang="ts">
import { Download } from '@lucide/vue'
import { useApi } from '~/composables/useApi'
import type { Finding, Report } from '~/composables/useApi'
import { countBySeverity, plural, utcMinute, verdictSentence } from '~/utils/verdict'

// A doctor report as the Health screen shows it. Live runs and saved reports both render through here.
const props = defineProps<{
  report: Report
  /** Target label for the hero sentence. */
  label: string
  /** With runId and files: download buttons for the run's rendered files. */
  runId?: string
  files?: string[]
}>()

interface NodeInfo {
  addr: string, mode: string, version: string | null, enterprise: boolean | null,
  seal_type: string | null, cluster_name: string | null, skew_s: number | null
}
interface Pane { key: string, name: string | null, nodes: NodeInfo[], findings: Finding[] }

const nodes = computed(() => ((props.report.data as { nodes?: NodeInfo[] })?.nodes ?? []))
const clusterNames = computed(() => [...new Set(nodes.value.map((n) => n.cluster_name).filter((c): c is string => !!c))].sort())

// One pane per cluster with its nodes and findings; nodes without a cluster name (and anything
// not tied to a node or cluster) share a last pane.
const panes = computed<Pane[]>(() => {
  const used = new Set<Finding>()
  const take = (match: (f: Finding) => boolean) => props.report.findings.filter((f) => {
    if (used.has(f) || !match(f)) return false
    used.add(f)
    return true
  })
  const out: Pane[] = clusterNames.value.map((name) => {
    const ns = nodes.value.filter((n) => n.cluster_name === name)
    const addrs = new Set(ns.map((n) => n.addr))
    return { key: `cluster:${name}`, name, nodes: ns, findings: take((f) => f.subject === `cluster:${name}` || addrs.has(f.subject)) }
  })
  const rest = nodes.value.filter((n) => !n.cluster_name)
  const left = take(() => true)
  if (rest.length || left.length) out.push({ key: 'other', name: null, nodes: rest, findings: left })
  return out
})

const counts = computed(() => countBySeverity(props.report.findings))
const sentence = computed(() => verdictSentence(props.label, counts.value))
const detail = computed(() => {
  const n = nodes.value
  const shape = n.length && n.every((x) => x.mode === 'unreachable')
    ? `${plural(n.length, 'node')}, none reachable`
    : `${plural(clusterNames.value.length, 'cluster')}, ${plural(n.length, 'node')}`
  return `${shape}. Checked ${utcMinute(props.report.generated_at)}.`
})
const attention = (p: Pane) => {
  const c = countBySeverity(p.findings)
  return c.fail || c.warn ? [c.fail && plural(c.fail, 'fail'), c.warn && plural(c.warn, 'warning')].filter(Boolean).join(', ') : 'no fails or warnings'
}
const version = (n: NodeInfo) => n.version ? `${n.version.replace('+ent', '')}${n.enterprise ? ' Enterprise' : ''}` : 'unknown'
const skew = (n: NodeInfo) => (n.skew_s === null ? 'unknown' : `${n.skew_s} s`)
const { downloadFile } = useApi()
</script>

<template>
  <div class="health">
    <VerdictHero :sentence="sentence" :detail="detail" :counts="counts" />
    <slot name="notice" />

    <section
      v-for="p in panes"
      :key="p.key"
      class="vg-glass pane"
      :aria-labelledby="`pane-${p.key}`"
      data-testid="cluster-pane"
    >
      <header class="pane__head">
        <h3 :id="`pane-${p.key}`" class="pane__title">
          <template v-if="p.name"><span class="pane__kind">Cluster</span> <span class="pane__name">{{ p.name }}</span></template>
          <template v-else>Nodes without a cluster name</template>
        </h3>
        <span class="pane__sub">{{ plural(p.nodes.length, 'node') }}, {{ attention(p) }}</span>
      </header>
      <p v-if="!p.name && p.nodes.length" class="pane__note">
        Unreachable, sealed and uninitialised nodes report no cluster name.
      </p>

      <div v-if="p.nodes.length" class="vg-table-wrap pane__nodes" tabindex="0" role="region" :aria-label="`Nodes in ${p.name ?? 'no cluster'}`">
        <table class="vg-table">
          <thead>
            <tr><th scope="col">Address</th><th scope="col">Mode</th><th scope="col">Version</th><th scope="col">Seal</th><th scope="col">Clock skew</th></tr>
          </thead>
          <tbody>
            <tr v-for="n in p.nodes" :key="n.addr">
              <td class="vg-table__mono">{{ n.addr }}</td>
              <td>{{ n.mode }}</td>
              <td>{{ version(n) }}</td>
              <td>{{ n.seal_type ?? 'unknown' }}</td>
              <td class="pane__num">{{ skew(n) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <FindingList :findings="p.findings" show-subject fold :own-subject="p.name ? `cluster:${p.name}` : undefined" />
    </section>

    <nav v-if="runId && files?.length" class="downloads" aria-label="Downloads">
      <button v-for="f in files" :key="f" type="button" class="secondary-button" @click="downloadFile(runId, f)">
        <Download class="downloads__icon" aria-hidden="true" />{{ f }}
      </button>
    </nav>
  </div>
</template>

<style scoped>
.health { display: flex; flex-direction: column; gap: 16px; }
.pane { padding: 16px 18px 12px; }
.pane__head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px 16px; flex-wrap: wrap; margin-bottom: 10px; }
.pane__title { margin: 0; font-size: 15px; font-weight: 700; color: var(--vg-text-primary); }
.pane__kind { color: var(--vg-text-muted); font-weight: 600; }
.pane__name { font-family: var(--font-mono); font-size: 14px; font-weight: 600; }
.pane__sub { font-size: 12.5px; color: var(--vg-text-muted); }
.pane__note { margin: -4px 0 10px; font-size: 12.5px; color: var(--vg-text-muted); }
.pane__nodes { margin-bottom: 10px; overflow-x: auto; }
.pane__num { font-variant-numeric: tabular-nums; }
.pane__nodes :is(th, td) { white-space: nowrap; }
.downloads { display: flex; gap: 8px; flex-wrap: wrap; }
.downloads__icon { width: 14px; height: 14px; }
</style>
