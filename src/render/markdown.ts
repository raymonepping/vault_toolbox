import type { Report } from '../contract.ts';

type Row = Record<string, unknown>;
const cellText = (v: unknown): string =>
  (v === null || v === undefined ? '' : String(v)).replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
const table = (cols: Array<[string, string]>, rows: Row[]): string =>
  rows.length === 0
    ? '_none_\n'
    : [`| ${cols.map((c) => c[1]).join(' | ')} |`, `|${cols.map(() => ' --- ').join('|')}|`,
        ...rows.map((r) => `| ${cols.map((c) => cellText(r[c[0]])).join(' | ')} |`)].join('\n') + '\n';
const list = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);
const COUNT_COLS: Array<[string, string]> = [['clients', 'Clients'], ['entity_clients', 'Entity'], ['non_entity_clients', 'Non-entity'], ['acme_clients', 'ACME'], ['secret_syncs', 'Syncs']];

function dataSections(report: Report, top: number): Array<[string, string]> {
  const d = (report.data ?? {}) as Row;
  const out: Array<[string, string]> = [];
  if (report.kind === 'doctor') {
    out.push(['Nodes', table([['addr', 'Address'], ['mode', 'Mode'], ['version', 'Version'], ['enterprise', 'Enterprise'], ['sealed', 'Sealed'], ['seal_type', 'Seal'], ['cluster_name', 'Cluster'], ['skew_s', 'Skew (s)']], list(d.nodes))]);
  } else if (report.kind === 'consumption.namespaces') {
    out.push(['Prefixes', table([['prefix', 'Prefix'], ['namespaces_count', 'Namespaces'], ['clients_sum', 'Clients'], ['share_of_total', 'Share']], list(d.prefixes))]);
    out.push(['Suggested excludes', table([['pattern', 'Pattern']], ((d.suggested_excludes as string[]) ?? []).map((pattern) => ({ pattern })))]);
  } else if (report.kind === 'consumption.diff') {
    const s = d.summary as Row;
    const ns = list(d.namespaces);
    const pick = (names: unknown) => ((names as string[]) ?? []).map((n) => ns.find((r) => r.namespace === n)).filter((r): r is Row => !!r);
    const cols: Array<[string, string]> = [['namespace', 'Namespace'], ['old_clients', 'Old'], ['new_clients', 'New'], ['delta_clients', 'Delta']];
    out.push(['Summary', table([['old_clients', 'Old'], ['new_clients', 'New'], ['delta', 'Delta'], ['pct_change', 'Change %']], [s])]);
    out.push([`Top ${top} up`, table(cols, pick(d.top_up).slice(0, top))]);
    out.push([`Top ${top} down`, table(cols, pick(d.top_down).slice(0, top))]);
    out.push(['Non-production movers', table(cols, pick(d.non_production_movers))]);
  } else {
    out.push([`Namespaces (top ${top})`, table([['namespace', 'Namespace'], ['non_production', 'Non-prod'], ...COUNT_COLS], list(d.namespaces).slice(0, top))]);
    out.push([`Mounts (top ${top})`, table([['namespace', 'Namespace'], ['mount_path', 'Mount'], ['mount_type', 'Type'], ...COUNT_COLS], list(d.mounts).slice(0, top))]);
    out.push(['Reconciliation', table([['namespace', 'Namespace'], ['namespace_clients', 'Namespace clients'], ['mounts_clients_sum', 'Mounts sum'], ['delta', 'Delta'], ['mounts', 'Mounts']], list(d.reconciliation))]);
    out.push(['Months', table([['timestamp', 'Month'], ['clients', 'Clients'], ['new_clients', 'New']], list(d.months))]);
    if (d.entitlement) out.push(['Entitlement', table([['limit', 'Limit'], ['value', 'Clients'], ['status', 'Status'], ['by', 'By']], [d.entitlement as Row])]);
  }
  return out;
}

export function toMarkdown(report: Report, opts: { top: number }): string {
  const target = Object.entries(report.target).map(([k, v]) => `- ${k}: ${cellText(v)}`);
  const parts = [
    `# vault_toolbox ${report.instrument}\n`,
    [`- tool: ${report.tool} ${report.version}`, `- instrument: ${report.instrument}`, ...target, `- generated_at: ${report.generated_at}`].join('\n') + '\n',
    '## Findings\n',
    table([['severity', 'Severity'], ['subject', 'Subject'], ['title', 'Title'], ['detail', 'Detail']], report.findings as unknown as Row[]),
    ...dataSections(report, opts.top).flatMap(([h, t]) => [`## ${h}\n`, t]),
  ];
  return parts.join('\n');
}
