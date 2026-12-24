import { makeReport, plural } from '../contract.ts';
import type { Finding, Report } from '../contract.ts';
import type { ActivityDoc, Counts } from '../activity/normalize.ts';
import type { Filter } from '../activity/filter.ts';
import type { Licence, LicenceMonth } from '../activity/utilization.ts';

export type Row = { namespace: string; non_production: boolean } & Counts;
export type MountRow = { namespace: string; mount_path: string; mount_type: string } & Counts;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const ZERO: Counts = { clients: 0, entity_clients: 0, non_entity_clients: 0, acme_clients: 0, secret_syncs: 0 };
const add = (a: Counts, b: Counts): Counts => ({
  clients: a.clients + b.clients,
  entity_clients: a.entity_clients + b.entity_clients,
  non_entity_clients: a.non_entity_clients + b.non_entity_clients,
  acme_clients: a.acme_clients + b.acme_clients,
  secret_syncs: a.secret_syncs + b.secret_syncs,
});
const sum = (cs: Counts[]): Counts => cs.reduce(add, ZERO);

// Count fields that came as text were counted as numbers: say so, the export went through some tool.
const numericStrings = (docs: ActivityDoc[]): Finding[] => {
  const n = docs.reduce((t, d) => t + (d.numeric_strings ?? 0), 0);
  return n === 0 ? [] : [{
    id: 'consumption.numeric_strings', subject: 'report', severity: 'warn', title: 'Counts given as text',
    detail: `${plural(n, 'count field')} given as text, counted as numbers.`,
    evidence: { fields: n }, hint: 'check the tool that produced or converted this export',
  }];
};

export function countClients(
  doc: ActivityDoc,
  // top limits the human and Markdown views only; data is never truncated.
  opts: { filter?: Filter; entitlement?: number; licence?: Licence; top: number; now?: Date; source?: string },
): Report {
  const f = opts.filter;
  const kept = doc.by_namespace.filter((n) => !f?.exclude.some((re) => re.test(n.namespace)));
  const namespaces: Row[] = kept
    .map((n) => ({
      namespace: n.namespace,
      non_production: !!f?.nonProduction.some((re) => re.test(n.namespace)),
      ...n.counts,
    }))
    .sort((a, b) => b.clients - a.clients || cmp(a.namespace, b.namespace));
  const mounts: MountRow[] = kept
    .flatMap((n) => n.mounts.map((m) => ({ namespace: n.namespace, mount_path: m.mount_path, mount_type: m.mount_type, ...m.counts })))
    .sort((a, b) => b.clients - a.clients || cmp(a.namespace, b.namespace) || cmp(a.mount_path, b.mount_path));
  const reconciliation = kept
    .filter((n) => n.mounts.length > 0)
    .map((n) => {
      const s = n.mounts.reduce((t, m) => t + m.counts.clients, 0);
      return { namespace: n.namespace, namespace_clients: n.counts.clients, mounts_clients_sum: s, delta: s - n.counts.clients, mounts: n.mounts.length };
    })
    .filter((r) => r.delta !== 0)
    .sort((a, b) => cmp(a.namespace, b.namespace));
  const months = [...doc.months].sort((a, b) => cmp(a.timestamp, b.timestamp));

  const reported = doc.total;
  const allSummed = doc.by_namespace.reduce((t, n) => t + n.counts.clients, 0);
  const kinds = (c: Counts) => `${c.entity_clients} entity, ${c.non_entity_clients} non-entity, ${c.acme_clients} ACME, ${c.secret_syncs} secret sync`;
  const filtered = sum(namespaces);
  const findings: Finding[] = [{
    id: 'consumption.total', subject: 'report', severity: 'info', title: 'Clients',
    detail: f
      ? `${plural(reported.clients, 'client')} reported by Vault (unfiltered); ${filtered.clients} after filter (${kinds(filtered)})`
      : `${plural(reported.clients, 'client')} (${kinds(reported)})`,
    evidence: f ? { ...reported, filtered_clients: filtered.clients } : { ...reported },
  }];
  if (reported.clients !== allSummed) {
    findings.push({
      id: 'consumption.total_mismatch', subject: 'report', severity: 'warn',
      title: 'Reported total differs from the sum of namespaces',
      detail: `The export reports ${plural(reported.clients, 'client')}; its namespaces sum to ${allSummed}.`,
      evidence: { reported: reported.clients, summed: allSummed },
    });
  }
  // Vault's months and its deduplicated total come from one answer; a month above the total means they disagree.
  for (const m of months.filter((x) => x.clients > reported.clients)) {
    const month = m.timestamp.slice(0, 7);
    findings.push({
      id: 'consumption.month_over_total', subject: 'report', severity: 'warn',
      title: 'A month shows more clients than the window total',
      detail: `${month} shows ${plural(m.clients, 'client')}; the window total is ${reported.clients}.`,
      evidence: { month, month_clients: m.clients, total: reported.clients },
    });
  }
  findings.push(...numericStrings([doc]));
  for (const r of reconciliation) {
    findings.push({
      id: 'consumption.mount_delta', subject: 'report', severity: 'warn',
      title: 'Mounts do not add up to the namespace count',
      detail: `Namespace ${r.namespace} reports ${plural(r.namespace_clients, 'client')}; its ${plural(r.mounts, 'mount')} sum to ${r.mounts_clients_sum}.`,
      evidence: { namespace: r.namespace, namespace_clients: r.namespace_clients, mounts_clients_sum: r.mounts_clients_sum, delta: r.delta },
    });
  }
  let entitlement: { limit: number; value: number; status: 'under' | 'exact' | 'over'; by: number } | undefined;
  if (opts.entitlement !== undefined) {
    const value = reported.clients;
    const by = Math.abs(opts.entitlement - value);
    const status = value < opts.entitlement ? 'under' : value > opts.entitlement ? 'over' : 'exact';
    entitlement = { limit: opts.entitlement, value, status, by };
    findings.push({
      id: 'consumption.entitlement', subject: 'report',
      severity: status === 'under' ? 'ok' : status === 'exact' ? 'warn' : 'fail',
      title: `Clients are ${status} the entitlement`,
      detail: `${plural(value, 'client')} against an entitlement of ${opts.entitlement} (${status}, by ${by}).`,
      evidence: { limit: opts.entitlement, value, status, by },
    });
  }
  // The licence bundle counts per calendar month; the export's month rows are the same months, counted by the same Vault.
  const licence = opts.licence ? licenceRows(opts.licence, months) : undefined;
  const snapAt = licence ? `${licence.snapshot_at.slice(0, 16).replace('T', ' ')} UTC` : '';
  for (const l of licence?.months ?? []) {
    const label = l.which === 'current_month' ? 'this month so far' : 'last month, complete';
    findings.push({
      id: `consumption.licence_${l.which}`, subject: 'report',
      severity: l.export === null ? 'info' : l.status === 'match' ? 'ok' : 'warn',
      title: l.export === null ? 'Licence month not in the export' : l.status === 'match' ? 'Licence figure matches the export' : 'Licence figure differs from the export',
      detail: l.export === null
        ? `Licence figure for ${l.month} (${label}): ${plural(l.licence, 'client')}; the export has no ${l.month} row.`
        : `Licence figure for ${l.month} (${label}): ${plural(l.licence, 'client')}; the export's ${l.month} row: ${l.export}${l.status === 'match' ? '' : ` (${l.delta > 0 ? '+' : ''}${l.delta}; the bundle's snapshot is from ${snapAt})`}.`,
      evidence: { month: l.month, licence: l.licence, export: l.export, delta: l.delta, snapshot_at: licence!.snapshot_at },
      // Vault takes a snapshot at most once a day (and one at first start), so a bundle can predate the activity it is compared with.
      ...(l.status === 'differs' ? { hint: 'compare a bundle and an export taken after the same activity: Vault snapshots at most once a day, and this month is an estimate until it closes' } : {}),
    });
  }

  const data = {
    period: { start: doc.start_time, end: doc.end_time },
    ...(f ? { filter: { exclude: f.exclude.map((re) => re.source).sort(cmp), non_production: f.nonProduction.map((re) => re.source).sort(cmp) } } : {}),
    totals: { reported, summed_namespaces: filtered, summed_mounts: sum(mounts) },
    namespaces, mounts, reconciliation, months,
    ...(entitlement ? { entitlement } : {}),
    ...(licence ? { licence } : {}),
  };
  return makeReport('consumption.count', { source: opts.source ?? `${doc.start_time}..${doc.end_time}` }, findings, data, opts.now);
}

type LicenceRow = { which: 'current_month' | 'previous_month'; month: string; licence: number; export: number | null; delta: number; status: 'match' | 'differs' | 'missing' };

function licenceRows(l: Licence, months: ActivityDoc['months']) {
  const row = (which: LicenceRow['which'], m: LicenceMonth): LicenceRow => {
    const e = months.find((x) => x.timestamp.slice(0, 7) === m.month);
    const exp = e ? e.clients : null;
    const delta = exp === null ? 0 : m.clients - exp;
    return { which, month: m.month, licence: m.clients, export: exp, delta, status: exp === null ? 'missing' : delta === 0 ? 'match' : 'differs' };
  };
  return {
    snapshot_at: l.snapshot_at, product_version: l.product_version, snapshots: l.snapshots,
    current_month: l.current_month, previous_month: l.previous_month,
    months: [row('previous_month', l.previous_month), row('current_month', l.current_month)],
  };
}

export function diffClients(
  oldDoc: ActivityDoc,
  newDoc: ActivityDoc,
  // top limits top_up and top_down only; namespaces is complete.
  opts: { filter?: Filter; top: number; oldSource?: string; newSource?: string; now?: Date },
): Report {
  const f = opts.filter;
  const keep = (d: ActivityDoc) => new Map(d.by_namespace.filter((n) => !f?.exclude.some((re) => re.test(n.namespace))).map((n) => [n.namespace, n]));
  const o = keep(oldDoc);
  const n = keep(newDoc);
  const namespaces = [...new Set([...o.keys(), ...n.keys()])].map((ns) => {
    const a = o.get(ns);
    const b = n.get(ns);
    return {
      namespace: ns,
      old_clients: a?.counts.clients ?? 0,
      new_clients: b?.counts.clients ?? 0,
      delta_clients: (b?.counts.clients ?? 0) - (a?.counts.clients ?? 0),
      old_mounts: a?.mounts.length ?? 0,
      new_mounts: b?.mounts.length ?? 0,
      delta_mounts: (b?.mounts.length ?? 0) - (a?.mounts.length ?? 0),
      non_production: !!f?.nonProduction.some((re) => re.test(ns)),
    };
  }).sort((x, y) => Math.abs(y.delta_clients) - Math.abs(x.delta_clients) || cmp(x.namespace, y.namespace));
  const oldTotal = namespaces.reduce((t, r) => t + r.old_clients, 0);
  const newTotal = namespaces.reduce((t, r) => t + r.new_clients, 0);
  const delta = newTotal - oldTotal;
  const summary = {
    old_clients: oldTotal, new_clients: newTotal, delta,
    pct_change: oldTotal === 0 ? null : Math.round((delta / oldTotal) * 10000) / 100,
  };
  const top_up = namespaces.filter((r) => r.delta_clients > 0).slice(0, opts.top).map((r) => r.namespace);
  const top_down = namespaces.filter((r) => r.delta_clients < 0).slice(0, opts.top).map((r) => r.namespace);
  const movers = namespaces.filter((r) => r.non_production && r.delta_clients !== 0);
  const non_production_movers = movers.map((r) => r.namespace).sort(cmp);

  const findings: Finding[] = [{
    id: 'consumption.diff_summary', subject: 'report', severity: 'info',
    title: 'Client change between the two exports',
    detail: `${plural(oldTotal, 'client')} before, ${newTotal} after (${delta >= 0 ? '+' : ''}${delta}${summary.pct_change === null ? '' : `, ${summary.pct_change > 0 ? '+' : ''}${summary.pct_change}%`}).`,
    evidence: { old_clients: oldTotal, new_clients: newTotal, delta, pct_change: summary.pct_change },
  }, ...numericStrings([oldDoc, newDoc])];
  for (const r of movers) {
    findings.push({
      id: 'consumption.non_production_mover', subject: 'report', severity: 'warn',
      title: 'A non-production namespace changed its client count',
      detail: `Non-production namespace ${r.namespace} went from ${r.old_clients} to ${plural(r.new_clients, 'client')}.`,
      evidence: { namespace: r.namespace, old_clients: r.old_clients, new_clients: r.new_clients, delta: r.delta_clients },
    });
  }
  const src = (d: ActivityDoc) => `${d.start_time}..${d.end_time}`;
  return makeReport('consumption.diff', { old: opts.oldSource ?? src(oldDoc), new: opts.newSource ?? src(newDoc) }, findings,
    {
      summary, namespaces, top_up, top_down, non_production_movers,
      old_period: { start: oldDoc.start_time, end: oldDoc.end_time },
      new_period: { start: newDoc.start_time, end: newDoc.end_time },
    }, opts.now);
}

const prefixOf = (ns: string): string => {
  if (ns === 'root') return 'root';
  // Vault names a deleted namespace `deleted namespace "<id>"`; a real namespace such as deleted_audit/ keeps its own prefix.
  if (ns.startsWith('deleted namespace')) return 'deleted namespace';
  return `${ns.split('/')[0]}/`;
};

const pattern = (prefix: string): string => `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;

export function namespacePrefixes(
  doc: ActivityDoc,
  opts: { suggestThresholdPct: number; filter?: Filter; source?: string; now?: Date },
): Report {
  const groups = new Map<string, { namespaces_count: number; clients_sum: number }>();
  for (const n of doc.by_namespace) {
    const p = prefixOf(n.namespace);
    const g = groups.get(p) ?? { namespaces_count: 0, clients_sum: 0 };
    g.namespaces_count += 1;
    g.clients_sum += n.counts.clients;
    groups.set(p, g);
  }
  const total = [...groups.values()].reduce((t, g) => t + g.clients_sum, 0);
  const prefixes = [...groups].map(([prefix, g]) => ({ prefix, ...g, share_of_total: total === 0 ? 0 : g.clients_sum / total }))
    .sort((a, b) => b.clients_sum - a.clients_sum || cmp(a.prefix, b.prefix));
  const suggested_excludes = total === 0 ? [] : prefixes
    .filter((p) => p.prefix !== 'root' && p.clients_sum * 100 <= opts.suggestThresholdPct * total && !opts.filter?.exclude.some((re) => re.test(p.prefix)))
    .map((p) => pattern(p.prefix))
    .sort(cmp);
  const findings: Finding[] = [...numericStrings([doc]), ...prefixes
    .filter((p) => suggested_excludes.includes(pattern(p.prefix)))
    .map((p) => ({
      id: 'consumption.suggested_exclude', subject: 'report', severity: 'info' as const,
      title: 'Small prefix, candidate for an exclude pattern',
      detail: `${p.prefix} holds ${plural(p.clients_sum, 'client')} (${(p.share_of_total * 100).toFixed(2)}% of the total).`,
      evidence: { prefix: p.prefix, clients_sum: p.clients_sum, namespaces_count: p.namespaces_count },
    }))];
  return makeReport('consumption.namespaces', { source: opts.source ?? `${doc.start_time}..${doc.end_time}` }, findings, { period: { start: doc.start_time, end: doc.end_time }, prefixes, suggested_excludes }, opts.now);
}
