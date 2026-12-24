<script setup lang="ts">
import { Info, Play } from '@lucide/vue'
import type { Picked } from '~/components/DropZone.vue'
import { isApiFailure, useApi } from '~/composables/useApi'
import type { ApiFailure, RunKind, RunResult } from '~/composables/useApi'
import { plural } from '~/utils/verdict'

definePageMeta({ title: 'Consumption' })

type Mode = 'count' | 'diff' | 'namespaces'
const MODES: Array<{ id: Mode, label: string, hint: string }> = [
  { id: 'count', label: 'Count', hint: 'Count the clients in one export.' },
  { id: 'diff', label: 'Diff', hint: 'Compare an old and a new export, namespace by namespace.' },
  { id: 'namespaces', label: 'Namespaces', hint: 'Group one export by namespace prefix and suggest small prefixes to exclude.' },
]
const mode = ref<Mode>('count')
// Shallow: a parsed export can be 32 MiB (the per-file limit) and must not be walked into Vue proxies.
const files = shallowReactive<{ exp: Picked | null, old: Picked | null, neu: Picked | null, filter: Picked | null, util: Picked | null }>({ exp: null, old: null, neu: null, filter: null, util: null })
const entitlement = ref('')
const threshold = ref('1')

const state = ref<'empty' | 'running' | 'error' | 'success'>('empty')
const result = ref<RunResult | null>(null)
const failure = ref<ApiFailure | null>(null)
const ranMode = ref<Mode>('count')

const ready = computed(() => (mode.value === 'diff' ? !!files.old && !!files.neu : !!files.exp))

// The API names the source it could not read. The filter goes up unnamed, so give it its file name back.
const inputError = computed(() => {
  const f = failure.value
  if (!f) return ''
  if (f.message === 'HTTP 413' || f.message.startsWith('request body over')) return 'The upload is too large. Uploads are limited to 32 MiB per file.'
  const big = f.message.match(/^(export|old|new|filter|utilization) (is larger than .*)$/)
  if (big) return `${{ export: files.exp, old: files.old, new: files.neu, filter: files.filter, utilization: files.util }[big[1]!]?.name ?? big[1]} ${big[2]}`
  if (f.kind === 'network' || f.kind === 'internal' || f.kind === 'unauthorized') return ''
  return files.filter ? f.message.replace(/^filter:/, `${files.filter.name}:`) : f.message
})

function reset() { state.value = 'empty'; result.value = null; failure.value = null }
watch(mode, reset)
// A result describes the files it ran on: any change to them drops it.
watch(() => [files.exp, files.old, files.neu, files.filter, files.util], reset)

async function run() {
  if (!ready.value || state.value === 'running') return
  const m = mode.value
  ranMode.value = m
  failure.value = null
  state.value = 'running'
  const flt = files.filter ? { filter: files.filter.data } : {}
  // v-model on a number input hands back a number once it has a value.
  const ent = String(entitlement.value ?? '').trim()
  const thr = String(threshold.value ?? '').trim()
  const body: Record<string, unknown> = m === 'diff'
    ? { old: files.old!.data, old_name: files.old!.name, new: files.neu!.data, new_name: files.neu!.name, ...flt }
    : m === 'count'
      ? { export: files.exp!.data, export_name: files.exp!.name, ...flt, ...(ent ? { entitlement: Number(ent) } : {}), ...(files.util ? { utilization: files.util.data, utilization_name: files.util.name } : {}) }
      : { export: files.exp!.data, export_name: files.exp!.name, ...flt, ...(thr ? { suggest_threshold_pct: Number(thr) } : {}) }
  try {
    result.value = await useApi().run(`consumption/${m}` as RunKind, body)
    state.value = 'success'
  } catch (e) {
    failure.value = isApiFailure(e) ? e : { kind: 'internal', message: String(e) }
    state.value = 'error'
  }
}

const doneText = computed(() => {
  const r = result.value?.report
  if (!r) return ''
  const f = r.findings.filter((x) => x.severity === 'fail').length
  const w = r.findings.filter((x) => x.severity === 'warn').length
  return `Consumption ${ranMode.value} finished: ${plural(f, 'failing check')}, ${plural(w, 'warning')}.`
})
// The idle hero says what is still missing, or that the run can start.
const idleSentence = computed(() => {
  if (ready.value) return `Ready. Press Run ${mode.value}.`
  if (mode.value !== 'diff') return 'Add an activity export.'
  return files.old ? 'Add a new export.' : files.neu ? 'Add an old export.' : 'Add an old and a new export.'
})
const hint = computed(() => MODES.find((m) => m.id === mode.value)!.hint)
</script>

<template>
  <div class="consumption">
    <Teleport defer to="#topbar-actions">
      <button type="button" class="primary-button" data-testid="run" :disabled="!ready || state === 'running'" @click="run">
        <Play class="run-icon" aria-hidden="true" />Run {{ mode }}
      </button>
      <SaveAction :run-id="state === 'success' ? result?.run_id : undefined" />
    </Teleport>

    <form class="vg-glass inputs" aria-label="Activity exports" @submit.prevent>
      <div class="inputs__modes" role="group" aria-label="Mode">
        <button
          v-for="m in MODES" :key="m.id" type="button" class="secondary-button inputs__mode"
          :aria-pressed="mode === m.id" :disabled="state === 'running'" @click="mode = m.id"
        >{{ m.label }}</button>
      </div>
      <p class="inputs__hint">{{ hint }}</p>

      <div class="inputs__zones">
        <template v-if="mode === 'diff'">
          <DropZone v-model="files.old" label="Old export" hint="Drop a Vault activity export, or choose a file" :disabled="state === 'running'" />
          <DropZone v-model="files.neu" label="New export" hint="Drop a Vault activity export, or choose a file" :disabled="state === 'running'" />
        </template>
        <DropZone v-else v-model="files.exp" label="Activity export" hint="Drop a Vault activity export, or choose a file" :disabled="state === 'running'" />
        <DropZone v-model="files.filter" label="Filter file" optional hint="Drop a filter with exclude_namespaces, or choose a file" :disabled="state === 'running'" />
        <DropZone v-if="mode === 'count'" v-model="files.util" label="Licence utilization bundle" optional hint="Drop a licence utilization bundle, or choose a file" :disabled="state === 'running'" />
      </div>
      <p v-if="inputError" class="inputs__error" role="alert" data-testid="input-error">{{ inputError }}</p>

      <label v-if="mode === 'count'" class="form-field inputs__field">Entitlement
        <input v-model="entitlement" type="number" min="1" step="1" inputmode="numeric" placeholder="optional" :disabled="state === 'running'">
      </label>
      <label v-if="mode === 'namespaces'" class="form-field inputs__field">Suggest threshold (percent)
        <input v-model="threshold" type="number" min="0" step="any" inputmode="decimal" :disabled="state === 'running'">
      </label>

      <p class="inputs__notice"><Info class="inputs__notice-icon" aria-hidden="true" />Exports stay in memory and are never written to disk. Save writes the report files only.</p>
    </form>

    <RunStates
      :state="state"
      :error="failure"
      :running-text="`Reading the ${ranMode} input.`"
      :done-text="doneText"
    >
      <template #empty>
        <VerdictHero
          :sentence="idleSentence"
          detail="Read in your browser and sent only to this local server. Choose a mode, add a file, then run."
        />
      </template>
      <template #error>
        <VerdictHero
          sentence="Consumption could not run."
          :detail="inputError ? 'See the message under the files.' : failure?.message"
        />
      </template>
      <ConsumptionResult v-if="result" :report="result.report" :run-id="result.run_id" :files="result.files" />
    </RunStates>
  </div>
</template>

<style scoped>
.consumption { display: flex; flex-direction: column; gap: 16px; }
.run-icon { width: 14px; height: 14px; }
.inputs { padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; }
.inputs__modes { display: flex; gap: 8px; flex-wrap: wrap; }
.inputs__mode[aria-pressed='true'] { box-shadow: inset 0 0 0 2px var(--vg-text-primary); }
.inputs__hint { margin: 0; font-size: 13px; color: var(--vg-text-secondary); }
.inputs__zones { display: flex; gap: 12px; flex-wrap: wrap; align-items: flex-start; }
.inputs__zones > * { flex: 1 1 280px; }
.inputs__error { margin: 0; font-size: 13px; font-weight: 600; color: var(--vg-critical); overflow-wrap: anywhere; }
.inputs__field { margin-bottom: 0; max-width: 220px; }
.inputs__field input { height: 36px; box-sizing: border-box; font-variant-numeric: tabular-nums; }
.inputs__field input:focus-visible { outline: 2px solid var(--vg-focus); outline-offset: 1px; }
.inputs__notice { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 12.5px; color: var(--vg-text-secondary); }
.inputs__notice-icon { width: 14px; height: 14px; flex-shrink: 0; }
</style>
