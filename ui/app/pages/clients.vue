<script setup lang="ts">
import { Play } from '@lucide/vue'
import { isApiFailure, useApi } from '~/composables/useApi'
import type { ApiFailure, RunResult } from '~/composables/useApi'
import { countBySeverity, plural } from '~/utils/verdict'
import { last12 } from '~/utils/window'
import type { Win } from '~/utils/window'

definePageMeta({ title: 'Clients' })

const { targets, error: targetsError, selectedId, selected, load } = useTargets()
load()

const win = ref<Win>({ mode: 'last12', ...last12(), addr: '', entitlement: '' })
const state = ref<'empty' | 'running' | 'error' | 'success'>('empty')
const result = ref<RunResult | null>(null)
const failure = ref<ApiFailure | null>(null)
const ranLabel = ref('')

// A result belongs to the target it ran on; the cluster choice belongs to the target too.
watch([selectedId, targets], () => {
  state.value = 'empty'
  result.value = null
  failure.value = null
  win.value = { ...win.value, addr: selected.value?.addrs[0] ?? '' }
}, { immediate: true })

const noToken = computed(() => selected.value?.token === 'missing')

async function run() {
  const t = selected.value
  if (!t || noToken.value || state.value === 'running') return
  ranLabel.value = t.label
  failure.value = null
  state.value = 'running'
  const w = win.value
  const ent = w.entitlement.trim()
  try {
    result.value = await useApi().run('clients', {
      target: t.id,
      ...(t.addrs.length > 1 ? { addr: w.addr } : {}),
      // The default window is the engine's own; only a chosen window is sent.
      ...(w.mode === 'last12' ? {} : { ...(w.start && { start: w.start }), ...(w.end && { end: w.end }) }),
      ...(ent ? { entitlement: Number(ent) } : {}),
    })
    state.value = 'success'
  } catch (e) {
    failure.value = isApiFailure(e) ? e : { kind: 'internal', message: String(e) }
    state.value = 'error'
  }
}

const shown = computed(() => (targetsError.value ? 'error' : state.value))
const doneText = computed(() => {
  const c = countBySeverity(result.value?.report.findings ?? [])
  return `Clients run on ${ranLabel.value} finished: ${plural(c.fail, 'failing check')}, ${plural(c.warn, 'warning')}.`
})
// Ruling A: the API answers 400 "<id>: token file <path> is missing or empty".
const tokenFailure = computed(() => noToken.value || !!failure.value?.message.includes('token file'))
</script>

<template>
  <div class="clients">
    <Teleport defer to="#topbar-actions">
      <TargetPicker v-model="selectedId" :targets="targets ?? []" :disabled="state === 'running'" require-token />
      <button
        type="button"
        class="primary-button"
        data-testid="run"
        :disabled="!selected || noToken || state === 'running'"
        @click="run"
      >
        <Play class="run-icon" aria-hidden="true" />Run clients
      </button>
      <SaveAction :run-id="state === 'success' ? result?.run_id : undefined" />
    </Teleport>

    <WindowPicker v-model="win" :target="selected" :disabled="state === 'running'" />

    <RunStates
      :state="shown"
      :error="targetsError ?? failure"
      :running-text="`Reading client activity on ${ranLabel}.`"
      :done-text="doneText"
    >
      <template #empty>
        <VerdictHero
          v-if="selected"
          :sentence="`Count clients on ${selected.label}.`"
          detail="Reads the activity log, read-only: totals by kind, then namespaces, mounts and months. The default window is the last 12 full UTC months."
        />
        <VerdictHero
          v-else-if="targets"
          sentence="No targets to read."
          detail="Run vtbx add, or copy config/targets.example.json to config/targets.json, then restart vtbx serve."
        />
        <div v-else class="vg-glass loading-pane" aria-hidden="true" />
        <TokenFix v-if="noToken && selected" :target="selected">
          <p>Clients reads the activity log, which needs a token. Nothing runs until the token file exists.</p>
        </TokenFix>
      </template>

      <template #error>
        <VerdictHero
          :sentence="targetsError ? 'The target list did not load.' : `Clients could not run on ${ranLabel}.`"
          :detail="(targetsError ?? failure)?.message"
        />
        <TokenFix v-if="tokenFailure && selected" :target="selected">
          <p>Clients reads the activity log, which needs a token.</p>
        </TokenFix>
      </template>

      <ClientsResult
        v-if="result"
        :report="result.report"
        :label="ranLabel"
        :run-id="result.run_id"
        :files="result.files"
      />
    </RunStates>
  </div>
</template>

<style scoped>
.clients { display: flex; flex-direction: column; gap: 16px; }
.run-icon { width: 14px; height: 14px; }
.loading-pane { height: 120px; }
</style>
