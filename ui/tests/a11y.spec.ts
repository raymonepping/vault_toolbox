// axe-core WCAG 2.1 A/AA scan of every screen and state (Arcanium's a11y.spec.ts pattern).
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './signed-in.ts'
import { F } from './root.ts'
import type { Page } from '@playwright/test'

async function scan(page: Page): Promise<string[]> {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  return r.violations.map((v) => `${v.id} (${v.impact}) x${v.nodes.length}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`)
}

// Each case leaves Health in one state: empty, healthy, failing, missing token.
const HEALTH: Array<[string, string | null]> = [['harbor', null], ['harbor', 'is healthy.'], ['cold', 'failing'], ['spare', 'needs attention']]

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`health has 0 axe WCAG 2.1 AA violations at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    const found: string[] = []
    for (const [id, verdict] of HEALTH) {
      await page.goto('/health')
      await page.getByLabel('Target').selectOption(id)
      if (verdict) {
        await page.getByRole('button', { name: 'Run doctor' }).click()
        await expect(page.getByTestId('verdict')).toContainText(verdict)
        // Scan the folded ok and info rows too.
        for (const d of await page.locator('details').all()) await d.locator('summary').click()
      }
      for (const v of await scan(page)) found.push(`${id} ${verdict ?? 'empty'}: ${v}`)
    }
    expect(found).toEqual([])
  })
}

// Clients: empty, counts with every table open, no activity, a down lab.
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`clients has 0 axe WCAG 2.1 AA violations at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    const found: string[] = []
    const cases: Array<[string, string | null, string | null]> = [
      ['harbor', null, null], ['harbor', null, 'clients in'], ['harbor', '2020-01-01', 'No client activity'], ['cold', null, 'could not be read'],
    ]
    for (const [id, start, verdict] of cases) {
      await page.goto('/clients')
      await page.getByLabel('Target').selectOption(id)
      if (start) {
        await page.getByLabel('Start (UTC)').fill(start)
        await page.getByLabel('End (UTC)').fill('2020-12-31')
      }
      if (verdict) {
        await page.getByRole('button', { name: 'Run clients' }).click()
        await expect(page.getByTestId('verdict')).toContainText(verdict)
        for (const d of await page.locator('details').all()) await d.locator('summary').click()
        for (const b of await page.getByRole('button', { name: /^Show all/ }).all()) await b.click()
      }
      for (const v of await scan(page)) found.push(`${id} ${verdict ?? 'empty'}: ${v}`)
    }
    expect(found).toEqual([])
  })
}

// Consumption: each mode empty and with a result (all tables open, findings unfolded).
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`consumption has 0 axe WCAG 2.1 AA violations at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    const found: string[] = []
    const cases: Array<[string, string, string]> = [['Count', 'clients', '50 clients'], ['Diff', 'diff', 'to'], ['Namespaces', 'ns', 'prefix']]
    for (const [m, , verdict] of cases) {
      await page.goto('/consumption')
      await page.getByRole('button', { name: m, exact: true }).first().click()
      for (const v of await scan(page)) found.push(`${m} empty: ${v}`)
      if (m === 'Diff') {
        await page.getByLabel('Old export', { exact: true }).setInputFiles(F('activity-2025.json'))
        await page.getByLabel('New export', { exact: true }).setInputFiles(F('activity-2026.json'))
      } else {
        await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
      }
      if (m === 'Namespaces') await page.getByLabel('Suggest threshold (percent)').fill('50')
      await page.getByTestId('run').click()
      await expect(page.getByTestId('verdict')).toContainText(verdict)
      for (const d of await page.locator('details').all()) await d.locator('summary').click()
      for (const b of await page.getByRole('button', { name: /^Show all/ }).all()) await b.click()
      for (const v of await scan(page)) found.push(`${m} result: ${v}`)
    }
    await page.goto('/consumption')
    await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('not-an-export.json'))
    await page.getByTestId('run').click()
    await expect(page.getByTestId('input-error')).toBeVisible()
    for (const v of await scan(page)) found.push(`input error: ${v}`)
    expect(found).toEqual([])
  })
}

// Saved: the empty list, the list with a saved health run, that report, and the open save dialog.
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`saved has 0 axe WCAG 2.1 AA violations at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    const found: string[] = []
    const add = async (what: string) => { for (const v of await scan(page)) found.push(`${what}: ${v}`) }
    await page.goto('/health')
    await page.getByLabel('Target').selectOption('harbor')
    await page.getByRole('button', { name: 'Run doctor' }).click()
    await expect(page.getByTestId('verdict')).toContainText('is healthy.')
    await page.getByTestId('save').click()
    await page.getByLabel('Label', { exact: true }).fill('..')
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('save-error')).not.toBeEmpty()
    await add('save dialog with error')
    await page.getByLabel('Label', { exact: true }).fill(`a11y ${size.width}`)
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('toast')).toContainText('Saved to')
    await add('toast')
    await page.goto('/saved')
    await page.getByRole('link', { name: `a11y_${size.width}` }).waitFor()
    await add('saved list')
    await page.getByRole('link', { name: `a11y_${size.width}` }).click()
    await expect(page.getByTestId('cluster-pane').first()).toBeVisible()
    for (const d of await page.locator('details').all()) await d.locator('summary').click()
    await add('saved report')
    expect(found).toEqual([])
  })
}

// Login: empty and with the wrong-key error, signed out.
test.describe('signed out', () => {
  test.use({ signedIn: false })
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test(`login has 0 axe WCAG 2.1 AA violations at ${size.width}`, async ({ page }) => {
      await page.setViewportSize(size)
      const found: string[] = []
      await page.goto('/login')
      for (const v of await scan(page)) found.push(`login empty: ${v}`)
      await page.getByLabel('Sign-in key', { exact: true }).fill('0'.repeat(64))
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(page.getByTestId('login-error')).not.toBeEmpty()
      for (const v of await scan(page)) found.push(`login wrong key: ${v}`)
      expect(found).toEqual([])
    })
  }
})
