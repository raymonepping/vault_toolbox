import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { runClientsCommand, runConsumptionCount, runConsumptionDiff, runConsumptionNamespaces, runDoctorCommand } from '../src/app/run.ts';
import { RunCache } from '../src/api/runs.ts';
import { startServer } from '../src/api/server.ts';
import { shownTokenPath, targetEnv } from '../src/api/targets.ts';
import type { Target } from '../src/api/targets.ts';
import { call, signIn } from './helpers/api.ts';
import { startFakeVault } from './helpers/fake-vault.ts';

const FAKE_TOKEN = 'hvs.FAKEfakeFAKEfakeFAKEfake';
const NOW = new Date('2026-12-18T10:00:00Z');
const fx = (n: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const ACT = fx('activity-2026.json');
const root = mkdtempSync(join(tmpdir(), 'vtbx-runs-'));
writeFileSync(join(root, 'tok'), FAKE_TOKEN + '\n');

const healthy = {
  '/v1/sys/health': () => ({ status: 200, body: { initialized: true, sealed: false, version: '1.19.0', cluster_name: 'c1', server_time_utc: NOW.getTime() / 1000 } }),
  '/v1/sys/seal-status': () => ({ status: 200, body: { type: 'shamir', t: 1, n: 1 } }),
  '/v1/auth/token/lookup-self': () => ({ status: 200, body: { data: { ttl: 999999, policies: ['default'] } } }),
  '/v1/sys/mounts': () => ({ status: 200, body: { data: {} } }),
  '/v1/sys/auth': () => ({ status: 200, body: { data: {} } }),
  '/v1/sys/internal/counters/config': () => ({ status: 200, body: { data: { enabled: 'enable', retention_months: 48 } } }),
  '/v1/sys/internal/counters/activity': () => ({ status: 200, body: ACT }),
};

let v1: Awaited<ReturnType<typeof startFakeVault>>;
let v2: Awaited<ReturnType<typeof startFakeVault>>;
let srv: Awaited<ReturnType<typeof startServer>>;
let targets: Target[];
before(async () => {
  v1 = await startFakeVault(healthy);
  v2 = await startFakeVault(healthy);
  targets = [
    { id: 'lab', label: 'Lab', addrs: [v1.addr, v2.addr], token_file: 'tok' },
    { id: 'notok', label: 'No token', addrs: [v1.addr], token_file: 'tok-missing' },
    { id: 'down', label: 'Down', addrs: ['http://127.0.0.1:1'], token_file: 'tok' },
  ];
  writeFileSync(join(root, 'targets.json'), JSON.stringify({ targets }));
  srv = await startServer({ port: 0, root, targetsPath: 'targets.json', now: () => NOW });
  await signIn(srv.url, root);
});
after(async () => { await srv.close(); await v1.close(); await v2.close(); rmSync(root, { recursive: true, force: true }); });

const post = (path: string, body: unknown) => call(srv.url, 'POST', path, { body });

describe('run cache', () => {
  test('evicts oldest first by bytes as well as count; the newest always stays', () => {
    const res = (n: number) => ({ report: {} as never, base: 'b', exitCode: 0 as const, files: { 'b.json': 'x'.repeat(n) } });
    const c = new RunCache(100);
    const a = c.put(res(40));
    const b = c.put(res(40));
    assert.ok(c.get(a) && c.get(b));
    const d = c.put(res(40));
    assert.equal(c.get(a), undefined);
    assert.ok(c.get(b) && c.get(d));
    const e = c.put(res(500));
    assert.equal(c.get(b), undefined);
    assert.equal(c.get(d), undefined);
    assert.ok(c.get(e));
  });

  test('keeps the last 20, oldest dropped first, ids are 32 hex chars', () => {
    const c = new RunCache();
    const ids = Array.from({ length: 21 }, (_, i) => c.put({ base: String(i), files: {} } as any));
    assert.match(ids[0], /^[0-9a-f]{32}$/);
    assert.equal(c.get(ids[0]), undefined);
    assert.equal((c.get(ids[1]) as any).base, '1');
    assert.equal((c.get(ids[20]) as any).base, '20');
  });
});

describe('run routes', () => {
  test('shownTokenPath: inside the root relative, under home as ~, otherwise as configured', () => {
    const t = (token_file: string) => ({ id: 'x', label: 'x', addrs: [], token_file }) as Target;
    assert.equal(shownTokenPath(t('.secrets/tok'), root), '.secrets/tok');
    assert.equal(shownTokenPath(t(join(homedir(), 'labs', 'x', 'reader-token')), root), '~/labs/x/reader-token');
    assert.equal(shownTokenPath(t('/etc/vtbx/tok'), root), '/etc/vtbx/tok');
  });

  test('a filter over 1 MiB is 400 and names the cap', async () => {
    const r = await post('/api/run/consumption/count', { export: ACT, filter: { exclude_namespaces: ['x'], pad: 'x'.repeat(1024 * 1024) } });
    assert.equal(r.status, 400);
    assert.match(r.json.error.message, /filter is larger than 1 MiB/);
  });

  test('the token file mode finding shows the path relative to the root, never the absolute one', async () => {
    chmodSync(join(root, 'tok'), 0o644);
    try {
      const r = await post('/api/run/doctor', { target: 'lab' });
      const f = r.json.report.findings.find((x: any) => x.id === 'doctor.token_file_mode');
      assert.equal(f.evidence.path, 'tok');
      assert.equal(f.hint, 'chmod 600 tok');
      assert.ok(!r.text.includes(root), 'absolute path leaked');
    } finally {
      chmodSync(join(root, 'tok'), 0o600);
    }
  });

  test('doctor run against a fake two-node target returns the same findings as runDoctorCommand, with exit_code', async () => {
    const want = await runDoctorCommand({ env: targetEnv(targets[0], root), now: NOW });
    const r = await post('/api/run/doctor', { target: 'lab' });
    assert.equal(r.status, 200);
    assert.match(r.json.run_id, /^[0-9a-f]{32}$/);
    assert.deepEqual(r.json.report.findings, want.report.findings);
    assert.equal(r.json.exit_code, want.exitCode);
    assert.deepEqual(r.json.files, Object.keys(want.files));
  });

  test('unknown target is 404', async () => {
    assert.equal((await post('/api/run/doctor', { target: 'nope' })).status, 404);
  });

  test('clients run returns files including the activity export, downloadable by name', async () => {
    const r = await post('/api/run/clients', { target: 'lab', start: '2025-12-01', end: '2026-11-30' });
    assert.equal(r.status, 200);
    const exp = r.json.files.find((f: string) => f.startsWith('activity-'));
    assert.ok(exp, r.json.files.join());
    const d = await call(srv.url, 'GET', `/api/runs/${r.json.run_id}/files/${exp}`);
    assert.equal(d.status, 200);
    assert.equal(d.headers['content-disposition'], `attachment; filename="${exp}"`);
    assert.match(String(d.headers['content-type']), /^application\/json/);
    assert.equal(d.headers['cache-control'], 'no-store');
    assert.equal(typeof d.json, 'object');
    const md = r.json.files.find((f: string) => f.endsWith('.md'));
    assert.match(String((await call(srv.url, 'GET', `/api/runs/${r.json.run_id}/files/${md}`)).headers['content-type']), /^text\/markdown/);
    const csv = r.json.files.find((f: string) => f.endsWith('.csv'));
    assert.match(String((await call(srv.url, 'GET', `/api/runs/${r.json.run_id}/files/${csv}`)).headers['content-type']), /^text\/csv/);
  });

  test('clients uses addr when given, defaults to the first addr, rejects an addr outside the target', async () => {
    const n = (v: typeof v1) => v.calls.filter((c) => c.path.endsWith('/activity')).length;
    const [a1, a2] = [n(v1), n(v2)];
    assert.equal((await post('/api/run/clients', { target: 'lab' })).status, 200);
    assert.equal(n(v1), a1 + 1);
    assert.equal(n(v2), a2);
    assert.equal((await post('/api/run/clients', { target: 'lab', addr: v2.addr })).status, 200);
    assert.equal(n(v2), a2 + 1);
    const r = await post('/api/run/clients', { target: 'lab', addr: 'http://127.0.0.1:9' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.kind, 'usage');
  });

  test('a download of an unknown name or run is 404', async () => {
    const r = await post('/api/run/doctor', { target: 'lab' });
    assert.equal((await call(srv.url, 'GET', `/api/runs/${r.json.run_id}/files/..%2Fx`)).status, 404);
    assert.equal((await call(srv.url, 'GET', `/api/runs/${r.json.run_id}/files/nope.json`)).status, 404);
    assert.equal((await call(srv.url, 'GET', `/api/runs/${'0'.repeat(32)}/files/doctor.json`)).status, 404);
  });

  test('consumption count, diff and namespaces from in-memory exports match the service results', async () => {
    const [o, n, f] = [fx('activity-2025.json'), fx('activity-2026.json'), fx('filter.json')];
    const base = { top: 10, csvLocale: 'en' as const, now: NOW };
    const c = await post('/api/run/consumption/count', { export: n, export_name: 'mine.json', filter: f, entitlement: 100 });
    const wc = await runConsumptionCount({ ...base, file: { raw: n, name: 'mine.json' }, filter: { raw: f, name: 'filter' }, entitlement: 100 });
    assert.equal(c.status, 200);
    assert.deepEqual(c.json.report, wc.report);
    const d = await post('/api/run/consumption/diff', { old: o, new: n, old_name: 'a.json', new_name: 'b.json', filter: f });
    const wd = await runConsumptionDiff({ ...base, old: { raw: o, name: 'a.json' }, new: { raw: n, name: 'b.json' }, filter: { raw: f, name: 'filter' } });
    assert.deepEqual(d.json.report, wd.report);
    const s = await post('/api/run/consumption/namespaces', { export: n, suggest_threshold_pct: 2 });
    const ws = await runConsumptionNamespaces({ file: { raw: n, name: 'upload' }, suggestThresholdPct: 2, now: NOW });
    assert.deepEqual(s.json.report, ws.report);
    assert.equal((await post('/api/run/consumption/namespaces', { export: n })).status, 200);
  });

  test('a filter posted as export is 400 input naming upload; a missing export is 400 usage', async () => {
    const r = await post('/api/run/consumption/count', { export: fx('filter.json') });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.kind, 'input');
    assert.ok(r.json.error.message.includes('upload'));
    const m = await post('/api/run/consumption/count', {});
    assert.equal(m.status, 400);
    assert.equal(m.json.error.kind, 'usage');
    assert.equal((await post('/api/run/consumption/count', { export: ACT, entitlement: 'x' })).status, 400);
  });

  test('count takes a utilization bundle; one that is not a bundle is 400 input naming it', async () => {
    const snap = { decoded_snapshot: { timestamp: '2026-12-10T00:00:00Z', gauges: { 'clientcount.current_month_estimate.type.entity': { value: 2 }, 'clientcount.previous_month_complete.type.entity': { value: 1 } } } };
    const ok = await post('/api/run/consumption/count', { export: ACT, utilization: { snapshot_records: [snap] }, utilization_name: 'bundle.json' });
    assert.equal(ok.status, 200);
    assert.ok(ok.json.report.findings.some((f: any) => f.id === 'consumption.licence_current_month'));
    const bad = await post('/api/run/consumption/count', { export: ACT, utilization: { nope: 1 }, utilization_name: 'bundle.json' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.kind, 'input');
    assert.match(bad.json.error.message, /^bundle\.json: /);
  });

  test('a single 70 MB body is 413', async () => {
    const r = await call(srv.url, 'POST', '/api/run/consumption/count', { body: JSON.stringify({ export: 'x'.repeat(70 * 1000 * 1000) }) });
    assert.equal(r.status, 413);
    assert.equal(r.json.error.message, 'request body over 65 MiB');
  });

  test('two 20 MiB exports fit one diff; one export over 32 MiB is 400 naming its field', async () => {
    const pad = (n: number) => ({ ...(ACT as object), pad: 'x'.repeat(n * 1024 * 1024) });
    const ok = await post('/api/run/consumption/diff', { old: pad(20), new: pad(20) });
    assert.equal(ok.status, 200, ok.text.slice(0, 200));
    assert.equal(ok.json.report.kind, 'consumption.diff');
    const big = await post('/api/run/consumption/diff', { old: pad(33), new: ACT });
    assert.equal(big.status, 400);
    assert.equal(big.json.error.message, 'old is larger than 32 MiB');
    const bigCount = await post('/api/run/consumption/count', { export: pad(33) });
    assert.equal(bigCount.json.error.message, 'export is larger than 32 MiB');
  });

  test('missing token file: clients is 400 usage naming the token file; doctor runs with its no-token warn', async () => {
    const c = await post('/api/run/clients', { target: 'notok' });
    assert.equal(c.status, 400);
    assert.equal(c.json.error.kind, 'usage');
    assert.equal(c.json.error.message, 'notok: token file tok-missing is missing or empty');
    const d = await post('/api/run/doctor', { target: 'notok' });
    assert.equal(d.status, 200);
    assert.ok(d.json.report.findings.some((f: any) => f.severity === 'warn' && /token/i.test(f.detail + f.title)));
  });

  test('an unreachable target returns 200 with unreachable fail findings, quickly', async () => {
    const t0 = Date.now();
    const r = await post('/api/run/doctor', { target: 'down' });
    assert.equal(r.status, 200);
    assert.equal(r.json.exit_code, 1);
    assert.ok(r.json.report.findings.some((f: any) => f.severity === 'fail' && /unreachable/.test(f.detail)));
    assert.ok(Date.now() - t0 < 6000);
  });

  test('21 runs evict the first (download 404); two concurrent runs get different run_ids', async () => {
    const first = await post('/api/run/consumption/count', { export: ACT });
    const [a, b] = await Promise.all([post('/api/run/doctor', { target: 'lab' }), post('/api/run/doctor', { target: 'lab' })]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.notEqual(a.json.run_id, b.json.run_id);
    for (let i = 0; i < 18; i++) await post('/api/run/consumption/count', { export: ACT });
    const name = first.json.files[0];
    assert.equal((await call(srv.url, 'GET', `/api/runs/${first.json.run_id}/files/${name}`)).status, 404);
    assert.equal((await call(srv.url, 'GET', `/api/runs/${b.json.run_id}/files/${b.json.files[0]}`)).status, 200);
  });

  test('no response or download contains the synthetic token', async () => {
    const rs = [await post('/api/run/doctor', { target: 'lab' }), await post('/api/run/clients', { target: 'lab' }), await post('/api/run/clients', { target: 'notok' })];
    for (const r of rs) {
      assert.ok(!r.text.includes(FAKE_TOKEN));
      for (const f of r.json.files ?? []) assert.ok(!(await call(srv.url, 'GET', `/api/runs/${r.json.run_id}/files/${f}`)).text.includes(FAKE_TOKEN));
    }
  });
});
