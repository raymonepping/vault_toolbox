import { expect, stackKey, test } from './signed-in.ts'
import type { Page } from '@playwright/test'

// These tests start signed out and type the real stack key, so no trace is kept.
test.use({ signedIn: false, trace: 'off' })

const keyField = (page: Page) => page.getByLabel('Sign-in key', { exact: true })
const signInButton = (page: Page) => page.getByRole('button', { name: 'Sign in', exact: true })

test('an unsigned visit to /health lands on /login and returns to /health after sign-in', async ({ page }) => {
  await page.goto('/health')
  await expect(page).toHaveURL(/\/login\?next=(%2F|\/)health$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to vault_toolbox.')
  await keyField(page).fill(stackKey())
  await signInButton(page).click()
  await expect(page).toHaveURL(/\/health$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Health' })).toBeVisible()
  await expect(page.getByLabel('Target')).toBeVisible()
})

test('a wrong key shows the error inline and stays on /login', async ({ page }) => {
  await page.goto('/login')
  await keyField(page).fill('0'.repeat(64))
  await keyField(page).press('Enter')
  await expect(page.getByTestId('login-error')).toHaveText('That key does not match .secrets/serve-token. Copy it again and paste the whole line.')
  await expect(keyField(page)).toHaveAttribute('aria-invalid', 'true')
  await expect(page).toHaveURL(/\/login$/)
  // An empty field is refused in the browser and never sent.
  await keyField(page).fill('')
  await signInButton(page).click()
  await expect(page.getByTestId('login-error')).toHaveText('Paste the sign-in key first.')
})

test('sign out returns to /login and the API answers 401 again', async ({ page }) => {
  await page.goto('/login?next=%2Fsaved')
  await keyField(page).fill(stackKey())
  await signInButton(page).click()
  // The pathname, not the URL: the router rewrites ?next=%2Fsaved to ?next=/saved, which ends in /saved too.
  await expect(page).toHaveURL((u) => u.pathname === '/saved')
  const id = await page.evaluate(() => localStorage.getItem('vtbx_session') ?? '')
  expect(/^[0-9a-f]{64}$/.test(id)).toBe(true) // a boolean, so a failure never prints the session id
  // The browser holds no cookie: the session lives only in this origin's localStorage.
  expect((await page.context().cookies()).length).toBe(0)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect(await page.evaluate(() => localStorage.getItem('vtbx_session'))).toBeNull()
  // The old session is gone on the server, not only in this browser.
  const res = await page.request.get('/api/targets', { headers: { 'x-vtbx-session': id } })
  expect(res.status()).toBe(401)
  expect(await res.json()).toEqual({ error: { kind: 'unauthorized', message: 'Sign in first.' } })
})

test('the key field is a password field with a visible label', async ({ page }) => {
  await page.goto('/login')
  await expect(page.locator('label[for="signin-key"]')).toBeVisible()
  await expect(page.locator('label[for="signin-key"]')).toHaveText('Sign-in key')
  await expect(keyField(page)).toHaveAttribute('type', 'password')
  await expect(keyField(page)).toHaveAttribute('autocomplete', 'off')
  await expect(keyField(page)).toBeFocused()
  await expect(page.getByText('.secrets/serve-token', { exact: true }).first()).toBeVisible()
  // The sign-in page has no rail: nothing to navigate to before signing in.
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0)
})

test('a signed-in visit to /login goes on to the page it names', async ({ page }) => {
  await page.goto('/login')
  await keyField(page).fill(stackKey())
  await signInButton(page).click()
  await expect(page).toHaveURL(/\/health$/)
  await page.goto('/login?next=%2Fclients')
  await expect(page).toHaveURL(/\/clients$/)
  // next must be a path in this app; anything else falls back to /health.
  await page.goto('/login?next=%2F%2Fexample.com')
  await expect(page).toHaveURL(/\/health$/)
})

test('a signed-out first load of a screen that calls nothing on load (Consumption) still lands on /login', async ({ page }) => {
  await page.goto('/consumption')
  await expect(page).toHaveURL(/\/login\?next=(%2F|\/)consumption$/)
})

test('the error live region is in the accessibility tree before any error, so the first error is announced', async ({ page }) => {
  await page.goto('/login')
  const alert = page.getByRole('alert').and(page.getByTestId('login-error'))
  await expect(alert).toHaveCount(1)
  await expect(alert).toHaveText('')
})

test('a failed sign-out says so in the toast and stays on the page', async ({ page }) => {
  await page.goto('/login?next=%2Fhealth')
  await keyField(page).fill(stackKey())
  await signInButton(page).click()
  await expect(page).toHaveURL(/\/health$/)
  await page.route('**/api/session', (r) => r.request().method() === 'DELETE'
    ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { kind: 'internal', message: 'boom' } }) })
    : r.fallback())
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByTestId('toast')).toHaveText('Sign out failed: boom')
  await expect(page).toHaveURL(/\/health$/)
})

test('after sign-in the old "Sign in first." target error is gone while the target list reloads', async ({ page }) => {
  // The signed-out load leaves a 401 in the shared target state; wait until it has arrived.
  const refused = page.waitForResponse((r) => r.url().endsWith('/api/targets') && r.status() === 401)
  await page.goto('/health')
  await refused
  await expect(page).toHaveURL(/\/login\?next=/)
  // Then hold the next target-list answer, so a stale error would be on screen meanwhile.
  await page.route('**/api/targets', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.fallback() })
  await keyField(page).fill(stackKey())
  await signInButton(page).click()
  await expect(page).toHaveURL(/\/health$/)
  await page.waitForTimeout(300)
  expect(await page.getByText('The target list did not load.').count()).toBe(0)
  await expect(page.getByLabel('Target')).toBeVisible()
})

test('a stale session id in localStorage goes to /login, is dropped, and sign-in recovers', async ({ page }) => {
  await page.goto('/login')
  await page.evaluate(() => localStorage.setItem('vtbx_session', 'a'.repeat(64)))
  await page.goto('/health')
  await expect(page).toHaveURL(/\/login\?next=(%2F|\/)health$/)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('vtbx_session'))).toBeNull()
  await keyField(page).fill(stackKey())
  await signInButton(page).click()
  await expect(page).toHaveURL((u) => u.pathname === '/health')
  await expect(page.getByLabel('Target')).toBeVisible()
  expect(await page.evaluate(() => /^[0-9a-f]{64}$/.test(localStorage.getItem('vtbx_session') ?? ''))).toBe(true)
})

test('a late 401 for an old session id keeps the newer id and does not redirect', async ({ page }) => {
  await page.goto('/login?next=%2Fhealth')
  await keyField(page).fill(stackKey())
  await signInButton(page).click()
  await expect(page.getByLabel('Target')).toBeVisible()
  // Hold the next target list (sent with the current id), then answer it 401.
  let release!: () => void
  const gate = new Promise<void>((ok) => { release = ok })
  await page.route('**/api/targets', async (r) => {
    await gate
    await r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { kind: 'unauthorized', message: 'Sign in first.' } }) })
  })
  const held = page.waitForRequest((r) => r.url().endsWith('/api/targets'))
  await page.goto('/health')
  await held
  // Meanwhile a sign-in stores a newer id (posted from Node, so the key never enters the browser or a trace).
  const res = await fetch(new URL('/api/session', page.url()), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: stackKey() }),
  })
  const newer = (await res.json()).session as string
  await page.evaluate((id) => localStorage.setItem('vtbx_session', id), newer)
  const answered = page.waitForResponse((r) => r.url().endsWith('/api/targets'))
  release()
  await answered
  await page.waitForTimeout(300)
  expect(await page.evaluate((id) => localStorage.getItem('vtbx_session') === id, newer)).toBe(true) // a boolean: never print the id
  expect(new URL(page.url()).pathname).toBe('/health')
})

test('the served pages carry a CSP and /login and /health run without a CSP violation or page error', async ({ page }) => {
  const problems: string[] = []
  page.on('console', (m) => { if (/Content.Security.Policy/i.test(m.text())) problems.push(m.text()) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => console.error(`Content-Security-Policy violation: ${e.violatedDirective}`)))
  const login = await page.goto('/login?next=%2Fhealth')
  expect(login!.headers()['content-security-policy']).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/]+=' 'sha256-[A-Za-z0-9+/]+=';/)
  expect(login!.headers()['x-content-type-options']).toBe('nosniff')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to vault_toolbox.')
  await keyField(page).fill(stackKey())
  await signInButton(page).click()
  await expect(page.getByLabel('Target')).toBeVisible()
  const health = await page.goto('/health')
  expect(health!.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
  await expect(page.getByLabel('Target')).toBeVisible()
  await page.getByLabel('Target').selectOption('harbor')
  await page.getByRole('button', { name: 'Run doctor' }).click()
  await expect(page.getByTestId('verdict')).toContainText('is healthy.')
  expect(problems).toEqual([])
})
