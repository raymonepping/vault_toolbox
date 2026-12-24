import { test } from 'node:test';
import assert from 'node:assert/strict';
import { healthMode, runDoctor } from '../src/instruments/doctor.ts';
import { renderHuman } from '../src/render/human.ts';
import { VaultClient } from '../src/vault/client.ts';
import type { Config } from '../src/config.ts';
import type { Finding } from '../src/contract.ts';
import { startFakeVault } from './helpers/fake-vault.ts';

const NOW = new Date('2026-12-18T10:00:00Z');
const nowS = NOW.getTime() / 1000;
const cfg: Config = { addrs: [], token: 'test-token-not-real', timeoutMs: 300, retries: 0 };
type Routes = Parameters<typeof startFakeVault>[0];

const node = (over: Record<string, unknown> = {}, status = 200, extra: Routes = {}): Routes => ({
  '/v1/sys/health': () => ({
    status,
    body: {
      initialized: true, sealed: false, standby: false, version: '1.19.0+ent',
      cluster_name: 'c1', server_time_utc: nowS, ...over,
    },
  }),
  '/v1/sys/seal-status': () => ({ status: 200, body: { type: 'shamir', t: 3, n: 5 } }),
  '/v1/sys/license/status': () => ({
    status: 200, body: { data: { autoloaded: { expiration_time: '2027-12-18T00:00:00Z' } } },
  }),
  '/v1/auth/token/lookup-self': () => ({
    status: 200, body: { data: { ttl: 360000, renewable: true, policies: ['root', 'default'] } },
  }),
  '/v1/sys/mounts': () => ({ status: 200, body: { data: { 'a/': {}, 'b/': {}, 'c/': {} } } }),
  '/v1/sys/auth': () => ({ status: 200, body: { data: { 'token/': {} } } }),
  ...extra,
});

async function run(nodes: Routes[]) {
  const vs = await Promise.all(nodes.map((r) => startFakeVault(r)));
  try {
    const report = await runDoctor(vs.map((v) => new VaultClient(v.addr, cfg)), { now: NOW });
    return { report, vs };
  } finally {
    await Promise.all(vs.map((v) => v.close()));
  }
}
const find = (fs: Finding[], id: string, subject?: string) =>
  fs.find((f) => f.id === `doctor.${id}` && (subject === undefined || f.subject === subject));

test('healthMode maps status codes', () => {
  const m: Record<number, string> = {
    200: 'active', 429: 'standby', 472: 'dr-secondary', 473: 'perf-standby',
    474: 'standby-ha-unhealthy', 501: 'not-initialized', 503: 'sealed', 530: 'removed', 418: 'unknown',
  };
  for (const [s, mode] of Object.entries(m)) assert.equal(healthMode(Number(s)), mode);
});

test('healthy active enterprise node: all ok, data filled', async () => {
  const { report, vs } = await run([node()]);
  const a = vs[0].addr;
  assert.equal(report.instrument, 'doctor');
  for (const id of ['reachable', 'mode', 'skew', 'license', 'token', 'seal']) {
    assert.ok(['ok', 'info'].includes(find(report.findings, id)!.severity), id);
  }
  assert.equal(find(report.findings, 'mode')!.severity, 'ok');
  assert.match(find(report.findings, 'version')!.detail, /Enterprise/);
  assert.match(find(report.findings, 'seal')!.detail, /shamir 3\/5/);
  assert.match(find(report.findings, 'mounts')!.detail, /3/);
  const d = report.data as any;
  assert.equal(d.nodes[0].addr, a);
  assert.equal(d.nodes[0].mode, 'active');
  assert.equal(d.nodes[0].enterprise, true);
  assert.equal(d.nodes[0].seal_type, 'shamir');
  assert.equal(d.checks.length, 1);
  assert.equal(d.checks[0].from, a);
  assert.deepEqual(d.checks[0].token.policies, ['default', 'root']);
  assert.equal(d.checks[0].mounts, 3);
  assert.equal(d.checks[0].auths, 1);
  assert.equal(d.checks[0].license.days, 364);
  assert.equal(report.kind, 'doctor');
});

test('mode derives from body: standby, perf-standby, dr-secondary, sealed, uninitialized', async () => {
  const cases: Array<[Record<string, unknown>, number, string, string]> = [
    [{ standby: true }, 200, 'standby', 'ok'],
    [{ standby: true, performance_standby: true }, 200, 'perf-standby', 'ok'],
    [{ replication_dr_mode: 'secondary' }, 472, 'dr-secondary', 'info'],
    [{ sealed: true }, 503, 'sealed', 'fail'],
    [{ initialized: false }, 501, 'not-initialized', 'fail'],
    [{}, 530, 'removed', 'fail'],
  ];
  for (const [over, status, mode, sev] of cases) {
    const { report } = await run([node(over, status)]);
    assert.equal((report.data as any).nodes[0].mode, mode, mode);
    assert.equal(find(report.findings, 'mode')!.severity, sev, mode);
  }
});

test('clock skew thresholds', async () => {
  for (const [off, sev] of [[2, 'ok'], [30, 'warn'], [600, 'fail']] as const) {
    const { report } = await run([node({ server_time_utc: nowS + off })]);
    assert.equal(find(report.findings, 'skew')!.severity, sev, String(off));
  }
});

test('licence: soon warn, past fail, 403 warn; OSS skips', async () => {
  const lic = (iso: string) => ({
    '/v1/sys/license/status': () => ({ status: 200, body: { data: { autoloaded: { expiration_time: iso } } } }),
  });
  let r = await run([node({}, 200, lic('2027-01-05T00:00:00Z'))]);
  assert.equal(find(r.report.findings, 'license')!.severity, 'warn');
  r = await run([node({}, 200, lic('2026-12-01T00:00:00Z'))]);
  assert.equal(find(r.report.findings, 'license')!.severity, 'fail');
  r = await run([node({}, 200, { '/v1/sys/license/status': () => ({ status: 403 }) })]);
  const f = find(r.report.findings, 'license')!;
  assert.equal(f.severity, 'warn');
  assert.match(f.detail, /forbidden \(token lacks read on sys\/license\/status\)/);
  r = await run([node({ version: '1.19.0' })]);
  assert.equal(find(r.report.findings, 'license'), undefined);
});

test('cluster checks: split brain, zero active, version mismatch, two clusters ok', async () => {
  let r = await run([node(), node()]);
  const split = r.report.findings.find((f) => f.subject === 'cluster:c1' && f.severity === 'fail');
  assert.match(split!.detail, /split brain/);
  r = await run([node({ standby: true }), node({ standby: true })]);
  assert.match(r.report.findings.find((f) => f.subject === 'cluster:c1' && f.severity === 'fail')!.detail, /no active/);
  r = await run([node(), node({ standby: true, version: '1.19.1+ent' })]);
  assert.equal(r.report.findings.find((f) => f.subject === 'cluster:c1' && f.severity === 'warn')!.id, 'doctor.cluster_versions');
  r = await run([node(), node({ cluster_name: 'c2' })]);
  const cl = r.report.findings.filter((f) => f.id.startsWith('doctor.cluster_'));
  assert.ok(cl.length >= 2 && cl.every((f) => f.severity === 'ok'));
});

test('a cluster of only DR secondaries expects no active node; a DR secondary mixed with a plain standby does not', async () => {
  const dr = { replication_dr_mode: 'secondary' };
  let r = await run([node(dr, 472), node({ ...dr, standby: true }, 472)]);
  let f = find(r.report.findings, 'cluster_active', 'cluster:c1')!;
  assert.equal(f.severity, 'info');
  assert.match(f.detail, /DR secondary cluster/);
  assert.equal(f.evidence.active, 0);
  r = await run([node(dr, 472), node({ standby: true })]);
  f = find(r.report.findings, 'cluster_active', 'cluster:c1')!;
  assert.equal(f.severity, 'fail');
  assert.match(f.detail, /no active/);
});

test('token: short ttl warn, non-expiring info, 403 fail; cluster-wide checks run once on active node', async () => {
  const tok = (ttl: number) => ({
    '/v1/auth/token/lookup-self': () => ({ status: 200, body: { data: { ttl, renewable: false, policies: ['default'] } } }),
  });
  let r = await run([node({}, 200, tok(3599))]);
  assert.equal(find(r.report.findings, 'token')!.severity, 'warn');
  assert.equal(find(r.report.findings, 'token')!.hint, 'token expires within 1 hour');
  r = await run([node({}, 200, tok(86381))]);
  assert.equal(find(r.report.findings, 'token')!.severity, 'ok');
  r = await run([node({}, 200, tok(0))]);
  assert.equal(find(r.report.findings, 'token')!.severity, 'info');
  r = await run([node({}, 200, { '/v1/auth/token/lookup-self': () => ({ status: 403 }) })]);
  const f = find(r.report.findings, 'token')!;
  assert.equal(f.severity, 'fail');
  assert.match(f.detail, /token rejected/);
  assert.match(f.hint!, /expired or revoked.*vtbx reader/, 'a 403 names the likeliest cause, an expired token');
  const two = await run([node({ standby: true }), node()]);
  assert.equal(two.report.findings.filter((x) => x.id === 'doctor.token').length, 1);
  assert.equal(find(two.report.findings, 'token')!.subject, two.vs[1].addr);
});

test('403 on mounts and auth is warn; 307 is warn naming the host; run continues', async () => {
  const { report } = await run([
    node({}, 200, {
      '/v1/sys/mounts': () => ({ status: 403 }),
      '/v1/sys/auth': () => ({ status: 307, headers: { location: 'http://other.example:8200/v1/sys/auth' } }),
    }),
  ]);
  assert.equal(find(report.findings, 'mounts')!.severity, 'warn');
  assert.match(find(report.findings, 'mounts')!.detail, /forbidden \(token lacks read on sys\/mounts\)/);
  const a = find(report.findings, 'auths')!;
  assert.equal(a.severity, 'warn');
  assert.match(a.detail, /redirected to other\.example:8200, not followed/);
  assert.equal(report.findings.some((f) => f.severity === 'fail'), false);
});

test('a hanging node yields one unreachable fail; the other node still reports', async () => {
  const slow = await startFakeVault({ '/v1/sys/health': () => ({ status: 200, delayMs: 1500 }) });
  const good = await startFakeVault(node());
  try {
    const t0 = Date.now();
    const report = await runDoctor(
      [new VaultClient(slow.addr, cfg), new VaultClient(good.addr, cfg)], { now: NOW },
    );
    assert.ok(Date.now() - t0 < 1200);
    const mine = report.findings.filter((f) => f.subject === slow.addr);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].severity, 'fail');
    assert.match(mine[0].detail, /unreachable: timeout/);
    assert.equal(find(report.findings, 'mode', good.addr)!.severity, 'ok');
  } finally {
    await slow.close();
    await good.close();
  }
});

test('two clusters that hang after the token check run at the same time, not one after another', async () => {
  const hang = { status: 200, body: { data: {} }, delayMs: 1500 };
  const starts: number[] = [];
  const slow: Routes = { '/v1/sys/mounts': () => (starts.push(Date.now()), hang), '/v1/sys/auth': () => hang, '/v1/sys/license/status': () => hang };
  const { report, vs } = await run([node({ cluster_name: 'c1' }, 200, slow), node({ cluster_name: 'c2' }, 200, slow)]);
  // Overlap, not wall time: sequential clusters would start the second mounts call a full 300 ms timeout later.
  assert.equal(starts.length, 2);
  assert.ok(Math.abs(starts[0]! - starts[1]!) < 150, `starts ${starts.join()}`);
  for (const v of vs) {
    for (const id of ['license', 'mounts', 'auths']) assert.equal(find(report.findings, id, v.addr)?.severity, 'fail', `${id} ${v.addr}`);
  }
  const checks = (report.data as { checks: Array<Record<string, unknown>> }).checks;
  assert.deepEqual(checks.map((c) => Object.keys(c)), [['from', 'cluster', 'token'], ['from', 'cluster', 'token']]);
  assert.deepEqual(checks.map((c) => c.from), vs.map((v) => v.addr).sort());
});

test('renderHuman: symbols, hint line, summary; colour only when asked', () => {
  const base = { evidence: {}, subject: 'n1' };
  const report = {
    tool: 'vault_toolbox', version: '0', instrument: 'doctor', target: {}, generated_at: '', data: null,
    findings: [
      { ...base, id: 'a', title: 'A', severity: 'ok', detail: 'fine' },
      { ...base, id: 'b', title: 'B', severity: 'info', detail: 'note' },
      { ...base, id: 'c', title: 'C', severity: 'warn', detail: 'hmm', hint: 'do x' },
      { ...base, id: 'd', title: 'D', severity: 'fail', detail: 'bad' },
    ],
  } as const;
  const plain = renderHuman(report as any, { color: false });
  assert.match(plain, /✓ n1/);
  assert.match(plain, /· n1/);
  assert.match(plain, /! n1/);
  assert.match(plain, /✗ n1/);
  assert.match(plain, /hint: do x/);
  assert.match(plain, /1 ok, 1 info, 1 warn, 1 fail/);
  assert.equal(plain.includes('\u001b['), false);
  assert.ok(renderHuman(report as any, { color: true }).includes('\u001b['));
});

test('seal-status hangs after health ok: node keeps earlier findings plus one fail', async () => {
  const { report, vs } = await run([node({}, 200, { '/v1/sys/seal-status': () => ({ status: 200, delayMs: 1500 }) })]);
  const a = vs[0].addr;
  assert.equal(find(report.findings, 'mode', a)!.severity, 'ok');
  const f = find(report.findings, 'seal', a)!;
  assert.equal(f.severity, 'fail');
  assert.match(f.detail, /seal unreachable: timeout/);
  assert.equal(report.findings.filter((x) => x.subject === a && x.id === 'doctor.reachable').length, 1);
});

test('cluster-wide check drops mid-run: earlier data kept, one fail, no orphan data', async () => {
  const { report } = await run([node({}, 200, { '/v1/sys/mounts': () => ({ status: 200, delayMs: 1500 }) })]);
  const d = report.data as any;
  assert.equal(d.checks[0].token.policies.length, 2);
  assert.equal(d.checks[0].mounts, undefined);
  assert.equal(d.checks[0].auths, 1);
  const f = find(report.findings, 'mounts')!;
  assert.equal(f.severity, 'fail');
  assert.match(f.detail, /mounts unreachable: timeout/);
});

test('a sealed node without cluster_name next to a healthy cluster adds no cluster:unknown', async () => {
  const { report } = await run([node(), node({ sealed: true, cluster_name: undefined }, 503)]);
  assert.equal(report.findings.some((f) => f.subject === 'cluster:unknown'), false);
  assert.equal(find(report.findings, 'cluster_active', 'cluster:c1')!.severity, 'ok');
});

test('no token configured: one warn, no authenticated calls, no fail', async () => {
  const v = await startFakeVault(node());
  try {
    const report = await runDoctor([new VaultClient(v.addr, { ...cfg, token: undefined })], { now: NOW, noToken: true });
    const f = find(report.findings, 'token')!;
    assert.equal(f.severity, 'warn');
    assert.match(f.detail, /no token configured/);
    assert.match(f.hint!, /VAULT_TOKEN_FILE/);
    assert.equal(report.findings.some((x) => x.severity === 'fail'), false);
    assert.equal(v.calls.some((c) => c.path === '/v1/auth/token/lookup-self'), false);
  } finally {
    await v.close();
  }
});

test('307 on health and on seal-status is reported with the Location host', async () => {
  const loc = { location: 'http://other.example:8200/x' };
  let r = await run([node({}, 200, { '/v1/sys/seal-status': () => ({ status: 307, headers: loc }) })]);
  assert.match(find(r.report.findings, 'seal')!.detail, /redirected to other\.example:8200, not followed/);
  r = await run([node({}, 200, { '/v1/sys/health': () => ({ status: 307, headers: loc }) })]);
  assert.ok(r.report.findings.some((f) => f.id === 'doctor.reachable' && /redirected to other\.example:8200, not followed/.test(f.detail)));
});

test('a node answering 307 or 403 on health gets no token checks and is not its own cluster', async () => {
  for (const status of [307, 403]) {
    const odd = node({}, 200, { '/v1/sys/health': () => ({ status, headers: { location: 'http://other.example:8200/x' } }) });
    const vs = await Promise.all([startFakeVault(node()), startFakeVault(odd)]);
    try {
      const report = await runDoctor(vs.map((v) => new VaultClient(v.addr, cfg)), { now: NOW });
      assert.equal(vs[1]!.calls.some((c) => c.path === '/v1/auth/token/lookup-self'), false, `HTTP ${status}`);
      assert.match(find(report.findings, 'token_scope', vs[1]!.addr)!.detail, /health not readable: authenticated checks skipped/);
      assert.equal(report.findings.filter((f) => f.id === 'doctor.token' && f.subject === vs[1]!.addr).length, 0);
      assert.ok(find(report.findings, 'token', vs[0]!.addr), 'the healthy node still gets its token check');
    } finally {
      await Promise.all(vs.map((v) => v.close()));
    }
  }
});

test('a seal-status error answer shows Vault\'s own error, one line, capped', async () => {
  const msg = 'local node not active but active cluster node not found\nsecond line';
  let r = await run([node({}, 200, { '/v1/sys/seal-status': () => ({ status: 500, body: { errors: [msg, 'other'] } }) })]);
  let f = find(r.report.findings, 'seal')!;
  assert.equal(f.severity, 'warn');
  assert.equal(f.detail, 'HTTP 500: local node not active but active cluster node not found second line');
  assert.equal(f.evidence.status, 500);
  r = await run([node({}, 200, { '/v1/sys/seal-status': () => ({ status: 502, body: { errors: ['x'.repeat(300)] } }) })]);
  f = find(r.report.findings, 'seal')!;
  assert.equal(f.detail, `HTTP 502: ${'x'.repeat(117)}...`);
  r = await run([node({}, 200, { '/v1/sys/seal-status': () => ({ status: 502 }) })]);
  assert.equal(find(r.report.findings, 'seal')!.detail, 'HTTP 502', 'no body: the status alone');
});

test('two clusters, token valid on one only: same findings in both address orders, no fail', async () => {
  const other = (over: Routes = {}): Routes => node({ cluster_name: 'c2' }, 200, { '/v1/auth/token/lookup-self': () => ({ status: 403 }), ...over });
  const shape = async (swap: boolean) => {
    const vs = await Promise.all([startFakeVault(node()), startFakeVault(other())]);
    try {
      const cs = vs.map((v) => new VaultClient(v.addr, cfg));
      const report = await runDoctor(swap ? cs.reverse() : cs, { now: NOW });
      return { report, vs };
    } finally {
      await Promise.all(vs.map((v) => v.close()));
    }
  };
  const a = await shape(false);
  const b = await shape(true);
  const norm = (x: typeof a) => x.report.findings.map((f) => `${f.id}|${f.subject.replace(x.vs[0].addr, 'N1').replace(x.vs[1].addr, 'N2')}|${f.severity}|${f.detail}`);
  assert.deepEqual(norm(a), norm(b));
  for (const x of [a, b]) {
    assert.equal(x.report.findings.some((f) => f.severity === 'fail'), false);
    const scope = find(x.report.findings, 'token_scope')!;
    assert.equal(scope.subject, 'cluster:c2');
    assert.equal(scope.severity, 'info');
    assert.equal(scope.detail, 'token not valid on this cluster; authenticated checks skipped');
    assert.equal((x.report.data as any).checks.length, 1);
  }
});

test('token accepted nowhere: token rejected fail', async () => {
  const r = await run([node({}, 200, { '/v1/auth/token/lookup-self': () => ({ status: 403 }) }),
    node({ cluster_name: 'c2' }, 200, { '/v1/auth/token/lookup-self': () => ({ status: 403 }) })]);
  assert.equal(r.report.findings.filter((f) => f.id === 'doctor.token' && f.severity === 'fail').length, 2);
  assert.equal(find(r.report.findings, 'token_scope'), undefined);
});

test('every doctor id is doctor.<snake_case> and every subject is a node, cluster:<name> or report', async () => {
  const { report, vs } = await run([node(), node({ standby: true, cluster_name: 'c2' })]);
  for (const f of report.findings) {
    assert.match(f.id, /^doctor\.[a-z][a-z0-9_]*$/);
    assert.ok(vs.some((v) => v.addr === f.subject) || f.subject.startsWith('cluster:') || f.subject === 'report', f.subject);
  }
});

test('a DR secondary cluster gets no token call: one token_scope info, no warn', async () => {
  let calls = 0;
  const dr = node({ cluster_name: 'c2', replication_dr_mode: 'secondary' }, 472,
    { '/v1/auth/token/lookup-self': () => { calls++; return { status: 400 }; } });
  const r = await run([node(), dr]);
  assert.equal(calls, 0);
  assert.equal(r.report.findings.some((f) => f.severity === 'warn' || f.severity === 'fail'), false);
  const scope = find(r.report.findings, 'token_scope', 'cluster:c2')!;
  assert.equal(scope.severity, 'info');
  assert.equal(scope.detail, 'DR secondary cluster: authenticated checks skipped');
  assert.equal(find(r.report.findings, 'mode', r.vs[1].addr)!.hint, undefined);
  assert.equal((r.report.data as any).checks.length, 1);
});

test('412 from a performance secondary counts as a token not valid on that cluster', async () => {
  const r = await run([node(), node({ cluster_name: 'c2' }, 200, { '/v1/auth/token/lookup-self': () => ({ status: 412 }) })]);
  assert.equal(r.report.findings.some((f) => f.severity === 'warn' || f.severity === 'fail'), false);
  assert.equal(find(r.report.findings, 'token_scope', 'cluster:c2')!.detail, 'token not valid on this cluster; authenticated checks skipped');
});

// Checks added from article/claude_opinion.md item 3: what has broken the labs, not only "answers and is unsealed".
const sev = (fs: Finding[], id: string) => find(fs, id)?.severity;

test('replication: a disconnected DR secondary is a fail on the primary cluster; a streaming perf secondary is ok', async () => {
  const rep = (data: unknown): Routes => ({ '/v1/sys/replication/status': () => ({ status: 200, body: { data } }) });
  let { report } = await run([node({}, 200, rep({
    dr: { mode: 'primary', state: 'running', known_secondaries: ['dr-1'], secondaries: [{ node_id: 'dr-1', connection_status: 'disconnected', last_heartbeat: '2026-12-18T09:00:00Z' }] },
    performance: { mode: 'disabled' },
  }))]);
  let f = find(report.findings, 'replication_dr', 'cluster:c1')!;
  assert.equal(f.severity, 'fail');
  assert.match(f.detail, /dr-1 disconnected/);
  assert.equal(find(report.findings, 'replication_perf'), undefined);
  ({ report } = await run([node({}, 200, rep({ dr: { mode: 'disabled' }, performance: { mode: 'secondary', state: 'stream-wals', connection_state: 'ready', primaries: [{ connection_status: 'connected' }] } }))]));
  assert.equal(sev(report.findings, 'replication_perf'), 'ok');
  ({ report } = await run([node({}, 200, rep({ dr: { mode: 'disabled' }, performance: { mode: 'secondary', state: 'merkle-sync', connection_state: 'ready', primaries: [] } }))]));
  assert.equal(sev(report.findings, 'replication_perf'), 'warn');
  ({ report } = await run([node({}, 200, rep({ dr: { mode: 'secondary', state: 'idle', connection_state: 'transient_failure', primaries: [] }, performance: { mode: 'disabled' } }))]));
  assert.equal(sev(report.findings, 'replication_dr'), 'fail');
  ({ report } = await run([node({}, 200, rep({ dr: { mode: 'primary', state: 'running', known_secondaries: [], secondaries: [] }, performance: { mode: 'disabled' } }))]));
  assert.equal(sev(report.findings, 'replication_dr'), 'warn');
  for (const data of [{ dr: { mode: 'disabled' }, performance: { mode: 'disabled' } }, { mode: 'disabled' }]) {
    ({ report } = await run([node({}, 200, rep(data))]));
    assert.equal(find(report.findings, 'replication')!.detail, 'replication disabled');
    assert.equal(sev(report.findings, 'replication'), 'info');
  }
});

test('replication is asked once per cluster, without a token', async () => {
  const vs = await Promise.all([node(), node({ standby: true })].map((r) => startFakeVault(r)));
  try {
    await runDoctor(vs.map((v) => new VaultClient(v.addr, cfg)), { now: NOW });
    const calls = vs.flatMap((v) => v.calls.filter((c) => c.path === '/v1/sys/replication/status'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.token, undefined);
  } finally { await Promise.all(vs.map((v) => v.close())); }
});

test('autopilot: unhealthy is a fail naming the server; no failure tolerance with several voters is a warn', async () => {
  const ap = (r: { status: number; body: unknown }): Routes => ({ '/v1/sys/storage/raft/autopilot/state': () => r });
  const servers = { 'vault-1': { healthy: true, status: 'leader' }, 'vault-2': { healthy: false, status: 'voter' }, 'vault-3': { healthy: true, status: 'voter' } };
  let { report } = await run([node({}, 200, ap({ status: 200, body: { data: { healthy: false, failure_tolerance: 0, voters: ['vault-1', 'vault-2', 'vault-3'], servers } } }))]);
  let f = find(report.findings, 'autopilot')!;
  assert.equal(f.severity, 'fail');
  assert.match(f.detail, /2 of 3 servers healthy/);
  assert.match(f.detail, /vault-2/);
  ({ report } = await run([node({}, 200, ap({ status: 200, body: { data: { healthy: true, failure_tolerance: 0, voters: ['vault-1', 'vault-2'], servers: {} } } }))]));
  assert.equal(sev(report.findings, 'autopilot'), 'warn');
  ({ report } = await run([node({}, 200, ap({ status: 200, body: { data: { healthy: true, failure_tolerance: 0, voters: ['vault-1'], servers: { 'vault-1': { healthy: true } } } } }))]));
  f = find(report.findings, 'autopilot')!;
  assert.equal(f.severity, 'ok');
  assert.match(f.detail, /failure tolerance 0/);
  ({ report } = await run([node({}, 200, ap({ status: 403, body: { errors: ['permission denied'] } }))]));
  f = find(report.findings, 'autopilot')!;
  assert.equal(f.severity, 'warn');
  assert.match(f.hint!, /vtbx reader/);
  ({ report } = await run([node({}, 200, ap({ status: 400, body: { errors: ['raft storage is not in use'] } }))]));
  assert.equal(sev(report.findings, 'autopilot'), 'info');
});

test('audit: no device is a warn, devices are listed, a 403 names read and sudo', async () => {
  const au = (r: { status: number; body: unknown }): Routes => ({ '/v1/sys/audit': () => r });
  let { report } = await run([node({}, 200, au({ status: 200, body: { data: {} } }))]);
  assert.equal(sev(report.findings, 'audit'), 'warn');
  ({ report } = await run([node({}, 200, au({ status: 200, body: { data: { 'file/': { type: 'file' }, 'sock/': { type: 'socket' } } } }))]));
  const f = find(report.findings, 'audit')!;
  assert.equal(f.severity, 'ok');
  assert.equal(f.detail, '2 devices: file/ (file), sock/ (socket)');
  ({ report } = await run([node({}, 200, au({ status: 403, body: { errors: ['permission denied'] } }))]));
  assert.match(find(report.findings, 'audit')!.hint!, /read and sudo on sys\/audit/);
});

test('seal health: an unhealthy seal backend is a fail with the seal token hint; healthy is ok', async () => {
  const sb = (body: unknown): Routes => ({ '/v1/sys/seal-backend-status': () => ({ status: 200, body }) });
  let { report } = await run([node({}, 200, sb({ healthy: false, unhealthy_since: '2026-12-18T09:00:00Z', backends: [{ name: 'transit', healthy: false, unhealthy_since: '2026-12-18T09:00:00Z' }] }))]);
  const f = find(report.findings, 'seal_health')!;
  assert.equal(f.severity, 'fail');
  assert.match(f.detail, /transit unhealthy since 2026-12-18T09:00:00Z/);
  assert.match(f.hint!, /seal token/);
  // Vault 2.2.1's own format (vault_balancing, seal Vault stopped, 2026-12-24).
  ({ report } = await run([node({}, 200, sb({ healthy: false, backends: [{ name: 'transit', healthy: false, unhealthy_since: '2026-12-24 14:59:32.416427582 +0000 UTC m=+18.770139305' }] }))]));
  assert.equal(find(report.findings, 'seal_health')!.detail, 'transit unhealthy since 2026-12-24 14:59:32.416427582 +0000 UTC');
  ({ report } = await run([node({}, 200, sb({ healthy: true, backends: [{ name: 'transit', healthy: true }] }))]));
  assert.equal(find(report.findings, 'seal_health')!.detail, 'transit healthy');
  // Vault 2.2.1, the active node of a DR secondary cluster (vault_balancing, 2026-12-24).
  ({ report } = await run([node({}, 200, { '/v1/sys/seal-backend-status': () => ({ status: 400, body: { errors: ['path disabled in replication DR secondary mode'] } }) })]));
  assert.equal(sev(report.findings, 'seal_health'), 'info');
  ({ report } = await run([node({}, 200, { '/v1/sys/seal-backend-status': () => ({ status: 400, body: { errors: ['something else'] } }) })]));
  assert.equal(sev(report.findings, 'seal_health'), 'warn');
});

test('the new checks stay quiet on an older Vault: a 404 is info, never a warn or fail', async () => {
  const { report } = await run([node()]);
  for (const id of ['replication', 'autopilot', 'audit', 'seal_health']) assert.equal(sev(report.findings, id), 'info', id);
});
