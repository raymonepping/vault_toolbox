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
