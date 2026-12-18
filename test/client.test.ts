import { test } from 'node:test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { VaultClient, VaultUnreachable } from '../src/vault/client.ts';
import type { Config } from '../src/config.ts';
import { startFakeVault } from './helpers/fake-vault.ts';

const TOKEN = 'test-token-not-real';
const cfg = (over: Partial<Config> = {}): Config => ({
  addrs: [],
  token: TOKEN,
  namespace: 'team-a',
  timeoutMs: 200,
  retries: 2,
  ...over,
});

test('sends token and namespace; auth:false sends no token', async () => {
  const v = await startFakeVault({ '/v1/sys/health': () => ({ status: 200, body: { ok: 1 } }) });
  try {
    const c = new VaultClient(v.addr, cfg());
    const r = await c.get('/v1/sys/health');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: 1 });
    await c.get('/v1/sys/health', { auth: false, query: { standbyok: 'true' } });
    assert.equal(v.calls[0].token, TOKEN);
    assert.equal(v.calls[0].namespace, 'team-a');
    assert.equal(v.calls[1].token, undefined);
    assert.equal(v.calls[1].path, '/v1/sys/health');
  } finally {
    await v.close();
  }
});

test('307 is returned with location, no second request', async () => {
  const v = await startFakeVault({
    '/v1/x': () => ({ status: 307, headers: { location: 'http://other:8200/v1/x' } }),
  });
  try {
    const r = await new VaultClient(v.addr, cfg()).get('/v1/x');
    assert.equal(r.status, 307);
    assert.equal(r.location, 'http://other:8200/v1/x');
    assert.equal(v.calls.length, 1);
  } finally {
    await v.close();
  }
});

test('502 then 200 retries once', async () => {
  let n = 0;
  const v = await startFakeVault({
    '/v1/x': () => (++n === 1 ? { status: 502 } : { status: 200, body: { a: 1 } }),
  });
  try {
    const r = await new VaultClient(v.addr, cfg()).get('/v1/x');
    assert.equal(r.status, 200);
    assert.equal(v.calls.length, 2);
  } finally {
    await v.close();
  }
});

test('404 is returned, not retried; 503 and 501 are not retried', async () => {
  const v = await startFakeVault({
    '/v1/n': () => ({ status: 404, body: { errors: [] } }),
    '/v1/s': () => ({ status: 503 }),
    '/v1/i': () => ({ status: 501 }),
  });
  try {
    const c = new VaultClient(v.addr, cfg());
    assert.equal((await c.get('/v1/n')).status, 404);
    assert.equal((await c.get('/v1/s')).status, 503);
    assert.equal((await c.get('/v1/i')).status, 501);
    assert.equal(v.calls.length, 3);
  } finally {
    await v.close();
  }
});

test('timeout throws VaultUnreachable after retries+1 attempts within 1.5 s, no token in message', async () => {
  const v = await startFakeVault({ '/v1/slow': () => ({ status: 200, delayMs: 1000 }) });
  try {
    const t0 = Date.now();
    await assert.rejects(
      new VaultClient(v.addr, cfg()).get('/v1/slow'),
      (e: unknown) => {
        assert.ok(e instanceof VaultUnreachable);
        assert.equal(e.addr, v.addr);
        assert.ok(!e.message.includes(TOKEN) && !e.reason.includes(TOKEN));
        return true;
      },
    );
    assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
    assert.equal(v.calls.length, 3);
  } finally {
    await v.close();
  }
});

test('connection refused throws VaultUnreachable without the token', async () => {
  const v = await startFakeVault({});
  const addr = v.addr;
  await v.close();
  await assert.rejects(new VaultClient(addr, cfg()).get('/v1/x'), (e: unknown) => {
    assert.ok(e instanceof VaultUnreachable);
    assert.ok(!e.message.includes(TOKEN));
    return true;
  });
});

test('429 then 200 returns 200 after exactly 2 calls', async () => {
  let n = 0;
  const v = await startFakeVault({
    '/v1/x': () => (++n === 1 ? { status: 429 } : { status: 200, body: {} }),
  });
  try {
    assert.equal((await new VaultClient(v.addr, cfg()).get('/v1/x')).status, 200);
    assert.equal(v.calls.length, 2);
  } finally {
    await v.close();
  }
});

test('a stall in the body phase reports a timeout reason', async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-length': '100' });
    res.write('{');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await assert.rejects(new VaultClient(addr, cfg({ retries: 0 })).get('/v1/x'), (e: unknown) => {
      assert.ok(e instanceof VaultUnreachable);
      assert.equal(e.reason, 'timeout after 200 ms');
      return true;
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a response body over 16 MiB is VaultUnreachable with reason response too large', async () => {
  const srv = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('"' + 'a'.repeat(17 * 1024 * 1024) + '"');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const addr = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    await assert.rejects(
      new VaultClient(addr, cfg({ timeoutMs: 5000, retries: 0 })).get('/v1/x'),
      (e: unknown) => e instanceof VaultUnreachable && e.reason === 'response too large (over 16 MiB)',
    );
  } finally {
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }
});

test('an address with a path prefix keeps it, with or without a trailing slash', async () => {
  const v = await startFakeVault({ '/vault/v1/sys/health': () => ({ status: 200, body: { ok: 1 } }) });
  try {
    for (const a of [`${v.addr}/vault`, `${v.addr}/vault/`]) assert.equal((await new VaultClient(a, cfg()).get('/v1/sys/health')).status, 200, a);
    assert.deepEqual(v.calls.map((c) => c.path), ['/vault/v1/sys/health', '/vault/v1/sys/health']);
  } finally {
    await v.close();
  }
});

test('timeoutMs overrides the timeout; retryTimeout false sends a timed-out call once, other errors still retry', async () => {
  let n = 0;
  const v = await startFakeVault({
    '/v1/slow': () => ({ status: 200, body: {}, delayMs: 300 }),
    '/v1/flaky': () => (++n === 1 ? { status: 502 } : { status: 200, body: {} }),
  });
  try {
    const c = new VaultClient(v.addr, cfg({ timeoutMs: 100 }));
    await assert.rejects(c.get('/v1/slow', { retryTimeout: false }), (e: unknown) => e instanceof VaultUnreachable && e.reason === 'timeout after 100 ms');
    assert.equal(v.calls.filter((x) => x.path === '/v1/slow').length, 1);
    assert.equal((await c.get('/v1/slow', { timeoutMs: 2000, retryTimeout: false })).status, 200);
    assert.equal((await c.get('/v1/flaky', { retryTimeout: false })).status, 200);
    assert.equal(n, 2);
  } finally {
    await v.close();
  }
});
