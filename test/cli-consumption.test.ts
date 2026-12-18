import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.ts';

const fx = (n: string): string => new URL(`./fixtures/${n}`, import.meta.url).pathname;
const NOW = new Date('2026-12-18T10:00:00Z');
function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s), now: () => NOW } };
}
async function tmp<T>(f: (d: string) => Promise<T>): Promise<T> {
  const d = await mkdtemp(join(tmpdir(), 'vtbx-'));
  try { return await f(d); } finally { await rm(d, { recursive: true, force: true }); }
}
const count = ['consumption', 'count', '--file', fx('activity-2026.json'), '--filter', fx('filter.json')];

test('count twice gives byte-identical files', () => tmp(async (d) => {
  const files: string[][] = [];
  for (const n of ['a', 'b']) {
    const t = io();
    assert.equal(await main([...count, '--out', join(d, n)], {}, t.io), 0);
    assert.ok(t.err.some((l) => l.startsWith('wrote ')));
    files.push(await readdir(join(d, n)));
  }
  assert.deepEqual(files[0], files[1]);
  assert.ok(files[0]!.includes('consumption-count.json') && files[0]!.includes('consumption-count.md') && files[0]!.includes('consumption-count-namespaces.csv'));
  for (const f of files[0]!) assert.equal(await readFile(join(d, 'a', f), 'utf8'), await readFile(join(d, 'b', f), 'utf8'));
}));

test('not JSON and bad regex exit 2 and create nothing', () => tmp(async (d) => {
  const bad = join(d, 'not-json.txt');
  await writeFile(bad, 'hello');
  const badf = join(d, 'bad-filter.json');
  await writeFile(badf, JSON.stringify({ exclude_namespaces: ['('] }));
  const t = io();
  assert.equal(await main(['consumption', 'count', '--file', bad, '--out', join(d, 'o1')], {}, t.io), 2);
  assert.ok(t.err.join('').includes('not-json.txt') && t.err.join('').includes('not valid JSON'));
  const u = io();
  assert.equal(await main(['consumption', 'count', '--file', fx('activity-2026.json'), '--filter', badf, '--out', join(d, 'o2')], {}, u.io), 2);
  assert.ok(u.err.join('').includes('bad-filter.json') && u.err.join('').includes(': invalid regex in exclude_namespaces: ('));
  await assert.rejects(stat(join(d, 'o1')));
  await assert.rejects(stat(join(d, 'o2')));
}));

test('entitlement over returns 1, json on stdout', async () => {
  const t = io();
  assert.equal(await main(['consumption', 'count', '--file', fx('activity-2026.json'), '--entitlement', '1', '--json'], {}, t.io), 1);
  assert.equal(JSON.parse(t.out.join('')).instrument, 'consumption');
});

test('validation and missing flags exit 2', async () => {
  for (const args of [
    ['consumption', 'count'],
    ['consumption', 'count', '--file', fx('activity-2026.json'), '--top', '0'],
    ['consumption', 'count', '--file', fx('activity-2026.json'), '--entitlement', 'x'],
    ['consumption', 'count', '--file', fx('activity-2026.json'), '--csv-locale', 'fr'],
    ['consumption', 'namespaces', '--file', fx('activity-2026.json'), '--suggest-threshold', '-1'],
    ['consumption', 'diff', '--old', fx('activity-2025.json')],
    ['consumption', 'bogus'],
    ['consumption', 'count', '--file', '/nonexistent/x.json'],
  ]) {
    const t = io();
    assert.equal(await main(args, {}, t.io), 2, args.join(' '));
    assert.equal(t.out.length, 0);
  }
});

test('diff and namespaces write their files; doctor-free', () => tmp(async (d) => {
  const t = io();
  assert.equal(await main(['consumption', 'diff', '--old', fx('activity-2025.json'), '--new', fx('activity-2026.json'), '--out', d], {}, t.io), 0);
  assert.ok((await readdir(d)).includes('consumption-diff-namespaces.csv'));
  const u = io();
  assert.equal(await main(['consumption', 'namespaces', '--file', fx('activity-2026.json'), '--out', d], {}, u.io), 0);
  assert.ok((await readdir(d)).includes('consumption-namespaces-prefixes.csv'));
}));

test('doctor --out writes json and md only', () => tmp(async (d) => {
  const { startFakeVault } = await import('./helpers/fake-vault.ts');
  const v = await startFakeVault({
    '/v1/sys/health': () => ({ status: 200, body: { initialized: true, sealed: false, version: '1.19.0', cluster_name: 'c1', server_time_utc: NOW.getTime() / 1000 } }),
  });
  try {
    const t = io();
    await main(['doctor', '--addr', v.addr, '--out', d], { VAULT_TOKEN: 'test-token-not-real' }, t.io);
    assert.deepEqual(await readdir(d), ['doctor.json', 'doctor.md']);
  } finally {
    await v.close();
  }
}));

test('filter not JSON or missing exits 2, out not created', () => tmp(async (d) => {
  const nj = join(d, 'filter.txt');
  await writeFile(nj, 'nope');
  for (const f of [nj, join(d, 'missing.json')]) {
    const t = io();
    assert.equal(await main([...count.slice(0, 4), '--filter', f, '--out', join(d, 'o')], {}, t.io), 2);
    assert.ok(t.err.join('').includes(f));
    await assert.rejects(stat(join(d, 'o')));
  }
}));

test('unwritable --out exits 2 without a stack trace', () => tmp(async (d) => {
  const file = join(d, 'plain');
  await writeFile(file, 'x');
  const t = io();
  assert.equal(await main([...count, '--out', join(file, 'sub')], {}, t.io), 2);
  assert.match(t.err.join(''), /plain\/sub: cannot write \([A-Z]+\)/);
  assert.equal(t.err.join('').includes(' at '), false);
}));

test('unknown or missing subcommand prints consumption usage', async () => {
  for (const args of [['consumption', 'bogus'], ['consumption']]) {
    const t = io();
    assert.equal(await main(args, {}, t.io), 2);
    const e = t.err.join('');
    assert.ok(e.includes('consumption count') && e.includes('consumption diff') && e.includes('--csv-locale'));
  }
});

test('JSON parse errors never echo file content', () => tmp(async (d) => {
  const f = join(d, 'tok.txt');
  await writeFile(f, 'hvs.FAKEfakeFAKEfake');
  for (const args of [['--file', f], ['--file', fx('activity-2026.json'), '--filter', f]]) {
    const t = io();
    assert.equal(await main(['consumption', 'count', ...args], {}, t.io), 2);
    const msg = t.err.join('');
    assert.ok(msg.includes('not valid JSON') && msg.includes('tok.txt'), msg);
    assert.ok(!msg.includes('hvs.') && !msg.includes('FAKE'), msg);
  }
}));
