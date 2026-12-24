import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runReader, parseTtl } from '../src/app/reader.ts';
import { UsageError } from '../src/config.ts';
import { main } from '../src/cli.ts';
import { startFakeVault } from './helpers/fake-vault.ts';

const TOKEN = 's.FAKE-reader-token-not-real';
const ADMIN = 'hvs.FAKE-admin-not-real';
const POL = 'sys/policies/acl/vault-toolbox-reader';
const ROLE = 'auth/token/roles/vault-toolbox-reader';
const MINT = 'auth/token/create/vault-toolbox-reader';
const policyText = readFileSync(new URL('../policy/vault-toolbox-reader.hcl', import.meta.url), 'utf8');

async function vault(o: { health?: Record<string, unknown>; caps?: Record<string, string[]>; roleStatus?: number; prior?: string } = {}) {
  const caps = o.caps ?? { [POL]: ['update'], [ROLE]: ['create', 'update'], [MINT]: ['update'] };
  return startFakeVault({
    '/v1/sys/health': () => ({ status: 200, body: { initialized: true, sealed: false, version: '2.2.2+ent', cluster_name: 'c1', ...o.health } }),
    '/v1/sys/capabilities-self': () => ({ status: 200, body: { data: caps } }),
    [`/v1/${POL}`]: (req) => (req.method === 'GET' && o.prior !== undefined ? { status: 200, body: { data: { policy: o.prior } } } : { status: 204 }),
    [`/v1/${ROLE}`]: () => ({ status: o.roleStatus ?? 204 }),
    [`/v1/${MINT}`]: () => ({ status: 200, body: { auth: { client_token: TOKEN, lease_duration: 3600 } } }),
  });
}
const mk = (addr: string, extra = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'vtbx-reader-'));
  return { root, target: { id: 't1', label: 't1', addrs: [addr], token_file: '.secrets/t1-reader-token', primary: addr, ...extra } };
};
const run = (s: ReturnType<typeof mk>, env: NodeJS.ProcessEnv, print = false, ttl = '24h') => runReader({ ...s, env, ttl, print });
const writes = (v: { calls: { method: string; path: string; body?: string }[] }) => v.calls.filter((c) => c.method !== 'GET' && !c.path.endsWith('capabilities-self'));

test('reader: no VAULT_TOKEN prints the commands, exit 0, no call made, no file', async () => {
  const v = await vault();
  try {
    const s = mk(v.addr);
    const r = await run(s, {});
    assert.equal(r.exit, 0);
    assert.ok(r.lines.some((l) => l.startsWith('vault policy write vault-toolbox-reader')));
    assert.equal(v.calls.length, 0);
    assert.equal(existsSync(join(s.root, '.secrets')), false);
  } finally { await v.close(); }
});

test('reader: --print shows the mint-reader.sh line first, with the target primary, CA, token file and TTL', async () => {
  const v = await vault();
  try {
    const r = await run(mk(v.addr, { ca_cert: 'ca.pem' }), {}, true, '2h');
    assert.equal(r.lines[1], `scripts/mint-reader.sh --addr ${v.addr} --ca ca.pem --out .secrets/t1-reader-token --ttl 2h`);
  } finally { await v.close(); }
});

test('reader: --print redirects the minted token into the token file, never to the screen', async () => {
  const v = await vault();
  try {
    const r = await run(mk(v.addr), {}, true);
    assert.ok(r.lines.includes('(umask 077; vault write -field=token auth/token/create/vault-toolbox-reader ttl=24h > .secrets/t1-reader-token)'), r.lines.join('\n'));
  } finally { await v.close(); }
});

test('reader: an unwritable token folder exits 2 before any Vault write', async () => {
  const v = await vault();
  const s = mk(v.addr);
  try {
    mkdirSync(join(s.root, '.secrets'), { mode: 0o500 });
    const r = await run(s, { VAULT_TOKEN: ADMIN }).then((x) => x, (e) => e);
    assert.ok(r instanceof UsageError || r.exit === 2, String(r));
    assert.deepEqual(writes(v), []);
  } finally { chmodSync(join(s.root, '.secrets'), 0o700); await v.close(); }
});

test('reader: --print with a token makes no call', async () => {
  const v = await vault();
  try {
    const r = await run(mk(v.addr), { VAULT_TOKEN: ADMIN }, true);
    assert.equal(r.exit, 0);
    assert.equal(v.calls.length, 0);
  } finally { await v.close(); }
});

test('reader: preflight asks capabilities-self once; a missing capability exits 2, no write', async () => {
  const v = await vault({ caps: { [POL]: ['update'], [ROLE]: ['read'], [MINT]: ['update'] } });
  try {
    const r = await run(mk(v.addr), { VAULT_TOKEN: ADMIN });
    assert.equal(r.exit, 2);
    assert.ok(r.lines[0]!.includes(ROLE) && r.lines[0]!.includes('create or update'));
    assert.ok(r.lines.some((l) => l.startsWith('vault policy write')));
    assert.equal(v.calls.filter((c) => c.path.endsWith('capabilities-self')).length, 1);
    assert.deepEqual(writes(v), []);
  } finally { await v.close(); }
});

test('reader: happy path writes policy, role, mint in order; mode 600, dir 700, no token in output', async () => {
  const v = await vault();
  try {
    const s = mk(v.addr);
    const r = await run(s, { VAULT_TOKEN: ADMIN });
    assert.equal(r.exit, 0);
    const w = writes(v);
    assert.deepEqual(w.map((c) => `${c.method} ${c.path}`), [`PUT /v1/${POL}`, `POST /v1/${ROLE}`, `POST /v1/${MINT}`]);
    assert.deepEqual(JSON.parse(w[0]!.body!), { policy: policyText });
    assert.deepEqual(JSON.parse(w[1]!.body!), { allowed_policies: 'vault-toolbox-reader', orphan: true, renewable: false, token_explicit_max_ttl: '24h', token_no_default_policy: true });
    assert.deepEqual(JSON.parse(w[2]!.body!), { ttl: '24h' });
    const f = join(s.root, '.secrets/t1-reader-token');
    assert.equal(readFileSync(f, 'utf8').trim(), TOKEN);
    assert.equal(statSync(f).mode & 0o777, 0o600);
    assert.equal(statSync(join(s.root, '.secrets')).mode & 0o777, 0o700);
    assert.ok(!r.lines.join('\n').includes(TOKEN));
    assert.ok(r.lines[0]!.includes('ttl 1h'), r.lines[0]);
    assert.ok(r.lines[0]!.includes('.secrets/t1-reader-token'));
  } finally { await v.close(); }
});

test('reader: not active, or a DR or perf secondary: exit 2, no write', async () => {
  for (const health of [{ standby: true }, { replication_dr_mode: 'secondary' }, { replication_performance_mode: 'secondary' }]) {
    const v = await vault({ health });
    try {
      await assert.rejects(run(mk(v.addr), { VAULT_TOKEN: ADMIN }), (e) => e instanceof UsageError);
      assert.deepEqual(writes(v), []);
    } finally { await v.close(); }
  }
});

test('reader: no primary on the target is a usage error', async () => {
  const s = mk('http://127.0.0.1:1');
  delete (s.target as { primary?: string }).primary;
  await assert.rejects(run(s, { VAULT_TOKEN: ADMIN }), (e) => e instanceof UsageError && e.message.includes('--primary'));
});

test('reader: role write fails after the policy write: exit 1 naming done and failed steps', async () => {
  const v = await vault({ roleStatus: 403 });
  try {
    const s = mk(v.addr);
    const r = await run(s, { VAULT_TOKEN: ADMIN });
    assert.equal(r.exit, 1);
    assert.ok(r.lines[0]!.includes('role') && r.lines[0]!.includes('done: policy'));
    assert.equal(existsSync(join(s.root, '.secrets/t1-reader-token')), false);
  } finally { await v.close(); }
});

test('reader: VAULT_TOKEN with a newline or space is a usage error before any call', async () => {
  const v = await vault();
  try {
    for (const bad of [`${ADMIN}\n`, `${ADMIN} x`]) {
      await assert.rejects(run(mk(v.addr), { VAULT_TOKEN: bad }), (e) => e instanceof UsageError);
    }
    assert.equal(v.calls.length, 0);
  } finally { await v.close(); }
});

test('reader: an existing symlink at the token path is replaced; the link target is untouched', async () => {
  const v = await vault();
  try {
    const s = mk(v.addr);
    mkdirSync(join(s.root, '.secrets'));
    const victim = join(s.root, 'victim');
    writeFileSync(victim, 'keep');
    symlinkSync(victim, join(s.root, '.secrets/t1-reader-token'));
    const r = await run(s, { VAULT_TOKEN: ADMIN });
    assert.equal(r.exit, 0);
    assert.equal(readFileSync(victim, 'utf8'), 'keep');
    const st = lstatSync(join(s.root, '.secrets/t1-reader-token'));
    assert.ok(st.isFile() && !st.isSymbolicLink());
    assert.equal(st.mode & 0o777, 0o600);
  } finally { await v.close(); }
});

test('reader: cli rejects a bad ttl and an unknown target with exit 2', async () => {
  const err: string[] = [];
  const io = { stdout: () => {}, stderr: (x: string) => err.push(x) };
  assert.equal(await main(['reader', 'x', '--ttl', '5m', '--targets', '/nonexistent.json'], {}, io), 2);
  assert.equal(await main(['reader', 'x', '--print', '--targets', '/nonexistent.json'], {}, io), 2);
});

test('parseTtl: 24h, 90m ok; 5m, 769h, 1d, empty refused', () => {
  assert.equal(parseTtl('24h'), '24h');
  assert.equal(parseTtl('90m'), '90m');
  assert.equal(parseTtl('768h'), '768h');
  for (const bad of ['5m', '769h', '1d', '', '0h', '10', '-1h']) assert.throws(() => parseTtl(bad), UsageError, bad);
});

test('reader: a hand-edited policy of its name is replaced, and the success line says so', async () => {
  for (const [prior, said] of [['path "sys/*" { capabilities = ["read"] }', true], [policyText, false]] as const) {
    const v = await vault({ prior });
    try {
      const r = await run(mk(v.addr), { VAULT_TOKEN: ADMIN });
      assert.equal(r.exit, 0);
      assert.equal(/replaced a different policy of that name/.test(r.lines[0]!), said, r.lines[0]);
      assert.ok(v.calls.some((c) => c.method === 'PUT' && c.path === `/v1/${POL}`));
    } finally { await v.close(); }
  }
});

test('the reader policy only reads: read everywhere, sudo only on sys/audit', () => {
  const blocks = [...policyText.matchAll(/path "([^"]+)" \{\s*capabilities = \[([^\]]*)\]/g)].map((m) => [m[1]!, m[2]!.replace(/[\s"]/g, '')] as const);
  assert.equal(blocks.length, 8);
  for (const [path, caps] of blocks) assert.equal(caps, path === 'sys/audit' ? 'read,sudo' : 'read', path);
});
