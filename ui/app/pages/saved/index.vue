<script setup lang="ts">
import { isApiFailure, useApi } from '~/composables/useApi'
import type { ApiFailure, SavedEntry } from '~/composables/useApi'
import { plural } from '~/utils/verdict'

definePageMeta({ title: 'Saved' })

const entries = ref<SavedEntry[] | null>(null)
const failure = ref<ApiFailure | null>(null)
onMounted(async () => {
  try { entries.value = await useApi().saved() } catch (e) { failure.value = isApiFailure(e) ? e : { kind: 'internal', message: String(e) } }
})
const KIND: Record<string, string> = { doctor: 'Health', clients: 'Clients', 'consumption.count': 'Consumption count', 'consumption.diff': 'Consumption diff', 'consumption.namespaces': 'Consumption namespaces' }
const sentence = computed(() => failure.value ? 'The saved list did not load.' : !entries.value ? 'Loading saved reports.' : entries.value.length ? `${plural(entries.value.length, 'saved report')}.` : 'Nothing saved yet.')
const detail = computed(() => failure.value?.message ?? (entries.value?.length === 0 ? 'Run a check and press Save in the top bar. Saved reports open here, read-only.' : 'Stored in reports/saved/ on this machine, newest first.'))
</script>

<template>
  <div class="saved">
    <VerdictHero :sentence="sentence" :detail="detail" />
    <section v-if="entries?.length" class="vg-glass saved__pane">
      <div class="vg-table-wrap" tabindex="0" role="region" aria-label="Saved reports">
        <table class="vg-table">
          <thead><tr><th scope="col">Label</th><th scope="col">Report</th><th scope="col">Generated</th></tr></thead>
          <tbody>
            <tr v-for="e in entries" :key="e.path">
              <td class="vg-table__mono"><NuxtLink :to="`/saved/${e.path}`" class="saved__link">{{ e.label }}</NuxtLink></td>
              <td>{{ KIND[e.kind] ?? e.kind }}</td>
              <td class="saved__num">{{ e.generated_at.slice(0, 19).replace('T', ' ') }} UTC</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.saved { display: flex; flex-direction: column; gap: 16px; }
.saved__pane { padding: 12px 18px; }
.saved__num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.saved__link { color: var(--vg-action-primary); font-weight: 600; text-decoration: underline; text-underline-offset: 2px; }
.saved__link:focus-visible { outline: 2px solid var(--vg-focus); outline-offset: 2px; }
</style>
