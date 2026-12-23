// The browser's only door to vtbx serve. Same origin, JSON in and out (docs/api.md).
import type { Report, ReportKind } from '../../../src/contract.ts'

export type { Finding, Report, ReportKind, Severity } from '../../../src/contract.ts'

/** Every failure a screen sees: the API's own error body, or `network` when serve is not answering. */
export interface ApiFailure {
  kind: 'usage' | 'input' | 'not_found' | 'internal' | 'network' | 'unauthorized'
  message: string
}
export interface Target { id: string, label: string, addrs: string[], token: 'present' | 'missing' }
export interface RunResult { run_id: string, report: Report, exit_code: number, files: string[] }
export interface SavedEntry { path: string, kind: ReportKind, label: string, generated_at: string }
export type RunKind = 'doctor' | 'clients' | 'consumption/count' | 'consumption/diff' | 'consumption/namespaces'

export const isApiFailure = (e: unknown): e is ApiFailure =>
  typeof e === 'object' && e !== null && typeof (e as ApiFailure).kind === 'string' && typeof (e as ApiFailure).message === 'string'

// The session id lives in this origin's localStorage: unlike a cookie, no other local port can read it.
const SESSION = 'vtbx_session'

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  const id = localStorage.getItem(SESSION)
  const headers = new Headers(init.headers)
  if (id) headers.set('x-vtbx-session', id)
  let res: Response
  try {
    res = await fetch(`/api${path}`, { cache: 'no-store', ...init, headers })
  } catch {
    throw { kind: 'network', message: 'vtbx serve is not answering. Start it with make serve and reload.' } satisfies ApiFailure
  }
  // No session, or it expired: drop it, send the user to sign in and back here after. The session routes answer for themselves.
  // A late 401 for an id that is no longer stored (a sign-in happened meanwhile) changes nothing.
  if (res.status === 401 && !path.startsWith('/session') && localStorage.getItem(SESSION) === id) {
    localStorage.removeItem(SESSION)
    const here = useRouter().currentRoute.value.fullPath
    if (!here.startsWith('/login')) void navigateTo({ path: '/login', query: { next: here } })
  }
  return res
}

const failure = (res: Response, json: any): ApiFailure => isApiFailure(json?.error) ? json.error : { kind: 'internal', message: `HTTP ${res.status}` }

async function call<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const res = await send(path, body === undefined
    ? { method }
    : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json().catch(() => undefined)
  if (!res.ok) throw failure(res, json)
  return json as T
}

// A file behind the session: fetched with the header, saved from a blob. A failure shows in the toast; a 401 has already gone to /login.
async function download(path: string, name: string): Promise<void> {
  try {
    const res = await send(path)
    if (!res.ok) throw failure(res, await res.json().catch(() => undefined))
    const url = URL.createObjectURL(await res.blob())
    const a = Object.assign(document.createElement('a'), { href: url, download: name })
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000) // WebKit and older Firefox cancel a download revoked too early
  } catch (e) {
    if (!isApiFailure(e) || e.kind !== 'unauthorized') useToast().show(`Download failed: ${isApiFailure(e) ? e.message : String(e)}`, 'error')
  }
}

const enc = (path: string) => path.split('/').map(encodeURIComponent).join('/')

export function useApi() {
  return {
    health: () => call<{ ok: boolean, version: string }>('/health'),
    session: () => call<{ signed_in: boolean }>('/session'),
    signIn: (key: string) => call<{ session: string }>('/session', { key }).then((r) => { localStorage.setItem(SESSION, r.session) }),
    signOut: () => call<void>('/session', undefined, 'DELETE').then(() => { localStorage.removeItem(SESSION) }),
    targets: () => call<{ targets: Target[] }>('/targets').then((r) => r.targets),
    run: (kind: RunKind, body: Record<string, unknown>) => call<RunResult>(`/run/${kind}`, body),
    downloadFile: (runId: string, name: string) => download(`/runs/${encodeURIComponent(runId)}/files/${encodeURIComponent(name)}`, name),
    save: (label: string, runId: string) => call<{ path: string }>('/saved', { label, run_id: runId }),
    saved: () => call<{ saved: SavedEntry[] }>('/saved').then((r) => r.saved),
    savedReport: (path: string) => call<Report>(`/saved/${enc(path)}`),
    downloadSaved: (path: string) => download(`/saved/${enc(path)}`, path.split('/').pop() ?? 'report.json'),
  }
}
