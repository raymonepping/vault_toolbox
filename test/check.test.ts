import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UsageError } from '../src/config.ts';
import { runCheck } from '../src/app/check.ts';
import { startFakeVault } from './helpers/fake-vault.ts';
import type { FakeRoute } from './helpers/fake-vault.ts';
import type { Target } from '../src/api/targets.ts';

const FILE_TOKEN = 'FAKE-file-token-not-real';
const ENV_TOKEN = 'FAKE-env-token-not-real';
const NOW = new Date('2026-12-18T10:00:00Z');
const raw = JSON.parse(readFileSync(new URL('./fixtures/activity-2026.json', import.meta.url), 'utf8'));
const act = (clients: number, start = '2026-01-01T00:00:00Z', end = '2026-12-31T23:59:59Z', months?: unknown[]): FakeRoute => ({
  status: 200,
  body: clients === 0 ? { data: null }
    : { data: { ...raw.data, start_time: start, end_time: end, total: { ...raw.data.total, clients }, ...(months ? { months } : {}) } },
});
const month = (ts: string, clients: number) => ({ timestamp: ts, counts: { clients }, new_clients: { counts: { clients } } });

async function vault(o: { act?: (q: string) => FakeRoute; tokenStatus?: number } = {}) {
  const queries: string[] = [];
  const v = await startFakeVault({
    '/v1/sys/health': () => ({ status: 200, body: { initialized: true, sealed: false, version: '2.2.2+ent', cluster_name: 'c1' } }),
    '/v1/sys/seal-status': () => ({ status: 200, body: { type: 'shamir', t: 1, n: 1 } }),
    '/v1/auth/token/lookup-self': () => ({ status: o.tokenStatus ?? 200, body: { data: { policies: ['default'], ttl: 0 } } }),
    '/v1/sys/internal/counters/config': () => ({ status: 200, body: { data: { enabled: 'enable', retention_months: 48 } } }),
    '/v1/sys/internal/counters/activity': (req) => { queries.push(req.url ?? ''); return (o.act ?? (() => act(5)))(req.url ?? ''); },
  });
  return { v, queries };
}
function setup(addr: string, o: { token?: boolean; primary?: string | null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'vtbx-check-'));
  if (o.token !== false) { mkdirSync(join(root, '.secrets')); writeFileSync(join(root, '.secrets/t1-reader-token'), FILE_TOKEN + '\n', { mode: 0o600 }); }
  const target: Target = { id: 't1', label: 't1', addrs: [addr], token_file: '.secrets/t1-reader-token', ...(o.primary === null ? {} : { primary: o.primary ?? addr }) };
  return { root, target, outDir: join(root, 'reports/t1') };
}
const go = (s: ReturnType<typeof setup>, env: NodeJS.ProcessEnv = {}) => runCheck({ ...s, env, now: NOW });

test('check: writes doctor, this-month and last-12-months reports under reports/<id>/', async () => {
  const { v } = await vault();
  try {
    const s = setup(v.addr);
    const r = await go(s);
    assert.equal(r.exit, 0);
    for (const f of ['doctor.json', 'doctor.md', 'this-month/clients.json', 'this-month/consumption-count.json', 'last-12-months/clients.json', 'last-12-months/consumption-count.json']) {
      assert.ok(existsSync(join(s.outDir, f)), f);
    }
    assert.equal(readdirSync(join(s.outDir, 'this-month')).filter((n) => /^activity-.*\.json$/.test(n)).length, 1);
    assert.ok(r.summary.includes('reports      reports/t1/'));
  } finally { await v.close(); }
});

test('check: this month is UTC month start to end on primary; the summary leads with the month, then the wider period', async () => {
  const months = [month('2026-06-01T00:00:00Z', 2), month('2026-12-01T00:00:00Z', 4)];
  const { v, queries } = await vault({ act: () => act(5, '2026-06-01T00:00:00Z', '2026-12-31T23:59:59Z', months) });
  try {
    const r = await go(setup(v.addr));
    const q = decodeURIComponent(queries[0]!);
    assert.ok(q.includes('start_time=2026-12-01T00:00:00Z') && q.includes('end_time=2026-12-31T23:59:59Z'), q);
    assert.ok(decodeURIComponent(queries[1]!).includes('start_time=2025-12-01T00:00:00Z'));
    assert.ok(r.summary.includes('this month   4 clients in 2026-12 (Vault answered 2026-06-01 to 2026-12-31: 5)'), r.summary.join('\n'));
  } finally { await v.close(); }
});

test('check: this month without a widened window is one number; without a month row it says the period', async () => {
  const exact = await vault({ act: (q) => q.includes('start_time=2026-12-01') ? act(4, '2026-12-01T00:00:00Z', '2026-12-31T23:59:59Z', [month('2026-12-01T00:00:00Z', 4)]) : act(0) });
  try {
    const r = await go(setup(exact.v.addr));
    assert.ok(r.summary.includes('this month   4 clients in 2026-12'), r.summary.join('\n'));
  } finally { await exact.v.close(); }
  const bare = await vault({ act: () => act(5, '2026-06-01T00:00:00Z', '2026-12-31T23:59:59Z', []) });
  try {
    const r = await go(setup(bare.v.addr));
    assert.ok(r.summary.includes('this month   5 clients in 2026-06-01 to 2026-12-31 (Vault gave no month rows)'), r.summary.join('\n'));
  } finally { await bare.v.close(); }
});

test('check: the 12-month line is labelled as the 12 months before this one, with its dates', async () => {
  const { v } = await vault({ act: (q) => q.includes('start_time=2025-12-01') ? act(0) : act(5) });
  try {
    const r = await go(setup(v.addr));
    assert.ok(r.summary.includes('prior 12 mo  0 clients, 2025-12-01 to 2026-11-30'), r.summary.join('\n'));
  } finally { await v.close(); }
});

test('check: a target entitlement is compared with the window Vault answered for this month', async () => {
  const months = [month('2026-12-01T00:00:00Z', 4)];
  const { v } = await vault({ act: () => act(5, '2026-06-01T00:00:00Z', '2026-12-31T23:59:59Z', months) });
  try {
    const s = setup(v.addr);
    const r = await go({ ...s, target: { ...s.target, entitlement: 100 } });
    assert.equal(r.exit, 0);
    assert.ok(r.summary.includes('entitlement  5 of 100 clients, under by 95 (2026-06-01 to 2026-12-31)'), r.summary.join('\n'));
    assert.ok(r.summary.length <= 6);
    const doc = JSON.parse(readFileSync(join(s.outDir, 'this-month/clients.json'), 'utf8'));
    assert.ok(doc.findings.some((f: any) => f.id === 'consumption.entitlement'));
    assert.match(readFileSync(join(s.outDir, 'this-month/consumption-count.md'), 'utf8'), /Against an entitlement of 100 clients, that is 95 under it\./);
    const last = JSON.parse(readFileSync(join(s.outDir, 'last-12-months/clients.json'), 'utf8'));
    assert.ok(!last.findings.some((f: any) => f.id === 'consumption.entitlement'));
    const over = await go({ ...s, target: { ...s.target, entitlement: 3 } });
    assert.equal(over.exit, 1);
    assert.ok(over.summary.includes('entitlement  5 of 3 clients, over by 2 (2026-06-01 to 2026-12-31)'), over.summary.join('\n'));
  } finally { await v.close(); }
});

test('check: no token file and no VAULT_TOKEN: doctor only, clients skipped with the reader hint', async () => {
  const { v, queries } = await vault();
  try {
    const r = await go(setup(v.addr, { token: false }));
    assert.equal(queries.length, 0);
    assert.ok(r.summary.includes('run: vtbx reader t1'));
    assert.ok(r.summary.filter((l) => l.includes('skipped, no token')).length === 2);
    assert.equal(r.exit, 0);
  } finally { await v.close(); }
});

test('check: a rejected token is one warn and one hint line, clients skipped, exit 0, no retry with VAULT_TOKEN', async () => {
  const { v, queries } = await vault({ tokenStatus: 403 });
  try {
    const s = setup(v.addr);
    const r = await go(s, { VAULT_TOKEN: ENV_TOKEN });
    assert.equal(r.exit, 0);
    assert.ok(v.calls.every((c) => c.token !== ENV_TOKEN));
    assert.equal(queries.length, 0);
    const doc = JSON.parse(readFileSync(join(s.outDir, 'doctor.json'), 'utf8'));
    const f = doc.findings.find((x: any) => x.id === 'doctor.token');
    assert.equal(f.severity, 'warn');
    assert.equal(f.detail, 'token rejected (expired or revoked?): authenticated checks skipped');
    assert.equal(f.hint, 'run: vtbx reader t1');
    assert.ok(r.summary[0]!.includes('healthy: 1 cluster, 1 node, 0 fail, 1 warn'), r.summary[0]);
    assert.equal(r.summary[0]!.indexOf('healthy'), 'reports      '.length, 'the head answer starts in the same column as the labelled lines');
    assert.ok(r.summary.some((l) => l.startsWith('reports      ')));
    assert.equal(r.summary.filter((l) => l.includes('skipped, token rejected')).length, 2);
    assert.ok(r.summary.includes('token rejected (expired or revoked?): run vtbx reader t1'));
    assert.equal(r.summary.filter((l) => l.includes('vtbx reader')).length, 1);
  } finally { await v.close(); }
});

test('check: a rejected VAULT_TOKEN (no token file) gets the same calm line', async () => {
  const { v } = await vault({ tokenStatus: 403 });
  try {
    const r = await go(setup(v.addr, { token: false }), { VAULT_TOKEN: ENV_TOKEN });
    assert.equal(r.exit, 0);
    assert.ok(r.summary.includes('token rejected (expired or revoked?): run vtbx reader t1'));
  } finally { await v.close(); }
});

test('check: VAULT_TOKEN is used when there is no token file', async () => {
  const { v } = await vault();
  try {
    const r = await go(setup(v.addr, { token: false }), { VAULT_TOKEN: ENV_TOKEN });
    assert.ok(v.calls.some((c) => c.path.endsWith('/activity') && c.token === ENV_TOKEN));
    assert.equal(r.exit, 0);
  } finally { await v.close(); }
});

test('check: zero clients still writes the export and its count; a step with no export skips its count', async () => {
  const { v } = await vault({ act: () => act(0) });
  try {
    const s = setup(v.addr);
    const r = await go(s);
    assert.ok(existsSync(join(s.outDir, 'this-month/consumption-count.json')));
    assert.ok(r.summary.some((l) => l.startsWith('this month') && l.includes('0 clients')));
  } finally { await v.close(); }
  const w = await vault({ act: () => ({ status: 403, body: { errors: [] } }) });
  try {
    const s = setup(w.v.addr);
    const r = await go(s);
    assert.equal(r.exit, 1);
    assert.ok(existsSync(join(s.outDir, 'this-month/clients.json')));
    assert.equal(existsSync(join(s.outDir, 'this-month/consumption-count.json')), false);
  } finally { await w.v.close(); }
});

test('check: primary down (in addrs): doctor fail on it, clients steps reported, exit 1, summary printed', async () => {
  const { v } = await vault();
  try {
    const dead = 'http://127.0.0.1:1';
    const s = setup(v.addr, { primary: dead });
    s.target.addrs = [v.addr, dead];
    const r = await go(s);
    assert.equal(r.exit, 1);
    const doc = JSON.parse(readFileSync(join(s.outDir, 'doctor.json'), 'utf8'));
    assert.ok(doc.findings.some((f: any) => f.subject === dead && f.severity === 'fail'));
    assert.ok(r.summary.some((l) => l.startsWith('this month') && l.includes('no answer')));
    assert.ok(r.summary.some((l) => l.startsWith('prior 12 mo')));
    assert.ok(r.summary[0]!.includes('unhealthy'));
  } finally { await v.close(); }
});

test('check: a 5xx token check keeps its own hint and adds no reader hint', async () => {
  const { v } = await vault({ tokenStatus: 500 });
  try {
    const s = setup(v.addr);
    const r = await go(s);
    assert.ok(!r.summary.includes('run: vtbx reader t1'));
    const doc = JSON.parse(readFileSync(join(s.outDir, 'doctor.json'), 'utf8'));
    assert.ok(!doc.findings.some((f: any) => f.hint === 'run: vtbx reader t1'));
  } finally { await v.close(); }
});

test('check: a second run with clients skipped leaves no clients or count files from the first', async () => {
  const { v } = await vault();
  try {
    const s = setup(v.addr);
    await go(s);
    assert.ok(existsSync(join(s.outDir, 'this-month/clients.json')));
    const mine = ['doctor-appointments.pdf', 'clients.xlsx', 'clients-2025.csv', 'consumption-count-notes.txt', 'activity-backup.json', 'keep.txt'];
    for (const n of mine) { writeFileSync(join(s.outDir, 'this-month', n), 'x'); writeFileSync(join(s.outDir, n), 'x'); }
    rmSync(join(s.root, '.secrets/t1-reader-token'));
    await go(s);
    const left = readdirSync(join(s.outDir, 'this-month'));
    assert.deepEqual(left.sort(), [...mine].sort());
    assert.deepEqual(readdirSync(s.outDir).filter((n) => mine.includes(n)).sort(), [...mine].sort());
    assert.ok(existsSync(join(s.outDir, 'doctor.json')));
  } finally { await v.close(); }
});

test('check: a symlinked window folder is refused: nothing removed, nothing written', async () => {
  const { v } = await vault();
  try {
    const s = setup(v.addr);
    const elsewhere = mkdtempSync(join(tmpdir(), 'vtbx-elsewhere-'));
    writeFileSync(join(elsewhere, 'clients.json'), 'precious');
    mkdirSync(s.outDir, { recursive: true });
    symlinkSync(elsewhere, join(s.outDir, 'this-month'));
    await assert.rejects(go(s), /symlink/);
    assert.deepEqual(readdirSync(elsewhere), ['clients.json']);
    assert.equal(readFileSync(join(elsewhere, 'clients.json'), 'utf8'), 'precious');
    assert.equal(existsSync(join(s.outDir, 'doctor.json')), false);
  } finally { await v.close(); }
});

test('check: no primary is a usage error before anything is written', async () => {
  const { v } = await vault();
  try {
    const s = setup(v.addr, { primary: null });
    await assert.rejects(go(s), /no primary/);
    assert.equal(existsSync(s.outDir), false);
  } finally { await v.close(); }
});

test('check: the summary is at most 6 lines and never contains a token', async () => {
  const { v } = await vault();
  try {
    const r = await go(setup(v.addr), { VAULT_TOKEN: ENV_TOKEN });
    assert.ok(r.summary.length <= 6);
    const all = r.summary.join('\n');
    assert.ok(!all.includes(FILE_TOKEN) && !all.includes(ENV_TOKEN));
  } finally { await v.close(); }
});

test('check: a config error (missing CA, unreadable token file) is a usage error, old reports survive', async () => {
  const { v } = await vault();
  try {
    const s = setup(v.addr);
    await go(s);
    const old = readFileSync(join(s.outDir, 'doctor.json'), 'utf8');
    await assert.rejects(runCheck({ ...s, target: { ...s.target, ca_cert: 'gone.pem' }, env: {}, now: NOW }), (e: unknown) => e instanceof UsageError);
    assert.equal(readFileSync(join(s.outDir, 'doctor.json'), 'utf8'), old);
    const tok = join(s.root, '.secrets/t1-reader-token');
    chmodSync(tok, 0o000);
    try {
      await assert.rejects(go(s), (e: unknown) => e instanceof UsageError);
      assert.equal(readFileSync(join(s.outDir, 'doctor.json'), 'utf8'), old);
    } finally { chmodSync(tok, 0o600); }
  } finally { await v.close(); }
});
