import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InputError, normalizeActivity } from '../src/activity/normalize.ts';
import { parseUtilization } from '../src/activity/utilization.ts';
import { readUtilization, runConsumptionCount } from '../src/app/run.ts';
import { countClients } from '../src/instruments/consumption.ts';
import { toHandover } from '../src/render/handover.ts';

// Synthetic bundle in the shape `vault operator utilization -output` writes. Ids are fictional.
const gauge = (key: string, value: number) => ({ [key]: { key, value, mode: 'write' } });
const snapshot = (timestamp: string, cur: [number, number], prev: [number, number]) => ({
  snapshot_version: 1, data: 'c3ludGhldGlj',
  decoded_snapshot: {
    id: 'snap-fictional', timestamp, schema_version: '1', product: 'vault', product_version: '2.2.2+ent',
    license_id: 'lic-fictional-0000', metadata: {}, process_id: 'p', snapshot_version: 1,
    gauges: {
      ...gauge('clientcount.current_month_estimate.type.entity', cur[0]),
      ...gauge('clientcount.current_month_estimate.type.nonentity', cur[1]),
      ...gauge('clientcount.current_month_estimate.type.acme_client', 0),
      ...gauge('clientcount.current_month_estimate.type.secret_sync', 0),
      ...gauge('clientcount.previous_month_complete.type.entity', prev[0]),
      ...gauge('clientcount.previous_month_complete.type.nonentity', prev[1]),
    },
  },
  license: { id: 'lic-fictional-0000', issuer: 'fictional', customer: 'cust-fictional-0000' },
  checksum: 1, signature: 'sig',
});
const BUNDLE = {
  version: 3, id: 'bundle-fictional', mode: 'manual', timestamp: '2026-12-24T14:30:00Z',
  snapshot_records: [snapshot('2026-12-20T09:00:00Z', [1, 1], [9, 9]), snapshot('2026-12-24T14:30:00Z', [24, 7], [3, 2])],
};
const ACTIVITY = {
  data: {
    start_time: '2026-11-01T00:00:00Z', end_time: '2026-12-31T23:59:59Z',
    total: { clients: 36, entity_clients: 27, non_entity_clients: 9 },
    by_namespace: [{ namespace_path: '', counts: { clients: 36, entity_clients: 27, non_entity_clients: 9 }, mounts: [] }],
    months: [
      { timestamp: '2026-11-01T00:00:00Z', counts: { clients: 5 }, new_clients: { counts: { clients: 5 } } },
      { timestamp: '2026-12-01T00:00:00Z', counts: { clients: 31 }, new_clients: { counts: { clients: 31 } } },
    ],
  },
};
const NOW = new Date('2026-12-24T15:00:00Z');
const doc = () => normalizeActivity(ACTIVITY, 'activity.json');

test('utilization: the newest snapshot, per kind, without licence or customer ids', () => {
  const l = parseUtilization(BUNDLE, 'bundle.json');
  assert.deepEqual(l.current_month, { month: '2026-12', clients: 31, entity_clients: 24, non_entity_clients: 7, acme_clients: 0, secret_syncs: 0 });
  assert.deepEqual(l.previous_month, { month: '2026-11', clients: 5, entity_clients: 3, non_entity_clients: 2, acme_clients: 0, secret_syncs: 0 });
  assert.equal(l.snapshots, 2);
  assert.equal(l.product_version, '2.2.2+ent');
  assert.doesNotMatch(JSON.stringify(l), /fictional-0000|cust-|lic-/);
});

test('utilization: the API answer and the bare base64 bundle read the same', () => {
  const b64 = Buffer.from(JSON.stringify(BUNDLE)).toString('base64');
  assert.deepEqual(parseUtilization({ data: { utilization_bundle: b64 } }, 'api.json'), parseUtilization(BUNDLE, 'b'));
  const dir = mkdtempSync(join(tmpdir(), 'vtbx-util-'));
  writeFileSync(join(dir, 'bundle.b64'), `${b64}\n`);
  assert.deepEqual(readUtilization(join(dir, 'bundle.b64')), parseUtilization(BUNDLE, 'b'));
});

test('utilization: January\'s previous month is December of the year before', () => {
  const jan = { ...BUNDLE, snapshot_records: [snapshot('2027-01-03T00:00:00Z', [1, 0], [2, 0])] };
  assert.equal(parseUtilization(jan, 'b').previous_month.month, '2026-12');
});

test('utilization: anything else is an input error that never echoes the file', () => {
  for (const bad of [{}, { snapshot_records: [] }, 'not base64 !', { snapshot_records: [{ decoded_snapshot: { timestamp: '2026-12-01T00:00:00Z', gauges: {} } }] }]) {
    assert.throws(() => parseUtilization(bad, 'bundle.json'), (e: unknown) => e instanceof InputError && /^bundle\.json: /.test((e as Error).message));
  }
});

test('count with a bundle: equal months are ok, a different month is a warn with a hint, a missing month is info', () => {
  const ok = countClients(doc(), { top: 10, now: NOW, licence: parseUtilization(BUNDLE, 'b') });
  const sev = (r: typeof ok, id: string) => r.findings.find((f) => f.id === id)?.severity;
  assert.equal(sev(ok, 'consumption.licence_current_month'), 'ok');
  assert.equal(sev(ok, 'consumption.licence_previous_month'), 'ok');
  assert.match(ok.findings.find((f) => f.id === 'consumption.licence_current_month')!.detail, /2026-12 \(this month so far\): 31 clients; the export's 2026-12 row: 31\.$/);

  const off = { ...BUNDLE, snapshot_records: [snapshot('2026-12-24T14:30:00Z', [26, 7], [3, 2])] };
  const w = countClients(doc(), { top: 10, now: NOW, licence: parseUtilization(off, 'b') });
  const f = w.findings.find((x) => x.id === 'consumption.licence_current_month')!;
  assert.equal(f.severity, 'warn');
  assert.match(f.detail, /row: 31 \(\+2; the bundle's snapshot is from 2026-12-24 14:30 UTC\)\.$/);
  assert.ok(f.hint);

  const later = { ...BUNDLE, snapshot_records: [snapshot('2027-02-02T00:00:00Z', [1, 0], [2, 0])] };
  const m = countClients(doc(), { top: 10, now: NOW, licence: parseUtilization(later, 'b') });
  assert.equal(sev(m, 'consumption.licence_current_month'), 'info');
  assert.equal(sev(m, 'consumption.licence_previous_month'), 'info');
});

test('count without a bundle has no licence findings or data', () => {
  const r = countClients(doc(), { top: 10, now: NOW });
  assert.equal(r.findings.filter((f) => f.id.startsWith('consumption.licence')).length, 0);
  assert.equal((r.data as Record<string, unknown>).licence, undefined);
});

test('one handover holds the count, the entitlement and the licence figure', async () => {
  const res = await runConsumptionCount({ file: { raw: ACTIVITY, name: 'activity.json' }, utilization: { raw: BUNDLE, name: 'bundle.json' }, entitlement: 40, top: 10, csvLocale: 'en', now: NOW });
  const md = res.files['consumption-count.md']!;
  assert.match(md, /36 clients between 2026-11-01 and 2026-12-31/);
  assert.match(md, /Against an entitlement of 40 clients, that is 4 under it\./);
  assert.match(md, /agrees with the export for every month both cover/);
  assert.match(md, /## Licence figure/);
  assert.match(md, /\| 2026-12 \| this month so far \| 31 \| 31 \| match \|/);
  assert.match(md, /\| 2026-11 \| last month, complete \| 5 \| 5 \| match \|/);
  assert.doesNotMatch(md + JSON.stringify(res.report), /fictional-0000/);
  assert.equal(toHandover(res.report, 10), md);
});
