import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Report } from '../contract.ts';
import { toCsv } from '../render/csv.ts';
import { toMarkdown } from '../render/markdown.ts';

type ReportFileOpts = { markdown: boolean; csv: Record<string, Array<Record<string, unknown>>>; locale: 'en' | 'eu'; top?: number };

/** Render every output file of a report in memory, keyed by file name. */
export function renderReportFiles(base: string, report: Report, opts: ReportFileOpts): Record<string, string> {
  const files: Record<string, string> = { [`${base}.json`]: JSON.stringify(report, null, 2) + '\n' };
  if (opts.markdown) files[`${base}.md`] = toMarkdown(report, { top: opts.top ?? 10 });
  for (const [name, rows] of Object.entries(opts.csv)) {
    if (rows.length > 0) files[`${base}-${name}.csv`] = toCsv(rows as Array<Record<string, string | number | boolean | null>>, { locale: opts.locale });
  }
  return files;
}

export async function writeReport(dir: string, base: string, report: Report, opts: ReportFileOpts): Promise<string[]> {
  return writeFiles(dir, renderReportFiles(base, report, opts), base);
}

/** Atomic: every file goes to a temp name first, renames happen only when all writes succeeded. */
export async function writeFiles(dir: string, rendered: Record<string, string>, base?: string): Promise<string[]> {
  const files = new Map(Object.entries(rendered));
  await mkdir(dir, { recursive: true });
  const temps: string[] = [];
  try {
    const staged: Array<[string, string]> = [];
    for (const [name, text] of files) {
      const tmp = join(dir, `.${name}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
      temps.push(tmp);
      await writeFile(tmp, text);
      staged.push([tmp, join(dir, name)]);
    }
    for (const [tmp, final] of staged) await rename(tmp, final);
  } catch (e) {
    await Promise.all(temps.map((t) => rm(t, { force: true })));
    throw e;
  }
  if (base !== undefined) {
    // Remove this base's CSV and Markdown left by an earlier run; other files stay.
    for (const n of await readdir(dir)) {
      const mine = n === `${base}.md` || n === `${base}.csv` || (n.startsWith(`${base}-`) && n.endsWith('.csv'));
      if (mine && !files.has(n)) await rm(join(dir, n), { force: true });
    }
  }
  return [...files.keys()].map((n) => join(dir, n)).sort();
}
