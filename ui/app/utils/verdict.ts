// Hero sentences from severity counts. Counting is presentation; severities come from the engine only.
import type { Finding, Severity } from '../composables/useApi'

export type Counts = Record<Severity, number>

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : /x$/.test(word) ? 'es' : 's'}`

export function countBySeverity(findings: Finding[]): Counts {
  const c: Counts = { ok: 0, info: 0, warn: 0, fail: 0 }
  for (const f of findings) c[f.severity]++
  return c
}

export function verdictSentence(label: string, c: Counts): string {
  if (c.fail) return `${label} has ${plural(c.fail, 'failing check')}.`
  if (c.warn) return `${label} needs attention: ${plural(c.warn, 'warning')}.`
  return `${label} is healthy.`
}

/** `2026-12-18 10:04 UTC` from an ISO time. */
export const utcMinute = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
