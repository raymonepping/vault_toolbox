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

  // A usage or input error inside a step is a summary line, never a crash.
  const step = async (f: () => Promise<CommandResult>): Promise<CommandResult | string> => {
    try { return await f(); } catch (e) {
      if (e instanceof UsageError || e instanceof InputError) return e.message;
      throw e;
    }
  };

  // 1. doctor on every address.
  let head = `${t.id}   `;
  const d = await step(() => runDoctorCommand({ env, now }));
  if (typeof d === 'string') {
    head += `doctor skipped: ${d}`;
  } else {
    if (fileToken) {
      // A rejected token file has no fallback; point at the way to mint a fresh one.
      // Only a rejection (403/412) is fixed by a new token; an unreachable node or a 5xx keeps its own hint.
      for (const f of d.report.findings) {
        if (f.id === 'doctor.token' && f.severity === 'fail' && (f.evidence.status === 403 || f.evidence.status === 412)) { f.hint = readerHint; needHint = true; }
      }
      d.files = renderReportFiles('doctor', d.report, { markdown: true, csv: {}, locale: 'en', top: 10 });
    }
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
    { label: 'last 12 mo  ', dir: 'last-12-months', ...defaultWindow(now) },
  ];
  for (const w of windows) {
    if (!hasToken) {
      lines.push(`${w.label} skipped, no token`);
      needHint = true;
      continue;
    }
    const dir = join(outDir, w.dir);
    const c = await step(() => runClientsCommand({ env, addr: [t.primary!], start: w.start, end: w.end, top: 10, csvLocale: 'en', now }));
    if (typeof c === 'string') {
      lines.push(`${w.label} skipped: ${c}`);
      continue;
    }
    reports.push(c.report);
    await put(dir, c.files, 'clients');
    const exp = Object.keys(c.files).find((n) => /^activity-.*\.json$/.test(n));
    if (exp) {
      const k = await step(() => runConsumptionCount({ file: { raw: JSON.parse(c.files[exp]!), name: exp }, top: 10, csvLocale: 'en', now }));
      if (typeof k !== 'string') {
        reports.push(k.report);
        await put(dir, k.files, 'consumption-count');
      }
    }
    const total = c.report.findings.find((f) => f.id === 'consumption.total');
    const tg = c.report.target;
    const win = `Vault answered ${day(tg.start)} to ${day(tg.end)}`;
    const fails = c.report.findings.filter((f) => f.severity === 'fail').length;
    lines.push(total ? `${w.label} ${plural(Number(total.evidence.clients), 'client')} (${win})`
      : fails === 0 ? `${w.label} 0 clients (no activity ${day(tg.start)} to ${day(tg.end)})`
      : `${w.label} no answer, ${plural(fails, 'fail')}: see ${w.dir}/clients.md`);
  }
  const rel = relative(root, outDir);
  lines.push(`reports      ${rel.startsWith('..') || isAbsolute(rel) ? outDir : rel}/`);
  if (needHint) lines.push(readerHint);
  return { exit: reports.some((r) => exitCode(r) === 1) ? 1 : 0, summary: lines };
}
