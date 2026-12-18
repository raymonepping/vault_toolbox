<script setup lang="ts">
import type { Report } from '~/composables/useApi'

// A saved report, rendered by kind exactly like a live one. No runId: read-only, no run downloads.
defineProps<{ report: Report, label: string }>()
</script>

<template>
  <HealthResult v-if="report.kind === 'doctor'" :report="report" :label="label" />
  <ClientsResult v-else-if="report.kind === 'clients'" :report="report" :label="label" />
  <ConsumptionResult v-else-if="String(report.kind).startsWith('consumption.')" :report="report" :label="label" />
  <VerdictHero v-else sentence="This report kind is not supported." :detail="`Unknown report kind ${report.kind}`" />
</template>
