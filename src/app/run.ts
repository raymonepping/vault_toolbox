// Service layer: one function per command, plain typed options in, rendered files out.
// The CLI and a later HTTP API both call these; nothing here parses argv or prints.
import { readFileSync } from 'node:fs';
import { parseFilter } from '../activity/filter.ts';
import { InputError, normalizeActivity } from '../activity/normalize.ts';
import type { Filter } from '../activity/filter.ts';
import type { ActivityDoc } from '../activity/normalize.ts';
import { parseUtilization } from '../activity/utilization.ts';
import type { Licence } from '../activity/utilization.ts';
import { loadConfig, UsageError } from '../config.ts';
import { exitCode, makeReport } from '../contract.ts';
import type { Report } from '../contract.ts';
import type { Config } from '../config.ts';
import { renderReportFiles } from '../io/write.ts';
import { countClients, diffClients, namespacePrefixes } from '../instruments/consumption.ts';
import { runClients } from '../instruments/clients.ts';
import { runDoctor } from '../instruments/doctor.ts';
import { VaultClient } from '../vault/client.ts';

export interface CommandResult {
  report: Report;
  /** File name stem of the report outputs (`<base>.json`, `<base>-*.csv`, `<base>.md`). */
  base: string;
  exitCode: 0 | 1;
  /** Rendered outputs in memory, keyed by file name. */
  files: Record<string, string>;
}

type Rows = Record<string, Array<Record<string, unknown>>>;
type Locale = 'en' | 'eu';

function finish(base: string, report: Report, csv: Rows, locale: Locale, top: number, extra: Record<string, string> = {}): CommandResult {
  return { report, base, exitCode: exitCode(report), files: { ...renderReportFiles(base, report, { markdown: true, csv, locale, top }), ...extra } };
}

/** A file path, or an already parsed JSON value with a display name. */
export type Input = string | { raw: unknown; name: string };

function readJson(input: Input): { raw: unknown; name: string } {
  if (typeof input !== 'string') return input;
  let text: string;
  try {
    text = readFileSync(input, 'utf8');
  } catch (e) {
    throw new InputError(`${input}: cannot read (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  try {
    return { raw: JSON.parse(text), name: input };
  } catch {
    // The parser message quotes the input: never echo it.
    throw new InputError(`${input}: not valid JSON`);
  }
}

export function readDoc(input: Input): ActivityDoc {
  const { raw, name } = readJson(input);
  return normalizeActivity(raw, name);
}

export function readFilter(input: Input): Filter {
  const { raw, name } = readJson(input);
  return parseFilter(raw, name);
}

// The bundle file may hold JSON or the bare base64 bundle, so it is read as text first.
export function readUtilization(input: Input): Licence {
  if (typeof input !== 'string') return parseUtilization(input.raw, input.name);
  let text: string;
  try {
    text = readFileSync(input, 'utf8');
  } catch (e) {
    throw new InputError(`${input}: cannot read (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  let raw: unknown = text;
  try { raw = JSON.parse(text); } catch { /* not JSON: base64 text, checked by the parser */ }
  return parseUtilization(raw, input);
}

const nameOf = (i: Input): string => (typeof i === 'string' ? i : i.name);

const need = (cmd: string, name: string, v: Input | undefined): Input => {
  if (!v) throw new UsageError(`${cmd}: --${name} is required`);
  return v;
};

// A token file others can read is said in the report itself, so CLI, Markdown and UI all show it. Path only, never content.
function tokenFileNote(report: Report, cfg: Config, env: NodeJS.ProcessEnv, now: Date, shown?: string): Report {
  if (!cfg.tokenFileOpen) return report;
  const path = shown ?? env.VAULT_TOKEN_FILE!;
  const f = {
    id: `${report.instrument}.token_file_mode`, subject: 'report', severity: 'info' as const, title: 'Token file permissions',
    detail: `token file ${path} is readable by group or others`, evidence: { path }, hint: `chmod 600 ${path}`,
  };
  return makeReport(report.kind, report.target, [...report.findings, f], report.data, now);
}

export async function runDoctorCommand(o: { env: NodeJS.ProcessEnv; addr?: string[]; namespace?: string; timeout?: string; tokenPath?: string; now: Date }): Promise<CommandResult> {
  const cfg = loadConfig(o.env, { addr: o.addr, namespace: o.namespace, timeout: o.timeout });
  const report = await runDoctor(cfg.addrs.map((a) => new VaultClient(a, cfg)), { now: o.now, noToken: !cfg.token });
  return finish('doctor', tokenFileNote(report, cfg, o.env, o.now, o.tokenPath), {}, 'en', 10);
}

export interface CountOpts { file?: Input; filter?: Input; entitlement?: number; utilization?: Input; top: number; csvLocale: Locale; now: Date }

export async function runConsumptionCount(o: CountOpts): Promise<CommandResult> {
  const file = need('consumption count', 'file', o.file);
  const doc = readDoc(file);
  const filter = o.filter ? readFilter(o.filter) : undefined;
  const licence = o.utilization ? readUtilization(o.utilization) : undefined;
  const report = countClients(doc, { filter, entitlement: o.entitlement, licence, top: o.top, now: o.now, source: nameOf(file) });
  const d = report.data as Rows;
  return finish('consumption-count', report, { namespaces: d.namespaces!, mounts: d.mounts!, months: d.months! }, o.csvLocale, o.top);
}

export async function runConsumptionDiff(o: { old?: Input; new?: Input; filter?: Input; top: number; csvLocale: Locale; now: Date }): Promise<CommandResult> {
  const oldF = need('consumption diff', 'old', o.old);
  const newF = need('consumption diff', 'new', o.new);
  const [od, nd] = [readDoc(oldF), readDoc(newF)];
  const filter = o.filter ? readFilter(o.filter) : undefined;
  const report = diffClients(od, nd, { filter, top: o.top, now: o.now, oldSource: nameOf(oldF), newSource: nameOf(newF) });
  return finish('consumption-diff', report, { namespaces: (report.data as { namespaces: Rows[string] }).namespaces }, o.csvLocale, o.top);
}

export async function runConsumptionNamespaces(o: { file?: Input; filter?: Input; suggestThresholdPct: number; now: Date }): Promise<CommandResult> {
  const file = need('consumption namespaces', 'file', o.file);
  const doc = readDoc(file);
  const filter = o.filter ? readFilter(o.filter) : undefined;
  const report = namespacePrefixes(doc, { suggestThresholdPct: o.suggestThresholdPct, filter, now: o.now, source: nameOf(file) });
  return finish('consumption-namespaces', report, { prefixes: (report.data as { prefixes: Rows[string] }).prefixes }, 'en', 10);
}

// Default window: the last 12 full calendar months before now, UTC.
export function defaultWindow(now: Date): { start: string; end: string } {
  const [y, m] = [now.getUTCFullYear(), now.getUTCMonth()];
  return { start: iso(new Date(Date.UTC(y, m - 12, 1))), end: iso(new Date(Date.UTC(y, m, 1) - 1000)) };
}
const iso = (d: Date): string => d.toISOString().replace('.000Z', 'Z');

// Date-only is read as UTC (end: the last second of that day); a date-time needs Z or an offset, never the host zone.
export function parseWhen(name: 'start' | 'end', v: string): string {
  const bad = () => new UsageError(`--${name} must be YYYY-MM-DD or an ISO 8601 time with Z or +hh:mm: ${v}`);
  let t: number;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    t = Date.parse(`${v}T${name === 'start' ? '00:00:00' : '23:59:59'}Z`);
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v)) {
    t = Date.parse(v);
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(v)) {
    throw new UsageError(`--${name} needs a zone (Z or +hh:mm): ${v}`);
  } else {
    throw bad();
  }
  if (Number.isNaN(t)) throw bad();
  return iso(new Date(t));
}

export interface ClientsOpts {
  env: NodeJS.ProcessEnv; addr?: string[]; namespace?: string; timeout?: string; tokenPath?: string;
  start?: string; end?: string; filter?: Input; entitlement?: number; top: number; csvLocale: Locale; now: Date;
}

export async function runClientsCommand(o: ClientsOpts): Promise<CommandResult> {
  const win = defaultWindow(o.now);
  const start = o.start === undefined ? win.start : parseWhen('start', o.start);
  const end = o.end === undefined ? win.end : parseWhen('end', o.end);
  if (Date.parse(start) >= Date.parse(end)) throw new UsageError('--start must be before --end');
  const cfg = loadConfig(o.env, { addr: o.addr, namespace: o.namespace, timeout: o.timeout });
  if (!cfg.token) throw new UsageError('clients needs a token (VAULT_TOKEN_FILE)');
  const filter = o.filter ? readFilter(o.filter) : undefined;
  const res = await runClients(new VaultClient(cfg.addrs[0]!, cfg), { start, end, filter, entitlement: o.entitlement, top: o.top, now: o.now, timeoutMs: cfg.timeoutMs });
  const report = tokenFileNote(res.report, cfg, o.env, o.now, o.tokenPath);
  const d = report.data as Rows;
  const extra = res.export ? { [`activity-${start.slice(0, 10)}_${end.slice(0, 10)}.json`]: JSON.stringify(res.export, null, 2) + '\n' } : {};
  return finish('clients', report, { namespaces: d.namespaces!, mounts: d.mounts!, months: d.months! }, o.csvLocale, o.top, extra);
}
