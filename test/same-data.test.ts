import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffData, hasData } from '../scripts/same-data.ts';

const run = (mode: string, skew: number, ttl: number) => ({
  data: { nodes: [{ addr: 'a', mode, skew_s: skew }, { addr: 'b', mode: 'standby', skew_s: skew }], checks: [{ from: 'a', token: { ttl_s: ttl, renewable: false } }] },
});

test('identical data has no differences', () => {
  assert.deepEqual(diffData(run('active', 0, 100), run('active', 0, 100)), []);
});
test('changed skew_s and ttl_s are ignored', () => {
  assert.deepEqual(diffData(run('active', 0, 100), run('active', 3, 90)), []);
});
test('a changed node mode is reported with its path', () => {
  assert.deepEqual(diffData(run('active', 0, 100), run('standby', 0, 100)), ['data.nodes[0].mode']);
});
test('a missing key and a changed length are reported', () => {
  const a = run('active', 0, 100);
  const b = run('active', 0, 100);
  b.data.nodes.pop();
  assert.deepEqual(diffData(a, b), ['data.nodes']);
});

test('a report without a data object is not comparable', () => {
  assert.equal(hasData({ data: { nodes: [] } }), true);
  for (const bad of [{}, { data: null }, { data: 'x' }, null, []]) assert.equal(hasData(bad), false);
});

// The CLI exits are what scripts/live.sh acts on: 0 same, 1 differs, 2 input error (nothing compared).
test('same-data.ts exits 0 same, 1 differs, 2 for a report without data or unreadable JSON', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'vtbx-same-'));
  try {
    const f = (n: string, v: unknown) => { const p = join(dir, n); writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); return p; };
    const a = f('a.json', run('active', 0, 100));
    const cli = (x: string, y: string) => spawnSync(process.execPath, [new URL('../scripts/same-data.ts', import.meta.url).pathname, x, y], { encoding: 'utf8' });
    assert.equal(cli(a, f('b.json', run('active', 5, 50))).status, 0);
    const differs = cli(a, f('c.json', run('standby', 0, 100)));
    assert.equal(differs.status, 1);
    assert.match(differs.stdout, /doctor data differs/);
    const none = cli(a, f('d.json', { findings: [] }));
    assert.equal(none.status, 2);
    assert.match(none.stderr, /not comparable/);
    assert.equal(cli(a, f('e.json', '{not json')).status, 2);
    assert.equal(cli(a, join(dir, 'missing.json')).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
