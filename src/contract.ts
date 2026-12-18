import { readFileSync } from 'node:fs';

export type Severity = 'ok' | 'info' | 'warn' | 'fail';
export type Evidence = Record<string, string | number | boolean | null>;

export type ReportKind = 'doctor' | 'clients' | 'consumption.count' | 'consumption.diff' | 'consumption.namespaces';

export interface Finding {
  /** `<instrument>.<check>`, check in snake_case: doctor.cluster_active, clients.activity_log. */
  id: string;
  /** Exactly one of: a node address (https://host:port), `cluster:<cluster_name>`, or `report` (the whole report). */
  subject: string;
  title: string;
  severity: Severity;
  detail: string;
  evidence: Evidence;
  hint?: string;
}

export interface Report {
  tool: 'vault_toolbox';
  version: string;
  /** Names the shape of `data`; renderers and API clients switch on it. */
  kind: ReportKind;
  instrument: 'doctor' | 'clients' | 'consumption';
  target: Record<string, string>;
  generated_at: string;
  findings: Finding[];
  data: unknown;
}

export const SEVERITY_ORDER: Record<Severity, number> = { ok: 0, info: 1, warn: 2, fail: 3 };

export const VERSION: string = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function makeReport(
  kind: ReportKind,
  target: Record<string, string>,
  findings: Finding[],
  data: unknown,
  now: Date = new Date(),
): Report {
  const sorted = [...findings].sort((a, b) => cmp(a.subject, b.subject) || cmp(a.id, b.id) || cmp(a.detail, b.detail));
  return {
    tool: 'vault_toolbox',
    version: VERSION,
    kind,
    instrument: kind.split('.')[0] as Report['instrument'],
    target,
    generated_at: now.toISOString(),
    findings: sorted,
    data,
  };
}

export function exitCode(report: Report): 0 | 1 {
  return report.findings.some((f) => f.severity === 'fail') ? 1 : 0;
}

// "1 client", "2 clients": every count in finding text goes through this.
export const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
