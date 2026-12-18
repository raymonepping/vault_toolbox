import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { startServer } from '../src/api/server.ts';
import { call } from './helpers/api.ts';
import { startFakeVault } from './helpers/fake-vault.ts';

const NOW = new Date('2026-12-18T10:00:00Z');
const STAMP = '20261218T100000Z';
const fx = (n: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const ACT = fx('activity-2026.json');
const root = mkdtempSync(join(tmpdir(), 'vtbx-saved-'));
const outside = mkdtempSync(join(tmpdir(), 'vtbx-outside-'));
const uiDir = join(root, 'ui');
const saved = join(root, 'reports', 'saved');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]);

const healthy = {
  '/v1/sys/health': () => ({ status: 200, body: { initialized: true, sealed: false, version: '1.19.0', cluster_name: 'c1', server_time_utc: NOW.getTime() / 1000 } }),
  '/v1/sys/seal-status': () => ({ status: 200, body: { type: 'shamir', t: 1, n: 1 } }),
  '/v1/auth/token/lookup-self': () => ({ status: 200, body: { data: { ttl: 999999, policies: ['default'] } } }),
  '/v1/sys/mounts': () => ({ status: 200, body: { data: {} } }),
  '/v1/sys/auth': () => ({ status: 200, body: { data: {} } }),
  '/v1/sys/internal/counters/config': () => ({ status: 200, body: { data: { enabled: 'enable', retention_months: 48 } } }),
  '/v1/sys/internal/counters/activity': () => ({ status: 200, body: ACT }),
};

let v: Awaited<ReturnType<typeof startFakeVault>>;
let srv: Awaited<ReturnType<typeof startServer>>;
let bare: Awaited<ReturnType<typeof startServer>>;
before(async () => {
  v = await startFakeVault(healthy);
  writeFileSync(join(root, 'tok'), 'hvs.FAKEfakeFAKEfakeFAKEfake\n');
  writeFileSync(join(root, 'targets.json'), JSON.stringify({ targets: [{ id: 'lab', label: 'Lab', addrs: [v.addr], token_file: 'tok' }] }));
  mkdirSync(join(uiDir, 'assets'), { recursive: true });
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><title>ui</title>');
  writeFileSync(join(uiDir, 'assets', 'app.js'), 'export {};');
  writeFileSync(join(uiDir, 'assets', 'logo.png'), PNG);
  writeFileSync(join(uiDir, 'assets', 'blob.xyz'), 'x');
  writeFileSync(join(root, 'secret.txt'), 'top secret');
  symlinkSync(join(root, 'secret.txt'), join(uiDir, 'assets', 'leak.txt'));
  srv = await startServer({ port: 0, root, targetsPath: 'targets.json', uiDir, now: () => NOW });
  bare = await startServer({ port: 0, root, targetsPath: 'targets.json', now: () => NOW });
});
after(async () => { await srv.close(); await bare.close(); await v.close(); });

const post = (path: string, body: unknown) => call(srv.url, 'POST', path, { body });
const save = async (run: string, label: string, args: object = { target: 'lab' }) => {
  const r = await post(run, args);
  assert.equal(r.status, 200, r.text);
  return post('/api/saved', { label, run_id: r.json.run_id });
};

describe('save', () => {
  test('a doctor run writes json, md and csv under reports/saved/<label>/ and lists it', async () => {
    const s = await save('/api/run/doctor', 'My Lab');
    assert.equal(s.status, 200, s.text);
    assert.equal(s.json.path, `My_Lab/doctor-${STAMP}.json`);
    assert.ok(existsSync(join(saved, 'My_Lab', `doctor-${STAMP}.json`)));
    assert.ok(existsSync(join(saved, 'My_Lab', `doctor-${STAMP}.md`)));
    const l = await call(srv.url, 'GET', '/api/saved');
    assert.deepEqual(l.json.saved.find((e: any) => e.path === s.json.path), { path: s.json.path, kind: 'doctor', label: 'My_Lab', generated_at: NOW.toISOString() });
  });

  test('saving the same run twice overwrites without error', async () => {
    const r = await post('/api/run/doctor', { target: 'lab' });
    for (let i = 0; i < 2; i++) assert.equal((await post('/api/saved', { label: 'twice', run_id: r.json.run_id })).status, 200);
    assert.equal(readdirSync(join(saved, 'twice')).filter((n) => n.endsWith('.json')).length, 1);
  });

  test('a clients run also writes the activity export, csv included', async () => {
    const s = await save('/api/run/clients', 'cl', { target: 'lab', start: '2025-12-01', end: '2026-11-30' });
    assert.equal(s.status, 200, s.text);
    const names = readdirSync(join(saved, 'cl'));
    assert.ok(names.some((n) => n.startsWith('activity-') && n.endsWith('.json')), names.join());
    assert.ok(names.some((n) => n.startsWith('clients-') && n.endsWith('.csv')), names.join());
    assert.ok(!names.some((n) => n.startsWith('.')), 'no temp files left');
  });

  test('a consumption count run never writes the uploaded export', async () => {
    const s = await save('/api/run/consumption/count', 'cc', { export: ACT, export_name: 'customer.json' });
    assert.equal(s.status, 200, s.text);
    const names = readdirSync(join(saved, 'cc'));
    assert.ok(names.length > 0);
    for (const n of names) {
      assert.ok(n.startsWith('consumption.count-'), n);
      assert.ok(!readFileSync(join(saved, 'cc', n), 'utf8').includes('"customer.json"') || n.endsWith('.json'));
    }
    assert.ok(!names.some((n) => n.includes('customer') || n.startsWith('activity')));
  });

  test('unknown run_id is 404; bad bodies are 400', async () => {
    assert.equal((await post('/api/saved', { label: 'x', run_id: '0'.repeat(32) })).status, 404);
    assert.equal((await post('/api/saved', { label: 'x' })).status, 400);
    assert.equal((await post('/api/saved', { run_id: 'a' })).status, 400);
    assert.equal((await post('/api/saved', [])).status, 400);
  });

  test('bad labels are 400 and nothing is written outside reports/saved', async () => {
    const r = await post('/api/run/consumption/count', { export: ACT });
    const before = readdirSync(root).sort();
    for (const label of ['../x', '/etc', '..', '.', '...', 'a/b', 'a\\b', '', 'x'.repeat(65), 'a\0b', 5]) {
      const s = await post('/api/saved', { label, run_id: r.json.run_id });
      assert.equal(s.status, 400, `${JSON.stringify(label)} -> ${s.status}`);
    }
    assert.deepEqual(readdirSync(root).sort(), before);
    assert.ok(!existsSync(join(saved, '..', 'x')) && !existsSync(join(root, 'etc')));
    assert.equal((await post('/api/saved', { label: 'x'.repeat(64), run_id: r.json.run_id })).status, 200);
  });
});

describe('saved reads', () => {
  test('GET /api/saved/<path> returns the report; the list is newest first and skips non-reports', async () => {
    const s = await save('/api/run/consumption/count', 'rd', { export: ACT });
    writeFileSync(join(saved, 'rd', 'junk.json'), '{"a":1}');
    writeFileSync(join(saved, 'rd', 'broken.json'), '{nope');
    writeFileSync(join(saved, 'loose.json'), '{}');
    const r = await call(srv.url, 'GET', `/api/saved/${s.json.path}`);
    assert.equal(r.status, 200);
    assert.equal(r.json.tool, 'vault_toolbox');
    assert.match(String(r.headers['content-type']), /^application\/json/);
    const l = (await call(srv.url, 'GET', '/api/saved')).json.saved;
    assert.ok(l.length >= 2);
    assert.ok(!l.some((e: any) => /junk|broken|loose/.test(e.path)));
    const t = l.map((e: any) => e.generated_at);
    assert.deepEqual(t, [...t].sort().reverse());
  });

  test('path tricks and a symlink out of reports/saved are 404', async () => {
    writeFileSync(join(outside, 'x.json'), JSON.stringify({ tool: 'vault_toolbox', kind: 'doctor', generated_at: NOW.toISOString() }));
    symlinkSync(outside, join(saved, 'lnk'));
    for (const p of ['..%2F..%2Fpackage.json', '%2e%2e/x', 'lnk/x.json', 'nope/none.json', '%5C..%5Cx', 'My_Lab', 'My_Lab/%00']) {
      const r = await call(srv.url, 'GET', `/api/saved/${p}`);
      assert.equal(r.status, 404, `${p} -> ${r.status}`);
    }
    assert.ok(!(await call(srv.url, 'GET', '/api/saved')).json.saved.some((e: any) => e.path.startsWith('lnk')));
  });
});

describe('static ui', () => {
  test('serves index.html at / and for /health (SPA fallback)', async () => {
    for (const p of ['/', '/health', '/a/b/c']) {
      const r = await call(srv.url, 'GET', p);
      assert.equal(r.status, 200, p);
      assert.match(String(r.headers['content-type']), /^text\/html/);
      assert.ok(r.text.includes('<title>ui</title>'));
    }
  });

  test('serves assets by extension, binary intact, unknown extension as octet-stream, HEAD has no body', async () => {
    assert.match(String((await call(srv.url, 'GET', '/assets/app.js')).headers['content-type']), /^(text|application)\/javascript/);
    assert.equal((await call(srv.url, 'GET', '/assets/blob.xyz')).headers['content-type'], 'application/octet-stream');
    const png = await call(srv.url, 'GET', '/assets/logo.png');
    assert.equal(png.headers['content-type'], 'image/png');
    assert.equal(png.headers['content-length'], String(PNG.length));
    const h = await call(srv.url, 'HEAD', '/assets/app.js');
    assert.equal(h.status, 200);
    assert.equal(h.text, '');
    assert.equal((await call(srv.url, 'GET', '/')).headers['cache-control'], 'no-store');
  });

  test('a path escaping uiDir is 404, also through a symlink', async () => {
    // The URL parser folds /%2e%2e/ before routing, so that form lands on the fallback and cannot leak.
    for (const p of ['/%2e%2e/secret.txt', '/assets/%2e%2e/%2e%2e/secret.txt']) assert.ok(!(await call(srv.url, 'GET', p)).text.includes('top secret'));
    assert.ok(!(await call(srv.url, 'GET', '/api/saved/../../package.json')).text.includes('"name"'));
    for (const p of ['/..%2Fsecret.txt', '/assets/leak.txt', '/%5C..%5Csecret.txt']) {
      const r = await call(srv.url, 'GET', p);
      assert.equal(r.status, 404, `${p} -> ${r.status}`);
      assert.ok(!r.text.includes('top secret'));
    }
  });

  test('API routes still win over static; a missing API route is a JSON 404; POST outside the API is not served', async () => {
    assert.equal((await call(srv.url, 'GET', '/api/health')).json.ok, true);
    const m = await call(srv.url, 'GET', '/api/nope');
    assert.equal(m.status, 404);
    assert.equal(m.json.error.kind, 'not_found');
    assert.equal((await call(srv.url, 'POST', '/health', { body: {} })).status, 404);
  });

  test('without uiDir, GET / is 404 with the build hint', async () => {
    const r = await call(bare.url, 'GET', '/');
    assert.equal(r.status, 404);
    assert.equal(r.text, 'UI not built: run make ui-build');
  });
});
