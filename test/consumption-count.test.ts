import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { InputError, normalizeActivity } from '../src/activity/normalize.ts';
import { readFilter } from '../src/app/run.ts';
import { countClients } from '../src/instruments/consumption.ts';

const fx = (n: string): string => new URL(`./fixtures/${n}`, import.meta.url).pathname;
const load = (n: string) => normalizeActivity(JSON.parse(readFileSync(fx(n), 'utf8')), n);
const NOW = new Date('2026-12-18T10:00:00Z');
type Data = ReturnType<typeof countClients>['data'] & Record<string, any>;

test('old schema normalizes', () => {
  const doc = load('activity-old-schema.json');
  const root = doc.by_namespace.find((n) => n.namespace === 'root');
  assert.ok(root);
  assert.equal(root.counts.entity_clients, 5);
  assert.equal(root.counts.non_entity_clients, 2);
  assert.deepEqual(root.mounts, []);
  assert.equal(doc.total.entity_clients, 7);
  assert.equal(doc.months[0]?.new_clients, 0);
});

test('old schema runs through countClients: distinct_entities and non_entity_tokens become the counts', () => {
  const r = countClients(load('activity-old-schema.json'), { top: 50, now: NOW, entitlement: 8 });
  const d = r.data as Data;
  assert.deepEqual(d.totals.summed_namespaces, { clients: 10, entity_clients: 7, non_entity_clients: 3, acme_clients: 0, secret_syncs: 0 });
  assert.equal(d.totals.reported.clients, 10);
  assert.deepEqual(d.namespaces.map((n: any) => [n.namespace, n.clients, n.entity_clients, n.non_entity_clients]), [['root', 7, 5, 2], ['team-a/', 3, 2, 1]]);
  assert.equal(r.findings.filter((f) => f.id === 'consumption.total_mismatch').length, 0, 'the namespaces add up to the reported total');
  const e = r.findings.find((f) => f.id === 'consumption.entitlement')!;
  assert.deepEqual(e.evidence, { limit: 8, value: 10, status: 'over', by: 2 });
});

test('missing by_namespace throws InputError naming the source', () => {
  assert.throws(() => normalizeActivity({ data: {} }, 'broken.json'), (e: Error) => e instanceof InputError && e.message.includes('broken.json'));
});

test('filter drops excluded namespaces, keeps non_production flags', () => {
  const r = countClients(load('activity-2026.json'), { filter: readFilter(fx('filter.json')), top: 50, now: NOW });
  const d = r.data as Data;
  assert.deepEqual(d.namespaces.map((n: any) => n.namespace), ['payments/', 'root', 'payments/eu/']);
  assert.equal(d.namespaces.find((n: any) => n.namespace === 'payments/eu/').non_production, true);
  assert.equal(d.namespaces.find((n: any) => n.namespace === 'root').non_production, false);
  assert.equal(d.totals.summed_namespaces.clients, 38);
  assert.equal(d.totals.reported.clients, 50);
  assert.equal(r.findings.filter((f) => f.id === 'consumption.total_mismatch').length, 0);
  assert.ok(d.mounts.every((m: any) => !/^(sandbox|dev|deleted)/.test(m.namespace)));
});

test('reconciliation lists only the namespace with delta 2', () => {
  const d = countClients(load('activity-2026.json'), { top: 50, now: NOW }).data as Data;
  assert.equal(d.reconciliation.length, 1);
  assert.equal(d.reconciliation[0].namespace, 'payments/');
  assert.equal(d.reconciliation[0].delta, 2);
  assert.equal(d.reconciliation[0].namespace_clients, 20);
  assert.equal(d.reconciliation[0].mounts_clients_sum, 22);
});

test('reported total differing from summed namespaces warns with both numbers', () => {
  const doc = load('activity-2026.json');
  assert.equal(countClients(doc, { top: 5, now: NOW }).findings.filter((f) => f.severity === 'warn' && f.id.includes('total')).length, 0);
  doc.total = { ...doc.total, clients: 55 };
  const w = countClients(doc, { top: 5, now: NOW }).findings.filter((f) => f.id === 'consumption.total_mismatch');
  assert.equal(w.length, 1);
  assert.equal(w[0]!.severity, 'warn');
  assert.equal(w[0]!.evidence.reported, 55);
  assert.equal(w[0]!.evidence.summed, 50);
});

test('always one info total finding with the reported breakdown, zero included', () => {
  const doc = load('activity-2026.json');
  const t = (d: typeof doc) => countClients(d, { top: 5, now: NOW }).findings.filter((f) => f.id === 'consumption.total');
  const r = t(doc);
  const x = doc.total;
  assert.equal(r.length, 1);
  assert.equal(r[0]!.severity, 'info');
  assert.equal(r[0]!.subject, 'report');
  assert.equal(r[0]!.title, 'Clients');
  assert.equal(r[0]!.detail, `${x.clients} clients (${x.entity_clients} entity, ${x.non_entity_clients} non-entity, ${x.acme_clients} ACME, ${x.secret_syncs} secret sync)`);
  const z = t({ ...doc, by_namespace: [], months: [], total: { clients: 0, entity_clients: 0, non_entity_clients: 0, acme_clients: 0, secret_syncs: 0 } });
  assert.equal(z[0]!.detail, '0 clients (0 entity, 0 non-entity, 0 ACME, 0 secret sync)');
});

test('entitlement under, exact and over', () => {
  const run = (clients: number, limit: number) => {
    const doc = load('activity-2026.json');
    doc.total = { ...doc.total, clients };
    const r = countClients(doc, { entitlement: limit, top: 5, now: NOW });
    return { e: (r.data as Data).entitlement, f: r.findings.find((x) => x.id.includes('entitlement'))! };
  };
  const u = run(480, 500);
  assert.deepEqual(u.e, { limit: 500, value: 480, status: 'under', by: 20 });
  assert.equal(u.f.severity, 'ok');
  const o = run(520, 500);
  assert.deepEqual(o.e, { limit: 500, value: 520, status: 'over', by: 20 });
  assert.equal(o.f.severity, 'fail');
  const x = run(500, 500);
  assert.equal(x.e.status, 'exact');
  assert.equal(x.f.severity, 'warn');
});

test('sorted, and top never truncates data', () => {
  const d = countClients(load('activity-2026.json'), { top: 1, now: NOW }).data as Data;
  assert.equal(d.namespaces.length, 6);
  const keys = d.namespaces.map((n: any) => [-n.clients, n.namespace]);
  assert.deepEqual(keys, [...keys].sort((a: any, b: any) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)));
  assert.deepEqual(d.months.map((m: any) => m.timestamp), [...d.months.map((m: any) => m.timestamp)].sort());
});

test('invalid regex in filter throws InputError with the pattern', () => {
  assert.throws(() => readFilter({ raw: { exclude_namespaces: ['(['] }, name: 'bad.json' }), (e: Error) => e instanceof InputError && e.message.includes('(['));
});

test('readFilter rejects an array and an object without either key', () => {
  for (const [name, raw] of [['arr.json', []], ['empty.json', { mode: 'exclude' }]] as const) {
    assert.throws(() => readFilter({ raw, name }), (e: Error) => e instanceof InputError && e.message.includes(name));
  }
});

test('readFilter caps pattern length at 256 and the count at 200, without echoing the pattern', () => {
  const long = 'a'.repeat(257);
  assert.throws(() => readFilter({ raw: { exclude_namespaces: [long] }, name: 'f.json' }), (e: Error) => e instanceof InputError && /longer than 256/.test(e.message) && !e.message.includes(long));
  assert.ok(readFilter({ raw: { exclude_namespaces: ['a'.repeat(256)] }, name: 'f.json' }));
  const many = Array.from({ length: 101 }, (_, i) => `^n${i}`);
  assert.throws(() => readFilter({ raw: { exclude_namespaces: many, non_production_namespaces: many }, name: 'f.json' }), (e: Error) => e instanceof InputError && /more than 200/.test(e.message));
  assert.ok(readFilter({ raw: { exclude_namespaces: many.slice(1), non_production_namespaces: many.slice(1) }, name: 'f.json' }));
});

test('a month above the window total is a warn naming the month', () => {
  const c = (clients: number) => ({ clients, entity_clients: 0, non_entity_clients: clients, acme_clients: 0, secret_syncs: 0 });
  const doc = { start_time: 'a', end_time: 'b', total: c(1), by_namespace: [{ namespace: 'root', counts: c(1), mounts: [] }],
    months: [{ timestamp: '2026-11-01T00:00:00Z', clients: 1, new_clients: 1 }, { timestamp: '2026-12-01T00:00:00Z', clients: 3, new_clients: 1 }] };
  const w = countClients(doc, { top: 5, now: NOW }).findings.filter((f) => f.id === 'consumption.month_over_total');
  assert.equal(w.length, 1);
  assert.equal(w[0]!.severity, 'warn');
  assert.equal(w[0]!.detail, '2026-12 shows 3 clients; the window total is 1.');
  assert.equal(countClients(load('activity-2026.json'), { top: 5, now: NOW }).findings.filter((f) => f.id === 'consumption.month_over_total').length, 0);
});

test('target.source is the given source, else the period', () => {
  const doc = load('activity-2026.json');
  assert.equal(countClients(doc, { top: 5, now: NOW, source: 'export.json' }).target.source, 'export.json');
  assert.equal(countClients(doc, { top: 5, now: NOW }).target.source, '2026-01-01T00:00:00Z..2026-12-31T23:59:59Z');
});

test('under a filter the total says reported vs filtered and the breakdown is the filtered sum', () => {
  const doc = load('activity-2026.json');
  const filter = readFilter(fx('filter.json'));
  const r = countClients(doc, { filter, top: 5, now: NOW });
  const f = r.findings.find((x) => x.id === 'consumption.total')!;
  const sum = (r.data as Data).totals.summed_namespaces;
  assert.equal(f.title, 'Clients');
  assert.equal(f.detail, `${doc.total.clients} clients reported by Vault (unfiltered); ${sum.clients} after filter (${sum.entity_clients} entity, ${sum.non_entity_clients} non-entity, ${sum.acme_clients} ACME, ${sum.secret_syncs} secret sync)`);
  assert.equal(f.evidence.clients, doc.total.clients);
  assert.equal(f.evidence.filtered_clients, sum.clients);
  assert.ok(sum.clients < doc.total.clients);
  const e = countClients(doc, { filter, entitlement: doc.total.clients, top: 5, now: NOW }).findings.find((x) => x.id === 'consumption.entitlement')!;
  assert.equal(e.evidence.value, doc.total.clients);
});

test('kinds and finding ids follow the contract', () => {
  const doc = load('activity-2026.json');
  const r = countClients(doc, { filter: readFilter(fx('filter.json')), entitlement: 1, top: 5, now: NOW });
  assert.equal(r.kind, 'consumption.count');
  assert.equal(r.instrument, 'consumption');
  for (const f of r.findings) {
    assert.match(f.id, /^consumption\.[a-z][a-z0-9_]*$/);
    assert.equal(f.subject, 'report');
  }
});

test('counts are pluralised: 1 client, not 1 clients', () => {
  const doc = normalizeActivity({ data: { start_time: '2026-01-01T00:00:00Z', end_time: '2026-02-01T00:00:00Z', total: { clients: 1 }, by_namespace: [{ namespace_path: '', counts: { clients: 1 }, mounts: [{ mount_path: 'a/', counts: { clients: 1 } }] }] } }, 'one.json');
  const r = countClients(doc, { top: 10, entitlement: 1, now: NOW });
  const text = r.findings.map((f) => f.detail).join('\n');
  assert.match(text, /\b1 client \(/);
  assert.doesNotMatch(text, /\b1 clients\b/);
});

test('one list of 201 patterns is refused before any is compiled', () => {
  // '(' alone would be an invalid regex: the count message must win, so the cap runs before compiling.
  const exclude_namespaces = ['(', ...Array.from({ length: 200 }, (_, i) => `^ns${i}/`)];
  assert.throws(() => readFilter({ raw: { exclude_namespaces }, name: 'big.json' }), (e: Error) => e instanceof InputError && /more than 200 patterns/.test(e.message));
});
