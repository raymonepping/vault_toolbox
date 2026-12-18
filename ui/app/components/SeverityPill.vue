<script setup lang="ts">
import { CircleCheck, CircleX, Info, TriangleAlert } from '@lucide/vue'
import type { Severity } from '~/composables/useApi'

defineProps<{ severity: Severity }>()
// House pills: colour plus the word, never colour alone.
const STYLE = { ok: 'vg-pill--healthy', info: 'vg-pill--local', warn: 'vg-pill--pending', fail: 'vg-pill--rejected' } as const
const ICON = { ok: CircleCheck, info: Info, warn: TriangleAlert, fail: CircleX } as const
</script>

<template>
  <span class="vg-pill sev" :class="STYLE[severity]" :data-severity="severity">
    <component :is="ICON[severity]" class="sev__icon" aria-hidden="true" />{{ severity }}
  </span>
</template>

<style scoped>
.sev { min-width: 54px; justify-content: center; letter-spacing: 0.02em; }
.sev__icon { width: 12px; height: 12px; stroke-width: 2.25; }
/* Warn and fail rows carry their own wash: an opaque base under the pill's tint keeps its text at AA on any ground. */
.sev[data-severity='warn'] { background: linear-gradient(var(--vg-pending-bg), var(--vg-pending-bg)) var(--vg-bg-elevated); }
.sev[data-severity='fail'] { background: linear-gradient(var(--vg-critical-bg), var(--vg-critical-bg)) var(--vg-bg-elevated); }
</style>
