import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWhen } from '../src/app/run.ts';
import { UsageError } from '../src/config.ts';

test('date-only is UTC midnight for start and the last second of the day for end', () => {
  assert.equal(parseWhen('start', '2026-01-01'), '2026-01-01T00:00:00Z');
  assert.equal(parseWhen('end', '2026-01-31'), '2026-01-31T23:59:59Z');
});

test('full ISO with Z or an offset is converted to Z', () => {
  assert.equal(parseWhen('start', '2026-01-01T00:00:00Z'), '2026-01-01T00:00:00Z');
  assert.equal(parseWhen('start', '2026-01-01T01:00:00+01:00'), '2026-01-01T00:00:00Z');
  assert.equal(parseWhen('end', '2026-01-01T00:00:00-0500'), '2026-01-01T05:00:00Z');
});

test('a date-time without a zone is a usage error naming the flag', () => {
  for (const name of ['start', 'end'] as const) {
    assert.throws(() => parseWhen(name, '2026-01-01T00:00:00'),
      (e: Error) => e instanceof UsageError && e.message === `--${name} needs a zone (Z or +hh:mm): 2026-01-01T00:00:00`);
  }
});

test('free text and impossible dates are usage errors', () => {
  for (const v of ['Jan 1 2026', '2026-13-01', 'x']) assert.throws(() => parseWhen('start', v), UsageError);
});
