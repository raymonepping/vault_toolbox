import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../src/cli.ts';
import { startFakeVault } from './helpers/fake-vault.ts';

const TOKEN = 'test-token-not-real';
const NOW = new Date('2026-12-18T10:00:00Z');

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s), now: () => NOW } };
}
const vault = (sealed: boolean) =>
  startFakeVault({
    '/v1/sys/health': () => ({
      status: sealed ? 503 : 200,
      body: { initialized: true, sealed, version: '1.19.0', cluster_name: 'c1', server_time_utc: NOW.getTime() / 1000 },
    }),
    '/v1/sys/seal-status': () => ({ status: 200, body: { type: 'shamir', t: 1, n: 1 } }),
    '/v1/auth/token/lookup-self': () => ({ status: 200, body: { data: { ttl: 999999, policies: ['default'] } } }),
    '/v1/sys/mounts': () => ({ status: 200, body: { data: {} } }),
    '/v1/sys/auth': () => ({ status: 200, body: { data: {} } }),
  });

test('doctor --json prints a Report, exit 1 when a node is sealed, token never printed', async () => {
  const v = await vault(true);
  try {
    const t = io();
    const code = await main(['doctor', '--json', '--addr', v.addr], { VAULT_TOKEN: TOKEN }, t.io);
    assert.equal(code, 1);
    const report = JSON.parse(t.out.join(''));
    assert.equal(report.instrument, 'doctor');
    assert.equal(report.generated_at, NOW.toISOString());
    assert.equal((t.out.join('') + t.err.join('')).includes(TOKEN), false);
  } finally {
    await v.close();
  }
});

test('doctor human output, exit 0 when healthy', async () => {
  const v = await vault(false);
  try {
    const t = io();
    const code = await main(['doctor', '--no-color'], { VAULT_TOKEN: TOKEN, VAULT_ADDR: v.addr }, t.io);
    assert.equal(code, 0);
    assert.match(t.out.join(''), /✓/);
    assert.equal((t.out.join('') + t.err.join('')).includes(TOKEN), false);
  } finally {
    await v.close();
  }
});

test('unknown command and usage errors return 2 with usage on stderr', async () => {
  let t = io();
  assert.equal(await main(['nope'], {}, t.io), 2);
  assert.match(t.err.join(''), /usage/i);
  t = io();
  assert.equal(await main(['doctor', '--bogus'], {}, t.io), 2);
  t = io();
  assert.equal(await main(['doctor'], { VAULT_SKIP_VERIFY: '1', VAULT_ADDR: 'http://127.0.0.1:1' }, t.io), 2);
  assert.match(t.err.join(''), /VAULT_SKIP_VERIFY/);
  assert.equal(t.out.length, 0);
});

test('human output strips control characters from Vault strings', async () => {
  const { renderHuman } = await import('../src/render/human.ts');
  const { makeReport } = await import('../src/contract.ts');
  const r = makeReport('doctor', {}, [{ id: 'doctor.x', subject: 'cluster:a\u001b[31mb', title: 'T\u0007', severity: 'info', detail: 'd\u009b1\u007f\tok', evidence: {}, hint: 'h\u001b' }], {}, new Date(0));
  const out = renderHuman(r, { color: false });
  assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(out), false);
  assert.ok(out.includes('\tok'));
});

test('an unexpected error exits 3 with a one-line message and no stack', async () => {
  const t = io();
  t.io.now = () => { throw new Error('boom'); };
  const code = await main(['consumption', 'count', '--file', 'x.json'], {}, t.io);
  assert.equal(code, 3);
  const e = t.err.join('');
  assert.match(e, /^unexpected error: boom\n$/);
  assert.equal(e.includes('    at '), false);
});

test('a flag the command does not use is a usage error naming it; nothing runs', async () => {
  const v = await vault(false);
  try {
    for (const [argv, flags] of [
      [['doctor', '--addr', v.addr, '--top', '3', '--csv-locale', 'eu'], '--csv-locale, --top'],
      [['serve', '--addr', v.addr], '--addr'],
      [['consumption', 'namespaces', '--file', 'x.json', '--top', '3'], '--top'],
      [['clients', '--addr', v.addr, '--file', 'x.json'], '--file'],
    ] as const) {
      const t = io();
      assert.equal(await main([...argv], { VAULT_TOKEN: TOKEN }, t.io), 2, argv.join(' '));
      assert.match(t.err.join(''), new RegExp(`does not use ${flags}`));
      assert.equal(t.out.length, 0);
    }
    assert.equal(v.calls.length, 0);
  } finally {
    await v.close();
  }
});

test('a token file readable by others adds an info finding with the chmod hint, path only', async () => {
  const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const d = mkdtempSync(join(tmpdir(), 'vtbx-cli-'));
  const v = await vault(false);
  try {
    const f = join(d, 'tok');
    writeFileSync(f, TOKEN + '\n');
    chmodSync(f, 0o644);
    let t = io();
    assert.equal(await main(['doctor', '--addr', v.addr, '--json'], { VAULT_TOKEN_FILE: f }, t.io), 0);
    const m = JSON.parse(t.out.join('')).findings.find((x: { id: string }) => x.id === 'doctor.token_file_mode');
    assert.equal(m.severity, 'info');
    assert.equal(m.hint, `chmod 600 ${f}`);
    assert.ok(!t.out.join('').includes(TOKEN));
    chmodSync(f, 0o600);
    t = io();
    await main(['doctor', '--addr', v.addr, '--json'], { VAULT_TOKEN_FILE: f }, t.io);
    assert.ok(!JSON.parse(t.out.join('')).findings.some((x: { id: string }) => x.id === 'doctor.token_file_mode'));
  } finally {
    await v.close();
    rmSync(d, { recursive: true, force: true });
  }
});

const closedAddr = async (): Promise<string> => {
  const v = await startFakeVault({});
  await v.close();
  return v.addr;
};

test('doctor and clients against an unreachable Vault: exit 1, a fail naming it, no stack, token never printed', async () => {
  const addr = await closedAddr();
  for (const cmd of ['doctor', 'clients']) {
    const t = io();
    const code = await main([cmd, '--json', '--addr', addr, '--timeout', '500'], { VAULT_TOKEN: TOKEN }, t.io);
    assert.equal(code, 1, cmd);
    const report = JSON.parse(t.out.join(''));
    assert.ok(report.findings.some((f: { severity: string; detail: string }) => f.severity === 'fail' && /unreachable/.test(f.detail)), cmd);
    assert.equal(t.err.join('').includes(' at '), false, `${cmd}: no stack`);
    assert.equal((t.out.join('') + t.err.join('')).includes(TOKEN), false, cmd);
  }
});

test('--timeout bounds a slow node; a bad --timeout is a usage error before any call', async () => {
  const v = await startFakeVault({ '/v1/sys/health': () => ({ status: 200, body: {}, delayMs: 2000 }) });
  try {
    const t = io();
    const started = Date.now();
    const code = await main(['doctor', '--json', '--addr', v.addr, '--timeout', '150'], { VAULT_TOKEN: TOKEN }, t.io);
    assert.equal(code, 1);
    assert.ok(Date.now() - started < 1500, 'gave up well before the 2 s answer');
    assert.ok(JSON.parse(t.out.join('')).findings.some((f: { id: string; severity: string }) => f.id === 'doctor.reachable' && f.severity === 'fail'));
    const before = v.calls.length;
    const bad = io();
    assert.equal(await main(['doctor', '--addr', v.addr, '--timeout', 'soon'], { VAULT_TOKEN: TOKEN }, bad.io), 2);
    assert.match(bad.err.join(''), /invalid --timeout/);
    assert.equal(v.calls.length, before, 'no call for a usage error');
  } finally {
    await v.close();
  }
});

test('doctor with no token: one warn, no authenticated call, exit 0', async () => {
  const v = await vault(false);
  try {
    const t = io();
    const code = await main(['doctor', '--json', '--addr', v.addr], {}, t.io);
    assert.equal(code, 0);
    const report = JSON.parse(t.out.join(''));
    const tok = report.findings.filter((f: { id: string }) => f.id === 'doctor.token');
    assert.equal(tok.length, 1);
    assert.equal(tok[0].severity, 'warn');
    assert.match(tok[0].detail, /no token configured/);
    assert.equal(v.calls.some((c) => c.token !== undefined), false, 'no call carried a token');
    assert.equal(v.calls.some((c) => ['/v1/auth/token/lookup-self', '/v1/sys/mounts', '/v1/sys/auth'].includes(c.path)), false);
  } finally {
    await v.close();
  }
});

test('fake vault: close() cancels a delayed answer, so the process has no timer left', async () => {
  const v = await startFakeVault({ '/v1/slow': () => ({ status: 200, body: {}, delayMs: 60_000 }) });
  const req = fetch(`${v.addr}/v1/slow`).catch(() => null);
  while (v.calls.length === 0) await new Promise((r) => setTimeout(r, 5));
  const before = process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length;
  await v.close();
  await req;
  assert.equal(process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length, before - 1);
});
