// Markdown for the consumption reports, written to be handed to the person who sent the export:
// what was counted first, in sentences, then the tables, then how it was counted. The JSON keeps every finding.
import { basename } from 'node:path';
import type { Report } from '../contract.ts';

type Row = Record<string, unknown>;
const esc = (v: unknown): string =>
  (v === null || v === undefined ? '' : String(v)).replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
const code = (v: unknown): string => `\`${String(v).replaceAll('`', "'")}\``;
// A file name, never the folder it sat in on this machine.
const file = (v: unknown): string => code(basename(String(v ?? 'unknown')));
const table = (cols: Array<[string, string, ((v: unknown) => string)?]>, rows: Row[]): string =>
  [`| ${cols.map((c) => c[1]).join(' | ')} |`, `|${cols.map(() => ' --- ').join('|')}|`,
    ...rows.map((r) => `| ${cols.map(([k, , f]) => esc(f ? f(r[k]) : r[k])).join(' | ')} |`)].join('\n');
const list = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);
const day = (v: unknown): string => String(v ?? '').slice(0, 10);
const period = (p: unknown): string => { const x = (p ?? {}) as Row; return `${day(x.start)} to ${day(x.end)}`; };
const n = (v: unknown, noun: string): string => `${v} ${noun}${Number(v) === 1 ? '' : 's'}`;
const yes = (v: unknown): string => (v === true ? 'yes' : '');
const signed = (v: number): string => `${v > 0 ? '+' : ''}${v}`;
const topOf = (rows: Row[], top: number, what: string) =>
  rows.length > top ? `The ${top} largest of ${rows.length} ${what}; the CSV files hold all of them.\n\n` : '';
const COUNTS: Array<[string, string]> = [['clients', 'Clients'], ['entity_clients', 'Entity'], ['non_entity_clients', 'Non-entity'], ['acme_clients', 'ACME'], ['secret_syncs', 'Secret syncs']];

function points(report: Report, clean: string): string {
  const hits = report.findings.filter((f) => f.severity === 'warn' || f.severity === 'fail');
  return hits.length ? hits.map((f) => `- ${f.detail}`).join('\n') : clean;
}
function footer(report: Report, lines: string[]): string {
  const at = report.generated_at.slice(0, 16).replace('T', ' ');
  return [...lines, `- Made with ${report.tool} ${report.version} on ${at} UTC. It read the export only, with no access to Vault.`].join('\n');
}

function count(report: Report, top: number): string[] {
  const d = (report.data ?? {}) as Row;
  const t = ((d.totals as Row)?.reported ?? {}) as Row;
  const kept = ((d.totals as Row)?.summed_namespaces ?? {}) as Row;
  const filter = d.filter as { exclude: string[]; non_production: string[] } | undefined;
  const p = d.period as Row | undefined;
  const span = p ? `between ${day(p.start)} and ${day(p.end)}` : 'in this export';
  const kinds = (c: Row) => `${c.entity_clients} entity, ${c.non_entity_clients} non-entity, ${c.acme_clients} ACME and ${c.secret_syncs} secret sync`;
  const intro = [`${n(t.clients, 'client')} ${span}: ${kinds(t)}.`];
  if (filter?.exclude.length) intro.push(`Leaving out namespaces that match ${filter.exclude.map(code).join(', ')} leaves ${n(kept.clients, 'client')}: ${kinds(kept)}.`);
  const e = d.entitlement as Row | undefined;
  if (e) intro.push(`Against an entitlement of ${n(e.limit, 'client')}, that is ${e.status === 'exact' ? 'exactly at it' : `${e.by} ${e.status === 'under' ? 'under' : 'over'} it`}.`);
  const lic = d.licence as Row | undefined;
  const lm = list(lic?.months);
  if (lic) {
    const off = lm.filter((m) => m.status === 'differs');
    intro.push(off.length
      ? `The licence utilization bundle differs from the export for ${off.map((m) => m.month).join(' and ')}.`
      : `The licence utilization bundle agrees with the export for every month both cover.`);
  }
  const ns = list(d.namespaces), mounts = list(d.mounts), months = list(d.months), rec = list(d.reconciliation);
  const nonProd = filter?.non_production.length ? [['non_production', 'Non-production', yes] as [string, string, (v: unknown) => string]] : [];
  return [
    '# Vault client consumption', intro.join(' '),
    '## Points to check', points(report, 'None: the total, the namespaces and the months agree.'),
    '## Namespaces', topOf(ns, top, 'namespaces') + table([['namespace', 'Namespace'], ...COUNTS, ...nonProd], ns.slice(0, top)),
    '## Mounts', 'The auth method or secrets engine each client used.\n\n' + topOf(mounts, top, 'mounts')
      + table([['namespace', 'Namespace'], ['mount_path', 'Mount'], ['mount_type', 'Type'], ...COUNTS], mounts.slice(0, top)),
    '## Months', months.length ? table([['timestamp', 'Month', (v) => String(v).slice(0, 7)], ['clients', 'Clients'], ['new_clients', 'New clients']], months) : 'Vault gave no month rows for this period.',
    ...(lic ? ['## Licence figure', `The client counts in the licence utilization bundle (snapshot ${String(lic.snapshot_at).slice(0, 16).replace('T', ' ')} UTC${lic.product_version ? `, Vault ${lic.product_version}` : ''}), next to the export's month rows. The current month is Vault's estimate until the month closes.\n\n`
      + table([['month', 'Month'], ['which', 'Bundle figure', (v) => (v === 'current_month' ? 'this month so far' : 'last month, complete')], ['licence', 'Licence clients'], ['export', 'Export clients', (v) => (v === null ? 'no row' : String(v))], ['status', 'Status']], lm)] : []),
    '## Reconciliation', rec.length
      ? 'Namespaces whose mounts do not add up to the namespace total. Vault counts both; this report does not pick one.\n\n'
        + table([['namespace', 'Namespace'], ['namespace_clients', 'Namespace clients'], ['mounts_clients_sum', 'Mounts sum'], ['delta', 'Delta'], ['mounts', 'Mounts']], rec)
      : 'Every namespace total equals the sum of its mounts.',
    '## How this was counted', footer(report, [
      `- Source: the activity export ${file(report.target.source)}, as Vault wrote it.`,
      ...(lic ? ['- The licence figures come from the utilization bundle; its licence and customer ids were not read into this report.'] : []),
      '- A client is counted once in the period. Entity clients are Vault identities (people and applications that sign in); non-entity clients are tokens without an identity, counted once per namespace and set of policies.',
      ...(filter?.non_production.length ? [`- Non-production: namespaces that match ${filter.non_production.map(code).join(', ')}.`] : []),
    ]),
  ];
}

function diff(report: Report, top: number): string[] {
  const d = (report.data ?? {}) as Row;
  const s = (d.summary ?? {}) as Row;
  const ns = list(d.namespaces);
  const pick = (names: unknown) => ((names as string[]) ?? []).map((x) => ns.find((r) => r.namespace === x)).filter((r): r is Row => !!r);
  const cols: Array<[string, string, ((v: unknown) => string)?]> = [['namespace', 'Namespace'], ['old_clients', 'Before'], ['new_clients', 'After'], ['delta_clients', 'Change', (v) => signed(Number(v))]];
  const pct = s.pct_change === null || s.pct_change === undefined ? '' : `, ${signed(Number(s.pct_change))}%`;
  const section = (rows: Row[], none: string) => (rows.length ? table(cols, rows) : none);
  return [
    '# Vault client consumption, two periods compared',
    `Clients went from ${s.old_clients} (${period(d.old_period)}) to ${s.new_clients} (${period(d.new_period)}): ${signed(Number(s.delta))}${pct}.`,
    '## Points to check', points(report, 'None.'),
    `## Largest increases`, section(pick(d.top_up).slice(0, top), 'No namespace grew.'),
    `## Largest decreases`, section(pick(d.top_down).slice(0, top), 'No namespace shrank.'),
    '## Non-production namespaces that changed', section(pick(d.non_production_movers), 'None.'),
    '## How this was compared', footer(report, [
      `- Before: ${file(report.target.old)}. After: ${file(report.target.new)}.`,
      '- Each namespace is compared by name; one that exists in only one export counts 0 in the other.',
    ]),
  ];
}

function namespaces(report: Report): string[] {
  const d = (report.data ?? {}) as Row;
  const pre = list(d.prefixes);
  const total = pre.reduce((t, r) => t + Number(r.clients_sum), 0);
  const ex = (d.suggested_excludes as string[] | undefined) ?? [];
  return [
    '# Vault namespaces by prefix',
    `${n(total, 'client')} ${d.period ? `between ${period(d.period).replace(' to ', ' and ')} ` : ''}in ${n(pre.reduce((t, r) => t + Number(r.namespaces_count), 0), 'namespace')}, under ${pre.length} top-level ${pre.length === 1 ? 'prefix' : 'prefixes'}.`,
    '## Prefixes', table([['prefix', 'Prefix'], ['namespaces_count', 'Namespaces'], ['clients_sum', 'Clients'], ['share_of_total', 'Share', (v) => `${(Number(v) * 100).toFixed(1)}%`]], pre),
    '## Suggested excludes', ex.length ? `Small prefixes, candidates for a filter that leaves them out:\n\n${ex.map((x) => `- ${code(x)}`).join('\n')}` : 'None.',
    '## How this was grouped', footer(report, [`- Source: the activity export ${file(report.target.source)}, as Vault wrote it.`]),
  ];
}

export function toHandover(report: Report, top: number): string {
  const parts = report.kind === 'consumption.diff' ? diff(report, top) : report.kind === 'consumption.namespaces' ? namespaces(report) : count(report, top);
  return parts.map((p) => `${p}\n`).join('\n');
}
