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
  const md = toMarkdown(countClients(doc(), { top: 5, entitlement: 100, now: NOW, source: 'activity-2026.json' }), { top: 5 });
  assert.ok(nsRows(md, 'Reconciliation').some((l) => l.includes('| payments/ | 20 | 22 | 2 | 2 |')));
  assert.ok(md.includes('Against an entitlement of 100 clients, that is 50 under it.'), md);
  assert.ok(md.includes('| Namespace | Namespace clients |'));
});

test('count markdown reads as a report to hand over: summary first, plain cells, method and source at the end', () => {
  const md = toMarkdown(countClients(doc(), { top: 5, now: NOW, source: 'activity-2026.json' }), { top: 5 });
  const lines = md.split('\n');
  assert.equal(lines[0], '# Vault client consumption');
  assert.match(lines[2]!, /^50 clients between 2026-01-01 and 2026-12-31: \d+ entity, \d+ non-entity, \d+ ACME and \d+ secret sync\.$/);
  const heads = lines.filter((l) => l.startsWith('## '));
  assert.deepEqual(heads, ['## Points to check', '## Namespaces', '## Mounts', '## Months', '## Reconciliation', '## How this was counted']);
  assert.ok(nsRows(md, 'Points to check').length === 0 && /payments\/ reports 20 clients; its 2 mounts sum to 22/.test(md));
  assert.ok(nsRows(md, 'Months').every((l) => /^\| \d{4}-\d{2} \|/.test(l)));
  assert.ok(!/\| (true|false) \|/.test(md) && !md.includes('_none_') && !md.includes('generated_at'));
  assert.ok(md.includes('`activity-2026.json`'));
  assert.ok(md.includes('vault_toolbox 0.4.0') || /vault_toolbox \d+\.\d+\.\d+/.test(md));
  assert.ok(md.includes('2026-12-18 10:00 UTC'));
  assert.equal(md.includes('—'), false);
});

test('count markdown without problems says so instead of empty tables', () => {
  const clean = normalizeActivity({ data: { start_time: '2026-06-01T00:00:00Z', end_time: '2026-12-31T23:59:59Z', total: { clients: 2, entity_clients: 2 },
    by_namespace: [{ namespace_path: '', counts: { clients: 2, entity_clients: 2 }, mounts: [{ mount_path: 'auth/userpass/', mount_type: 'userpass/', counts: { clients: 2, entity_clients: 2 } }] }], months: [] } }, 'x');
  const md = toMarkdown(countClients(clean, { top: 5, now: NOW }), { top: 5 });
  assert.ok(md.includes('None: the total, the namespaces and the months agree.'), md);
  assert.ok(md.includes('Every namespace total equals the sum of its mounts.'));
  assert.ok(md.includes('Vault gave no month rows for this period.'));
});

test('diff markdown and csv cell', () => {
  const f = readFilter(fx('filter.json'));
  const r = diffClients(docOf('activity-2025.json'), docOf('activity-2026.json'), { filter: f, top: 5, now: NOW });
  const md = toMarkdown(r, { top: 5 });
  assert.equal(md.split('\n')[0], '# Vault client consumption, two periods compared');
  assert.match(md, /^Clients went from \d+ \(\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}\) to \d+ \(\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}\): [+-]\d+, [+-]26\.67%\.$/m);
  assert.ok(nsRows(md, 'Largest increases').some((l) => l.startsWith('| payments/ |')));
  assert.ok(md.includes('## How this was compared'));
  const lines = toCsv((r.data as any).namespaces, { locale: 'eu' }).split('\n');
  assert.equal(lines[0], 'namespace;old_clients;new_clients;delta_clients;old_mounts;new_mounts;delta_mounts;non_production');
  assert.ok(lines.includes('payments/;10;20;10;1;2;1;false'), 'every cell of a growing namespace');
  assert.ok(lines.includes('payments/eu/;15;8;-7;1;1;0;true'), 'a negative delta and a non-production flag');
});

test('namespaces markdown', () => {
  const r = namespacePrefixes(docOf('activity-2026.json'), { suggestThresholdPct: 30, now: NOW });
  const md = toMarkdown(r, { top: 5 });
  assert.equal(md.split('\n')[0], '# Vault namespaces by prefix');
  assert.ok(nsRows(md, 'Prefixes').some((l) => l.startsWith('| payments/ |') && /\d+\.\d% \|$/.test(l)));
  const ex = (r.data as any).suggested_excludes as string[];
  assert.ok(ex.length > 0);
  assert.ok(md.includes(`- \`${ex[0]}\``), md);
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

test('handover markdown names the export file, never the folder it came from', () => {
  const md = toMarkdown(countClients(doc(), { top: 5, now: NOW, source: '/Users/someone/exports/activity-2026.json' }), { top: 5 });
  assert.ok(md.includes('`activity-2026.json`') && !md.includes('/Users/someone'));
});
