// The serve root tests/stack.ts uses, fixed so specs can look at what Save wrote. Always under the OS temp dir.
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const STACK_ROOT = join(tmpdir(), 'vtbx-ui-stack-root')

// Test fixtures: the engine's own (test/fixtures), except the UI-only ones kept in ui/tests/fixtures.
const UI_ONLY = new Set(['activity-empty.json', 'not-an-export.json'])
export const F = (n: string): string =>
  new URL(UI_ONLY.has(n) ? `./fixtures/${n}` : `../../test/fixtures/${n}`, import.meta.url).pathname
