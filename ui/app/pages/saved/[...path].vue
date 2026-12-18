<script setup lang="ts">
import { ArrowLeft, Download } from '@lucide/vue'
import { isApiFailure, useApi } from '~/composables/useApi'
import type { ApiFailure, Report } from '~/composables/useApi'

definePageMeta({ title: 'Saved' })

const route = useRoute()
const path = computed(() => [route.params.path].flat().join('/'))
const label = computed(() => path.value.split('/')[0] ?? '')
const report = ref<Report | null>(null)
const failure = ref<ApiFailure | null>(null)
// Reload when client routing moves to another saved report; a late answer for an old path is dropped.
watch(path, async (p) => {
  report.value = null
  failure.value = null
  try {
    const r = await useApi().savedReport(p)
    if (p === path.value) report.value = r
  } catch (e) {
    if (p === path.value) failure.value = isApiFailure(e) ? e : { kind: 'internal', message: String(e) }
  }
}, { immediate: true })
</script>

<template>
  <div class="saved-report">
    <Teleport defer to="#topbar-actions">
      <NuxtLink to="/saved" class="secondary-button"><ArrowLeft class="icon" aria-hidden="true" />All saved</NuxtLink>
      <a class="secondary-button" :href="`/api/saved/${path}`" :download="path.split('/').pop()"><Download class="icon" aria-hidden="true" />Report JSON</a>
    </Teleport>
    <VerdictHero v-if="failure" sentence="This saved report did not open." :detail="failure.message" />
    <ReportView v-else-if="report" :report="report" :label="label" />
    <VerdictHero v-else sentence="Opening saved report." />
  </div>
</template>

<style scoped>
.icon { width: 14px; height: 14px; }
</style>
