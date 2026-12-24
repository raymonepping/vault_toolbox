import { makeReport, plural } from '../contract.ts';
import type { Finding, Report, Severity } from '../contract.ts';
import { VaultUnreachable } from '../vault/client.ts';
import type { VaultClient } from '../vault/client.ts';
import { asBody, guard, mk, unreachable } from './doctor-base.ts';
import type { Body } from './doctor-base.ts';
import { auditCheck, autopilotCheck, certFinding, replicationCheck, sealHealthCheck } from './doctor-ops.ts';

export { certFinding };

export function healthMode(status: number): string {
  return (
    { 200: 'active', 429: 'standby', 472: 'dr-secondary', 473: 'perf-standby', 474: 'standby-ha-unhealthy',
      501: 'not-initialized', 503: 'sealed', 530: 'removed' } as Record<number, string>
  )[status] ?? 'unknown';
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface NodeInfo {
  addr: string; mode: string; version: string | null; enterprise: boolean | null; sealed: boolean | null;
  initialized: boolean | null; seal_type: string | null; cluster_name: string | null; skew_s: number | null;
}

// The health query uses standbyok, so a standby answers 200: the body decides, the status is the fallback.
export function deriveMode(status: number, b: Body): string {
  if (b.initialized === false) return 'not-initialized';
  if (b.sealed === true) return 'sealed';
  if (b.replication_dr_mode === 'secondary') return 'dr-secondary';
  if (b.performance_standby === true) return 'perf-standby';
  if (b.standby === true) return 'standby';
  return status === 200 ? 'active' : healthMode(status);
}
const MODE_SEV: Record<string, Severity> = {
  // A DR secondary is a normal replica role, not a problem.
  active: 'ok', standby: 'ok', 'perf-standby': 'ok', 'dr-secondary': 'info',
};

async function inspectNode(c: VaultClient, now: Date, fs: Finding[]): Promise<NodeInfo> {
  const addr = c.addr;
  const h = await c.get('/v1/sys/health', {
    auth: false, query: { standbyok: 'true', perfstandbyok: 'true', sealedcode: '503', uninitcode: '501' },
  });
  const b = asBody(h.json);
  if (h.status === 307 || h.status === 403) {
    fs.push(guard(h, 'sys/health', addr, 'reachable', 'Reachable')!);
    return { addr, mode: 'unknown', version: null, enterprise: null, sealed: null, initialized: null,
      seal_type: null, cluster_name: null, skew_s: null };
  }
  const mode = deriveMode(h.status, b);
  const version: string | null = typeof b.version === 'string' ? b.version : null;
  const enterprise = version === null ? null : version.includes('+ent');
  const info: NodeInfo = {
    addr, mode, version, enterprise, sealed: typeof b.sealed === 'boolean' ? b.sealed : null, initialized: typeof b.initialized === 'boolean' ? b.initialized : null,
    seal_type: null, cluster_name: typeof b.cluster_name === 'string' ? b.cluster_name : null, skew_s: null,
  };
  fs.push(mk(addr, 'reachable', 'Reachable', 'ok', `HTTP ${h.status}`, { status: h.status }));
  if (h.cert_not_after) fs.push(certFinding(addr, h.cert_not_after, now));
  fs.push(mk(addr, 'mode', 'Mode', MODE_SEV[mode] ?? 'fail', mode, { mode },
    MODE_SEV[mode] === 'ok' || MODE_SEV[mode] === 'info' ? undefined : `node is ${mode}`));
  if (version) {
    fs.push(mk(addr, 'version', 'Version', 'info', `${version.replace('+ent', '')}${enterprise ? ' Enterprise' : ''}`, { version }));
  }
  if (typeof b.server_time_utc === 'number') {
    const skew = Math.round(b.server_time_utc - now.getTime() / 1000);
    info.skew_s = skew;
    const abs = Math.abs(skew);
    fs.push(mk(addr, 'skew', 'Clock skew', abs >= 300 ? 'fail' : abs >= 30 ? 'warn' : 'ok', `${skew} s`,
      { skew_s: skew }, abs >= 30 ? 'clock drift breaks TTLs and JWTs: sync chrony' : undefined));
  }
  try {
    const s = await c.get('/v1/sys/seal-status', { auth: false });
    const sb = asBody(s.json);
    const g = guard(s, 'sys/seal-status', addr, 'seal', 'Seal');
    if (g) fs.push(g);
    else if (typeof sb.type === 'string') {
      info.seal_type = sb.type;
      const shamir = sb.type === 'shamir' && sb.t !== undefined && sb.n !== undefined;
      fs.push(mk(addr, 'seal', 'Seal', 'info', shamir ? `shamir ${sb.t}/${sb.n}` : sb.type, { type: sb.type }));
    }
  } catch (e) {
    fs.push(unreachable(addr, 'seal', 'Seal', e));
  }
  try { await sealHealthCheck(c, fs); } catch (e) { fs.push(unreachable(addr, 'seal_health', 'Seal health', e)); }
  return info;
}

type Auth = { state: 'accepted'; entry: Record<string, unknown> } | { state: 'rejected'; fail: Finding } | { state: 'other' };

// Token check first; only when the cluster accepts the token do licence, mounts and auths run, all on this node.
async function authChecks(c: VaultClient, info: NodeInfo, cluster: string | null, now: Date, fs: Finding[]): Promise<Auth> {
  const addr = info.addr;
  const entry: Record<string, unknown> = { from: addr, cluster };
  // A failed check adds one fail and keeps the data of the checks that already succeeded.
  const step = async <T>(id: string, title: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try { return await fn(); } catch (e) { fs.push(unreachable(addr, id, title, e)); return undefined; }
  };

  let ok = false;
  let rejected: Finding | undefined;
  await step('token', 'Token', async () => {
    const t = await c.get('/v1/auth/token/lookup-self');
    // 412: a performance secondary that does not hold this token (tokens are local to a cluster).
    if (t.status === 403 || t.status === 412) {
      // A 403 cannot prove expiry, but a reader token past its TTL is the likeliest cause.
      rejected = mk(addr, 'token', 'Token', 'fail', 'token rejected', { status: t.status }, t.status === 403
        ? 'expired or revoked? mint a new one with vtbx reader <target>; else check VAULT_TOKEN_FILE or VAULT_TOKEN'
        : 'check VAULT_TOKEN_FILE or VAULT_TOKEN');
      return;
    }
    const g = guard(t, 'auth/token/lookup-self', addr, 'token', 'Token');
    if (g) return void fs.push(g);
    const d = asBody(asBody(t.json).data);
    const policies: string[] = Array.isArray(d.policies) ? [...d.policies].sort() : [];
    const ttl = Number(d.ttl ?? 0);
    entry.token = { ttl_s: ttl, renewable: d.renewable === true, policies };
    ok = true;
    fs.push(mk(addr, 'token', 'Token', ttl === 0 ? 'info' : ttl < 3600 ? 'warn' : 'ok',
      `${ttl === 0 ? 'non-expiring' : `ttl ${ttl} s`}, policies: ${policies.join(', ')}`, { ttl_s: ttl },
      ttl !== 0 && ttl < 3600 ? 'token expires within 1 hour' : undefined));
  });
  if (rejected) return { state: 'rejected', fail: rejected };
  if (!ok) return { state: 'other' };

  // Licence, mounts and auths run at once, so a node that hangs after the token check costs one timeout, not three.
  // Each step returns its entry value; the entry is built after, in a fixed key order.
  const [license, mounts, auths, autopilot, audit] = await Promise.all([
    !info.enterprise ? undefined : step('license', 'Licence', async () => {
      const path = 'sys/license/status';
      const r = await c.get(`/v1/${path}`);
      const g = guard(r, path, addr, 'license', 'Licence');
      if (g) return void fs.push(g);
      const raw = asBody(asBody(asBody(r.json).data).autoloaded).expiration_time;
      const exp = typeof raw === 'string' ? raw : '';
      const days = Math.floor((Date.parse(exp) - now.getTime()) / 86_400_000);
      if (Number.isNaN(days)) return void fs.push(mk(addr, 'license', 'Licence', 'warn', 'no expiry time in reply'));
      fs.push(mk(addr, 'license', 'Licence', days < 0 ? 'fail' : days < 30 ? 'warn' : 'ok',
        days < 0 ? `expired ${plural(-days, 'day')} ago` : `expires in ${plural(days, 'day')}`, { expiration_time: exp, days },
        days < 30 ? 'renew the licence' : undefined));
      return { expiration_time: exp, days };
    }),
    ...([['sys/mounts', 'mounts', 'Secret mounts'], ['sys/auth', 'auths', 'Auth methods']] as const).map(([path, id, title]) =>
      step(id, title, async () => {
        const r = await c.get(`/v1/${path}`);
        const g = guard(r, path, addr, id, title);
        if (g) return void fs.push(g);
        const n = Object.keys(asBody(asBody(r.json).data)).length;
        fs.push(mk(addr, id, title, 'info', `${n}`, { count: n }));
        return n;
      })),
    step('autopilot', 'Raft autopilot', () => autopilotCheck(c, fs)),
    step('audit', 'Audit devices', () => auditCheck(c, fs)),
  ]);
  if (license !== undefined) entry.license = license;
  if (mounts !== undefined) entry.mounts = mounts;
  if (auths !== undefined) entry.auths = auths;
  if (autopilot !== undefined) entry.autopilot = autopilot;
  if (audit !== undefined) entry.audit_devices = audit;
  return { state: 'accepted', entry };
}

function clusterChecks(nodes: NodeInfo[], fs: Finding[]): void {
  const groups = new Map<string, NodeInfo[]>();
  // Nodes without a cluster_name (sealed, uninitialised) cannot be placed in a cluster.
  for (const n of nodes) if (n.cluster_name) groups.set(n.cluster_name, [...(groups.get(n.cluster_name) ?? []), n]);
  for (const [name, ns] of groups) {
    const subject = `cluster:${name}`;
    const active = ns.filter((n) => n.mode === 'active').length;
    if (active > 1) fs.push(mk(subject, 'cluster_active', 'Active nodes', 'fail', `split brain: ${plural(active, 'active node')}`, { active }, 'two active nodes in one cluster: stop one and investigate'));
    // A DR secondary never reports itself active: a cluster made only of them has none by design.
    else if (active === 0 && ns.every((n) => n.mode === 'dr-secondary')) fs.push(mk(subject, 'cluster_active', 'Active nodes', 'info', 'no active node, as expected on a DR secondary cluster', { active }));
    else if (active === 0) fs.push(mk(subject, 'cluster_active', 'Active nodes', 'fail', 'no active node', { active }, 'check seal state and raft quorum'));
    else fs.push(mk(subject, 'cluster_active', 'Active nodes', 'ok', '1 active node', { active }));
    const versions = [...new Set(ns.map((n) => n.version).filter((v): v is string => v !== null))].sort();
    if (versions.length > 1) fs.push(mk(subject, 'cluster_versions', 'Versions', 'warn', `versions differ: ${versions.join(', ')}`, { versions: versions.join(',') }, 'finish the upgrade on all nodes'));
    else fs.push(mk(subject, 'cluster_versions', 'Versions', 'ok', versions[0] ?? 'unknown', {}));
  }
}

export async function runDoctor(clients: VaultClient[], opts: { now?: Date; noToken?: boolean } = {}): Promise<Report> {
  const now = opts.now ?? new Date();
  const findings: Finding[] = [];
  const perNode = await Promise.allSettled(
    clients.map(async (c) => {
      const fs: Finding[] = [];
      return { info: await inspectNode(c, now, fs), fs };
    }),
  );
  const nodes: NodeInfo[] = [];
  const clientOf = new Map<string, VaultClient>();
  perNode.forEach((p, i) => {
    const c = clients[i];
    if (p.status === 'fulfilled') {
      findings.push(...p.value.fs);
      nodes.push(p.value.info);
      clientOf.set(c.addr, c);
    } else {
      const reason = p.reason instanceof VaultUnreachable ? p.reason.reason : 'unexpected error';
      findings.push(mk(c.addr, 'reachable', 'Reachable', 'fail', `unreachable: ${reason}`, { reason },
        'check the address, TLS and the network'));
      nodes.push({ addr: c.addr, mode: 'unreachable', version: null, enterprise: null, sealed: null,
        initialized: null, seal_type: null, cluster_name: null, skew_s: null });
    }
  });

  const reachable = nodes.filter((n) => clientOf.has(n.addr)).sort((x, y) => cmp(x.addr, y.addr));
  const checks: Array<Record<string, unknown>> = [];
  if (opts.noToken) {
    const target = reachable.find((n) => n.mode === 'active') ?? reachable[0];
    if (target) {
      findings.push(mk(target.addr, 'token', 'Token', 'warn', 'no token configured: authenticated checks skipped', {},
        'set VAULT_TOKEN_FILE (preferred) or VAULT_TOKEN'));
    }
  } else {
    // One group per cluster_name; a node without a name (sealed, uninitialised) is its own group.
    // Sealed and uninitialised nodes cannot answer authenticated calls, their mode finding already says so.
    const groups = new Map<string, NodeInfo[]>();
    for (const n of reachable) {
      if (n.mode === 'sealed' || n.mode === 'not-initialized') continue;
      // Health redirected or forbidden (307, 403): no cluster to place it in, and no reason to trust it with the token.
      if (n.mode === 'unknown' && !n.cluster_name) {
        findings.push(mk(n.addr, 'token_scope', 'Token scope', 'info', 'health not readable: authenticated checks skipped'));
        continue;
      }
      const key = n.cluster_name ? `cluster:${n.cluster_name}` : n.addr;
      groups.set(key, [...(groups.get(key) ?? []), n]);
    }
    // A DR secondary serves no client requests, so it gets no token call.
    for (const [subject, ns] of groups) {
      if (!ns.every((n) => n.mode === 'dr-secondary')) continue;
      groups.delete(subject);
      findings.push(mk(subject, 'token_scope', 'Token scope', 'info', 'DR secondary cluster: authenticated checks skipped'));
    }
    // Clusters are checked at once; results keep the group order, and the report is sorted after.
    const results = await Promise.all([...groups].map(async ([subject, ns]) => {
      const target = ns.find((n) => n.mode === 'active') ?? ns[0]!;
      const fs: Finding[] = [];
      return { subject, target, fs, auth: await authChecks(clientOf.get(target.addr)!, target, target.cluster_name, now, fs) };
    }));
    const anyAccepted = results.some((r) => r.auth.state === 'accepted');
    for (const r of results) {
      findings.push(...r.fs);
      if (r.auth.state === 'accepted') checks.push(r.auth.entry);
      else if (r.auth.state === 'rejected') {
        findings.push(anyAccepted
          ? mk(r.subject, 'token_scope', 'Token scope', 'info', 'token not valid on this cluster; authenticated checks skipped')
          : r.auth.fail);
      }
    }
  }
  clusterChecks(reachable, findings);
  // Replication needs no token: once per named cluster, on its active node (or its first), DR secondaries included.
  const byCluster = new Map<string, NodeInfo>();
  for (const n of reachable) {
    if (!n.cluster_name || n.mode === 'sealed' || n.mode === 'not-initialized') continue;
    const had = byCluster.get(n.cluster_name);
    if (!had || (had.mode !== 'active' && n.mode === 'active')) byCluster.set(n.cluster_name, n);
  }
  await Promise.all([...byCluster].map(async ([name, n]) => {
    const subject = `cluster:${name}`;
    try { await replicationCheck(clientOf.get(n.addr)!, subject, findings); } catch (e) { findings.push(unreachable(subject, 'replication', 'Replication', e)); }
  }));

  nodes.sort((a, b) => cmp(a.addr, b.addr));
  return makeReport('doctor', { addrs: clients.map((c) => c.addr).sort().join(',') }, findings, { nodes, checks: checks.sort((x, y) => cmp(x.from as string, y.from as string)) }, now);
}
