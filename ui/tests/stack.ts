// Test stack for Playwright: fake Vault labs plus `vtbx serve` on 18862, serving the built UI.
// Run by playwright.config.ts (webServer). Temp files and servers are removed on exit.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../src/api/server.ts'
import { STACK_ROOT } from './root.ts'
import { startFakeVault } from '../../test/helpers/fake-vault.ts'
import type { FakeRoute } from '../../test/helpers/fake-vault.ts'

const PORT = 18862
const uiDir = fileURLToPath(new URL('../.output/public', import.meta.url))
if (!existsSync(join(uiDir, 'index.html'))) {
  process.stderr.write(`stack: ${uiDir} has no index.html: run make ui-build first\n`)
  process.exit(1)
}

const DAY = 86_400_000
type Routes = Record<string, () => FakeRoute>
const ok = (body: unknown, delayMs = 0): FakeRoute => ({ status: 200, body, delayMs })
const health = (o: Record<string, unknown>, delayMs = 0) => () =>
  ok({ initialized: true, sealed: false, server_time_utc: Date.now() / 1000, ...o }, delayMs)

// Activity answers for the clients instrument. A window starting before 2021 is empty; otherwise
// harbor's namespaces sum to 190 (root 40, harbor-apps 120 over 12 mounts, pier-ops 30), pier's to 7.
const mix = (c: number, e = c, n = 0, a = 0, s = 0) => ({ clients: c, entity_clients: e, non_entity_clients: n, acme_clients: a, secret_syncs: s })
const mount = (path: string, type: string, c: number) => ({ mount_path: path, mount_type: type, counts: mix(c) })
const activity = (small: boolean) => (req: IncomingMessage): FakeRoute => {
  const q = new URL(req.url ?? '', 'http://x').searchParams
  const start = q.get('start_time') ?? ''
  if (start < '2021') return ok({ data: { start_time: start, end_time: q.get('end_time'), by_namespace: [], months: [], total: mix(0) } })
  if (small) {
    return ok({ data: { start_time: start, end_time: q.get('end_time'), total: mix(7), months: [{ timestamp: '2026-10-01T00:00:00Z', counts: mix(7), new_clients: { counts: mix(7) } }],
      by_namespace: [{ namespace_path: 'root/', counts: mix(7), mounts: [mount('auth/token/', 'token', 7)] }] } })
  }
  const apps = Array.from({ length: 12 }, (_, i) => mount(`auth/approle-${String(i + 1).padStart(2, '0')}/`, 'approle', i < 6 ? 15 : 5))
  return ok({ data: {
    start_time: start, end_time: q.get('end_time'),
    total: { clients: 190, entity_clients: 120, non_entity_clients: 50, acme_clients: 10, secret_syncs: 10 },
    months: [
      { timestamp: '2026-08-01T00:00:00Z', counts: mix(150), new_clients: { counts: mix(150) } },
      { timestamp: '2026-09-01T00:00:00Z', counts: mix(170), new_clients: { counts: mix(30) } },
      { timestamp: '2026-10-01T00:00:00Z', counts: mix(190), new_clients: { counts: mix(25) } },
    ],
    by_namespace: [
      { namespace_path: 'root/', counts: mix(40, 20, 10, 5, 5), mounts: [mount('auth/token/', 'token', 25), mount('secret/', 'kv', 15)] },
      { namespace_path: 'harbor-apps/', counts: mix(120, 80, 30, 5, 5), mounts: apps },
      { namespace_path: 'pier-ops/', counts: mix(30, 20, 10), mounts: [mount('auth/ldap/', 'ldap', 30)] },
    ],
  } })
}
const config = () => ok({ data: { enabled: 'default-enabled', retention_months: 48 } })

// Cluster one: Enterprise, an active node and a standby, accepts the reader token.
const authed: Routes = {
  '/v1/sys/seal-status': () => ok({ type: 'transit' }),
  '/v1/auth/token/lookup-self': () => ok({ data: { ttl: 86_400, renewable: true, policies: ['default', 'vault-toolbox-reader'] } }),
  '/v1/sys/license/status': () => ok({ data: { autoloaded: { expiration_time: new Date(Date.now() + 400 * DAY).toISOString() } } }),
  '/v1/sys/mounts': () => ok({ data: { 'cubbyhole/': {}, 'identity/': {}, 'secret/': {}, 'sys/': {}, 'transit/': {} } }),
  '/v1/sys/auth': () => ok({ data: { 'approle/': {}, 'token/': {} } }),
  '/v1/sys/internal/counters/config': config,
  '/v1/sys/internal/counters/activity': activity(false),
}
const ent = { version: '1.21.2+ent', cluster_name: 'vault-cluster-harbor' }
const c1a = await startFakeVault({ ...authed, '/v1/sys/health': health(ent) })
const c1b = await startFakeVault({ ...authed, '/v1/sys/health': health({ ...ent, standby: true }) })
// Cluster two: Community, the reader token is not valid there (token scope info, not a fail).
const c2 = await startFakeVault({
  '/v1/sys/health': health({ version: '1.21.2', cluster_name: 'vault-cluster-pier' }),
  '/v1/sys/seal-status': () => ok({ type: 'shamir', t: 1, n: 1 }),
  '/v1/auth/token/lookup-self': () => ({ status: 403, body: { errors: ['permission denied'] } }),
  '/v1/sys/internal/counters/config': config,
  '/v1/sys/internal/counters/activity': activity(true),
})
// A slow lab: health answers after 1.5 s, so the running state can be seen and tested.
const slow = await startFakeVault({ ...authed, '/v1/sys/health': health(ent, 1500) })
const vaults = [c1a, c1b, c2, slow]

const root = STACK_ROOT
rmSync(root, { recursive: true, force: true })
mkdirSync(root, { recursive: true })
writeFileSync(join(root, 'reader-token'), 'hvs.FAKEstackFAKEstackFAKEstack\n', { mode: 0o600 })
const targets = [
  { id: 'harbor', label: 'harbor_lab', addrs: [c1a.addr, c1b.addr, c2.addr], token_file: 'reader-token' },
  // Ports 1 and 2 refuse connections at once: the run fails fast with unreachable findings.
  { id: 'cold', label: 'cold_lab', addrs: ['http://127.0.0.1:1', 'http://127.0.0.1:2'], token_file: 'reader-token' },
  { id: 'spare', label: 'spare_lab', addrs: [c1a.addr], token_file: 'no-such-token' },
  { id: 'slow', label: 'slow_lab', addrs: [slow.addr], token_file: 'reader-token' },
]
writeFileSync(join(root, 'targets.json'), JSON.stringify({ targets }))

const srv = await startServer({ port: PORT, root, targetsPath: 'targets.json', uiDir })
process.stdout.write(`stack: ${srv.url} (root ${root})\n`)

let closing = false
async function shutdown() {
  if (closing) return
  closing = true
  await Promise.allSettled([srv.close(), ...vaults.map((v) => v.close())])
  rmSync(root, { recursive: true, force: true })
  process.exit(0)
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(s, () => void shutdown())
// Last resort if the process is ended without a signal handler running.
process.once('exit', () => rmSync(root, { recursive: true, force: true }))
