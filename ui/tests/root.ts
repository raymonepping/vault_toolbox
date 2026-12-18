// The serve root tests/stack.ts uses, fixed so specs can look at what Save wrote. Always under the OS temp dir.
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const STACK_ROOT = join(tmpdir(), 'vtbx-ui-stack-root')
