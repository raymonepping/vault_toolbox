<script setup lang="ts">
import type { ApiFailure } from '~/composables/useApi'

defineProps<{
  state: 'empty' | 'running' | 'error' | 'success'
  error?: ApiFailure | null
  /** Hero sentence while running, e.g. "Checking harbor_lab." */
  runningText: string
  /** Announced to screen readers when the run is done, usually the verdict sentence. */
  doneText?: string
}>()
</script>

<template>
  <div class="run-states" :aria-busy="state === 'running'" :data-state="state">
    <p class="sr-only" role="status">
      {{ state === 'running' ? runningText : state === 'success' ? doneText : state === 'error' ? error?.message : '' }}
    </p>

    <slot v-if="state === 'empty'" name="empty" />

    <slot v-else-if="state === 'running'" name="running">
      <VerdictHero :sentence="runningText" live />
      <div class="run-states__skeleton" aria-hidden="true">
        <div v-for="n in 2" :key="n" class="vg-glass skel-pane">
          <div class="skel skel--title" />
          <div class="skel skel--row" />
          <div class="skel skel--row" />
          <div class="skel skel--row skel--short" />
        </div>
      </div>
    </slot>

    <slot v-else-if="state === 'error'" name="error">
      <VerdictHero sentence="The run did not finish." :detail="error?.message" />
    </slot>

    <slot v-else />
  </div>
</template>

<style scoped>
.run-states { display: flex; flex-direction: column; gap: 16px; }
.run-states__skeleton { display: flex; flex-direction: column; gap: 16px; }
.skel-pane { padding: 18px 20px; display: flex; flex-direction: column; gap: 12px; }
/* Static blocks in the final layout's shape: motion stays with the hero's live dot. */
.skel { height: 14px; border-radius: 6px; background: var(--vg-hover); }
.skel--title { width: 220px; height: 18px; }
.skel--row { width: 100%; }
.skel--short { width: 60%; }
</style>
