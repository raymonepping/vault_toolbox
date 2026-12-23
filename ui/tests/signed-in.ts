// Specs import test and expect from here: every browser context starts signed in to the stack.
// The key is read in Node and posted with fetch, so it never passes through a Playwright trace.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test as base } from '@playwright/test'
import { STACK_ROOT } from './root.ts'

export { expect } from '@playwright/test'

/** The stack's sign-in key: tests/stack.ts lets serve create it in the temp root. Never print it. */
export const stackKey = (): string => readFileSync(join(STACK_ROOT, '.secrets', 'serve-token'), 'utf8').trim()

export const test = base.extend<{ signedIn: boolean }>({
  // test.use({ signedIn: false }) for specs that start signed out (signin.spec.ts, the login scans).
  signedIn: [true, { option: true }],
  // A signed-in context starts with the session id in the origin's localStorage, as the UI keeps it.
  storageState: async ({ baseURL, signedIn }, use) => {
    if (!signedIn) return use(undefined)
    const res = await fetch(`${baseURL}/api/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: stackKey() }),
    })
    const id = res.status === 200 ? (await res.json()).session : undefined
    if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new Error(`stack sign-in failed: HTTP ${res.status}`)
    await use({ cookies: [], origins: [{ origin: baseURL!, localStorage: [{ name: 'vtbx_session', value: id }] }] })
  },
})
