import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { toCsv } from '../src/render/csv.ts';
import { toMarkdown } from '../src/render/markdown.ts';
import { writeReport } from '../src/io/write.ts';
import { normalizeActivity } from '../src/activity/normalize.ts';
import { countClients, diffClients, namespacePrefixes } from '../src/instruments/consumption.ts';
import { readFilter } from '../src/app/run.ts';
import { makeReport } from '../src/contract.ts';

const NOW = new Date('2026-12-18T10:00:00Z');
const doc = () => normalizeActivity(JSON.parse(readFileSync(new URL('./fixtures/activity-2026.json', import.meta.url), 'utf8')), 'x');

test('toCsv en and eu', () => {
  const rows = [{ a: 'x;y', b: 0.25, c: 3, d: null, e: true, f: 'say "hi"', g: 'l1\nl2' }];
  assert.equal(toCsv(rows, { locale: 'en' }), 'a,b,c,d,e,f,g\nx;y,0.25,3,,true,"say ""hi""","l1\nl2"\n');
  assert.equal(toCsv(rows, { locale: 'eu' }), 'a;b;c;d;e;f;g\n"x;y";0,25;3;;true;"say ""hi""";"l1\nl2"\n');
  assert.equal(toCsv([], { locale: 'en' }), '');
});

test('toMarkdown escapes pipes, has no em dash, limits to top', () => {
  const r = countClients(doc(), { top: 1, now: NOW });
  const md = toMarkdown(r, { top: 1 });
  assert.match(md, /^# /);
  assert.equal(md.includes('—'), false);
  const ns = (r.data as any).namespaces.length;
  assert.ok(ns > 1);
  const odd = makeReport('doctor', { addrs: 'a' }, [{ id: 'x', subject: 's', title: 'a|b', severity: 'warn', detail: 'l1\nl2', evidence: {} }], { nodes: [] }, NOW);
  assert.match(toMarkdown(odd, { top: 5 }), /a\\\|b/);
  assert.equal(/l1\nl2/.test(toMarkdown(odd, { top: 5 })), false);
});

test('writeReport writes sorted files atomically and leaves no temp files', async () => {
  const d = await mkdtemp(join(tmpdir(), 'vtbx-'));
  try {
    const r = countClients(doc(), { top: 5, now: NOW });
    const paths = await writeReport(join(d, 'sub'), 'base', r, { markdown: true, csv: { ns: [{ a: 1 }], empty: [] }, locale: 'en' });
    assert.deepEqual(paths.map((p) => p.slice(d.length + 5)), ['base-ns.csv', 'base.json', 'base.md']);
    assert.deepEqual(await readdir(join(d, 'sub')), ['base-ns.csv', 'base.json', 'base.md']);
    assert.equal(JSON.parse(await readFile(join(d, 'sub', 'base.json'), 'utf8')).instrument, 'consumption');
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});

test('writeReport cleans temp files on failure', async () => {
  const d = await mkdtemp(join(tmpdir(), 'vtbx-'));
  try {
    const r = countClients(doc(), { top: 5, now: NOW });
    // a directory named base.md makes the final rename fail
    await import('node:fs/promises').then((f) => f.mkdir(join(d, 'base.md', 'x'), { recursive: true }));
    await assert.rejects(writeReport(d, 'base', r, { markdown: true, csv: {}, locale: 'en' }));
    assert.equal((await readdir(d)).some((n) => n.startsWith('.')), false);
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});

const fx = (n: string) => new URL(`./fixtures/${n}`, import.meta.url).pathname;
const docOf = (n: string) => normalizeActivity(JSON.parse(readFileSync(fx(n), 'utf8')), n);
const nsRows = (md: string, h: string) => {
  const sec = md.split(/^## /m).find((x) => x.startsWith(h)) ?? '';
  return sec.split('\n').filter((l) => l.startsWith('|')).slice(2);
};

test('toMarkdown limits the namespaces table to top', () => {
  const r = countClients(doc(), { top: 1, now: NOW });
  assert.equal(nsRows(toMarkdown(r, { top: 1 }), 'Namespaces').length, 1);
  assert.equal(nsRows(toMarkdown(r, { top: 50 }), 'Namespaces').length, (r.data as any).namespaces.length);
});

test('count markdown: reconciliation and entitlement', () => {
  const md = toMarkdown(countClients(doc(), { top: 5, entitlement: 100, now: NOW }), { top: 5 });
  assert.ok(nsRows(md, 'Reconciliation').some((l) => l.includes('| payments/ | 20 | 22 | 2 | 2 |')));
  assert.ok(nsRows(md, 'Entitlement').some((l) => l.includes('| 100 | 50 | under | 50 |')));
  assert.ok(md.includes('| Namespace | Namespace clients |'));
});

test('diff markdown and csv cell', () => {
  const f = readFilter(fx('filter.json'));
  const r = diffClients(docOf('activity-2025.json'), docOf('activity-2026.json'), { filter: f, top: 5, now: NOW });
  const md = toMarkdown(r, { top: 5 });
  assert.ok(nsRows(md, 'Summary').some((l) => l.includes('26.67')));
  assert.ok(nsRows(md, 'Top 5 up').some((l) => l.startsWith('| payments/ |')));
  const lines = toCsv((r.data as any).namespaces, { locale: 'eu' }).split('\n');
  assert.equal(lines[0], 'namespace;old_clients;new_clients;delta_clients;old_mounts;new_mounts;delta_mounts;non_production');
  assert.ok(lines.includes('payments/;10;20;10;1;2;1;false'), 'every cell of a growing namespace');
  assert.ok(lines.includes('payments/eu/;15;8;-7;1;1;0;true'), 'a negative delta and a non-production flag');
});

test('namespaces markdown', () => {
  const r = namespacePrefixes(docOf('activity-2026.json'), { suggestThresholdPct: 30, now: NOW });
  const md = toMarkdown(r, { top: 5 });
  assert.ok(nsRows(md, 'Prefixes').some((l) => l.startsWith('| payments/ |')));
  const ex = (r.data as any).suggested_excludes as string[];
  assert.ok(ex.length > 0);
  assert.ok(nsRows(md, 'Suggested excludes').some((l) => l.includes(ex[0]!.replaceAll('|', '\\|'))));
});

test('doctor markdown nodes row', () => {
  const nodes = [{ addr: 'http://127.0.0.1:8200', mode: 'active', version: '1.19.0', enterprise: true, sealed: false, seal_type: 'shamir', cluster_name: 'c1', skew_s: 0 }];
  const md = toMarkdown(makeReport('doctor', { addrs: 'a' }, [], { nodes }, NOW), { top: 5 });
  assert.ok(nsRows(md, 'Nodes').some((l) => l.includes('| http://127.0.0.1:8200 | active | 1.19.0 | true | false | shamir | c1 | 0 |')));
});

test('clients markdown has the same data sections as count', async () => {
  const { makeReport: mk } = await import('../src/contract.ts');
  const c = countClients(docOf('activity-2026.json'), { top: 5, now: NOW });
  const md = toMarkdown(mk('clients', { addr: 'a' }, c.findings, c.data, NOW), { top: 5 });
  assert.ok(nsRows(md, 'Namespaces').length > 0);
  assert.ok(nsRows(md, 'Mounts').length > 0);
  assert.ok(nsRows(md, 'Months').length > 0);
});

test('markdown escapes backslash and pipe; csv neutralises formula prefixes', () => {
  const odd = makeReport('doctor', { addrs: 'a' }, [{ id: 'doctor.x', subject: 'report', title: 'a\\|b', severity: 'warn', detail: 'x', evidence: {} }], { nodes: [] }, NOW);
  assert.match(toMarkdown(odd, { top: 5 }), /a\\\\\\\|b/);
  const csv = toCsv([{ a: '=1+1', b: '+x', c: '-x', d: '@x', e: 'ok', f: -3 }], { locale: 'en' });
  assert.equal(csv, "a,b,c,d,e,f\n'=1+1,'+x,'-x,'@x,ok,-3\n");
  assert.equal(toCsv([{ a: '\t=1', b: '\r=1' }], { locale: 'en' }), "a,b\n'\t=1,\"'\r=1\"\n");
});

test('writeReport removes stale csv and md of its base, nothing else', async () => {
  const d = await mkdtemp(join(tmpdir(), 'vtbx-'));
  try {
    const r = countClients(doc(), { top: 5, now: NOW });
    await writeReport(d, 'b', r, { markdown: true, csv: { ns: [{ a: 1 }] }, locale: 'en' });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(d, 'other.csv'), 'x');
    await writeFile(join(d, 'b2.csv'), 'x');
    await writeReport(d, 'b', r, { markdown: false, csv: { ns: [] }, locale: 'en' });
    assert.deepEqual((await readdir(d)).sort(), ['b.json', 'b2.csv', 'other.csv']);
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});
