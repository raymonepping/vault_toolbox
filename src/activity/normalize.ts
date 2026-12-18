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
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function counts(raw: unknown): Counts {
  const c = obj(raw);
  return {
    clients: num(c.clients),
    entity_clients: num(c.entity_clients ?? c.distinct_entities),
    non_entity_clients: num(c.non_entity_clients ?? c.non_entity_tokens),
    acme_clients: num(c.acme_clients),
    secret_syncs: num(c.secret_syncs),
  };
}

export function normalizeActivity(raw: unknown, source: string): ActivityDoc {
  const top = obj(raw);
  const d = top.data !== undefined ? obj(top.data) : top;
  if (!Array.isArray(d.by_namespace)) {
    throw new InputError(`${source}: no by_namespace in the activity data`);
  }
  return {
    start_time: str(d.start_time),
    end_time: str(d.end_time),
    total: counts(d.total),
    by_namespace: d.by_namespace.map((n) => {
      const o = obj(n);
      // A normalized doc (namespace) is accepted too, so an export re-reads as itself.
      const path = str(o.namespace_path ?? o.namespace);
      return {
        namespace: path === '' ? 'root' : path,
        counts: counts(o.counts),
        mounts: (Array.isArray(o.mounts) ? o.mounts : []).map((m) => {
          const mo = obj(m);
          return { mount_path: str(mo.mount_path), mount_type: str(mo.mount_type), counts: counts(mo.counts) };
        }),
      };
    }),
    months: (Array.isArray(d.months) ? d.months : []).map((m) => {
      const mo = obj(m);
      return {
        timestamp: str(mo.timestamp),
        clients: num(mo.counts !== undefined ? obj(mo.counts).clients : mo.clients),
        new_clients: num(typeof mo.new_clients === 'number' ? mo.new_clients : obj(obj(mo.new_clients).counts).clients),
      };
    }),
  };
}
