import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeReport, exitCode, SEVERITY_ORDER } from '../src/contract.ts';
import type { Finding } from '../src/contract.ts';

const f = (subject: string, id: string, severity: Finding['severity']): Finding => ({
  id, subject, title: id, severity, detail: '', evidence: {},
});
const now = new Date('2026-12-18T09:30:00.000Z');

test('exitCode is 1 when any finding is fail', () => {
  const r = makeReport('doctor', {}, [f('a', 'x', 'ok'), f('a', 'y', 'fail')], null, now);
  assert.equal(exitCode(r), 1);
});

test('exitCode is 0 for ok, info, warn and for no findings', () => {
  const r = makeReport('doctor', {}, [f('a', 'x', 'ok'), f('a', 'y', 'info'), f('a', 'z', 'warn')], null, now);
  assert.equal(exitCode(r), 0);
  assert.equal(exitCode(makeReport('doctor', {}, [], null, now)), 0);
});

test('makeReport sorts by subject then id and fills the header', () => {
  const r = makeReport('clients', { addr: 'http://127.0.0.1:8200' },
    [f('b', 'a', 'ok'), f('a', 'z', 'ok'), f('a', 'b', 'ok')], { n: 1 }, now);
  assert.deepEqual(r.findings.map((x) => `${x.subject}/${x.id}`), ['a/b', 'a/z', 'b/a']);
  assert.equal(r.tool, 'vault_toolbox');
  assert.equal(r.instrument, 'clients');
  assert.equal(r.version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  assert.equal(r.generated_at, '2026-12-18T09:30:00.000Z');
});

test('makeReport does not mutate its input and is byte-stable', () => {
  const input = [f('b', 'a', 'ok'), f('a', 'a', 'warn')];
  const a = JSON.stringify(makeReport('doctor', { x: 'y' }, input, { k: 1 }, now));
  const b = JSON.stringify(makeReport('doctor', { x: 'y' }, input, { k: 1 }, now));
  assert.equal(a, b);
  assert.equal(input[0]?.subject, 'b');
});

test('SEVERITY_ORDER ranks ok < info < warn < fail', () => {
  assert.deepEqual(SEVERITY_ORDER, { ok: 0, info: 1, warn: 2, fail: 3 });
});
