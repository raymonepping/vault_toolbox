import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';

export interface CallResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  json: any;
  text: string;
}

const sessions = new Map<string, string>(); // host:port -> session id, sent by call() as X-Vtbx-Session unless the test sets its own

// Sign in to a server started on `root` with the key from its temp root. Never prints the key.
export async function signIn(url: string, root: string): Promise<void> {
  const key = readFileSync(join(root, '.secrets', 'serve-token'), 'utf8').trim();
  const r = await call(url, 'POST', '/api/session', { body: { key }, headers: { 'x-vtbx-session': '' } });
  if (r.status !== 200) throw new Error(`test sign-in failed: ${r.status}`);
  sessions.set(new URL(url).host, r.json.session);
}

export const sessionId = (url: string): string => sessions.get(new URL(url).host) ?? '';

// node:http, not fetch: tests must set Host and Origin freely.
export function call(
  url: string,
  method: string,
  path: string,
  o: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<CallResult> {
  const u = new URL(url);
  const raw = o.body === undefined ? undefined : typeof o.body === 'string' || Buffer.isBuffer(o.body) ? o.body : JSON.stringify(o.body);
  const headers: Record<string, string> = { ...o.headers };
  const id = sessions.get(u.host);
  if (id && !Object.keys(headers).some((k) => k.toLowerCase() === 'x-vtbx-session')) headers['x-vtbx-session'] = id;
  if (raw !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
    headers['content-type'] = 'application/json';
  }
  return new Promise((resolve, reject) => {
    const req = request({ host: u.hostname, port: u.port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: any;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, json, text });
      });
    });
    req.on('error', reject);
    req.end(raw);
  });
}
