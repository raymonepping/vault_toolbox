// The checks for what has broken real clusters: seal backends, TLS expiry, replication, autopilot, audit devices.
// Each one reads; a 404 (an older Vault, or a feature this one lacks) is an info, never a warn.
import { plural } from '../contract.ts';
import type { Finding } from '../contract.ts';
import type { VaultClient } from '../vault/client.ts';
import { asBody, firstError, guard, mk } from './doctor-base.ts';
import type { Body } from './doctor-base.ts';

const DAY = 86_400_000;
const count = (n: number): string => `${n} ${n === 1 ? 'secondary' : 'secondaries'}`;
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const absent = (subject: string, id: string, title: string, what: string): Finding =>
  mk(subject, id, title, 'info', `${what} not available on this Vault`, { status: 404 });
const POLICY_HINT = (path: string, caps = 'read') => `grant ${caps} on ${path} (vtbx reader <target> writes the current reader policy)`;

export function certFinding(addr: string, notAfter: string, now: Date): Finding {
  const days = Math.floor((Date.parse(notAfter) - now.getTime()) / DAY);
  return mk(addr, 'tls_cert', 'TLS certificate', days < 0 ? 'fail' : days < 30 ? 'warn' : 'ok',
    days < 0 ? `expired ${plural(-days, 'day')} ago (${notAfter.slice(0, 10)})` : `expires in ${plural(days, 'day')} (${notAfter.slice(0, 10)})`,
    { not_after: notAfter, days }, days < 30 ? 'renew the listener certificate before clients refuse it' : undefined);
}

// A transit or HSM seal that lost its key source shows here first; its token's TTL lives on the seal side, out of sight.
export async function sealHealthCheck(c: VaultClient, fs: Finding[]): Promise<void> {
  const r = await c.get('/v1/sys/seal-backend-status', { auth: false });
  if (r.status === 404) return void fs.push(absent(c.addr, 'seal_health', 'Seal health', 'seal backend status'));
  // A DR secondary's active node refuses the path by design (measured on Vault 2.2.1); its standbys still answer.
  if (r.status === 400 && /DR secondary/i.test(firstError(r))) {
    return void fs.push(mk(c.addr, 'seal_health', 'Seal health', 'info', 'not served by the active node of a DR secondary', { status: 400 }));
  }
  const g = guard(r, 'sys/seal-backend-status', c.addr, 'seal_health', 'Seal health');
  if (g) return void fs.push(g);
  const b = asBody(r.json);
  if (typeof b.healthy !== 'boolean') return;
  const backends = (Array.isArray(b.backends) ? b.backends : []).map(asBody);
  const sick = backends.filter((x) => x.healthy === false);
  const name = (x: Body) => (typeof x.name === 'string' ? x.name : 'seal');
  if (b.healthy && sick.length === 0) {
    return void fs.push(mk(c.addr, 'seal_health', 'Seal health', 'ok', `${backends.map(name).join(', ') || 'seal'} healthy`, { healthy: true }));
  }
  // Vault 2.2.1 prints Go's time with its monotonic reading (" m=+18.770139305"): not a time, so dropped.
  const since = (x: Body) => (typeof x.unhealthy_since === 'string' ? ` since ${x.unhealthy_since.replace(/\s+m=[+-][\d.]+$/, '')}` : '');
  const detail = (sick.length ? sick : [b]).map((x) => `${name(x)} unhealthy${since(x)}`).join('; ');
  fs.push(mk(c.addr, 'seal_health', 'Seal health', 'fail', detail, { healthy: false },
    'check the seal service: for transit, the seal Vault and the seal token (lookup-self, renew-self, TTL)'));
}

function replicationOf(kind: 'dr' | 'perf', r: Body, subject: string): Finding | undefined {
  const id = `replication_${kind}`, title = kind === 'dr' ? 'DR replication' : 'Performance replication';
  // No mode at all: Community's single top-level mode, or a kind this Vault does not report.
  if (typeof r.mode !== 'string' || r.mode === 'disabled') return undefined;
  const mode = r.mode;
  const label = `${kind === 'dr' ? 'DR' : 'performance'} ${mode}`;
  const ev = { mode, state: typeof r.state === 'string' ? r.state : null };
  if (mode === 'primary') {
    const secs = (Array.isArray(r.secondaries) ? r.secondaries : []).map(asBody);
    const down = secs.filter((s) => s.connection_status !== 'connected').map((s) => `${typeof s.node_id === 'string' ? s.node_id : 'secondary'} ${typeof s.connection_status === 'string' ? s.connection_status : 'not connected'}`);
    if (down.length) return mk(subject, id, title, 'fail', `${label}: ${down.join(', ')}`, ev, 'check the secondary and the cluster port (8201) between the sites');
    if (secs.length === 0 && strs(r.known_secondaries).length === 0) return mk(subject, id, title, 'warn', `${label} with no secondaries`, ev, 'enable a secondary or turn the primary off');
    return mk(subject, id, title, 'ok', `${label}, ${count(secs.length || strs(r.known_secondaries).length)} connected`, ev);
  }
  if (mode === 'secondary') {
    const conn = typeof r.connection_state === 'string' ? r.connection_state : 'unknown';
    const prim = (Array.isArray(r.primaries) ? r.primaries : []).map(asBody);
    if (conn !== 'ready' || prim.some((p) => p.connection_status === 'disconnected')) {
      return mk(subject, id, title, 'fail', `${label}: connection ${conn}, state ${ev.state ?? 'unknown'}`, ev, 'check the primary and the cluster port (8201) between the sites');
    }
    if (ev.state === 'stream-wals') return mk(subject, id, title, 'ok', `${label}, streaming`, ev);
    if (ev.state === 'merkle-diff' || ev.state === 'merkle-sync') return mk(subject, id, title, 'warn', `${label}, catching up (${ev.state})`, ev);
    return mk(subject, id, title, 'fail', `${label}, state ${ev.state ?? 'unknown'}`, ev, 'a secondary that does not stream WALs is not replicating');
  }
  return mk(subject, id, title, 'warn', `${label}`, ev);
}

// Unauthenticated, once per cluster, so a DR secondary and a run without a token still get it.
export async function replicationCheck(c: VaultClient, subject: string, fs: Finding[]): Promise<void> {
  const r = await c.get('/v1/sys/replication/status', { auth: false });
  if (r.status === 404) return void fs.push(absent(subject, 'replication', 'Replication', 'replication status'));
  const g = guard(r, 'sys/replication/status', subject, 'replication', 'Replication');
  if (g) return void fs.push(g);
  const d = asBody(asBody(r.json).data);
  // Community answers with one top-level mode; Enterprise with dr and performance.
  const found = [replicationOf('dr', asBody(d.dr), subject), replicationOf('perf', asBody(d.performance), subject)].filter((f): f is Finding => !!f);
  fs.push(...(found.length ? found : [mk(subject, 'replication', 'Replication', 'info', 'replication disabled', { mode: 'disabled' })]));
}

export async function autopilotCheck(c: VaultClient, fs: Finding[]): Promise<Record<string, unknown> | undefined> {
  const path = 'sys/storage/raft/autopilot/state', id = 'autopilot', title = 'Raft autopilot';
  const r = await c.get(`/v1/${path}`);
  if (r.status === 404) return void fs.push(absent(c.addr, id, title, 'raft autopilot'));
  if (r.status !== 200 && r.status !== 403 && /raft/i.test(firstError(r)) && /not|disabled/i.test(firstError(r))) {
    return void fs.push(mk(c.addr, id, title, 'info', 'storage is not raft: no autopilot', { status: r.status }));
  }
  const g = guard(r, path, c.addr, id, title, POLICY_HINT(path));
  if (g) return void fs.push(g);
  const d = asBody(asBody(r.json).data);
  const servers = Object.entries(asBody(d.servers)).map(([k, v]) => ({ name: k, healthy: asBody(v).healthy === true }));
  const voters = strs(d.voters).length;
  const tol = typeof d.failure_tolerance === 'number' ? d.failure_tolerance : null;
  const healthy = servers.filter((s) => s.healthy).length;
  const ev = { healthy: d.healthy === true, failure_tolerance: tol, voters, servers: servers.length };
  if (d.healthy !== true) {
    const sick = servers.filter((s) => !s.healthy).map((s) => s.name).sort();
    fs.push(mk(c.addr, id, title, 'fail', `unhealthy: ${healthy} of ${servers.length} servers healthy${sick.length ? ` (${sick.join(', ')})` : ''}`, ev,
      'check the unhealthy servers: raft heartbeats, disk and clock'));
  } else if (tol === 0 && voters > 1) {
    fs.push(mk(c.addr, id, title, 'warn', `healthy, ${plural(voters, 'voter')}, failure tolerance 0`, ev, 'one more lost voter stops the cluster: add or repair a voter'));
  } else {
    fs.push(mk(c.addr, id, title, 'ok', `healthy, ${plural(voters, 'voter')}, failure tolerance ${tol ?? 'unknown'}`, ev));
  }
  return ev;
}

// Lists the devices; Vault has no read-only call that says whether a device is still writing.
export async function auditCheck(c: VaultClient, fs: Finding[]): Promise<number | undefined> {
  const path = 'sys/audit', id = 'audit', title = 'Audit devices';
  const r = await c.get(`/v1/${path}`);
  if (r.status === 404) return void fs.push(absent(c.addr, id, title, 'the audit device list'));
  const g = guard(r, path, c.addr, id, title, POLICY_HINT(path, 'read and sudo'));
  if (g) return void fs.push(g);
  const j = asBody(r.json);
  const devs = Object.entries(asBody(j.data ?? j)).map(([k, v]) => `${k} (${typeof asBody(v).type === 'string' ? asBody(v).type : 'unknown'})`).sort();
  fs.push(devs.length === 0
    ? mk(c.addr, id, title, 'warn', 'no audit device enabled', { count: 0 }, 'enable one: without it no request is recorded')
    : mk(c.addr, id, title, 'ok', `${plural(devs.length, 'device')}: ${devs.join(', ')}`, { count: devs.length }));
  return devs.length;
}
