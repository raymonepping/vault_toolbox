import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runClients } from '../src/instruments/clients.ts';
import { countClients } from '../src/instruments/consumption.ts';
import { normalizeActivity } from '../src/activity/normalize.ts';
import { loadConfig } from '../src/config.ts';
import { VaultClient, VaultUnreachable } from '../src/vault/client.ts';
import { main } from '../src/cli.ts';
import { runClientsCommand } from '../src/app/run.ts';
import { startFakeVault } from './helpers/fake-vault.ts';
import type { FakeRoute } from './helpers/fake-vault.ts';

const TOKEN = 'test-token-not-real';
const NOW = new Date('2026-12-18T10:00:00Z');
const START = '2025-12-01T00:00:00Z';
const END = '2026-11-30T23:59:59Z';
const raw = JSON.parse(readFileSync(new URL('./fixtures/activity-2026.json', import.meta.url), 'utf8'));
const CFG = '/v1/sys/internal/counters/config';
const ACT = '/v1/sys/internal/counters/activity';
const enabled = (e: string): FakeRoute => ({ status: 200, body: { data: { enabled: e, retention_months: 48 } } });

async function withVault<T>(routes: Parameters<typeof startFakeVault>[0], f: (v: Awaited<ReturnType<typeof startFakeVault>>, c: VaultClient) => Promise<T>): Promise<T> {
  const v = await startFakeVault(routes);
  try {
    const cfg = loadConfig({ VAULT_TOKEN: TOKEN }, { addr: [v.addr], timeout: '2000' });
    return await f(v, new VaultClient(v.addr, cfg));
  } finally {
    await v.close();
  }
}
const opts = { start: START, end: END, top: 10, now: NOW };
const cfgFinding = (r: { findings: Array<{ id: string }> }) => r.findings.find((f) => f.id === 'clients.activity_log');

test('config disabled warns, enabled is ok with retention', async () => {
  for (const [mode, sev] of [['default-disabled', 'warn'], ['disable', 'warn'], ['default-enabled', 'ok'], ['enable', 'ok']] as const) {
    await withVault({ [CFG]: () => enabled(mode), [ACT]: () => ({ status: 200, body: raw }) }, async (_v, c) => {
      const f = cfgFinding((await runClients(c, opts)).report) as any;
      assert.equal(f.severity, sev, mode);
      if (sev === 'warn') assert.equal(f.detail, 'activity log is off; counts stay 0');
      else assert.equal(f.evidence.retention_months, 48);
    });
  }
});

test('report equals countClients plus the config finding; export round-trips', () =>
  withVault({ [CFG]: () => enabled('enable'), [ACT]: () => ({ status: 200, body: raw }) }, async (v, c) => {
    const { report, export: exp } = await runClients(c, opts);
    const doc = normalizeActivity(raw, 'x');
    const want = countClients(doc, { top: 10, now: NOW });
    assert.deepEqual(report.findings.filter((f) => f.id !== 'clients.activity_log' && f.id !== 'clients.window'), want.findings);
    assert.deepEqual(report.data, want.data);
    assert.equal(report.findings.filter((f) => f.id === 'consumption.total').length, 1);
    assert.equal(report.instrument, 'clients');
    assert.equal(report.kind, 'clients');
    assert.ok(report.findings.every((f) => f.subject === 'report'));
    // The fixture answers for 2026; the target carries that window and keeps the requested one.
    assert.deepEqual(report.target, { addr: v.addr, start: raw.data.start_time, end: raw.data.end_time, requested_start: START, requested_end: END });
    assert.deepEqual(normalizeActivity(JSON.parse(JSON.stringify(exp)), 'exp'), exp);
    const q = v.calls.find((x) => x.path === ACT.slice(0));
    assert.ok(q);
  }));

test('a wider answered window is the report window, with an info naming both; a month above the total warns', () => {
  const c = (n: number) => ({ clients: n, entity_clients: 0, non_entity_clients: n, acme_clients: 0, secret_syncs: 0 });
  const wide = { data: {
    start_time: '2026-06-01T00:00:00Z', end_time: '2026-12-18T23:59:59Z', total: c(1),
    by_namespace: [{ namespace_path: '', counts: c(1), mounts: [{ mount_path: 'auth/token/', mount_type: 'token', counts: c(1) }] }],
    months: [{ timestamp: '2026-06-01T00:00:00Z', counts: null, new_clients: { counts: null } }, { timestamp: '2026-12-01T00:00:00Z', counts: c(3), new_clients: { counts: c(1) } }],
  } };
  return withVault({ [CFG]: () => enabled('enable'), [ACT]: () => ({ status: 200, body: wide }) }, async (v, cl) => {
    const { report } = await runClients(cl, { ...opts, start: '2026-12-01T00:00:00Z', end: '2026-12-18T23:59:59Z' });
    assert.deepEqual(report.target, { addr: v.addr, start: '2026-06-01T00:00:00Z', end: '2026-12-18T23:59:59Z', requested_start: '2026-12-01T00:00:00Z', requested_end: '2026-12-18T23:59:59Z' });
    const w = report.findings.find((f) => f.id === 'clients.window')!;
    assert.equal(w.severity, 'info');
    assert.equal(w.detail, 'Vault answered for 2026-06-01T00:00:00Z to 2026-12-18T23:59:59Z, not the requested 2026-12-01T00:00:00Z to 2026-12-18T23:59:59Z');
    const m = report.findings.find((f) => f.id === 'consumption.month_over_total')!;
    assert.equal(m.severity, 'warn');
    assert.equal(m.detail, '2026-12 shows 3 clients; the window total is 1.');
  });
});

test('the same answered window adds no window finding', () => {
  const same = { data: { ...raw.data, start_time: START, end_time: END } };
  return withVault({ [CFG]: () => enabled('enable'), [ACT]: () => ({ status: 200, body: same }) }, async (v, c) => {
    const { report } = await runClients(c, opts);
    assert.ok(!report.findings.some((f) => f.id === 'clients.window'));
    assert.equal(report.target.start, START);
  });
});

test('the activity call outlives the short timeout and is sent once', async () => {
  const v = await startFakeVault({ [CFG]: () => enabled('enable'), [ACT]: () => ({ status: 200, body: raw, delayMs: 400 }) });
  try {
    const cfg = loadConfig({ VAULT_TOKEN: TOKEN }, { addr: [v.addr], timeout: '100' });
    const r = await runClients(new VaultClient(v.addr, cfg), opts);
    assert.equal(r.report.findings.find((f) => f.id === 'consumption.total')?.evidence.clients, 50);
    assert.equal(v.calls.filter((x) => x.path === ACT).length, 1);
  } finally {
    await v.close();
  }
});

test('start_time and end_time are sent as RFC 3339', async () => {
  const urls: string[] = [];
  await withVault({ [CFG]: () => enabled('enable'), [ACT]: (req) => { urls.push(req.url!); return { status: 200, body: raw }; } }, (_v, c) => runClients(c, opts));
  const u = new URL(urls[0]!, 'http://x');
  assert.equal(u.searchParams.get('start_time'), START);
  assert.equal(u.searchParams.get('end_time'), END);
});

test('403 on activity is a fail with no export; 403 on config is a warn and goes on', async () => {
  await withVault({ [CFG]: () => ({ status: 403 }), [ACT]: () => ({ status: 403 }) }, async (_v, c) => {
    const r = await runClients(c, opts);
    assert.equal(r.export, undefined);
    const a = r.report.findings.find((f) => f.id === 'clients.activity')!;
    assert.equal(a.severity, 'fail');
    assert.equal(a.detail, 'token lacks read on sys/internal/counters/activity');
    assert.equal((cfgFinding(r.report) as any).detail, 'forbidden (token lacks read on sys/internal/counters/config)');
    assert.equal((cfgFinding(r.report) as any).severity, 'warn');
    assert.equal(r.report.findings.some((f) => f.id === 'consumption.total'), false);
  });
});

test('307, 500-less odd status and unreachable are fails', async () => {
  await withVault({ [CFG]: () => enabled('enable'), [ACT]: () => ({ status: 307, headers: { location: 'http://standby.example:8200/x' } }) }, async (_v, c) => {
    const a = (await runClients(c, opts)).report.findings.find((f) => f.id === 'clients.activity')!;
    assert.equal(a.detail, 'redirected to standby.example:8200, not followed; point --addr at the active node');
  });
  await withVault({ [CFG]: () => enabled('enable'), [ACT]: () => ({ status: 400 }) }, async (_v, c) => {
    assert.equal((await runClients(c, opts)).report.findings.find((f) => f.id === 'clients.activity')!.detail, 'HTTP 400');
  });
  const cfg = loadConfig({ VAULT_TOKEN: TOKEN }, { addr: ['http://127.0.0.1:1'], timeout: '300' });
  const r = await runClients(new VaultClient('http://127.0.0.1:1', cfg), opts);
  assert.ok(r.report.findings.some((f) => f.severity === 'fail' && f.detail.startsWith('unreachable: ')));
  assert.equal(r.export, undefined);
});

test('empty window is info, not an error', async () => {
  for (const body of [{ data: null }, {}, { data: { by_namespace: [] } }]) {
    await withVault({ [CFG]: () => enabled('enable'), [ACT]: () => ({ status: 200, body }) }, async (_v, c) => {
      const r = await runClients(c, opts);
      const f = r.report.findings.find((x) => x.id === 'clients.no_activity')!;
      assert.equal(f.severity, 'info');
      assert.equal(f.detail, 'no activity in this window');
      assert.equal(r.report.findings.some((x) => x.severity === 'fail'), false);
      assert.equal(r.report.findings.some((x) => x.id === 'consumption.total'), false);
      assert.equal((r.report.data as any).totals.reported.clients, 0);
      assert.deepEqual((r.report.data as any).namespaces, []);
    });
  }
});

// CLI and service

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s), now: () => NOW } };
}
async function tmp<T>(f: (d: string) => Promise<T>): Promise<T> {
  const d = await mkdtemp(join(tmpdir(), 'vtbx-'));
  try { return await f(d); } finally { await rm(d, { recursive: true, force: true }); }
}
const ok = { [CFG]: () => enabled('enable'), [ACT]: () => ({ status: 200, body: raw }) };

test('clients --out writes report files and a dated export; token never leaks', () => tmp((d) => withVault(ok, async (v) => {
  const t = io();
  assert.equal(await main(['clients', '--addr', v.addr, '--out', d], { VAULT_TOKEN: TOKEN }, t.io), 0);
  assert.deepEqual(await readdir(d), ['activity-2025-12-01_2026-11-30.json', 'clients-months.csv', 'clients-mounts.csv', 'clients-namespaces.csv', 'clients.json', 'clients.md']);
  const exp = await readFile(join(d, 'activity-2025-12-01_2026-11-30.json'), 'utf8');
  assert.ok(exp.endsWith('}\n'));
  assert.equal(normalizeActivity(JSON.parse(exp), 'e').total.clients, 50);
  assert.equal(JSON.parse(await readFile(join(d, 'clients.json'), 'utf8')).target.requested_start, START);
  const all = t.out.join('') + t.err.join('') + exp + (await readFile(join(d, 'clients.json'), 'utf8'));
  assert.equal(all.includes(TOKEN), false);
  assert.ok(v.calls.every((c) => c.token === TOKEN));
})));

test('clients 403: exit 1, report written, no export', () => tmp((d) => withVault({ [CFG]: () => enabled('enable'), [ACT]: () => ({ status: 403 }) }, async (v) => {
  const t = io();
  assert.equal(await main(['clients', '--addr', v.addr, '--out', d], { VAULT_TOKEN: TOKEN }, t.io), 1);
  assert.deepEqual((await readdir(d)).filter((f) => f.startsWith('activity-')), []);
  assert.ok((await readdir(d)).includes('clients.json'));
})));

test('clients validation: no token, bad window, bad flags exit 2 and write nothing', () => tmp((d) => withVault(ok, async (v) => {
  const base = ['clients', '--addr', v.addr, '--out', join(d, 'o')];
  for (const [args, env] of [
    [base, {}],
    [[...base, '--start', 'nope'], { VAULT_TOKEN: TOKEN }],
    [[...base, '--start', '2026-02-01', '--end', '2026-01-01'], { VAULT_TOKEN: TOKEN }],
    [[...base, '--top', '0'], { VAULT_TOKEN: TOKEN }],
    [[...base, '--csv-locale', 'fr'], { VAULT_TOKEN: TOKEN }],
    [[...base, '--filter', join(d, 'missing.json')], { VAULT_TOKEN: TOKEN }],
  ] as const) {
    const t = io();
    assert.equal(await main([...args], env, t.io), 2, args.join(' '));
    assert.equal(t.out.length, 0);
  }
  assert.deepEqual((await readdir(d)), []);
  assert.equal(v.calls.length, 0);
  const t = io();
  await main(base, {}, t.io);
  assert.ok(t.err.join('').includes('clients needs a token (VAULT_TOKEN_FILE)'));
})));

test('service returns files in memory and writes nothing', () => withVault(ok, async (v) => {
  const r = await runClientsCommand({ env: { VAULT_TOKEN: TOKEN }, addr: [v.addr], top: 10, csvLocale: 'en', now: NOW });
  assert.equal(r.exitCode, 0);
  assert.ok('activity-2025-12-01_2026-11-30.json' in r.files && 'clients.md' in r.files);
}));

test('--namespace flows through and the first --addr is used', () => withVault(ok, async (v) => {
  const t = io();
  await main(['clients', '--addr', v.addr, '--addr', 'http://127.0.0.1:1', '--namespace', 'team-a', '--json'], { VAULT_TOKEN: TOKEN }, t.io);
  assert.ok(v.calls.length > 0 && v.calls.every((c) => c.namespace === 'team-a'));
}));

test('runClientsCommand: filter { raw, name } equals the same filter from a file', () =>
  withVault({ [CFG]: () => enabled('enable'), [ACT]: () => ({ status: 200, body: raw }) }, async (v) => {
    const path = new URL('./fixtures/filter.json', import.meta.url).pathname;
    const base = { env: { VAULT_TOKEN: TOKEN }, addr: [v.addr], timeout: '2000', start: START, end: END, top: 10, csvLocale: 'en' as const, now: NOW };
    const f = await runClientsCommand({ ...base, filter: path });
    const m = await runClientsCommand({ ...base, filter: { raw: JSON.parse(readFileSync(path, 'utf8')), name: 'mem-filter.json' } });
    assert.deepEqual(m.report, f.report);
    assert.ok(m.report.findings.length > 0);
  }));

test('a failed run with an entitlement has no entitlement verdict and no total', async () => {
  const down = { addr: 'http://x', get: async () => { throw new VaultUnreachable('http://x', 'refused'); } } as unknown as VaultClient;
  const { report } = await runClients(down, { ...opts, entitlement: 1000 });
  assert.ok(report.findings.some((f) => f.severity === 'fail'));
  assert.ok(!report.findings.some((f) => f.id === 'consumption.entitlement' || f.id === 'consumption.total'));
  assert.equal((report.data as Record<string, unknown>).entitlement, undefined);
});
