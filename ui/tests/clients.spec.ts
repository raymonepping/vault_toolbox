import { readFileSync } from 'node:fs'
import { expect, test } from './signed-in.ts'
import type { Page } from '@playwright/test'

// Targets come from tests/stack.ts. harbor_lab has three addresses: its first answers 190 clients
// (root 40, harbor-apps 120 over 12 mounts, pier-ops 30), the third answers 7. A window that
// starts before 2021 is empty. cold_lab is down; spare_lab has no token file.
async function pick(page: Page, id: string) {
  await page.goto('/clients')
  await page.getByLabel('Target').selectOption(id)
}
const hero = (page: Page) => page.getByTestId('verdict')
const run = (page: Page) => page.getByRole('button', { name: 'Run clients' })
const utcDay = (d: Date) => d.toISOString().slice(0, 10)

test('default run shows total, namespace, mount and month tables', async ({ page }) => {
  await pick(page, 'harbor')
  const req = page.waitForRequest((r) => r.url().endsWith('/api/run/clients'))
  await run(page).click()
  const body = (await req).postDataJSON()
  expect(body.target).toBe('harbor')
  await expect(hero(page).getByRole('heading')).toHaveText(/^190 clients in \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}$/)
  await expect(page.getByTestId('verdict-detail')).toContainText('120 entity, 50 non-entity, 10 ACME, 10 secret sync')
  const ns = page.getByRole('region', { name: 'Clients by namespace', exact: true })
  await expect(ns.getByRole('row')).toHaveCount(4) // header + 3
  await expect(ns.getByRole('row').nth(1)).toContainText('harbor-apps/')
  await expect(ns.getByRole('row').nth(1)).toContainText('120')
  // Mounts: 15 rows, the top 10 shown until Show all.
  const mounts = page.getByRole('region', { name: 'Clients by mount', exact: true })
  await expect(mounts.getByRole('row')).toHaveCount(11)
  await mounts.getByRole('button', { name: /Show all 15/ }).click()
  await expect(mounts.getByRole('row')).toHaveCount(16)
  const months = page.getByRole('region', { name: 'Clients by month', exact: true })
  await expect(months.getByRole('row')).toHaveCount(4)
  await expect(months).toContainText('2026-10')
  await expect(page.getByTestId('totals')).toHaveCount(0) // the hero line carries the breakdown
})

test('this month quick choice sends this month\'s dates', async ({ page }) => {
  await pick(page, 'harbor')
  await page.getByRole('button', { name: 'This month' }).click()
  const now = new Date()
  const first = utcDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)))
  await expect(page.getByLabel('Start (UTC)')).toHaveValue(first)
  const req = page.waitForRequest((r) => r.url().endsWith('/api/run/clients'))
  await run(page).click()
  const body = (await req).postDataJSON()
  expect(body.start).toBe(first)
  expect(body.end).toBe(utcDay(now))
  await expect(hero(page).getByRole('heading')).toContainText('clients in')
})

test('empty window shows the no-activity hero', async ({ page }) => {
  await pick(page, 'harbor')
  await page.getByLabel('Start (UTC)').fill('2020-01-01')
  await page.getByLabel('End (UTC)').fill('2020-12-31')
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toHaveText('No client activity in this window.')
  await expect(page.getByTestId('verdict-detail')).toContainText('ends before the current month')
  await expect(page.getByRole('region', { name: 'Clients by namespace', exact: true })).toHaveCount(0)
})

test('cluster picker sends addr', async ({ page }) => {
  await pick(page, 'harbor')
  const cluster = page.getByLabel('Cluster')
  await expect(cluster.locator('option')).toHaveCount(3)
  await cluster.selectOption({ index: 2 })
  const req = page.waitForRequest((r) => r.url().endsWith('/api/run/clients'))
  await run(page).click()
  const body = (await req).postDataJSON()
  expect(body.addr).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  await expect(hero(page).getByRole('heading')).toContainText('7 clients in')
  // A one-address target has no cluster picker.
  await page.getByLabel('Target').selectOption('slow')
  await expect(page.getByLabel('Cluster')).toHaveCount(0)
})

test('export download has the dated file name', async ({ page }) => {
  await pick(page, 'harbor')
  await page.getByLabel('Start (UTC)').fill('2025-12-01')
  await page.getByLabel('End (UTC)').fill('2026-11-30')
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toContainText('190 clients')
  const button = page.getByRole('button', { name: 'activity-2025-12-01_2026-11-30.json' })
  await expect(page.getByRole('button', { name: 'clients.md' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'clients-namespaces.csv' })).toBeVisible()
  // The file is fetched with the session header (never a URL token), then saved from a blob.
  const [req, dl] = await Promise.all([
    page.waitForRequest((r) => /\/api\/runs\/[0-9a-f]{32}\/files\/activity-2025-12-01_2026-11-30\.json$/.test(r.url())),
    page.waitForEvent('download'),
    button.click(),
  ])
  expect(/^[0-9a-f]{64}$/.test(req.headers()['x-vtbx-session'] ?? '')).toBe(true) // a boolean: never print the id
  expect(new URL(req.url()).search).toBe('')
  expect(dl.suggestedFilename()).toBe('activity-2025-12-01_2026-11-30.json')
  expect(dl.url()).toMatch(/^blob:/)
  const direct = await page.request.get(req.url(), { headers: { 'x-vtbx-session': req.headers()['x-vtbx-session']! } })
  expect(readFileSync((await dl.path())!).equals(await direct.body())).toBe(true)
})

test('a failed download says so in the toast and stays on the page', async ({ page }) => {
  await pick(page, 'harbor')
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toContainText('190 clients')
  await page.route('**/api/runs/*/files/*', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { kind: 'internal', message: 'boom' } }) }))
  await page.getByRole('button', { name: 'clients.md' }).click()
  await expect(page.getByTestId('toast')).toHaveText('Download failed: boom')
  await expect(page).toHaveURL(/\/clients$/)
})

test('a download whose session has expired goes to /login and saves nothing', async ({ page }) => {
  await pick(page, 'harbor')
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toContainText('190 clients')
  await page.evaluate(() => localStorage.setItem('vtbx_session', 'a'.repeat(64)))
  let downloads = 0
  page.on('download', () => { downloads++ })
  await page.getByRole('button', { name: 'clients.md' }).click()
  await expect(page).toHaveURL(/\/login\?next=(%2F|\/)clients$/)
  expect(downloads).toBe(0)
})

test('entitlement adds the engine finding', async ({ page }) => {
  await pick(page, 'harbor')
  await page.getByLabel('Entitlement').fill('100')
  await run(page).click()
  await expect(page.locator('[data-finding="consumption.entitlement"]')).toContainText('over')
})

test('down lab: the hero says activity could not be read', async ({ page }) => {
  await pick(page, 'cold')
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toHaveText('Client activity could not be read on cold_lab.')
  await expect(page.locator('[data-finding="clients.activity_log"]')).toContainText('unreachable')
  await expect(run(page)).toBeEnabled()
})

test('missing token: Run is disabled and the token-file fix shows', async ({ page }) => {
  // The picker refuses spare_lab here, so arrive from Health with it selected.
  await page.goto('/health')
  await page.getByLabel('Target').selectOption('spare')
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Clients' }).click()
  await expect(page.getByTestId('token-fix')).toBeVisible()
  await expect(run(page)).toBeDisabled()
})

test('a custom window in the current month says only that there was no activity', async ({ page }) => {
  // The stack's fake Vault answers empty for windows starting before 2021, so end it today and start it early.
  await pick(page, 'harbor')
  await page.getByLabel('Start (UTC)').fill('2020-01-01')
  await page.getByLabel('End (UTC)').fill(utcDay(new Date()))
  await run(page).click()
  await expect(page.getByTestId('verdict-detail')).toContainText('Vault has no client activity in it.')
  await expect(page.getByTestId('verdict-detail')).not.toContainText('current month')
})

test('a cleared date is left out of the request', async ({ page }) => {
  await pick(page, 'harbor')
  await page.getByLabel('Start (UTC)').fill('2025-12-01')
  await page.getByLabel('End (UTC)').fill('')
  const req = page.waitForRequest((r) => r.url().endsWith('/api/run/clients'))
  await run(page).click()
  const body = (await req).postDataJSON()
  expect(body.start).toBe('2025-12-01')
  expect('end' in body).toBe(false)
})

test('Ruling A: an API 400 about the token file shows the token-file fix', async ({ page }) => {
  // The picker blocks a missing token up front, so answer the run with the API's own 400 body.
  await page.route('**/api/run/clients', (route) => route.fulfill({
    status: 400, contentType: 'application/json',
    body: JSON.stringify({ error: { kind: 'usage', message: 'harbor: token file reader-token is missing or empty' } }),
  }))
  await pick(page, 'harbor')
  await run(page).click()
  await expect(hero(page)).toContainText('token file reader-token is missing or empty')
  await expect(page.getByTestId('token-fix')).toBeVisible()
})

test('phone: wide tables scroll sideways inside a focusable labelled region and dates stay whole', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await pick(page, 'harbor')
  await page.getByLabel('Start (UTC)').fill('2025-12-01')
  await page.getByLabel('End (UTC)').fill('2026-11-30')
  await run(page).click()
  const wrap = page.getByRole('region', { name: 'Clients by namespace, scrollable' })
  await expect(wrap).toHaveAttribute('tabindex', '0')
  expect(await wrap.evaluate((e) => e.scrollWidth > e.clientWidth && getComputedStyle(e).overflowX === 'auto')).toBe(true)
  // Each date is one unbroken span.
  for (const d of await hero(page).locator('.nowrap').all()) expect((await d.boundingBox())!.height).toBeLessThan(30)
})
