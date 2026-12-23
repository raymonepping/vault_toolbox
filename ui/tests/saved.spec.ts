import { expect, test } from './signed-in.ts'
import type { Page } from '@playwright/test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { F, STACK_ROOT } from './root.ts'

// stack.ts serves from a temp root, so saves land in a temp reports/saved/, never in the repo.

async function save(page: Page, label: string) {
  await page.getByTestId('save').click()
  await page.getByLabel('Label', { exact: true }).fill(label)
  await page.getByTestId('save-submit').click()
}

test('save a health run, then it appears under its label in Saved and opens with the same panes', async ({ page }) => {
  await page.goto('/health')
  await page.getByLabel('Target').selectOption('harbor')
  await expect(page.getByTestId('save')).toBeDisabled()
  await page.getByRole('button', { name: 'Run doctor' }).click()
  await expect(page.getByTestId('verdict')).toContainText('is healthy.')
  const panes = await page.getByTestId('cluster-pane').count()
  const sentence = await page.getByTestId('verdict').getByRole('heading').innerText()
  await page.getByTestId('save').click()
  await expect(page.getByLabel('Label', { exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('save')).toBeFocused()
  await save(page, 'Harbor Monday')
  await expect(page.getByTestId('toast')).toHaveText('Saved to reports/saved/Harbor_Monday/')
  await page.getByRole('link', { name: 'Saved', exact: true }).click()
  await page.getByRole('link', { name: 'Harbor_Monday' }).click()
  await expect(page.getByTestId('cluster-pane')).toHaveCount(panes)
  await expect(page.getByTestId('verdict').getByRole('heading')).toHaveText(sentence.replace(/^.*? (has|needs|is)/, 'Harbor_Monday $1'))
  await expect(page.getByTestId('run')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Downloads' })).toHaveCount(0)
  // Report JSON is fetched with the session header and saved under its own file name.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Report JSON' }).click()])
  expect(dl.suggestedFilename()).toMatch(/^doctor.*\.json$/)
  expect(JSON.parse(readFileSync((await dl.path())!, 'utf8')).kind).toBe('doctor')
})

test('save a consumption run: the notice and the saved file list show no export', async ({ page }) => {
  await page.goto('/consumption')
  await expect(page.getByText('Exports stay in memory and are never written to disk. Save writes the report files only.')).toBeVisible()
  await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
  await page.getByTestId('run').click()
  await expect(page.getByTestId('verdict').getByRole('heading')).toContainText('clients')
  await save(page, 'usage')
  await expect(page.getByTestId('toast')).toHaveText('Saved to reports/saved/usage/')
  const id = await page.evaluate(() => localStorage.getItem('vtbx_session') ?? '')
  const { saved } = await (await page.request.get('/api/saved', { headers: { 'x-vtbx-session': id } })).json()
  const mine = saved.filter((s: { label: string }) => s.label === 'usage')
  expect(mine).toHaveLength(1)
  expect(mine[0].kind).toBe('consumption.count')
  expect(mine[0].path).not.toMatch(/activity|export/)
  // On disk: the report files only, no uploaded export.
  const onDisk = readdirSync(join(STACK_ROOT, 'reports', 'saved', 'usage')).sort()
  expect(onDisk.length).toBeGreaterThan(0)
  expect(onDisk.every((f) => /^consumption\.count-.*\.(json|md|csv)$/.test(f) || /^consumption-count-.*\.(json|md|csv)$/.test(f))).toBe(true)
  expect(onDisk.join(' ')).not.toMatch(/activity|export/)
  await page.goto('/saved')
  await expect(page.getByRole('link', { name: 'usage' })).toBeVisible()
  await expect(page.locator('main')).not.toContainText('activity-2026')
  await page.getByRole('link', { name: 'usage' }).click()
  await expect(page.getByTestId('verdict')).toContainText('clients')
  await expect(page.locator('main')).not.toContainText('activity-2026')
})

test('invalid label shows the rule inline and sends nothing', async ({ page }) => {
  await page.goto('/health')
  await page.getByLabel('Target').selectOption('harbor')
  await page.getByRole('button', { name: 'Run doctor' }).click()
  await expect(page.getByTestId('verdict')).toContainText('is healthy.')
  let posted = 0
  page.on('request', (r) => { if (r.url().endsWith('/api/saved') && r.method() === 'POST') posted++ })
  await page.getByTestId('save').click()
  for (const bad of ['../x', '...', '']) {
    await page.getByLabel('Label', { exact: true }).fill(bad)
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-error')).toContainText('Not a valid label')
    await expect(page.locator('#save-rule')).toContainText('Letters, digits, space, dot, dash and underscore')
  }
  expect(posted).toBe(0)
  await expect(page.getByTestId('toast')).toBeEmpty()
})

test('moving between saved reports through the list shows each one, not a stale one', async ({ page }) => {
  await page.goto('/health')
  await page.getByLabel('Target').selectOption('harbor')
  await page.getByRole('button', { name: 'Run doctor' }).click()
  await expect(page.getByTestId('verdict')).toContainText('is healthy.')
  await save(page, 'first')
  await expect(page.getByTestId('toast')).toContainText('first')
  await page.getByRole('button', { name: 'Run doctor' }).click()
  await expect(page.getByTestId('verdict')).toContainText('is healthy.')
  await save(page, 'second')
  await expect(page.getByTestId('toast')).toContainText('second')
  await page.goto('/saved')
  await page.getByRole('link', { name: 'first', exact: true }).click()
  await expect(page.getByTestId('verdict')).toContainText('first is healthy.')
  await page.goBack()
  await page.getByRole('link', { name: 'second', exact: true }).click()
  await expect(page.getByTestId('verdict')).toContainText('second is healthy.')
})
