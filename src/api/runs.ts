import { randomBytes } from 'node:crypto';
import { UsageError } from '../config.ts';
import { runClientsCommand, runConsumptionCount, runConsumptionDiff, runConsumptionNamespaces, runDoctorCommand } from '../app/run.ts';
import type { CommandResult, Input } from '../app/run.ts';
import { ApiError } from './router.ts';
import type { ApiResponse, Router } from './router.ts';
import { shownTokenPath, targetEnv, tokenState } from './targets.ts';
import type { Target } from './targets.ts';
import type { ApiContext } from './router.ts';

const KEEP = 20;
const KEEP_BYTES = 256 * 1024 * 1024;
const MAX_DOC = 32 * 1024 * 1024;
const MAX_DOC_TEXT = '32 MiB';

const sizeOf = (r: CommandResult): number => Object.values(r.files).reduce((t, f) => t + Buffer.byteLength(f), 0);

// Map insertion order is the eviction order: oldest first, by count and by the bytes of the rendered files.
// The newest run always stays, even alone over the byte budget.
export class RunCache {
  #runs = new Map<string, { r: CommandResult; bytes: number }>();
  #bytes = 0;
  #maxBytes: number;
  constructor(maxBytes = KEEP_BYTES) { this.#maxBytes = maxBytes; }
  get(id: string): CommandResult | undefined { return this.#runs.get(id)?.r; }
  put(r: CommandResult): string {
    const id = randomBytes(16).toString('hex');
    const bytes = sizeOf(r);
    this.#runs.set(id, { r, bytes });
    this.#bytes += bytes;
    while (this.#runs.size > 1 && (this.#runs.size > KEEP || this.#bytes > this.#maxBytes)) {
      const [old, e] = this.#runs.entries().next().value!;
      this.#runs.delete(old);
      this.#bytes -= e.bytes;
    }
    return id;
  }
}

const TYPES: Record<string, string> = { '.json': 'application/json', '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8' };

export function obj(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new UsageError('body must be a JSON object');
  return body as Record<string, unknown>;
}
function str(b: Record<string, unknown>, k: string): string | undefined {
  if (b[k] === undefined) return undefined;
  if (typeof b[k] !== 'string') throw new UsageError(`${k} must be a string`);
  return b[k] as string;
}
function num(b: Record<string, unknown>, k: string, min: number): number | undefined {
  const v = b[k];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || (min > 0 && !Number.isInteger(v))) {
    throw new UsageError(`${k} must be ${min > 0 ? 'a positive integer' : 'a number >= 0'}`);
  }
  return v;
}
// Per document, so two exports fit one diff body. Measured on the parsed value, compact JSON.
function capped(b: Record<string, unknown>, k: string, max = MAX_DOC, text = MAX_DOC_TEXT): unknown {
  if (Buffer.byteLength(JSON.stringify(b[k]) ?? '') > max) throw new UsageError(`${k} is larger than ${text}`);
  return b[k];
}
function exp(b: Record<string, unknown>, k: string, nameKey: string): Input {
  if (!(k in b)) throw new UsageError(`${k} is required`);
  return { raw: capped(b, k), name: str(b, nameKey) || 'upload' };
}
const filter = (b: Record<string, unknown>): Input | undefined => (b.filter === undefined ? undefined : { raw: capped(b, 'filter', 1024 * 1024, '1 MiB'), name: 'filter' });

function target(b: Record<string, unknown>, ctx: ApiContext): Target {
  const id = str(b, 'target');
  const t = ctx.targets.find((x) => x.id === id);
  if (!t) throw new ApiError(404, 'not_found', `unknown target ${id ?? '(none)'}`);
  return t;
}

export function register(r: Router, cache: RunCache): void {
  const done = (res: CommandResult): ApiResponse => ({
    status: 200,
    json: { run_id: cache.put(res), report: res.report, exit_code: res.exitCode, files: Object.keys(res.files) },
  });
  const base = { top: 10, csvLocale: 'en' as const };

  r.route('POST', '/api/run/doctor', async ({ body, ctx }) => {
    const t = target(obj(body), ctx);
    return done(await runDoctorCommand({ env: targetEnv(t, ctx.root), tokenPath: shownTokenPath(t, ctx.root), now: ctx.now() }));
  });
  r.route('POST', '/api/run/clients', async ({ body, ctx }) => {
    const b = obj(body);
    const t = target(b, ctx);
    const addr = str(b, 'addr');
    if (addr !== undefined && !t.addrs.includes(addr)) throw new UsageError(`${t.id}: addr is not one of the target's addrs`);
    if (tokenState(t, ctx.root) === 'missing') throw new UsageError(`${t.id}: token file ${t.token_file} is missing or empty`);
    return done(await runClientsCommand({
      ...base, env: targetEnv(t, ctx.root), tokenPath: shownTokenPath(t, ctx.root), addr: [addr ?? t.addrs[0]], start: str(b, 'start'), end: str(b, 'end'),
      filter: filter(b), entitlement: num(b, 'entitlement', 1), now: ctx.now(),
    }));
  });
  r.route('POST', '/api/run/consumption/count', async ({ body, ctx }) => {
    const b = obj(body);
    return done(await runConsumptionCount({ ...base, file: exp(b, 'export', 'export_name'), filter: filter(b), entitlement: num(b, 'entitlement', 1), utilization: b.utilization === undefined ? undefined : exp(b, 'utilization', 'utilization_name'), now: ctx.now() }));
  });
  r.route('POST', '/api/run/consumption/diff', async ({ body, ctx }) => {
    const b = obj(body);
    return done(await runConsumptionDiff({ ...base, old: exp(b, 'old', 'old_name'), new: exp(b, 'new', 'new_name'), filter: filter(b), now: ctx.now() }));
  });
  r.route('POST', '/api/run/consumption/namespaces', async ({ body, ctx }) => {
    const b = obj(body);
    return done(await runConsumptionNamespaces({ file: exp(b, 'export', 'export_name'), filter: filter(b), suggestThresholdPct: num(b, 'suggest_threshold_pct', 0) ?? 1, now: ctx.now() }));
  });
  r.route('GET', '/api/runs/:id/files/:name', async ({ params }) => {
    const text = cache.get(params.id)?.files[params.name];
    if (text === undefined) throw new ApiError(404, 'not_found', 'not found');
    const ext = params.name.slice(params.name.lastIndexOf('.'));
    return {
      status: 200, text,
      headers: { 'content-type': TYPES[ext] ?? 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="${params.name}"` },
    };
  });
}
