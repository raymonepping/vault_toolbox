// `vtbx check`: doctor, clients (this month, last 12 months) and a consumption count on each export, in one run.
import { lstat, readdir, rm } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { InputError } from '../activity/normalize.ts';
import { targetEnv, tokenState } from '../api/targets.ts';
import type { Target } from '../api/targets.ts';
import { loadConfig, UsageError } from '../config.ts';
import { exitCode, plural } from '../contract.ts';
import type { Report } from '../contract.ts';
import { renderReportFiles, writeFiles } from '../io/write.ts';
import { defaultWindow, runClientsCommand, runConsumptionCount, runDoctorCommand } from './run.ts';
import type { CommandResult } from './run.ts';

const iso = (d: Date): string => d.toISOString().replace('.000Z', 'Z');
const day = (s: unknown): string => String(s).slice(0, 10);
// The same key loadConfig uses, so a finding's subject matches the target's primary however it was typed.
const key = (a: string): string => { try { const u = new URL(a); return u.origin + u.pathname.replace(/\/+$/, ''); } catch { return a; } };
const REJECTED = 'token rejected (expired or revoked?)';

async function put(dir: string, files: Record<string, string>, base: string): Promise<void> {
  try {
    await writeFiles(dir, files, base);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (typeof code !== 'string') throw e;
    throw new InputError(`${dir}: cannot write (${code})`);
  }
}

const csvs = (base: string): string[] => ['namespaces', 'mounts', 'months'].map((n) => `${base}-${n}.csv`);
const both = (base: string): string[] => [`${base}.json`, `${base}.md`, ...csvs(base)];
// Exactly the names the renderers write, so nothing a user keeps in the folder is ever touched.
const DOCTOR_FILES = new Set(['doctor.json', 'doctor.md']);
const WINDOW_FILES = new Set([...both('clients'), ...both('consumption-count')]);
const EXPORT_FILE = /^activity-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.json$/;

// A symlinked report folder could point anywhere: refuse it before anything is removed or written.
async function refuseLink(dir: string): Promise<void> {
  try {
    if ((await lstat(dir)).isSymbolicLink()) throw new InputError(`${dir}: is a symlink, refusing to write reports through it`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && !(e instanceof InputError)) {
      const code = (e as NodeJS.ErrnoException).code;
      if (typeof code !== 'string') throw e;
      throw new InputError(`${dir}: cannot inspect (${code})`);
    }
    if (e instanceof InputError) throw e;
  }
}

// Unlinks the previous run's files by exact name, one level, never following a link.
async function clean(dir: string, names: Set<string>): Promise<void> {
  try {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (!e.isDirectory() && (names.has(e.name) || EXPORT_FILE.test(e.name))) await rm(join(dir, e.name), { force: true });
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return;
    if (typeof code !== 'string') throw e;
    throw new InputError(`${dir}: cannot clean old reports (${code})`);
  }
}

export async function runCheck(o: { target: Target; root: string; env: NodeJS.ProcessEnv; outDir: string; now: Date }): Promise<{ exit: 0 | 1; summary: string[] }> {
  const { target: t, root, now, outDir } = o;
  if (!t.primary) throw new UsageError(`target ${t.id} has no primary address: vtbx add ${t.id} --primary URL ...`);
  // The target's token file wins and is never mixed with $VAULT_TOKEN; targetEnv starts empty, so the env token cannot leak in.
  const fileToken = tokenState(t, root) === 'present';
  const env = targetEnv(t, root);
  if (!fileToken && o.env.VAULT_TOKEN) env.VAULT_TOKEN = o.env.VAULT_TOKEN;
  const hasToken = fileToken || !!env.VAULT_TOKEN;
  const readerHint = `run: vtbx reader ${t.id}`;
  // A config error (missing CA, unreadable token file) is a usage error: exit 2 before anything is deleted or written.
  loadConfig(env, {});
  const reports: Report[] = [];
  // After validation, before any write: a skipped or failed step must not leave the last run's files looking current.
  const wins = ['this-month', 'last-12-months'].map((w) => join(outDir, w));
  for (const d of [outDir, ...wins]) await refuseLink(d);
  await clean(outDir, DOCTOR_FILES);
  for (const d of wins) await clean(d, WINDOW_FILES);
  const lines: string[] = [];
  let needHint = false;
  let rejected = false;

  // A usage or input error inside a step is a summary line, never a crash.
  const step = async (f: () => Promise<CommandResult>): Promise<CommandResult | string> => {
    try { return await f(); } catch (e) {
      if (e instanceof UsageError || e instanceof InputError) return e.message;
      throw e;
    }
  };

  // 1. doctor on every address.
  // Padded like the labels below it ('this month  ', 'reports     '), so the answers line up.
  let head = `${t.id.padEnd(12)} `;
  const d = await step(() => runDoctorCommand({ env, now }));
  if (typeof d === 'string') {
    head += `doctor skipped: ${d}`;
  } else {
    // A rejected token (403/412) is a stale credential, not a sick cluster: a warn with the way to mint a fresh one,
    // and the clients steps on primary are skipped. An unreachable node or a 5xx keeps its own fail and hint.
    let changed = false;
    for (const f of d.report.findings) {
      if (f.id === 'doctor.token' && f.severity === 'fail' && (f.evidence.status === 403 || f.evidence.status === 412)) {
        Object.assign(f, { severity: 'warn', detail: `${REJECTED}: authenticated checks skipped`, hint: readerHint });
        changed = true;
        if (key(f.subject) === key(t.primary)) rejected = true;
      }
    }
    if (changed) d.files = renderReportFiles('doctor', d.report, { markdown: true, csv: {}, locale: 'en', top: 10 });
    reports.push(d.report);
    await put(outDir, d.files, 'doctor');
    const nodes = ((d.report.data as { nodes?: Array<{ cluster_name: string | null }> }).nodes) ?? [];
    const clusters = new Set(nodes.map((n) => n.cluster_name).filter(Boolean)).size;
    const n = (s: string) => d.report.findings.filter((f) => f.severity === s).length;
    head += `${n('fail') ? 'unhealthy' : 'healthy'}: ${plural(clusters, 'cluster')}, ${plural(nodes.length, 'node')}, ${n('fail')} fail, ${n('warn')} warn`;
  }
  lines.push(head);

  // 2 and 3. clients on primary, then a count on each export.
  const y = now.getUTCFullYear(), m = now.getUTCMonth();
  const windows = [
    { label: 'this month  ', dir: 'this-month', start: iso(new Date(Date.UTC(y, m, 1))), end: iso(new Date(Date.UTC(y, m + 1, 1) - 1000)) },
    { label: 'prior 12 mo ', dir: 'last-12-months', ...defaultWindow(now) },
  ];
  const ym = iso(now).slice(0, 7);
  for (const w of windows) {
    if (!hasToken || rejected) {
      lines.push(`${w.label} skipped, ${rejected ? 'token rejected' : 'no token'}`);
      needHint = true;
      continue;
    }
    const dir = join(outDir, w.dir);
    // The entitlement goes with this month only: Vault answers it with its own period, the one a licence counts.
    const entitlement = w.dir === 'this-month' ? t.entitlement : undefined;
    const c = await step(() => runClientsCommand({ env, addr: [t.primary!], start: w.start, end: w.end, entitlement, top: 10, csvLocale: 'en', now }));
    if (typeof c === 'string') {
      lines.push(`${w.label} skipped: ${c}`);
      continue;
    }
    reports.push(c.report);
    await put(dir, c.files, 'clients');
    const exp = Object.keys(c.files).find((n) => /^activity-.*\.json$/.test(n));
    if (exp) {
      const k = await step(() => runConsumptionCount({ file: { raw: JSON.parse(c.files[exp]!), name: exp }, entitlement, top: 10, csvLocale: 'en', now }));
      if (typeof k !== 'string') {
        reports.push(k.report);
        await put(dir, k.files, 'consumption-count');
      }
    }
    const total = c.report.findings.find((f) => f.id === 'consumption.total');
    const tg = c.report.target;
    const span = `${day(tg.start)} to ${day(tg.end)}`;
    const fails = c.report.findings.filter((f) => f.severity === 'fail').length;
    const n = total ? Number(total.evidence.clients) : 0;
    if (!total && fails > 0) lines.push(`${w.label} no answer, ${plural(fails, 'fail')}: see ${w.dir}/clients.md`);
    else if (w.dir === 'last-12-months') lines.push(`${w.label} ${plural(n, 'client')}, ${span}`);
    else {
      // Vault may answer this month with its whole period: lead with this month's row, the period total after it.
      const widened = tg.start !== w.start || tg.end !== w.end;
      const row = ((c.report.data as { months?: Array<{ timestamp: string; clients: number }> }).months ?? []).find((r) => r.timestamp.startsWith(ym));
      lines.push(!widened ? `${w.label} ${plural(n, 'client')} in ${ym}`
        : row ? `${w.label} ${plural(row.clients, 'client')} in ${ym} (Vault answered ${span}: ${n})`
        : `${w.label} ${plural(n, 'client')} in ${span} (Vault gave no month rows)`);
      const e = c.report.findings.find((f) => f.id === 'consumption.entitlement')?.evidence;
      if (e) lines.push(`entitlement  ${e.value} of ${plural(Number(e.limit), 'client')}, ${e.status === 'exact' ? 'exactly at it' : `${e.status} by ${e.by}`} (${span})`);
    }
  }
  const rel = relative(root, outDir);
  lines.push(`reports      ${rel.startsWith('..') || isAbsolute(rel) ? outDir : rel}/`);
  if (needHint) lines.push(rejected ? `${REJECTED}: run vtbx reader ${t.id}` : readerHint);
  return { exit: reports.some((r) => exitCode(r) === 1) ? 1 : 0, summary: lines };
}
