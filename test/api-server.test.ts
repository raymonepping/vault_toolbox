import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { main, uiDirFor } from '../src/cli.ts';
import { UsageError } from '../src/config.ts';
import { VERSION } from '../src/contract.ts';
import { createRouter } from '../src/api/router.ts';
import type { Router } from '../src/api/router.ts';
import { startServer } from '../src/api/server.ts';
import { loadTargets, targetEnv, tokenState } from '../src/api/targets.ts';
import { call, sessionId, signIn } from './helpers/api.ts';

const FAKE_TOKEN = 'hvs.FAKEfakeFAKEfakeFAKEfake';
const root = mkdtempSync(join(tmpdir(), 'vtbx-api-'));
writeFileSync(join(root, 'tok-present'), FAKE_TOKEN + '\n');
writeFileSync(join(root, 'tok-empty'), '');
const doc = {
  targets: [
    { id: 'lab_a', label: 'Lab A', addrs: ['http://127.0.0.1:1'], token_file: 'tok-present' },
    { id: 'lab-b', label: 'Lab B', addrs: ['https://localhost:2', 'https://localhost:3'], ca_cert: 'ca.pem', token_file: 'tok-missing' },
  ],
};
writeFileSync(join(root, 'targets.json'), JSON.stringify(doc));

const testRoutes = (r: Router): void => {
  r.route('GET', '/api/_boom', async () => { throw new Error('secret detail at /some/stack'); });
  r.route('GET', '/api/_echo/:a/*rest', async ({ params }) => ({ status: 200, json: params }));
  r.route('POST', '/api/_post', async ({ body }) => ({ status: 200, json: { body } }));
};

let srv: Awaited<ReturnType<typeof startServer>>;
before(async () => { srv = await startServer({ port: 0, root, targetsPath: 'targets.json', extraRoutes: testRoutes }); await signIn(srv.url, root); });
after(async () => { await srv.close(); rmSync(root, { recursive: true, force: true }); });

describe('server', () => {
  test('GET /api/health is { ok: true, version }', async () => {
    const r = await call(srv.url, 'GET', '/api/health');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, version: VERSION });
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.match(String(r.headers['content-type']), /^application\/json/);
  });

  test('GET /api/targets lists id, label, addrs and token present|missing, never a token', async () => {
    chmodSync(join(root, 'tok-present'), 0o600);
    const r = await call(srv.url, 'GET', '/api/targets');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.targets.map((t: any) => [t.id, t.label, t.addrs.length, t.token]), [['lab_a', 'Lab A', 1, 'present'], ['lab-b', 'Lab B', 2, 'missing']]);
    assert.ok(!r.json.targets.some((t: any) => 'token_file_open' in t));
    assert.ok(!r.text.includes(FAKE_TOKEN));
  });

  test('a token file readable by others is flagged token_file_open, stat only', async () => {
    chmodSync(join(root, 'tok-present'), 0o644);
    try {
      const r = await call(srv.url, 'GET', '/api/targets');
      assert.equal(r.json.targets.find((t: any) => t.id === 'lab_a').token_file_open, true);
      assert.ok(!r.text.includes(FAKE_TOKEN));
    } finally {
      chmodSync(join(root, 'tok-present'), 0o600);
    }
  });

  test('Host other than 127.0.0.1:<port> or localhost:<port> is 403', async () => {
    assert.equal((await call(srv.url, 'GET', '/api/health', { headers: { host: 'evil.example' } })).status, 403);
    assert.equal((await call(srv.url, 'GET', '/api/health', { headers: { host: `127.0.0.1:${srv.port + 1}` } })).status, 403);
    assert.equal((await call(srv.url, 'GET', '/api/health', { headers: { host: `localhost:${srv.port}` } })).status, 200);
  });

  test('Origin http://evil.example is 403; matching Origin is allowed', async () => {
    assert.equal((await call(srv.url, 'GET', '/api/health', { headers: { origin: 'http://evil.example' } })).status, 403);
    assert.equal((await call(srv.url, 'GET', '/api/health', { headers: { origin: `http://localhost:${srv.port}` } })).status, 200);
    assert.equal((await call(srv.url, 'GET', '/api/health', { headers: { origin: srv.url } })).status, 200);
  });

  test('--dev-ui-port adds exactly 127.0.0.1:<dev> and localhost:<dev> to Host and Origin; without it they are 403', async () => {
    const plain = (h: Record<string, string>) => call(srv.url, 'GET', '/api/health', { headers: h });
    assert.equal((await plain({ host: 'localhost:18861' })).status, 403);
    assert.equal((await plain({ origin: 'http://localhost:18861' })).status, 403);
    const dev = await startServer({ port: 0, root, targetsPath: 'targets.json', devUiPort: 18861 });
    try {
      const get = (h: Record<string, string>) => call(dev.url, 'GET', '/api/health', { headers: h });
      for (const host of ['localhost:18861', '127.0.0.1:18861', `127.0.0.1:${dev.port}`]) assert.equal((await get({ host })).status, 200, host);
      for (const origin of ['http://localhost:18861', 'http://127.0.0.1:18861']) assert.equal((await get({ origin })).status, 200, origin);
      for (const host of ['evil.example:18861', 'localhost:18862', 'localhost']) assert.equal((await get({ host })).status, 403, host);
      for (const origin of ['http://evil.example:18861', 'https://localhost:18861']) assert.equal((await get({ origin })).status, 403, origin);
    } finally { await dev.close(); }
  });

  test('no Access-Control-* header on any response', async () => {
    for (const [m, p, h] of [['GET', '/api/health', {}], ['GET', '/nope', {}], ['GET', '/api/health', { origin: srv.url }], ['GET', '/api/health', { origin: 'http://evil.example' }]] as const) {
      const r = await call(srv.url, m, p, { headers: { ...h } });
      assert.deepEqual(Object.keys(r.headers).filter((k) => k.startsWith('access-control-')), []);
    }
  });

  test('POST without application/json is 415', async () => {
    const r = await call(srv.url, 'POST', '/api/_post', { body: 'x=1', headers: { 'content-type': 'text/plain' } });
    assert.equal(r.status, 415);
  });

  test('body over 65 MiB is 413, by content-length and when chunked', async () => {
    const r = await call(srv.url, 'POST', '/api/_post', { body: Buffer.alloc(65 * 1024 * 1024 + 1, 0x20) });
    assert.equal(r.status, 413);
    const status = await new Promise<number>((done, bad) => {
      const u = new URL(srv.url);
      const req = request({ host: u.hostname, port: u.port, method: 'POST', path: '/api/_post', headers: { 'content-type': 'application/json', 'x-vtbx-session': sessionId(srv.url) } }, (res) => { res.resume(); done(res.statusCode ?? 0); });
      req.on('error', bad);
      const chunk = Buffer.alloc(1024 * 1024, 0x20);
      for (let i = 0; i < 66; i++) req.write(chunk);
      req.end();
    });
    assert.equal(status, 413);
    assert.equal((await call(srv.url, 'POST', '/api/_post', { body: JSON.stringify({ a: 'x'.repeat(40 * 1024 * 1024) }) })).status, 200);
  });

  test('an upload dropped mid-body logs no unexpected error; the server keeps answering', async () => {
    const errs: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((s: string) => { errs.push(String(s)); return true; }) as typeof process.stderr.write;
    try {
      await new Promise<void>((done) => {
        const u = new URL(srv.url);
        const req = request({ host: u.hostname, port: u.port, method: 'POST', path: '/api/_post', headers: { 'content-type': 'application/json', 'content-length': '1000000', 'x-vtbx-session': sessionId(srv.url) } });
        req.on('error', () => done());
        req.write('{"a":', () => setTimeout(() => { req.destroy(); setTimeout(done, 100); }, 50));
      });
    } finally {
      process.stderr.write = write;
    }
    assert.ok(!errs.some((e) => e.includes('unexpected error')), errs.join(''));
    assert.equal((await call(srv.url, 'GET', '/api/health')).status, 200);
  });

  test('invalid JSON body is 400 input', async () => {
    const r = await call(srv.url, 'POST', '/api/_post', { body: '{nope' });
    assert.equal(r.status, 400);
    assert.deepEqual(r.json, { error: { kind: 'input', message: 'body is not valid JSON' } });
  });

  test('valid JSON body reaches the handler', async () => {
    assert.deepEqual((await call(srv.url, 'POST', '/api/_post', { body: { a: 1 } })).json, { body: { a: 1 } });
  });

  test('unknown path 404 not_found; wrong method 405', async () => {
    const a = await call(srv.url, 'GET', '/api/nothing');
    assert.equal(a.status, 404);
    assert.equal(a.json.error.kind, 'not_found');
    assert.equal((await call(srv.url, 'POST', '/api/health', { body: {} })).status, 405);
  });

  test('route params and *rest are decoded; bad encoding is 400 input', async () => {
    const r = await call(srv.url, 'GET', '/api/_echo/a%20b/c/d%2Ee');
    assert.deepEqual(r.json, { a: 'a b', rest: 'c/d.e' });
    const bad = await call(srv.url, 'GET', '/api/_echo/%E0%A4%A/x');
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.kind, 'input');
  });

  test('a handler that throws a plain Error gives 500 internal and no stack in the body', async () => {
    const r = await call(srv.url, 'GET', '/api/_boom');
    assert.equal(r.status, 500);
    assert.deepEqual(r.json, { error: { kind: 'internal', message: 'unexpected error' } });
    assert.ok(!r.text.includes('stack') && !r.text.includes('secret detail'));
  });
});

describe('targets', () => {
  const write = (name: string, content: string) => { writeFileSync(join(root, name), content); return name; };
  const rejects = (name: string) => assert.throws(() => loadTargets(name, root), (e: Error) => e instanceof UsageError && e.message.includes(name));
  const t = (o: object) => JSON.stringify({ targets: [{ id: 'a', addrs: ['http://127.0.0.1:1'], token_file: 'x', ...o }] });

  test('loadTargets rejects bad files with a UsageError naming the file', () => {
    assert.deepEqual(loadTargets('does-not-exist.json', root), []);
    rejects(write('bad1.json', '{nope'));
    rejects(write('bad2.json', '{}'));
    rejects(write('bad3.json', t({ id: 'Bad Id' })));
    rejects(write('bad4.json', JSON.stringify({ targets: [JSON.parse(t({})).targets[0], JSON.parse(t({})).targets[0]] })));
    rejects(write('bad5.json', t({ addrs: [] })));
  });

  test('loadTargets resolves a good file', () => {
    assert.deepEqual(loadTargets('targets.json', root).map((x) => x.id), ['lab_a', 'lab-b']);
  });

  test('tokenState is stat only: empty and absent files are missing', () => {
    const [a, b] = loadTargets('targets.json', root);
    assert.equal(tokenState(a, root), 'present');
    assert.equal(tokenState(b, root), 'missing');
    assert.equal(tokenState({ ...a, token_file: 'tok-empty' }, root), 'missing');
  });

  test('targetEnv ignores process.env and omits a missing token file', () => {
    process.env.VAULT_TOKEN = 'hvs.FAKEstray';
    process.env.VAULT_SKIP_VERIFY = '1';
    try {
      const [a, b] = loadTargets('targets.json', root);
      assert.deepEqual(targetEnv(a, root), { VTBX_ADDRS: 'http://127.0.0.1:1', VAULT_TOKEN_FILE: join(root, 'tok-present') });
      assert.deepEqual(targetEnv(b, root), { VTBX_ADDRS: 'https://localhost:2,https://localhost:3', VAULT_CACERT: join(root, 'ca.pem') });
    } finally {
      delete process.env.VAULT_TOKEN;
      delete process.env.VAULT_SKIP_VERIFY;
    }
  });
});

describe('vtbx serve', () => {
  test('a bad targets file exits 2 naming the file', async () => {
    let err = '';
    const code = await main(['serve', '--port', '18999', '--targets', join(root, 'bad1.json')], {}, { stdout: () => {}, stderr: (s) => { err += s; } });
    assert.equal(code, 2);
    assert.ok(err.includes('bad1.json'));
  });
});

describe('router', () => {
  test('duplicate method+pattern throws at registration', () => {
    const r = createRouter();
    r.route('GET', '/api/x/:id', async () => ({ status: 200 }));
    assert.throws(() => r.route('GET', '/api/x/:name', async () => ({ status: 200 })), /duplicate/);
    r.route('POST', '/api/x/:id', async () => ({ status: 200 }));
  });

  test('two servers with different routes stay independent', async () => {
    const a = await startServer({ port: 0, root, targetsPath: 'targets.json', extraRoutes: (r) => r.route('GET', '/api/only_a', async () => ({ status: 200, json: {} })) });
    const b = await startServer({ port: 0, root, targetsPath: 'targets.json' });
    await signIn(a.url, root); await signIn(b.url, root);
    try {
      assert.equal((await call(a.url, 'GET', '/api/only_a')).status, 200);
      assert.equal((await call(b.url, 'GET', '/api/only_a')).status, 404);
    } finally { await a.close(); await b.close(); }
  });

  test('a binary body is served as bytes', async () => {
    const a = await startServer({ port: 0, root, targetsPath: 'targets.json', extraRoutes: (r) => r.route('GET', '/api/bin', async () => ({ status: 200, body: Buffer.from([0xff, 0x00, 0x41]), headers: { 'content-type': 'application/octet-stream' } })) });
    try {
      await signIn(a.url, root);
      const raw = await rawRequest(a.port, 'GET /api/bin HTTP/1.1\r\nHost: 127.0.0.1:' + a.port + '\r\nX-Vtbx-Session: ' + sessionId(a.url) + '\r\nConnection: close\r\n\r\n');
      assert.match(raw, /application\/octet-stream/);
    } finally { await a.close(); }
  });
});

function rawRequest(port: number, req: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = connect(port, '127.0.0.1', () => s.write(req));
    let out = '';
    s.on('data', (d) => { out += d.toString('latin1'); });
    s.on('end', () => resolve(out));
    s.on('error', reject);
  });
}

describe('malformed request targets', () => {
  for (const target of ['//[', 'http://evil/x']) {
    test(`GET ${target} is 400 input with no stack on stderr`, async () => {
      const orig = process.stderr.write.bind(process.stderr);
      let logged = '';
      process.stderr.write = ((c: any) => { logged += String(c); return true; }) as any;
      let raw: string;
      try {
        raw = await rawRequest(srv.port, `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nConnection: close\r\n\r\n`);
      } finally { process.stderr.write = orig; }
      assert.match(raw, /^HTTP\/1.1 400/);
      assert.match(raw, /"kind":"input"/);
      assert.equal(logged, '');
    });
  }
});

describe('serve --dev-ui-port', () => {
  test('must be a port number', async () => {
    let err = '';
    const code = await main(['serve', '--port', '18997', '--dev-ui-port', 'x'], {}, { stdout: () => {}, stderr: (s) => { err += s; } });
    assert.equal(code, 2);
    assert.match(err, /^--dev-ui-port must be/);
  });
});

describe('serve ui dir', () => {
  test('is ui/.output/public when that folder exists, else undefined so GET / keeps the build hint', () => {
    const r = mkdtempSync(join(root, 'uidir-'));
    assert.equal(uiDirFor(r), undefined);
    mkdirSync(join(r, 'ui', '.output', 'public'), { recursive: true });
    assert.equal(uiDirFor(r), join(r, 'ui', '.output', 'public'));
  });
});

describe('serve --targets', () => {
  test('a relative path resolves against the current directory', async () => {
    const prev = process.cwd();
    process.chdir(root);
    let err = '';
    try {
      const code = await main(['serve', '--port', '18998', '--targets', 'bad1.json'], {}, { stdout: () => {}, stderr: (s) => { err += s; } });
      assert.equal(code, 2);
      assert.ok(err.includes('bad1.json') && !err.includes('cannot read'), err);
    } finally { process.chdir(prev); }
  });
});
