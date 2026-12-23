// Lab targets from config/targets.json, loaded once and shared by every screen,
// with one selected target that stays selected when you switch screens.
import { isApiFailure, useApi } from './useApi'
import type { ApiFailure, Target } from './useApi'

export function useTargets() {
  const targets = useState<Target[] | null>('targets', () => null)
  const error = useState<ApiFailure | null>('targets-error', () => null)
  const selectedId = useState<string>('target-selected', () => '')
  const selected = computed(() => targets.value?.find((t) => t.id === selectedId.value))

  async function load() {
    if (targets.value) return
    error.value = null // a 401 from before sign-in must not show while the list reloads
    try {
      targets.value = await useApi().targets()
      if (!selected.value) selectedId.value = targets.value[0]?.id ?? ''
    } catch (e) {
      error.value = isApiFailure(e) ? e : { kind: 'internal', message: String(e) }
    }
  }

  return { targets, error, selectedId, selected, load }
}
