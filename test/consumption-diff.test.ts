import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeActivity } from '../src/activity/normalize.ts';
import { readFilter } from '../src/app/run.ts';
import { diffClients, namespacePrefixes } from '../src/instruments/consumption.ts';

const fx = (n: string): string => new URL(`./fixtures/${n}`, import.meta.url).pathname;
const load = (n: string) => normalizeActivity(JSON.parse(readFileSync(fx(n), 'utf8')), n);
const NOW = new Date('2026-12-18T10:00:00Z');
type D = Record<string, any>;

test('diff with filter: summary, rows, movers', () => {
  const r = diffClients(load('activity-2025.json'), load('activity-2026.json'), { filter: readFilter(fx('filter.json')), top: 5, now: NOW });
  const d = r.data as D;
  assert.deepEqual(d.summary, { old_clients: 30, new_clients: 38, delta: 8, pct_change: 26.67 });
  assert.equal(r.findings.find((f) => f.id === 'consumption.diff_summary')!.detail, '30 clients before, 38 after (+8, +26.67%).');
  const down = diffClients(load('activity-2026.json'), load('activity-2025.json'), { filter: readFilter(fx('filter.json')), top: 5, now: NOW });
  assert.equal(down.findings.find((f) => f.id === 'consumption.diff_summary')!.detail, '38 clients before, 30 after (-8, -21.05%).');
  assert.deepEqual(d.namespaces.map((n: any) => n.namespace), ['payments/', 'payments/eu/', 'root']);
  const eu = d.namespaces[1];
  assert.deepEqual([eu.old_clients, eu.new_clients, eu.delta_clients, eu.old_mounts, eu.new_mounts, eu.delta_mounts, eu.non_production], [15, 8, -7, 1, 1, 0, true]);
  assert.deepEqual(d.top_up, ['payments/', 'root']);
  assert.deepEqual(d.top_down, ['payments/eu/']);
  assert.deepEqual(d.non_production_movers, ['payments/eu/']);
  assert.equal(r.findings.filter((f) => f.severity === 'warn' && f.evidence.namespace === 'payments/eu/').length, 1);
  assert.equal(r.findings.filter((f) => f.id.endsWith('summary')).length, 1);
  assert.equal(r.instrument, 'consumption');
});

test('diff without filter: one-sided namespaces, top limits lists only', () => {
  const r = diffClients(load('activity-2025.json'), load('activity-2026.json'), { top: 1, now: NOW, oldSource: 'a.json', newSource: 'b.json' });
  const d = r.data as D;
  assert.deepEqual(r.target, { old: 'a.json', new: 'b.json' });
  assert.equal(d.namespaces.length, 6);
  assert.equal(d.namespaces.find((n: any) => n.namespace === 'deleted namespace "ns7"').old_clients, 0);
  assert.equal(d.namespaces.find((n: any) => n.namespace === 'deleted namespace "ns7"').old_mounts, 0);
  assert.equal(d.top_up.length, 1);
  assert.deepEqual(d.non_production_movers, []);
});

test('pct_change is null when old total is 0', () => {
  const empty = { ...load('activity-2025.json'), by_namespace: [] };
  const d = diffClients(empty, load('activity-2026.json'), { top: 5, now: NOW }).data as D;
  assert.equal(d.summary.old_clients, 0);
  assert.equal(d.summary.pct_change, null);
});

test('prefix rollup on 2026 fixture', () => {
  const r = namespacePrefixes(load('activity-2026.json'), { suggestThresholdPct: 10, now: NOW });
  const d = r.data as D;
  assert.deepEqual(d.prefixes.map((p: any) => p.prefix), ['payments/', 'root', 'sandbox/', 'dev/', 'deleted namespace']);
  assert.equal(d.prefixes[0].namespaces_count, 2);
  assert.equal(d.prefixes[0].clients_sum, 28);
  assert.equal(d.prefixes.find((p: any) => p.prefix === 'deleted namespace').clients_sum, 3);
  assert.ok(Math.abs(d.prefixes.reduce((t: number, p: any) => t + p.share_of_total, 0) - 1) < 0.0001);
  assert.deepEqual(d.suggested_excludes, ['^deleted namespace', '^dev/', '^sandbox/']);
  assert.equal(r.findings.length, 3);
});

test('prefix suggestions skip prefixes an existing exclude matches', () => {
  const f = readFilter(fx('filter.json'));
  const d = namespacePrefixes(load('activity-2026.json'), { suggestThresholdPct: 10, filter: f, now: NOW }).data as D;
  assert.deepEqual(d.suggested_excludes, []);
  const d2 = namespacePrefixes(load('activity-2026.json'), { suggestThresholdPct: 0, now: NOW }).data as D;
  assert.deepEqual(d2.suggested_excludes, []);
});

test('only Vault\'s deleted namespace form collapses to one group; deleted_audit/ keeps its prefix', () => {
  const c = (clients: number) => ({ clients, entity_clients: clients, non_entity_clients: 0, acme_clients: 0, secret_syncs: 0 });
  const doc = { start_time: 'a', end_time: 'b', total: c(6), months: [], by_namespace: [
    { namespace: 'deleted namespace "a1"', counts: c(1), mounts: [] }, { namespace: 'deleted namespace "b2"', counts: c(2), mounts: [] },
    { namespace: 'deleted_audit/', counts: c(3), mounts: [] }] };
  const d = namespacePrefixes(doc, { suggestThresholdPct: 0, now: NOW }).data as D;
  assert.deepEqual(d.prefixes.map((p: any) => [p.prefix, p.clients_sum]), [['deleted namespace', 3], ['deleted_audit/', 3]]);
});

test('suggest threshold compares exactly at the boundary', () => {
  const c = (clients: number) => ({ clients, entity_clients: clients, non_entity_clients: 0, acme_clients: 0, secret_syncs: 0 });
  const doc = { start_time: 'a', end_time: 'b', total: c(100), months: [], by_namespace: [
    { namespace: 'root', counts: c(93), mounts: [] }, { namespace: 'small/x', counts: c(7), mounts: [] }] };
  // 7/100*100 is 7.000000000000001 in floats; 7 <= 7 must still hold.
  assert.deepEqual((namespacePrefixes(doc, { suggestThresholdPct: 7, now: NOW }).data as D).suggested_excludes, ['^small/']);
});

test('diff data carries old_period and new_period', () => {
  const [a, b] = [load('activity-2025.json'), load('activity-2026.json')];
  const d = diffClients(a, b, { top: 5, now: NOW }).data as D;
  assert.deepEqual(d.old_period, { start: a.start_time, end: a.end_time });
  assert.deepEqual(d.new_period, { start: b.start_time, end: b.end_time });
});
