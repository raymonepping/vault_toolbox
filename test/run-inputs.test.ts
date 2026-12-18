import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { InputError } from '../src/activity/normalize.ts';
import { parseFilter } from '../src/activity/filter.ts';
import { readFilter, runConsumptionCount, runConsumptionDiff, runConsumptionNamespaces } from '../src/app/run.ts';

const fx = (n: string): string => new URL(`./fixtures/${n}`, import.meta.url).pathname;
const js = (n: string): unknown => JSON.parse(readFileSync(fx(n), 'utf8'));
const NOW = new Date('2026-12-18T10:00:00Z');
const base = { top: 5, csvLocale: 'en' as const, now: NOW };

test('count from { raw, name } equals count from the file, source = name', async () => {
  const f = await runConsumptionCount({ ...base, file: fx('activity-2026.json') });
  const m = await runConsumptionCount({ ...base, file: { raw: js('activity-2026.json'), name: 'mem.json' } });
  assert.deepEqual(m.report.data, f.report.data);
  assert.deepEqual(m.report.findings, f.report.findings);
  assert.equal(JSON.stringify(m.report).includes('mem.json'), true);
});

test('diff and namespaces from memory equal the file versions', async () => {
  const f = await runConsumptionDiff({ ...base, old: fx('activity-2025.json'), new: fx('activity-2026.json'), filter: fx('filter.json') });
  const m = await runConsumptionDiff({ ...base, old: { raw: js('activity-2025.json'), name: 'o' }, new: { raw: js('activity-2026.json'), name: 'n' }, filter: { raw: js('filter.json'), name: 'f' } });
  assert.deepEqual(m.report.data, f.report.data);
  const nf = await runConsumptionNamespaces({ file: fx('activity-2026.json'), suggestThresholdPct: 1, now: NOW });
  const nm = await runConsumptionNamespaces({ file: { raw: js('activity-2026.json'), name: 'n' }, suggestThresholdPct: 1, now: NOW });
  assert.deepEqual(nm.report.data, nf.report.data);
});

test('filter from { raw, name } equals filter from file', () => {
  assert.deepEqual(readFilter({ raw: js('filter.json'), name: 'f' }), readFilter(fx('filter.json')));
});

test('a raw value that is not an export is InputError naming the name, never the content', async () => {
  await assert.rejects(
    runConsumptionCount({ ...base, file: { raw: { secret_marker: 'zzz' }, name: 'dropped.json' } }),
    (e: unknown) => e instanceof InputError && e.message.includes('dropped.json') && !e.message.includes('zzz'),
  );
});

test('parseFilter rejects arrays and objects with neither key, naming the source', () => {
  assert.throws(() => parseFilter([], 'src.json'), (e: unknown) => e instanceof InputError && e.message.includes('src.json'));
  assert.throws(() => parseFilter({}, 'src.json'), (e: unknown) => e instanceof InputError && e.message.includes('src.json'));
});

test('numeric strings in count fields count as numbers, with a warn saying how many', async () => {
  const raw = js('activity-2026.json') as { data: Record<string, any> };
  const d = structuredClone(raw);
  d.data.total.clients = String(d.data.total.clients);
  d.data.by_namespace[0].counts.clients = String(d.data.by_namespace[0].counts.clients);
  d.data.months[0].counts.clients = String(d.data.months[0].counts.clients);
  const m = await runConsumptionCount({ ...base, file: { raw: d, name: 'text.json' } });
  const f = await runConsumptionCount({ ...base, file: { raw, name: 'text.json' } });
  assert.deepEqual(m.report.data, f.report.data);
  const w = m.report.findings.filter((x) => x.id === 'consumption.numeric_strings');
  assert.equal(w.length, 1);
  assert.equal(w[0]!.severity, 'warn');
  assert.equal(w[0]!.evidence.fields, 3);
  assert.ok(!f.report.findings.some((x) => x.id === 'consumption.numeric_strings'));
  const diff = await runConsumptionDiff({ ...base, old: { raw: d, name: 'o' }, new: { raw: d, name: 'n' } });
  assert.equal(diff.report.findings.find((x) => x.id === 'consumption.numeric_strings')?.evidence.fields, 6);
});

test('a non-numeric count is an InputError naming the field path, never the value', async () => {
  const d = structuredClone(js('activity-2026.json')) as { data: Record<string, any> };
  const big = 'zz'.repeat(5000);
  d.data.by_namespace[1].mounts[0].counts.clients = big;
  await assert.rejects(
    runConsumptionCount({ ...base, file: { raw: d, name: 'odd.json' } }),
    (e: unknown) => e instanceof InputError && e.message === 'odd.json: by_namespace[1].mounts[0].counts.clients must be a number',
  );
  for (const bad of [true, '1.5', '-3', '', { n: 1 }]) {
    const x = structuredClone(js('activity-2026.json')) as { data: Record<string, any> };
    x.data.total.clients = bad;
    await assert.rejects(runConsumptionCount({ ...base, file: { raw: x, name: 'odd.json' } }), (e: unknown) => e instanceof InputError && e.message.includes('total.clients'), JSON.stringify(bad));
  }
  const n = structuredClone(js('activity-2026.json')) as { data: Record<string, any> };
  n.data.months[0].counts = null;
  n.data.total.acme_clients = null;
  assert.equal((await runConsumptionCount({ ...base, file: { raw: n, name: 'nulls.json' } })).exitCode, 0);
});
