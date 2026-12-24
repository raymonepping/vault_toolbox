import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, UsageError } from '../src/config.ts';

const base = { VAULT_ADDR: 'http://127.0.0.1:8200' };
const ROOT = mkdtempSync(join(tmpdir(), 'vtbx-config-'));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const mk = (): string => mkdtempSync(join(ROOT, 'd-'));

test('VAULT_SKIP_VERIFY truthy is a usage error', () => {
  assert.throws(() => loadConfig({ ...base, VAULT_SKIP_VERIFY: 'true' }, {}), UsageError);
});

test('https without VAULT_CACERT is a usage error', () => {
  assert.throws(() => loadConfig({ VAULT_ADDR: 'https://vault.example:8200' }, {}), UsageError);
  const ca = join(mk(), 'ca.pem');
  writeFileSync(ca, 'not-a-real-cert');
  const c = loadConfig({ VAULT_ADDR: 'https://vault.example:8200', VAULT_CACERT: ca }, {});
  assert.equal(c.caCert, ca);
});

test('http only for loopback', () => {
  assert.throws(() => loadConfig({ VAULT_ADDR: 'http://10.0.0.5:8200' }, {}), UsageError);
  assert.doesNotThrow(() => loadConfig({ VAULT_ADDR: 'http://localhost:8200' }, {}));
  assert.doesNotThrow(() => loadConfig({ VAULT_ADDR: 'http://[::1]:8200' }, {}));
  assert.throws(() => loadConfig({ VAULT_ADDR: 'http://[::2]:8200' }, {}), /http is allowed only/);
});

test('a scheme other than http or https is named in the error', () => {
  assert.throws(() => loadConfig({ VAULT_ADDR: 'ftp://127.0.0.1:8200' }, {}), /unsupported scheme ftp: in ftp:\/\/127\.0\.0\.1:8200: use https/);
});

test('VAULT_TOKEN_FILE is read and trimmed, and wins over VAULT_TOKEN', () => {
  const f = join(mk(), 'tok');
  writeFileSync(f, 'test-token-not-real\n');
  const c = loadConfig({ ...base, VAULT_TOKEN_FILE: f, VAULT_TOKEN: 'other-not-real' }, {});
  assert.equal(c.token, 'test-token-not-real');
});

test('unreadable token file is a usage error without the path contents', () => {
  assert.throws(() => loadConfig({ ...base, VAULT_TOKEN_FILE: '/nonexistent/tok' }, {}), UsageError);
});

test('--addr repeated gives two addresses; precedence flag > VTBX_ADDRS > VAULT_ADDR', () => {
  const c = loadConfig(base, { addr: ['http://127.0.0.1:1', 'http://127.0.0.1:2'] });
  assert.deepEqual(c.addrs, ['http://127.0.0.1:1', 'http://127.0.0.1:2']);
  const d = loadConfig({ ...base, VTBX_ADDRS: 'http://127.0.0.1:3, http://localhost:4' }, {});
  assert.deepEqual(d.addrs, ['http://127.0.0.1:3', 'http://localhost:4']);
  assert.deepEqual(loadConfig(base, {}).addrs, ['http://127.0.0.1:8200']);
});

test('no address throws; defaults and timeout flag', () => {
  assert.throws(() => loadConfig({}, {}), UsageError);
  const c = loadConfig(base, {});
  assert.equal(c.timeoutMs, 5000);
  assert.equal(c.retries, 2);
  assert.equal(loadConfig(base, { timeout: '750' }).timeoutMs, 750);
  assert.throws(() => loadConfig(base, { timeout: 'abc' }), UsageError);
});

test('namespace from flag, else VAULT_NAMESPACE', () => {
  assert.equal(loadConfig({ ...base, VAULT_NAMESPACE: 'a' }, {}).namespace, 'a');
  assert.equal(loadConfig({ ...base, VAULT_NAMESPACE: 'a' }, { namespace: 'b' }).namespace, 'b');
});

test('missing VAULT_CACERT file is a usage error naming the path', () => {
  assert.throws(
    () => loadConfig({ VAULT_ADDR: 'https://vault.example:8200', VAULT_CACERT: '/nonexistent/ca.pem' }, {}),
    (e: unknown) => e instanceof UsageError && e.message.includes('/nonexistent/ca.pem'),
  );
});

test('empty or whitespace-only VAULT_TOKEN_FILE is a usage error naming the file', () => {
  const f = join(mk(), 'tok');
  writeFileSync(f, ' \n');
  assert.throws(
    () => loadConfig({ ...base, VAULT_TOKEN_FILE: f }, {}),
    (e: unknown) => e instanceof UsageError && e.message.includes(f),
  );
});

test('token with whitespace or control characters is rejected without echoing it', () => {
  for (const bad of ['test-token not-real', 'test-token\u0007-not-real', 'test-token\r\nX-Evil: 1']) {
    const f = join(mk(), 'tok');
    writeFileSync(f, bad + '\n');
    for (const env of [{ ...base, VAULT_TOKEN: bad }, { ...base, VAULT_TOKEN_FILE: f }]) {
      assert.throws(
        () => loadConfig(env, {}),
        (e: unknown) => e instanceof UsageError && !e.message.includes('test-token'),
      );
    }
  }
});

test('VAULT_CACERT that is a directory is a usage error naming the path', () => {
  const d = mk();
  assert.throws(() => loadConfig({ VAULT_ADDR: 'https://vault.example:8200', VAULT_CACERT: d }, {}),
    (e: Error) => e instanceof UsageError && e.message.includes(d));
});

test('duplicate addresses are dropped, first occurrence kept', () => {
  const c = loadConfig({}, { addr: ['http://127.0.0.1:8200', 'http://127.0.0.1:8201', 'http://127.0.0.1:8200/'] });
  assert.deepEqual(c.addrs, ['http://127.0.0.1:8200', 'http://127.0.0.1:8201']);
});

test('addresses with a path prefix on one host stay distinct; a trailing slash is still the same node', () => {
  const c = loadConfig({}, { addr: ['http://127.0.0.1:8200/a', 'http://127.0.0.1:8200/b', 'http://127.0.0.1:8200/a/'] });
  assert.deepEqual(c.addrs, ['http://127.0.0.1:8200/a', 'http://127.0.0.1:8200/b']);
});

test('a token file readable by group or others sets tokenFileOpen; mode 600 does not', () => {
  const f = join(mk(), 'tok');
  writeFileSync(f, 'test-token-not-real\n');
  chmodSync(f, 0o644);
  assert.equal(loadConfig({ ...base, VAULT_TOKEN_FILE: f }, {}).tokenFileOpen, true);
  chmodSync(f, 0o600);
  assert.equal(loadConfig({ ...base, VAULT_TOKEN_FILE: f }, {}).tokenFileOpen, undefined);
  assert.equal(loadConfig({ ...base, VAULT_TOKEN: 'test-token-not-real' }, {}).tokenFileOpen, undefined);
});
