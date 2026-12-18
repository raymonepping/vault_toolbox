<script setup lang="ts">
import { Save } from '@lucide/vue'
import { isApiFailure, useApi } from '~/composables/useApi'
import { useToast } from '~/composables/useToast'
import { LABEL_RULE, labelProblem } from '~/utils/label'

// Save button plus its dialog. Enabled only when a result with a run id exists.
const props = defineProps<{ runId?: string }>()

const dialog = ref<HTMLDialogElement>()
const trigger = ref<HTMLButtonElement>()
const input = ref<HTMLInputElement>()
const label = ref('')
const error = ref('')
const busy = ref(false)
const { show } = useToast()

function open() {
  label.value = ''
  error.value = ''
  dialog.value?.showModal()
  input.value?.focus()
}
function close() {
  dialog.value?.close()
  trigger.value?.focus()
}
async function submit() {
  if (!props.runId || busy.value) return
  error.value = labelProblem(label.value)
  if (error.value) return
  busy.value = true
  try {
    const { path } = await useApi().save(label.value, props.runId)
    show(`Saved to reports/saved/${path.slice(0, path.lastIndexOf('/') + 1)}`)
    close()
  } catch (e) {
    error.value = isApiFailure(e) ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button ref="trigger" type="button" class="secondary-button" data-testid="save" :disabled="!runId" @click="open">
    <Save class="icon" aria-hidden="true" /><span class="save-text">Save</span>
  </button>
  <dialog ref="dialog" class="vg-glass save-dialog" aria-labelledby="save-title" @cancel.prevent="close">
    <form novalidate @submit.prevent="submit">
      <h2 id="save-title" class="save-dialog__title">Save this run</h2>
      <div class="form-field">
        <label for="save-label">Label</label>
        <input id="save-label" ref="input" v-model="label" type="text" autocomplete="off" maxlength="200" aria-describedby="save-rule save-error" :aria-invalid="!!error">
        <small id="save-rule">{{ LABEL_RULE }}</small>
        <span id="save-error" class="save-dialog__error" role="alert" data-testid="save-error">{{ error }}</span>
      </div>
      <p class="save-dialog__note">Writes this run's report files to reports/saved/&lt;label&gt;/.</p>
      <div class="form-actions">
        <button type="button" class="secondary-button" @click="close">Cancel</button>
        <button type="submit" class="primary-button" data-testid="save-submit" :disabled="busy">Save</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.icon { width: 14px; height: 14px; }
/* Narrow topbar: icon only; the text stays for screen readers. */
@media (max-width: 640px) { .save-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } }
.save-dialog { width: min(440px, calc(100vw - 32px)); padding: 20px 22px; color: var(--vg-text-primary); border: 0; margin: auto; }
.save-dialog::backdrop { background: var(--vg-scrim); }
.save-dialog__title { margin: 0 0 14px; font-size: 17px; font-weight: 700; }
.save-dialog :is(input):focus-visible { outline: 2px solid var(--vg-focus); outline-offset: 1px; }
.save-dialog__error { font-weight: 600; font-size: 12.5px; color: var(--vg-critical); overflow-wrap: anywhere; }
.save-dialog__error:empty { display: none; }
.save-dialog__note { margin: 0; font-size: 12.5px; color: var(--vg-text-secondary); }
.save-dialog .form-field small { color: var(--vg-text-secondary); font-size: 12px; }
</style>
