import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UsageError } from '../config.ts';
import { writeFiles } from '../io/write.ts';
import { ApiError } from './router.ts';
import type { Router } from './router.ts';
import type { RunCache } from './runs.ts';
import { resolveInside } from './static.ts';

const LABEL = /^[A-Za-z0-9 _.-]{1,64}$/;
const savedDir = (root: string): string => join(root, 'reports', 'saved');

export function register(r: Router, cache: RunCache): void {
  r.route('POST', '/api/saved', async ({ body, ctx }) => {
    const b = (typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    if (typeof b.label !== 'string' || typeof b.run_id !== 'string') throw new UsageError('label and run_id must be strings');
    const label = b.label.replaceAll(' ', '_');
    if (!LABEL.test(b.label) || /^\.+$/.test(label)) throw new UsageError('label must be 1 to 64 of letters, digits, space, dot, dash or underscore, not only dots');
    const run = cache.get(b.run_id);
    if (!run) throw new ApiError(404, 'not_found', 'unknown run_id');
    const stamp = run.report.generated_at.replace(/[-:]/g, '').replace(/\.\d+/, '');
    const base = `${run.report.kind}-${stamp}`;
    const files = Object.fromEntries(Object.entries(run.files).map(([n, t]) => [n.startsWith(run.base) ? base + n.slice(run.base.length) : n, t]));
    await writeFiles(join(savedDir(ctx.root), label), files, base);
    return { status: 200, json: { path: `${label}/${base}.json` } };
  });

  r.route('GET', '/api/saved', async ({ ctx }) => {
    const dir = savedDir(ctx.root);
    const saved: Array<{ path: string; kind: string; label: string; generated_at: string }> = [];
    // Dirent says a symlinked label is not a directory, so links are never walked.
    const labels = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory());
    for (const l of labels) {
      for (const f of (await readdir(join(dir, l.name))).filter((n) => n.endsWith('.json'))) {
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
