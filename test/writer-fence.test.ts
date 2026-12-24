import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The instruments stay read-only by type: only reader may import the one class that writes to Vault.
test('only src/app/reader.ts imports VaultWriter (src/vault/writer.ts)', () => {
  const src = new URL('../src/', import.meta.url).pathname;
  const importers = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && f !== join('vault', 'writer.ts'))
    .filter((f) => /from\s+['"][^'"]*vault\/writer\.ts['"]|import\(\s*['"][^'"]*vault\/writer\.ts['"]/.test(readFileSync(join(src, f), 'utf8')))
    .sort();
  assert.deepEqual(importers, [join('app', 'reader.ts')]);
});
