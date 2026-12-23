import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { startServer } from '../src/api/server.ts';
import { call, signIn } from './helpers/api.ts';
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

const IMPORTMAP = '{"imports":{"#entry":"/assets/app.js"}}';
const CONFIG = 'window.__NUXT__={};window.__NUXT__.config={app:{buildId:"b1"}}';
const DATA = '[{"state":1}]';
const INDEX = `<!doctype html><title>ui</title><script type="importmap">${IMPORTMAP}</script>`
  + '<script type="module" src="/assets/app.js" crossorigin></script>'
  + `<script>${CONFIG}</script><script type="application/json" data-nuxt-data="nuxt-app" id="__NUXT_DATA__">${DATA}</script>`;

let v: Awaited<ReturnType<typeof startFakeVault>>;
let srv: Awaited<ReturnType<typeof startServer>>;
let bare: Awaited<ReturnType<typeof startServer>>;
before(async () => {
  v = await startFakeVault(healthy);
  writeFileSync(join(root, 'tok'), 'hvs.FAKEfakeFAKEfakeFAKEfake\n');
  writeFileSync(join(root, 'targets.json'), JSON.stringify({ targets: [{ id: 'lab', label: 'Lab', addrs: [v.addr], token_file: 'tok' }] }));
  mkdirSync(join(uiDir, 'assets'), { recursive: true });
  writeFileSync(join(uiDir, 'index.html'), INDEX);
  writeFileSync(join(uiDir, 'assets', 'app.js'), 'export {};');
  writeFileSync(join(uiDir, 'assets', 'logo.png'), PNG);
  writeFileSync(join(uiDir, 'assets', 'blob.xyz'), 'x');
  writeFileSync(join(root, 'secret.txt'), 'top secret');
  symlinkSync(join(root, 'secret.txt'), join(uiDir, 'assets', 'leak.txt'));
  srv = await startServer({ port: 0, root, targetsPath: 'targets.json', uiDir, now: () => NOW });
  bare = await startServer({ port: 0, root, targetsPath: 'targets.json', now: () => NOW });
  await signIn(srv.url, root);
  await signIn(bare.url, root);
});
after(async () => {
  await srv.close(); await bare.close(); await v.close();
  for (const d of [root, outside]) rmSync(d, { recursive: true, force: true });
});

const post = (path: string, body: unknown) => call(srv.url, 'POST', path, { body });
const save = async (run: string, label: string, args: object = { target: 'lab' }) => {
  const r = await post(run, args);
  assert.equal(r.status, 200, r.text);
  return post('/api/saved', { label, run_id: r.json.run_id });
};

describe('save', () => {
  test('a doctor run writes json and md (doctor has no csv) under reports/saved/<label>/ and lists it', async () => {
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
    assert.ok(names.includes(`clients-${STAMP}-activity.json`), names.join());
    assert.ok(names.some((n) => n.startsWith('clients-') && n.endsWith('.csv')), names.join());
    assert.ok(!names.some((n) => n.startsWith('.')), 'no temp files left');
  });

  test('two clients runs of the same window in one label keep separate activity exports', async () => {
    const a = await save('/api/run/clients', 'cl2', { target: 'lab', start: '2025-12-01', end: '2026-11-30' });
    const b = await save('/api/run/clients', 'cl2', { target: 'lab', start: '2025-12-01', end: '2026-11-30', entitlement: 5 });
    assert.equal(a.status, 200, a.text);
    assert.equal(b.status, 200, b.text);
    assert.notEqual(a.json.path, b.json.path);
    const acts = readdirSync(join(saved, 'cl2')).filter((n) => n.endsWith('-activity.json'));
    assert.equal(acts.length, 2, acts.join());
  });

  test('a second, different run in the same second gets a run id suffix and the first stays; the same run overwrites itself', async () => {
    const r1 = await post('/api/run/consumption/count', { export: ACT });
    const r2 = await post('/api/run/consumption/count', { export: fx('activity-2025.json') });
    const s1 = await post('/api/saved', { label: 'same', run_id: r1.json.run_id });
    const s2 = await post('/api/saved', { label: 'same', run_id: r2.json.run_id });
    assert.equal(s1.json.path, `same/consumption.count-${STAMP}.json`);
    assert.equal(s2.json.path, `same/consumption.count-${STAMP}_${r2.json.run_id.slice(0, 8)}.json`);
    assert.equal(JSON.parse(readFileSync(join(saved, s1.json.path), 'utf8')).target.source, 'upload');
    assert.deepEqual(JSON.parse(readFileSync(join(saved, s1.json.path), 'utf8')).data, r1.json.report.data);
    assert.deepEqual(JSON.parse(readFileSync(join(saved, s2.json.path), 'utf8')).data, r2.json.report.data);
    for (const [r, s] of [[r1, s1], [r2, s2]] as const) assert.equal((await post('/api/saved', { label: 'same', run_id: r.json.run_id })).json.path, s.json.path);
    const names = readdirSync(join(saved, 'same'));
    assert.equal(names.filter((n) => n.endsWith('.json')).length, 2, names.join());
    assert.equal(names.filter((n) => n.endsWith('.csv')).length, 6, names.join());
    const l = (await call(srv.url, 'GET', '/api/saved')).json.saved.filter((e: any) => e.label === 'same');
    assert.equal(l.length, 2);
  });

  test('a label folder that is a symlink out of reports/saved is 400; nothing is written or deleted outside', async () => {
    const out = mkdtempSync(join(root, 'out-'));
    writeFileSync(join(out, `doctor-${STAMP}.md`), 'keep me');
    writeFileSync(join(out, `doctor-${STAMP}-x.csv`), 'keep me');
    symlinkSync(out, join(saved, 'lnk2'));
    const before = readdirSync(out).sort();
    const r = await post('/api/run/doctor', { target: 'lab' });
    const s = await post('/api/saved', { label: 'lnk2', run_id: r.json.run_id });
    assert.equal(s.status, 400);
    assert.match(s.json.error.message, /lnk2 is a link/);
    assert.deepEqual(readdirSync(out).sort(), before);
    assert.equal(readFileSync(join(out, `doctor-${STAMP}.md`), 'utf8'), 'keep me');
    symlinkSync(join(root, 'nowhere'), join(saved, 'dangling'));
    assert.equal((await post('/api/saved', { label: 'dangling', run_id: r.json.run_id })).status, 400);
    assert.ok(!existsSync(join(root, 'nowhere')));
  });

  test('a label that differs only in case from an existing one is 400 and names the existing label', async (t) => {
    mkdirSync(join(saved, 'caseclash'), { recursive: true });
    if (!existsSync(join(saved, 'CASECLASH'))) return t.skip('case-sensitive disk');
    const r = await post('/api/run/doctor', { target: 'lab' });
    const s = await post('/api/saved', { label: 'CASECLASH', run_id: r.json.run_id });
    assert.equal(s.status, 400);
    assert.match(s.json.error.message, /existing label caseclash in another case: use caseclash/);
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
    const report = readFileSync(join(saved, s.json.path), 'utf8');
    writeFileSync(join(saved, 'rd', 'junk.json'), '{"a":1}');
    writeFileSync(join(saved, 'rd', 'broken.json'), '{nope');
    writeFileSync(join(saved, 'rd', `doctor-${STAMP}.json`), '{nope');
    // A report-shaped file under a name that is not a saved report name is never parsed nor listed.
    writeFileSync(join(saved, 'rd', `consumption.count-${STAMP}-activity.json`), report);
    writeFileSync(join(saved, 'loose.json'), '{}');
    const r = await call(srv.url, 'GET', `/api/saved/${s.json.path}`);
    assert.equal(r.status, 200);
    assert.equal(r.json.tool, 'vault_toolbox');
    assert.match(String(r.headers['content-type']), /^application\/json/);
    const l = (await call(srv.url, 'GET', '/api/saved')).json.saved;
    assert.ok(l.length >= 2);
    assert.ok(!l.some((e: any) => /junk|broken|loose|activity|rd\/doctor/.test(e.path)), JSON.stringify(l));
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

  test('an unreadable label folder is skipped; the list still answers', { skip: process.getuid?.() === 0 }, async () => {
    mkdirSync(join(saved, 'locked'));
    writeFileSync(join(saved, 'locked', `doctor-${STAMP}.json`), JSON.stringify({ tool: 'vault_toolbox', kind: 'doctor', generated_at: NOW.toISOString() }));
    chmodSync(join(saved, 'locked'), 0o000);
    try {
      const l = await call(srv.url, 'GET', '/api/saved');
      assert.equal(l.status, 200);
      assert.ok(!l.json.saved.some((e: any) => e.label === 'locked'));
      assert.ok(l.json.saved.length > 0);
    } finally {
      chmodSync(join(saved, 'locked'), 0o700);
    }
  });
});

describe('static ui', () => {
  test('every response is nosniff and no-referrer; html gets a CSP hashing only its own runnable inline scripts', async () => {
    const sha = (t: string) => `'sha256-${createHash('sha256').update(t).digest('base64')}'`;
    for (const p of ['/', '/health', '/assets/app.js', '/api/health', '/api/nope']) {
      const h = (await call(srv.url, 'GET', p)).headers;
      assert.equal(h['x-content-type-options'], 'nosniff', p);
      assert.equal(h['referrer-policy'], 'no-referrer', p);
      assert.match(String(h['content-security-policy']), /frame-ancestors 'none'/, p);
    }
    const c = String((await call(srv.url, 'GET', '/health')).headers['content-security-policy']);
    assert.equal(c, `default-src 'self'; script-src 'self' ${sha(IMPORTMAP)} ${sha(CONFIG)}; style-src 'self'; img-src 'self' data: blob:; `
      + "font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    assert.ok(!c.includes(sha(DATA)), 'a JSON data block never runs, so it gets no hash');
    // API answers are data, never a page: nothing may load from them.
    assert.equal((await call(srv.url, 'GET', '/api/health')).headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'");
  });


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
