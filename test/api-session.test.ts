import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { UsageError } from '../src/config.ts';
import { loadOrCreateKey } from '../src/api/session.ts';
import { startServer } from '../src/api/server.ts';
import { call } from './helpers/api.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'vtbx-sess-'));
const keyPath = (root: string): string => join(root, '.secrets', 'serve-token');
const H = 'x-vtbx-session';
const NO = { [H]: '' }; // an explicit empty session header: the helper adds none

const root = tmp();
const uiDir = join(root, 'ui');
writeFileSync(join(root, 'targets.json'), JSON.stringify({ targets: [] }));
mkdirSync(uiDir);
writeFileSync(join(uiDir, 'index.html'), '<!doctype html><title>ui</title>');
let clock = 1_000_000;
let srv: Awaited<ReturnType<typeof startServer>>;
let key: string;
before(async () => {
  srv = await startServer({ port: 0, root, targetsPath: 'targets.json', uiDir, now: () => new Date(clock) });
  key = readFileSync(keyPath(root), 'utf8').trim();
});
after(async () => { await srv.close(); rmSync(root, { recursive: true, force: true }); });

const signIn = (k: string = key) => call(srv.url, 'POST', '/api/session', { body: { key: k }, headers: NO });
const idOf = (r: Awaited<ReturnType<typeof signIn>>): string => r.json.session;
const as = (id: string) => ({ headers: { [H]: id } });

describe('key file', () => {
  test('creates the key file with mode 600 on first start', () => {
    assert.match(readFileSync(keyPath(root), 'utf8'), /^[0-9a-f]{64}\n$/);
    assert.equal(statSync(keyPath(root)).mode & 0o777, 0o600);
  });
  test('keeps an existing key', () => {
    assert.equal(loadOrCreateKey(root), key);
  });
  test('refuses to start when the key file is readable by others (hint names chmod 600)', () => {
    const r = tmp();
    loadOrCreateKey(r);
    chmodSync(keyPath(r), 0o644);
    assert.throws(() => loadOrCreateKey(r), (e: Error) => e instanceof UsageError && e.message.includes(`chmod 600 ${keyPath(r)}`));
    rmSync(r, { recursive: true, force: true });
  });
  test('refuses an empty or malformed key file', () => {
    const r = tmp();
    mkdirSync(join(r, '.secrets'));
    for (const body of ['', '\n', 'not-hex\n', 'ab'.repeat(31) + '\n']) {
      writeFileSync(keyPath(r), body, { mode: 0o600 });
      assert.throws(() => loadOrCreateKey(r), (e: Error) => e instanceof UsageError && !e.message.includes('not-hex'));
    }
    rmSync(r, { recursive: true, force: true });
  });
});

describe('sign-in', () => {
  test('wrong key is 401 and returns no session', async () => {
    for (const k of ['0'.repeat(64), '', 5 as unknown as string]) {
      const r = await signIn(k);
      assert.equal(r.status, 401);
      assert.equal(r.headers['set-cookie'], undefined);
      assert.equal(r.json.session, undefined);
    }
    assert.equal((await call(srv.url, 'POST', '/api/session', { body: {}, headers: NO })).status, 401);
  });
  test('right key is 200 with a 64-hex session id and no Set-Cookie', async () => {
    const r = await signIn();
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json), ['session']);
    assert.match(r.json.session, /^[0-9a-f]{64}$/);
    assert.equal(r.headers['set-cookie'], undefined);
  });
  test('GET /api/session says whether the header is good', async () => {
    assert.deepEqual((await call(srv.url, 'GET', '/api/session', { headers: NO })).json, { signed_in: false });
    const id = idOf(await signIn());
    assert.deepEqual((await call(srv.url, 'GET', '/api/session', as(id))).json, { signed_in: true });
  });
  test('every protected route is 401 without the header', async () => {
    // Every registered route except the open ones, plus an unknown /api path.
    const open = new Set(['GET /api/health', 'GET /api/session', 'POST /api/session', 'DELETE /api/session']);
    const protectedRoutes = srv.routes.filter((r) => !open.has(r));
    assert.ok(protectedRoutes.length >= 10);
    const routes = [...protectedRoutes, 'GET /api/nope'].map((r) => r.replace(/[:*][a-z_]+/g, 'x').split(' ') as [string, string]);
    for (const [m, p] of routes) {
      const r = await call(srv.url, m, p, { body: m === 'POST' ? {} : undefined, headers: NO });
      assert.equal(r.status, 401, `${m} ${p}`);
      assert.deepEqual(r.json, { error: { kind: 'unauthorized', message: 'Sign in first.' } });
    }
    assert.equal((await call(srv.url, 'GET', '/api/targets', as('a'.repeat(64)))).status, 401);
  });
  test('health and static files stay open', async () => {
    assert.equal((await call(srv.url, 'GET', '/api/health', { headers: NO })).status, 200);
    assert.equal((await call(srv.url, 'GET', '/', { headers: NO })).status, 200);
    assert.equal((await call(srv.url, 'GET', '/login', { headers: NO })).status, 200);
  });
  test('a valid session header opens protected routes', async () => {
    const id = idOf(await signIn());
    assert.equal((await call(srv.url, 'GET', '/api/targets', as(id))).status, 200);
  });
  test('a valid session in a cookie and no header is 401: cookies are ignored', async () => {
    const id = idOf(await signIn());
    const r = await call(srv.url, 'GET', '/api/targets', { headers: { ...NO, cookie: `vtbx_session=${id}` } });
    assert.equal(r.status, 401);
    assert.deepEqual((await call(srv.url, 'GET', '/api/session', { headers: { ...NO, cookie: `vtbx_session=${id}` } })).json, { signed_in: false });
  });
  test('a forged Host or Origin with a valid header is still 403', async () => {
    const id = idOf(await signIn());
    assert.equal((await call(srv.url, 'GET', '/api/targets', { headers: { [H]: id, host: 'evil.example' } })).status, 403);
    assert.equal((await call(srv.url, 'GET', '/api/targets', { headers: { [H]: id, origin: 'http://evil.example' } })).status, 403);
  });
  test('an expired session is 401', async () => {
    const id = idOf(await signIn());
    assert.equal((await call(srv.url, 'GET', '/api/targets', as(id))).status, 200);
    clock += 43_200_000 + 1;
    assert.equal((await call(srv.url, 'GET', '/api/targets', as(id))).status, 401);
  });
  test('the 33rd session evicts the oldest', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 33; i++) ids.push(idOf(await signIn()));
    assert.equal((await call(srv.url, 'GET', '/api/targets', as(ids[0]))).status, 401);
    assert.equal((await call(srv.url, 'GET', '/api/targets', as(ids[1]))).status, 200);
    assert.equal((await call(srv.url, 'GET', '/api/targets', as(ids[32]))).status, 200);
  });
  test('sign-out revokes the session, sets no cookie and is idempotent', async () => {
    const id = idOf(await signIn());
    const r = await call(srv.url, 'DELETE', '/api/session', as(id));
    assert.equal(r.status, 204);
    assert.equal(r.headers['set-cookie'], undefined);
    assert.equal((await call(srv.url, 'GET', '/api/targets', as(id))).status, 401);
    assert.equal((await call(srv.url, 'DELETE', '/api/session', as(id))).status, 204);
    assert.equal((await call(srv.url, 'DELETE', '/api/session', { headers: NO })).status, 204);
  });
  test('a sign-in body over 1 KiB is 413, even with the right key, and creates no session', async () => {
    // Fill the cap: had a session been created, the oldest of these would be evicted.
    const ids: string[] = [];
    for (let i = 0; i < 32; i++) ids.push(idOf(await signIn()));
    const big = JSON.stringify({ key, pad: 'x'.repeat(2048) });
    for (const headers of [{ ...NO, 'content-length': String(Buffer.byteLength(big)) }, { ...NO, 'transfer-encoding': 'chunked' }]) {
      const r = await call(srv.url, 'POST', '/api/session', { body: big, headers });
      assert.equal(r.status, 413);
      assert.deepEqual(r.json, { error: { kind: 'input', message: 'request body over 1 KiB' } });
    }
    assert.equal((await call(srv.url, 'GET', '/api/targets', as(ids[0]))).status, 200);
    assert.equal((await signIn()).status, 200); // a normal sign-in still works
  });
  test('no response body or log line contains the key', async () => {
    let log = '';
    const orig = process.stderr.write;
    process.stderr.write = ((s: string) => { log += s; return true; }) as typeof process.stderr.write;
    try {
      const texts = [
        (await signIn(key.replace(/.$/, key.endsWith('0') ? '1' : '0'))).text,
        (await signIn()).text,
        (await call(srv.url, 'GET', '/api/session', { headers: NO })).text,
        (await call(srv.url, 'GET', '/api/targets', { headers: NO })).text,
        (await call(srv.url, 'POST', '/api/session', { body: '{"key":', headers: NO })).text,
      ];
      for (const t of texts) assert.ok(!t.includes(key));
    } finally { process.stderr.write = orig; }
    assert.ok(!log.includes(key));
    assert.ok(existsSync(keyPath(root)));
  });
});
