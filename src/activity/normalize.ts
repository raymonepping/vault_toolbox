export class InputError extends Error {}

export interface Counts {
  clients: number;
  entity_clients: number;
  non_entity_clients: number;
  acme_clients: number;
  secret_syncs: number;
}

export interface ActivityDoc {
  start_time: string;
  end_time: string;
  total: Counts;
  by_namespace: Array<{
    namespace: string;
    counts: Counts;
    mounts: Array<{ mount_path: string; mount_type: string; counts: Counts }>;
  }>;
  months: Array<{ timestamp: string; clients: number; new_clients: number }>;
  /** Count fields that came as numeric strings ("12") and were read as numbers; absent when none. */
  numeric_strings?: number;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function normalizeActivity(raw: unknown, source: string): ActivityDoc {
  const top = obj(raw);
  const d = top.data !== undefined ? obj(top.data) : top;
  if (!Array.isArray(d.by_namespace)) {
    throw new InputError(`${source}: no by_namespace in the activity data`);
  }
  let strings = 0;
  // Missing and null count as 0 (Vault sends null for months without data); "12" counts as 12, anything else is refused.
  const num = (v: unknown, path: string): number => {
    if (v === undefined || v === null) return 0;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && /^\d+$/.test(v)) { strings++; return Number(v); }
    throw new InputError(`${source}: ${path} must be a number`);
  };
  const counts = (raw: unknown, path: string): Counts => {
    const c = obj(raw);
    const k = (a: string, b?: string): number => (c[a] !== undefined && c[a] !== null ? num(c[a], `${path}.${a}`) : b ? num(c[b], `${path}.${b}`) : 0);
    return {
      clients: k('clients'),
      entity_clients: k('entity_clients', 'distinct_entities'),
      non_entity_clients: k('non_entity_clients', 'non_entity_tokens'),
      acme_clients: k('acme_clients'),
      secret_syncs: k('secret_syncs'),
    };
  };
  const doc: ActivityDoc = {
    start_time: str(d.start_time),
    end_time: str(d.end_time),
    total: counts(d.total, 'total'),
    by_namespace: d.by_namespace.map((n, i) => {
      const o = obj(n);
      // A normalized doc (namespace) is accepted too, so an export re-reads as itself.
      const path = str(o.namespace_path ?? o.namespace);
      return {
        namespace: path === '' ? 'root' : path,
        counts: counts(o.counts, `by_namespace[${i}].counts`),
        mounts: (Array.isArray(o.mounts) ? o.mounts : []).map((m, j) => {
          const mo = obj(m);
          return { mount_path: str(mo.mount_path), mount_type: str(mo.mount_type), counts: counts(mo.counts, `by_namespace[${i}].mounts[${j}].counts`) };
        }),
      };
    }),
    months: (Array.isArray(d.months) ? d.months : []).map((m, i) => {
      const mo = obj(m);
      const nc = mo.new_clients;
      return {
        timestamp: str(mo.timestamp),
        clients: mo.counts !== undefined ? num(obj(mo.counts).clients, `months[${i}].counts.clients`) : num(mo.clients, `months[${i}].clients`),
        new_clients: nc !== null && typeof nc === 'object'
          ? num(obj(obj(nc).counts).clients, `months[${i}].new_clients.counts.clients`)
          : num(nc, `months[${i}].new_clients`),
      };
    }),
  };
  return strings ? { ...doc, numeric_strings: strings } : doc;
}
