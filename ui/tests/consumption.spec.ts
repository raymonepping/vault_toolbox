import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './signed-in.ts'
import type { Page } from '@playwright/test'

import { F } from './root.ts'
const hero = (page: Page) => page.getByTestId('verdict')
const heading = (page: Page) => hero(page).getByRole('heading')
const run = (page: Page) => page.getByTestId('run')
const mode = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first()

async function open(page: Page, m: 'Count' | 'Diff' | 'Namespaces') {
  await page.goto('/consumption')
  await mode(page, m).click()
}

test('count renders its hero and tables from the export', async ({ page }) => {
  await open(page, 'Count')
  await expect(run(page)).toBeDisabled()
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await run(page).click()
  await expect(heading(page)).toHaveText('50 clients')
  await expect(page.getByTestId('verdict-detail')).toContainText('31 entity, 19 non-entity')
  await expect(page.getByRole('region', { name: 'Clients by namespace', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Clients by mount', exact: true })).toBeVisible()
  await expect(page.getByText('Exports stay in memory and are never written to disk. Save writes the report files only.')).toBeVisible()
})

test('a filter file changes the count and shows the unfiltered note', async ({ page }) => {
  await open(page, 'Count')
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await page.getByLabel('Filter file', { exact: true }).setInputFiles(F('filter.json'))
  await run(page).click()
  await expect(page.getByTestId('verdict-detail')).toContainText('50 clients reported by Vault (unfiltered)')
  await expect(heading(page)).not.toHaveText('50 clients')
  await expect(heading(page)).toHaveText(/^\d+ clients?$/)
})

test('entitlement adds its finding', async ({ page }) => {
  await open(page, 'Count')
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await page.getByLabel('Entitlement').fill('40')
  await run(page).click()
  await expect(page.locator('[data-finding="consumption.entitlement"]')).toContainText('over')
})

test('a licence utilization bundle adds the licence figure next to the export', async ({ page }) => {
  await open(page, 'Count')
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await page.getByLabel('Licence utilization bundle', { exact: true }).setInputFiles(F('utilization-2026.json'))
  await run(page).click()
  await expect(page.locator('[data-finding="consumption.licence_current_month"]')).toContainText('2026-03 row: 44')
  await expect(page.locator('[data-finding="consumption.licence_previous_month"]')).toContainText('43 clients')
  await expect(page.getByText('cust-fictional')).toHaveCount(0)
})

test('the licence bundle is offered only on Count', async ({ page }) => {
  await open(page, 'Diff')
  await expect(page.getByLabel('Licence utilization bundle', { exact: true })).toHaveCount(0)
})

test('diff renders old to new with the change and the periods', async ({ page }) => {
  await open(page, 'Diff')
  await page.getByLabel('Old export', { exact: true }).setInputFiles(F('activity-2025.json'))
  await page.getByLabel('New export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await run(page).click()
  await expect(heading(page)).toHaveText(/^\d+ to \d+ clients \([+-]?\d+(, [+-]?[\d.]+%)?\)$/)
  // The fixtures grow 34 to 50: delta and percentage both carry the sign.
  await expect(heading(page)).toContainText('(+16, +47.06%)')
  await expect(page.getByTestId('verdict-detail')).toContainText('Old export 2025-01-01 to 2025-12-31. New export 2026-01-01 to 2026-12-31.')
  await expect(page.getByRole('region', { name: 'Change by namespace', exact: true })).toBeVisible()
})

test('namespaces renders prefixes and suggested excludes', async ({ page }) => {
  await open(page, 'Namespaces')
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await page.getByLabel('Suggest threshold (percent)').fill('50')
  await run(page).click()
  await expect(heading(page)).toHaveText(/^\d+ prefix(es)?, \d+ suggested excludes?$/)
  await expect(page.getByRole('region', { name: 'Namespace prefixes', exact: true })).toBeVisible()
})

test('suggested exclude copy button copies the pattern', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page, 'Namespaces')
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await page.getByLabel('Suggest threshold (percent)').fill('50')
  await run(page).click()
  const first = page.locator('.excludes__item').first()
  const pattern = (await first.locator('code').textContent())!
  expect(pattern).toMatch(/^\^/)
  await first.getByRole('button').click()
  await expect(first.getByRole('button')).toHaveText('Copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(pattern)
})

test('a non-export JSON shows the API\'s input error inline naming the file', async ({ page }) => {
  await open(page, 'Count')
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('not-an-export.json'))
  await run(page).click()
  await expect(page.getByTestId('input-error')).toContainText('not-an-export.json')
  await expect(page.getByTestId('input-error')).toContainText('activity')
})

test('a filter used as the export shows an input error naming the file', async ({ page }) => {
  await open(page, 'Count')
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('filter.json'))
  await run(page).click()
  await expect(page.getByTestId('input-error')).toContainText('filter.json')
})

test('an unparsable file is rejected in the browser and no request is sent', async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), 'vtbx-bad-'))
  const bad = join(dir, 'broken.json')
  writeFileSync(bad, '{ "data": ')
  let posted = 0
  page.on('request', (r) => { if (r.method() === 'POST') posted++ })
  try {
    await open(page, 'Count')
    await page.getByLabel('Activity export', { exact: true }).setInputFiles(bad)
    await expect(page.getByRole('alert')).toContainText('broken.json is not valid JSON')
    await expect(run(page)).toBeDisabled()
    expect(posted).toBe(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a file over 32 MiB is refused in the browser before reading, and no request is sent', async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), 'vtbx-big-'))
  const big = join(dir, 'huge-export.json')
  writeFileSync(big, JSON.stringify({ data: { pad: 'x'.repeat(33 * 1024 * 1024) } }))
  let posted = 0
  page.on('request', (r) => { if (r.method() === 'POST') posted++ })
  try {
    await open(page, 'Count')
    await page.getByLabel('Activity export', { exact: true }).setInputFiles(big)
    await expect(page.getByRole('alert')).toHaveText('huge-export.json is larger than 32 MiB.')
    await expect(run(page)).toBeDisabled()
    expect(posted).toBe(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('an API 400 about a too-large upload names the file; a 413 gets the fixed text', async ({ page }) => {
  const answer = (status: number, message: string) => page.route('**/api/run/consumption/count', (route) => route.fulfill({
    status, contentType: 'application/json', body: JSON.stringify({ error: { kind: 'input', message } }),
  }))
  await open(page, 'Count')
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await answer(400, 'export is larger than 32 MiB')
  await run(page).click()
  await expect(page.getByTestId('input-error')).toHaveText('activity-2026.json is larger than 32 MiB')
  await page.unrouteAll()
  await answer(413, 'request body over 65 MiB')
  await run(page).click()
  await expect(page.getByTestId('input-error')).toHaveText('The upload is too large. Uploads are limited to 32 MiB per file.')
})

test('two 20 MiB exports diff in one request', async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), 'vtbx-big-'))
  const pad = 'x'.repeat(20 * 1024 * 1024)
  const [o, n] = [join(dir, 'old-big.json'), join(dir, 'new-big.json')]
  writeFileSync(o, JSON.stringify({ ...JSON.parse(readFileSync(F('activity-2025.json'), 'utf8')), pad }))
  writeFileSync(n, JSON.stringify({ ...JSON.parse(readFileSync(F('activity-2026.json'), 'utf8')), pad }))
  try {
    await open(page, 'Diff')
    await page.getByLabel('Old export', { exact: true }).setInputFiles(o)
    await page.getByLabel('New export', { exact: true }).setInputFiles(n)
    await run(page).click()
    await expect(heading(page)).toContainText('(+16, +47.06%)', { timeout: 30_000 })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the drop zone is keyboard usable and uploads stay out of web storage', async ({ page }) => {
  await open(page, 'Count')
  await page.getByLabel('Activity export', { exact: true }).focus()
  await expect(page.getByLabel('Activity export', { exact: true })).toBeFocused()
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await run(page).click()
  await expect(heading(page)).toHaveText('50 clients')
  // Nuxt keeps its own bookkeeping key; the export must be in none of the values.
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain('by_namespace')
})

test('diff from an empty export shows no percentage (pct_change is null)', async ({ page }) => {
  await open(page, 'Diff')
  await page.getByLabel('Old export', { exact: true }).setInputFiles(F('activity-empty.json'))
  await page.getByLabel('New export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await run(page).click()
  await expect(heading(page)).toHaveText('0 to 50 clients (+50)')
})

test('changing a file, the filter or the mode clears the result', async ({ page }) => {
  await open(page, 'Count')
  const exp = page.getByLabel('Activity export', { exact: true })
  await exp.setInputFiles(F('activity-2026.json'))
  await run(page).click()
  await expect(heading(page)).toHaveText('50 clients')
  await page.getByLabel('Filter file', { exact: true }).setInputFiles(F('filter.json'))
  await expect(heading(page)).toHaveText('Ready. Press Run count.')
  await run(page).click()
  await expect(heading(page)).toHaveText('38 clients')
  await mode(page, 'Diff').click()
  await expect(heading(page)).toHaveText('Add an old and a new export.')
  await page.getByLabel('New export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await expect(heading(page)).toHaveText('Add an old export.')
})

test('a failed copy says so inline', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('no')) } }) })
  await open(page, 'Namespaces')
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await page.getByLabel('Suggest threshold (percent)').fill('50')
  await run(page).click()
  await page.locator('.excludes__item').first().getByRole('button').click()
  await expect(page.getByRole('alert').filter({ hasText: 'Copy failed' })).toBeVisible()
})
