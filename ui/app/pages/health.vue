<script setup lang="ts">
import { Play } from '@lucide/vue'
import { isApiFailure, useApi } from '~/composables/useApi'
import type { ApiFailure, RunResult } from '~/composables/useApi'
import { countBySeverity, verdictSentence } from '~/utils/verdict'

definePageMeta({ title: 'Health' })

const { targets, error: targetsError, selectedId, selected, load } = useTargets()
load()

const state = ref<'empty' | 'running' | 'error' | 'success'>('empty')
const result = ref<RunResult | null>(null)
const failure = ref<ApiFailure | null>(null)
const ranLabel = ref('')

// A result belongs to the target it ran on: picking another target starts over.
watch(selectedId, () => {
  state.value = 'empty'
  result.value = null
  failure.value = null
})

async function run() {
  const t = selected.value
  if (!t || state.value === 'running') return
  ranLabel.value = t.label
  failure.value = null
  state.value = 'running'
  try {
    result.value = await useApi().run('doctor', { target: t.id })
    state.value = 'success'
  } catch (e) {
    failure.value = isApiFailure(e) ? e : { kind: 'internal', message: String(e) }
    state.value = 'error'
  }
}

const emptyDetail = computed(() => {
  const t = selected.value
  if (!t) return ''
  const nodes = t.addrs.length === 1 ? 'one node' : `${t.addrs.length} nodes`
  return `Read-only checks on ${nodes}: reachability, mode, version, seal and clock${t.token === 'present' ? ', then token, licence, mounts and auth methods' : ''}.`
})
const shown = computed(() => (targetsError.value ? 'error' : state.value))
const doneText = computed(() => result.value ? verdictSentence(ranLabel.value, countBySeverity(result.value.report.findings)) : '')
</script>

<template>
  <div>
    <Teleport defer to="#topbar-actions">
      <TargetPicker v-model="selectedId" :targets="targets ?? []" :disabled="state === 'running'" />
      <button
        type="button"
        class="primary-button"
        data-testid="run"
        :disabled="!selected || state === 'running'"
        @click="run"
      >
        <Play class="run-icon" aria-hidden="true" />Run doctor
      </button>
      <SaveAction :run-id="state === 'success' ? result?.run_id : undefined" />
    </Teleport>

    <RunStates
      :state="shown"
      :error="targetsError ?? failure"
      :running-text="`Checking ${ranLabel}.`"
      :done-text="doneText"
    >
      <template #empty>
        <VerdictHero
          v-if="selected"
          :sentence="`Run doctor on ${selected.label}.`"
          :detail="emptyDetail"
        />
        <VerdictHero
          v-else-if="targets"
          sentence="No targets to check."
          detail="Run vtbx add, or copy config/targets.example.json to config/targets.json, then restart vtbx serve."
        />
        <div v-else class="vg-glass loading-pane" aria-hidden="true" />
        <TokenFix v-if="selected?.token === 'missing'" :target="selected" />
      </template>

      <template #error>
        <VerdictHero
          :sentence="targetsError ? 'The target list did not load.' : `Doctor could not run on ${ranLabel}.`"
          :detail="(targetsError ?? failure)?.message"
        />
      </template>

      <HealthResult
        v-if="result"
        :report="result.report"
        :label="ranLabel"
        :run-id="result.run_id"
        :files="result.files"
      >
        <template #notice>
          <TokenFix v-if="selected?.token === 'missing'" :target="selected" />
        </template>
      </HealthResult>
    </RunStates>
  </div>
</template>

<style scoped>
.run-icon { width: 14px; height: 14px; }
.loading-pane { height: 120px; }
</style>
