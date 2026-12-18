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
