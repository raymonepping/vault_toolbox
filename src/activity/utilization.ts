// The licence utilization bundle (`vault operator utilization`): the client figures HashiCorp bills on.
// Only the client gauges of the newest snapshot are kept; licence and customer ids never leave this file.
import { InputError } from './normalize.ts';

export interface LicenceMonth {
  /** YYYY-MM */
  month: string;
  clients: number;
  entity_clients: number;
  non_entity_clients: number;
  acme_clients: number;
  secret_syncs: number;
}

export interface Licence {
  snapshot_at: string;
  product_version: string;
  snapshots: number;
  current_month: LicenceMonth;
  previous_month: LicenceMonth;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const KINDS: Array<[string, keyof Omit<LicenceMonth, 'month' | 'clients'>]> = [
  ['entity', 'entity_clients'], ['nonentity', 'non_entity_clients'], ['acme_client', 'acme_clients'], ['secret_sync', 'secret_syncs'],
];

const fromBase64 = (text: string, source: string): unknown => {
  if (!/^[A-Za-z0-9+/=\s]+$/.test(text)) throw new InputError(`${source}: not a utilization bundle`);
  try {
    return JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
  } catch {
    throw new InputError(`${source}: not a utilization bundle`);
  }
};

const monthBefore = (ym: string): string => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

/** Accepts the `-output` file of `vault operator utilization`, the `sys/utilization` API answer, or its base64 bundle as text. */
export function parseUtilization(raw: unknown, source: string): Licence {
  let b: unknown = raw;
  if (typeof b === 'string') b = fromBase64(b.trim(), source);
  const wrapped = obj(obj(b).data).utilization_bundle;
  if (typeof wrapped === 'string') b = fromBase64(wrapped, source);
  const records = obj(b).snapshot_records;
  if (!Array.isArray(records) || records.length === 0) throw new InputError(`${source}: no snapshot_records in the utilization bundle`);
  const snaps = records.map((r) => obj(obj(r).decoded_snapshot)).filter((s) => typeof s.timestamp === 'string');
  if (snaps.length === 0) throw new InputError(`${source}: no decoded snapshot in the utilization bundle`);
  const s = snaps.sort((a, c) => (String(a.timestamp) < String(c.timestamp) ? 1 : -1))[0]!;
  const gauges = obj(s.gauges);
  const value = (key: string): number | undefined => {
    const g = gauges[key];
    const v = g && typeof g === 'object' ? obj(g).value : g;
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  const read = (gauge: string, month: string): LicenceMonth => {
    const m: LicenceMonth = { month, clients: 0, entity_clients: 0, non_entity_clients: 0, acme_clients: 0, secret_syncs: 0 };
    let seen = false;
    for (const [kind, field] of KINDS) {
      const v = value(`clientcount.${gauge}.type.${kind}`);
      if (v !== undefined) { m[field] = v; seen = true; }
    }
    const total = value(`clientcount.${gauge}`);
    if (!seen && total === undefined) throw new InputError(`${source}: the newest snapshot has no clientcount.${gauge} gauges`);
    m.clients = total ?? KINDS.reduce((t, [, f]) => t + m[f], 0);
    return m;
  };
  const at = String(s.timestamp);
  const ym = at.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(ym)) throw new InputError(`${source}: snapshot timestamp is not a date`);
  return {
    snapshot_at: at,
    product_version: typeof s.product_version === 'string' ? s.product_version : '',
    snapshots: snaps.length,
    current_month: read('current_month_estimate', ym),
    previous_month: read('previous_month_complete', monthBefore(ym)),
  };
}
