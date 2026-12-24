import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.ts';
import { UsageError } from '../src/config.ts';
import { addTarget } from '../src/app/onboard.ts';
import { loadTargets } from '../src/api/targets.ts';
import { startFakeVault } from './helpers/fake-vault.ts';

const NOW = new Date('2026-12-24T10:00:00Z');
const DEAD = 'http://127.0.0.1:1';

const node = (body: Record<string, unknown> = {}, status = 200) =>
  startFakeVault({
    '/v1/sys/health': () => ({ status, body: { initialized: true, sealed: false, version: '2.2.2+ent', cluster_name: 'c1', server_time_utc: NOW.getTime() / 1000, ...body } }),
    '/v1/sys/seal-status': () => ({ status: 200, body: { type: 'shamir', t: 1, n: 1 } }),
    '/v1/auth/token/lookup-self': () => ({ status: 200, body: { data: { ttl: 999999, policies: ['default'] } } }),
    '/v1/sys/mounts': () => ({ status: 200, body: { data: {} } }),
    '/v1/sys/auth': () => ({ status: 200, body: { data: {} } }),
  });

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'vtbx-add-'));
  return { root, targetsPath: join(root, 'targets.json') };
}
const add = (s: { root: string; targetsPath: string }, o: Record<string, unknown>) =>
  addTarget({ id: 't1', addrs: [], ...s, ...o } as Parameters<typeof addTarget>[0]);
const usage = (e: unknown) => e instanceof UsageError;

test('loadTargets: a missing file is an empty list', () => {
  assert.deepEqual(loadTargets('nope/targets.json', mkdtempSync(join(tmpdir(), 'vtbx-none-'))), []);
});

test('add: none reachable exits 2 and writes nothing', async () => {
  const s = setup();
  writeFileSync(s.targetsPath, '{ "targets": [] }\n');
  await assert.rejects(add(s, { addrs: [DEAD] }), usage);
  assert.equal(readFileSync(s.targetsPath, 'utf8'), '{ "targets": [] }\n');
  const out: string[] = [];
  const code = await main(['add', 't1', '--addr', DEAD, '--targets', join(s.root, 'new.json')], {}, { stdout: (x) => out.push(x), stderr: (x) => out.push(x) });
  assert.equal(code, 2);
  assert.throws(() => readFileSync(join(s.root, 'new.json')));
});

test('add: one reachable, one not: saved, a warn line for the dead one', async () => {
  const s = setup();
  const v = await node();
  try {
    const r = await add(s, { addrs: [v.addr, DEAD] });
    assert.ok(r.lines.some((l) => l.includes(DEAD) && l.includes('unreachable')));
    assert.deepEqual(loadTargets(s.targetsPath, s.root)[0]!.addrs, [v.addr, DEAD]);
  } finally { await v.close(); }
});

test('add: one candidate cluster sets primary to its active node', async () => {
  const s = setup();
  const [a, b] = [await node(), await node({ standby: true })];
  try {
    const r = await add(s, { addrs: [b.addr, a.addr] });
    assert.equal(r.target.primary, a.addr);
    assert.equal(loadTargets(s.targetsPath, s.root)[0]!.primary, a.addr);
  } finally { await a.close(); await b.close(); }
});

test('add: two candidate clusters without --primary exit 2 listing both; --primary picks one', async () => {
  const s = setup();
  const [a, b] = [await node(), await node({ cluster_name: 'seal' })];
  try {
    await assert.rejects(add(s, { addrs: [a.addr, b.addr] }), (e: Error) => usage(e) && e.message.includes(a.addr) && e.message.includes(b.addr));
    assert.throws(() => readFileSync(s.targetsPath));
    const r = await add(s, { addrs: [a.addr, b.addr], primary: b.addr });
    assert.equal(r.target.primary, b.addr);
  } finally { await a.close(); await b.close(); }
});

test('add: a DR or perf secondary is never a primary candidate', async () => {
  const s = setup();
  const [dr, perf] = [await node({ replication_dr_mode: 'secondary' }), await node({ replication_performance_mode: 'secondary', cluster_name: 'p' })];
  try {
    const r = await add(s, { addrs: [dr.addr, perf.addr] });
    assert.equal(r.target.primary, undefined);
    await assert.rejects(add(s, { addrs: [dr.addr, perf.addr], primary: perf.addr }), usage);
  } finally { await dr.close(); await perf.close(); }
});

test('add: re-adding an id says updated and replaces it; others keep their order', async () => {
  const s = setup();
  const v = await node();
  try {
    await add(s, { id: 'b', addrs: [v.addr] });
    await add(s, { id: 'a', addrs: [v.addr] });
    const r = await add(s, { id: 'b', addrs: [v.addr], label: 'Bee' });
    assert.equal(r.updated, true);
    assert.ok(r.lines.some((l) => l.includes('updated')));
    const t = loadTargets(s.targetsPath, s.root);
    assert.deepEqual(t.map((x) => [x.id, x.label]), [['a', 'a'], ['b', 'Bee']]);
  } finally { await v.close(); }
});

test('add: bad id, http on a non-loopback host, https without --ca, unreadable --ca: exit 2', async () => {
  const s = setup();
  const v = await node();
  try {
    await assert.rejects(add(s, { id: 'Bad Id', addrs: [v.addr] }), usage);
    await assert.rejects(add(s, { addrs: ['http://10.0.0.1:8200'] }), usage);
    await assert.rejects(add(s, { addrs: ['https://127.0.0.1:8200'] }), usage);
    await assert.rejects(add(s, { addrs: ['https://127.0.0.1:8200'], ca: join(s.root, 'nope.pem') }), usage);
    assert.throws(() => readFileSync(s.targetsPath));
  } finally { await v.close(); }
});

test('add: an invalid targets file is refused and left byte-identical', async () => {
  const s = setup();
  const v = await node();
  try {
    writeFileSync(s.targetsPath, '{ not json');
    await assert.rejects(add(s, { addrs: [v.addr] }), (e: Error) => usage(e) && e.message.includes('not valid JSON'));
    assert.equal(readFileSync(s.targetsPath, 'utf8'), '{ not json');
  } finally { await v.close(); }
});

test('add: --ca inside the root is stored relative, outside absolute; default token file', async () => {
  const s = setup();
  const outside = mkdtempSync(join(tmpdir(), 'vtbx-ca-'));
  const v = await node();
  try {
    mkdirSync(join(s.root, 'pki'));
    writeFileSync(join(s.root, 'pki', 'ca.pem'), 'x');
    writeFileSync(join(outside, 'ca.pem'), 'x');
    // the CA is only validated (readable), the fake node is plain http
    const r1 = await add(s, { id: 'in', addrs: [v.addr], ca: join(s.root, 'pki', 'ca.pem') });
    const r2 = await add(s, { id: 'out', addrs: [v.addr], ca: join(outside, 'ca.pem') });
    assert.equal(r1.target.ca_cert, join('pki', 'ca.pem'));
    assert.equal(r2.target.ca_cert, join(outside, 'ca.pem'));
    assert.equal(r1.target.token_file, '.secrets/in-reader-token');
  } finally { await v.close(); }
});

test('targets: one line per target with present/missing and open', async () => {
  const s = setup();
  const tok = join(s.root, 'tok');
  writeFileSync(tok, 'synthetic');
  writeFileSync(s.targetsPath, JSON.stringify({ targets: [
    { id: 'a', addrs: ['http://127.0.0.1:1'], token_file: tok },
    { id: 'b', addrs: ['http://127.0.0.1:1', 'http://127.0.0.1:2'], token_file: join(s.root, 'none') },
  ] }));
  const run = async () => { const out: string[] = []; assert.equal(await main(['targets', '--targets', s.targetsPath], {}, { stdout: (x) => out.push(x), stderr: () => {} }), 0); return out.join('').split('\n').filter(Boolean); };
  chmodSync(tok, 0o644);
  let l = await run();
  assert.equal(l.length, 2);
  assert.ok(l[0]!.startsWith('a') && l[0]!.includes('present') && l[0]!.includes('open'));
  assert.ok(l[1]!.includes('2 addrs') && l[1]!.includes('missing') && !l[1]!.includes('open'));
  chmodSync(tok, 0o600);
  l = await run();
  assert.ok(!l[0]!.includes('open'));
});

test('doctor --target fills addrs, CA, token; --target with --addr or VTBX_ADDRS is a usage error', async () => {
  const s = setup();
  const v = await node();
  try {
    const tok = join(s.root, 'tok');
    writeFileSync(tok, 'synthetic-token\n', { mode: 0o600 });
    writeFileSync(s.targetsPath, JSON.stringify({ targets: [{ id: 'a', addrs: [v.addr], token_file: tok }] }));
    const io = { stdout: () => {}, stderr: () => {}, now: () => NOW };
    assert.equal(await main(['doctor', '--target', 'a', '--targets', s.targetsPath, '--json'], {}, io), 0);
    assert.ok(v.calls.some((c) => c.token === 'synthetic-token'));
    assert.equal(await main(['doctor', '--target', 'a', '--targets', s.targetsPath, '--addr', v.addr], {}, io), 2);
    assert.equal(await main(['doctor', '--target', 'a', '--targets', s.targetsPath], { VTBX_ADDRS: v.addr }, io), 2);
    assert.equal(await main(['doctor', '--target', 'zzz', '--targets', s.targetsPath], {}, io), 2);
  } finally { await v.close(); }
});

test('add: a --primary that did not answer is a usage error and nothing is written', async () => {
  const s = setup();
  const v = await node();
  try {
    await assert.rejects(add(s, { addrs: [v.addr, DEAD], primary: DEAD }), usage);
    assert.throws(() => readFileSync(s.targetsPath));
  } finally { await v.close(); }
});

test('clients --target asks only the primary', async () => {
  const s = setup();
  const [a, b] = [await node(), await node()];
  try {
    const tok = join(s.root, 'tok');
    writeFileSync(tok, 'synthetic-token\n', { mode: 0o600 });
    writeFileSync(s.targetsPath, JSON.stringify({ targets: [{ id: 'a', addrs: [a.addr, b.addr], primary: b.addr, token_file: tok }] }));
    await main(['clients', '--target', 'a', '--targets', s.targetsPath, '--json'], {}, { stdout: () => {}, stderr: () => {}, now: () => NOW });
    assert.equal(a.calls.length, 0);
    assert.ok(b.calls.length > 0);
  } finally { await a.close(); await b.close(); }
});

test('add: --entitlement N is saved; a non-positive or fractional value is refused, in the file too', async () => {
  const s = setup();
  const v = await node();
  try {
    const code = await main(['add', 't1', '--addr', v.addr, '--entitlement', '250', '--targets', s.targetsPath], {}, { stdout: () => {}, stderr: () => {} });
    assert.equal(code, 0);
    assert.equal(loadTargets(s.targetsPath, s.root)[0]!.entitlement, 250);
    const err: string[] = [];
    assert.equal(await main(['add', 't1', '--addr', v.addr, '--entitlement', '0', '--targets', s.targetsPath], {}, { stdout: () => {}, stderr: (x) => err.push(x) }), 2);
    assert.match(err.join(''), /entitlement/);
  } finally { await v.close(); }
  for (const bad of [0, -1, 2.5, '100']) {
    writeFileSync(s.targetsPath, JSON.stringify({ targets: [{ id: 't1', addrs: ['http://127.0.0.1:1'], token_file: 'x', entitlement: bad }] }));
    assert.throws(() => loadTargets(s.targetsPath, s.root), /entitlement must be a positive whole number/);
  }
});
