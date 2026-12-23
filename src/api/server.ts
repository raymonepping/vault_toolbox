import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { InputError } from '../activity/normalize.ts';
import { UsageError } from '../config.ts';
import { VERSION } from '../contract.ts';
import { ApiError, createRouter } from './router.ts';
import { createSessions, loadOrCreateKey } from './session.ts';
import { register as registerRuns, RunCache } from './runs.ts';
import { register as registerSaved } from './saved.ts';
import { serveStatic } from './static.ts';
import type { ApiContext, ApiResponse, Router } from './router.ts';
import { loadTargets, tokenFileOpen, tokenState } from './targets.ts';

export { ApiError };
export type { ApiContext, ApiRequest, ApiResponse, Handler, Router } from './router.ts';

// Two exports of up to 32 MiB each fit one diff POST; each document is capped at 32 MiB in runs.ts.
export const MAX_BODY = 65 * 1024 * 1024;

const err = (status: number, kind: ApiError['kind'], message: string): ApiResponse => ({ status, json: { error: { kind, message } } });

function registerBase(r: Router): void {
r.route('GET', '/api/health', async () => ({ status: 200, json: { ok: true, version: VERSION } }));
r.route('GET', '/api/targets', async ({ ctx }) => ({
  status: 200,
  json: {
    targets: ctx.targets.map((t) => {
      const token = tokenState(t, ctx.root);
      return { id: t.id, label: t.label, addrs: t.addrs, token, ...(token === 'present' && tokenFileOpen(t, ctx.root) ? { token_file_open: true } : {}) };
    }),
  },
}));
}

// undefined: over the cap; null: the client went away mid-upload.
async function readBody(req: IncomingMessage, cap: number): Promise<Buffer | undefined | null> {
  const chunks: Buffer[] = [];
  let n = 0;
  let over = false;
  try {
    for await (const c of req) {
      n += (c as Buffer).length;
      if (n > cap) { over = true; chunks.length = 0; continue; } // keep draining so the client can read the 413
      if (!over) chunks.push(c as Buffer);
    }
  } catch {
    return null;
  }
  return over ? undefined : Buffer.concat(chunks);
}

async function handle(req: IncomingMessage, ctx: ApiContext, router: Router, sessions: ReturnType<typeof createSessions>, port: number, devUiPort?: number): Promise<ApiResponse> {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  // make ui-dev only: the Nuxt dev server on devUiPort proxies /api here with the browser's own Host and Origin.
  if (devUiPort !== undefined) hosts.push(`127.0.0.1:${devUiPort}`, `localhost:${devUiPort}`);
  const origin = req.headers.origin;
  if (!hosts.includes(req.headers.host ?? '') || (origin !== undefined && !hosts.some((h) => origin === `http://${h}`))) {
    return err(403, 'input', 'forbidden');
  }
  // Origin-form only: an absolute-form or protocol-relative target is refused before URL parsing.
  let url: URL;
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new Error('bad target');
    url = new URL(req.url, `http://${req.headers.host}`);
  } catch {
    return err(400, 'input', 'malformed request target');
  }
  const method = req.method ?? 'GET';
  let parts: string[];
  try {
    parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return err(400, 'input', 'bad percent-encoding in path');
  }
  if (parts[0] !== 'api' && (method === 'GET' || method === 'HEAD')) return serveStatic(ctx.uiDir, parts);
  // Open: health, the session routes and static files. Everything else under /api needs a session.
  const open = parts[0] !== 'api' || (parts[1] === 'session' && parts.length === 2) || (method === 'GET' && parts.join('/') === 'api/health');
  const h = req.headers['x-vtbx-session'];
  const session = typeof h === 'string' ? h : undefined; // node joins a repeated custom header into one string
  if (!open && !sessions.check(session)) return err(401, 'unauthorized', 'Sign in first.');
  const found = router.match(method, parts);
  if (!found) return err(404, 'not_found', 'not found');
  if ('methodNotAllowed' in found) return err(405, 'input', 'method not allowed');

  let body: unknown;
  if (method === 'POST') {
    if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
      req.resume();
      return err(415, 'input', 'POST needs Content-Type: application/json');
    }
    // Sign-in is open to clients without a session, so its body (one key) is capped at 1 KiB.
    const [cap, over] = parts[1] === 'session' ? [1024, 'request body over 1 KiB'] : [MAX_BODY, 'request body over 65 MiB'];
    // A declared length over the cap is refused before reading; the rest drains in the background.
    if (Number(req.headers['content-length']) > cap) { req.resume(); return err(413, 'input', over); }
    const buf = await readBody(req, cap);
    if (buf === null) return err(400, 'input', 'upload aborted'); // nobody reads this: the client is gone
    if (!buf) return err(413, 'input', over);
    if (buf.length) {
      try { body = JSON.parse(buf.toString('utf8')); } catch { return err(400, 'input', 'body is not valid JSON'); }
    }
  }
  try {
    return await found.handler({ params: found.params, query: url.searchParams, body, ctx, session });
  } catch (e) {
    if (e instanceof ApiError) return err(e.status, e.kind, e.message);
    if (e instanceof UsageError) return err(400, 'usage', e.message);
    if (e instanceof InputError) return err(400, 'input', e.message);
    process.stderr.write(`api: unexpected error: ${e instanceof Error ? e.stack : String(e)}\n`);
    return err(500, 'internal', 'unexpected error');
  }
}

export async function startServer(o: {
  port: number; root: string; targetsPath: string; uiDir?: string; devUiPort?: number; now?: () => Date; extraRoutes?: (r: Router) => void;
}): Promise<{ url: string; port: number; routes: string[]; close(): Promise<void> }> {
  const targets = loadTargets(o.targetsPath, o.root);
  const ctx: ApiContext = { root: o.root, targets, targetsPath: o.targetsPath, uiDir: o.uiDir, now: o.now ?? (() => new Date()) };
  const router = createRouter();
  const sessions = createSessions(loadOrCreateKey(o.root), () => ctx.now().getTime());
  sessions.register(router);
  registerBase(router);
  const cache = new RunCache();
  registerRuns(router, cache);
  registerSaved(router, cache);
  o.extraRoutes?.(router);
  let port = o.port;
  const server = createServer(async (req, res: ServerResponse) => {
    let out: ApiResponse;
    try {
      out = await handle(req, ctx, router, sessions, port, o.devUiPort);
    } catch (e) {
      process.stderr.write(`api: unexpected error: ${e instanceof Error ? e.stack : String(e)}\n`);
      out = err(500, 'internal', 'unexpected error');
    }
    // A static page brings its own CSP (static.ts); anything else is data that may load nothing.
    const headers: Record<string, string> = {
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'", ...out.headers,
    };
    let payload = '';
    if (out.json !== undefined) { headers['content-type'] ??= 'application/json'; payload = JSON.stringify(out.json); }
    else if (out.text !== undefined) { headers['content-type'] ??= 'text/plain; charset=utf-8'; payload = out.text; }
    const data = out.body ?? payload;
    headers['content-length'] = String(Buffer.byteLength(data));
    res.writeHead(out.status, headers);
    res.end(data);
  });
  await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(o.port, '127.0.0.1', ok); });
  port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    routes: router.list(),
    close: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }),
  };
}
