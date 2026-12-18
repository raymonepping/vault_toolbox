// The browser's only door to vtbx serve. Same origin, JSON in and out (docs/api.md).
import type { Report, ReportKind } from '../../../src/contract.ts'

export type { Finding, Report, ReportKind, Severity } from '../../../src/contract.ts'

/** Every failure a screen sees: the API's own error body, or `network` when serve is not answering. */
export interface ApiFailure {
  kind: 'usage' | 'input' | 'not_found' | 'internal' | 'network'
  message: string
}
export interface Target { id: string, label: string, addrs: string[], token: 'present' | 'missing' }
export interface RunResult { run_id: string, report: Report, exit_code: number, files: string[] }
export interface SavedEntry { path: string, kind: ReportKind, label: string, generated_at: string }
export type RunKind = 'doctor' | 'clients' | 'consumption/count' | 'consumption/diff' | 'consumption/namespaces'

export const isApiFailure = (e: unknown): e is ApiFailure =>
  typeof e === 'object' && e !== null && typeof (e as ApiFailure).kind === 'string' && typeof (e as ApiFailure).message === 'string'

async function call<T>(path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, body === undefined
      ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  } catch {
    throw { kind: 'network', message: 'vtbx serve is not answering. Start it with make serve and reload.' } satisfies ApiFailure
  }
  const json = await res.json().catch(() => undefined)
  if (!res.ok) throw (isApiFailure(json?.error) ? json.error : { kind: 'internal', message: `HTTP ${res.status}` }) satisfies ApiFailure
  return json as T
}

const enc = (path: string) => path.split('/').map(encodeURIComponent).join('/')

export function useApi() {
  return {
    health: () => call<{ ok: boolean, version: string }>('/health'),
    targets: () => call<{ targets: Target[] }>('/targets').then((r) => r.targets),
    run: (kind: RunKind, body: Record<string, unknown>) => call<RunResult>(`/run/${kind}`, body),
    fileUrl: (runId: string, name: string) => `/api/runs/${encodeURIComponent(runId)}/files/${encodeURIComponent(name)}`,
    save: (label: string, runId: string) => call<{ path: string }>('/saved', { label, run_id: runId }),
    saved: () => call<{ saved: SavedEntry[] }>('/saved').then((r) => r.saved),
    savedReport: (path: string) => call<Report>(`/saved/${enc(path)}`),
  }
}
