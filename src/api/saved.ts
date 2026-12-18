import { mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { UsageError } from '../config.ts';
import { writeFiles } from '../io/write.ts';
import { ApiError } from './router.ts';
import type { Router } from './router.ts';
import { obj } from './runs.ts';
import type { RunCache } from './runs.ts';
import { resolveInside } from './static.ts';

const LABEL = /^[A-Za-z0-9 _.-]{1,64}$/;
// <kind>-<stamp>[_<run id prefix>].json; anything else in a label folder (activity exports, strays) is never parsed.
const REPORT_FILE = /^(doctor|clients|consumption\.(count|diff|namespaces))-\d{8}T\d{6}Z(_[0-9a-f]{8})?\.json$/;
const savedDir = (root: string): string => join(root, 'reports', 'saved');

export function register(r: Router, cache: RunCache): void {
  r.route('POST', '/api/saved', async ({ body, ctx }) => {
    const b = obj(body);
    if (typeof b.label !== 'string' || typeof b.run_id !== 'string') throw new UsageError('label and run_id must be strings');
    const label = b.label.replaceAll(' ', '_');
    if (!LABEL.test(b.label) || /^\.+$/.test(label)) throw new UsageError('label must be 1 to 64 of letters, digits, space, dot, dash or underscore, not only dots');
    const run = cache.get(b.run_id);
    if (!run) throw new ApiError(404, 'not_found', 'unknown run_id');
    // The label folder must be a real folder directly under reports/saved: never write or delete through a link.
    const root = savedDir(ctx.root);
    const dir = join(root, label);
    await mkdir(dir, { recursive: true }).catch(() => undefined);
    const [realRoot, realDir] = await Promise.all([realpath(root).catch(() => ''), realpath(dir).catch(() => '')]);
    if (!realRoot || realDir !== join(realRoot, label)) {
      // A case-insensitive disk (macOS) resolves Foo to an existing foo: name the label to use instead.
      const other = realDir.toLowerCase() === join(realRoot, label).toLowerCase() ? basename(realDir) : '';
      throw new ApiError(400, 'input', other ? `label ${label} is the existing label ${other} in another case: use ${other}` : `label folder ${label} is a link or not inside reports/saved`);
    }
    const stamp = run.report.generated_at.replace(/[-:]/g, '').replace(/\.\d+/, '');
    const json = run.files[`${run.base}.json`];
    let base = `${run.report.kind}-${stamp}`;
    // Same second, different run: keep both. The same run saved again overwrites itself.
    if (await readFile(join(dir, `${base}.json`), 'utf8').then((t) => t !== json, () => false)) base += `_${b.run_id.slice(0, 8)}`;
    const files = Object.fromEntries(Object.entries(run.files).map(([n, t]) => [
      n.startsWith(run.base) ? base + n.slice(run.base.length) : n.startsWith('activity-') ? `${base}-activity.json` : n, t,
    ]));
    await writeFiles(dir, files, base);
    return { status: 200, json: { path: `${label}/${base}.json` } };
  });

  r.route('GET', '/api/saved', async ({ ctx }) => {
    const dir = savedDir(ctx.root);
    const saved: Array<{ path: string; kind: string; label: string; generated_at: string }> = [];
    // Dirent says a symlinked label is not a directory, so links are never walked.
    const labels = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory());
    for (const l of labels) {
      // An unreadable label folder is skipped, not a failed list.
      for (const f of (await readdir(join(dir, l.name)).catch(() => [])).filter((n) => REPORT_FILE.test(n))) {
        try {
          const rep = JSON.parse(await readFile(join(dir, l.name, f), 'utf8'));
          if (rep?.tool === 'vault_toolbox' && typeof rep.kind === 'string') {
            saved.push({ path: `${l.name}/${f}`, kind: rep.kind, label: l.name, generated_at: String(rep.generated_at) });
          }
        } catch { /* not a report: skip */ }
      }
    }
    saved.sort((a, b) => b.generated_at.localeCompare(a.generated_at) || a.path.localeCompare(b.path));
    return { status: 200, json: { saved } };
  });

  r.route('GET', '/api/saved/*path', async ({ params, ctx }) => {
    const parts = params.path.split('/');
    const res = parts.length === 2 && parts[1].endsWith('.json') ? await resolveInside(savedDir(ctx.root), parts) : { miss: 'missing' as const };
    if ('miss' in res) throw new ApiError(404, 'not_found', 'not found');
    return { status: 200, text: await readFile(res.file, 'utf8'), headers: { 'content-type': 'application/json' } };
  });
}
