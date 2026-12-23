import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isOpenMode, UsageError } from '../config.ts';
import { ApiError } from './router.ts';
import type { Router } from './router.ts';

// The UI keeps the id in origin-scoped localStorage and sends it as X-Vtbx-Session; no cookie, since
// browsers share cookies across every port of a host.
const TTL_MS = 12 * 3600_000;
const MAX_SESSIONS = 32;

// The sign-in key lives in <root>/.secrets/serve-token, read once at start: a restart picks up a new key.
export function loadOrCreateKey(root: string): string {
  const file = join(root, '.secrets', 'serve-token');
  mkdirSync(join(root, '.secrets'), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(file, `${randomBytes(32).toString('hex')}\n`, { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  // One descriptor: the mode checked and the text read are the same file.
  const fd = openSync(file, 'r');
  let text: string;
  try {
    if (isOpenMode(fstatSync(fd).mode)) throw new UsageError(`serve key file ${file} is readable by others: run chmod 600 ${file}`);
    text = readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
  if (!/^[0-9a-f]{64}\n?$/.test(text)) {
    throw new UsageError(`serve key file ${file} is empty or malformed: delete it and restart to create a new key`);
  }
  return text.trim();
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

export function createSessions(key: string, now: () => number = Date.now) {
  const sessions = new Map<string, number>(); // id -> expiry; Map order is creation order
  // id is the X-Vtbx-Session header as given, or undefined.
  const check = (id: string | undefined): boolean => {
    const exp = id === undefined ? undefined : sessions.get(id);
    if (exp === undefined) return false;
    if (exp <= now()) { sessions.delete(id!); return false; }
    return true;
  };
  return {
    check,
    register(r: Router): void {
      r.route('GET', '/api/session', async ({ session }) => ({ status: 200, json: { signed_in: check(session) } }));
      r.route('POST', '/api/session', async ({ body }) => {
        const given = (body as { key?: unknown } | undefined)?.key;
        if (typeof given !== 'string' || !timingSafeEqual(digest(given), digest(key))) {
          throw new ApiError(401, 'unauthorized', 'Sign in first.');
        }
        const id = randomBytes(32).toString('hex');
        sessions.set(id, now() + TTL_MS);
        if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
        return { status: 200, json: { session: id } };
      });
      r.route('DELETE', '/api/session', async ({ session }) => {
        if (session !== undefined) sessions.delete(session);
        return { status: 204 };
      });
    },
  };
}
