// Screenshots for the visual review, written to test-results/screens/.
import { expect, test } from './signed-in.ts'
import { F } from './root.ts'

const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }]
const CASES: Array<[string, string, string | null]> = [
  ['health-empty-missing-token', 'spare', null],
  ['health-healthy', 'harbor', 'is healthy.'],
  ['health-failing', 'cold', 'failing'],
  ['health-missing-token', 'spare', 'needs attention'],
]

for (const size of SIZES) {
  for (const [name, id, verdict] of CASES) {
    test(`screenshot ${name} at ${size.width}`, async ({ page }) => {
      await page.setViewportSize(size)
      await page.goto('/health')
      await page.getByLabel('Target').selectOption(id)
      if (verdict) {
        await page.getByRole('button', { name: 'Run doctor' }).click()
        await expect(page.getByTestId('verdict')).toContainText(verdict)
      }
      await page.screenshot({ path: `test-results/screens/${name}-${size.width}.png`, fullPage: true })
    })
  }
}

test('screenshot health-running at 1440', async ({ page }) => {
  await page.goto('/health')
  await page.getByLabel('Target').selectOption('slow')
  await page.getByRole('button', { name: 'Run doctor' }).click()
  await expect(page.locator('[data-state="running"]')).toBeVisible()
  await page.screenshot({ path: 'test-results/screens/health-running-1440.png', fullPage: true })
})

test('screenshot health-missing-token-390-bottom (viewport, scrolled to the end, disclosure open)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/health')
  await page.getByLabel('Target').selectOption('spare')
  await page.getByRole('button', { name: 'Run doctor' }).click()
  await expect(page.getByTestId('verdict')).toContainText('needs attention')
  await page.locator('details summary').first().click()
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await page.screenshot({ path: 'test-results/screens/health-missing-token-390-bottom.png' })
})

for (const size of SIZES) {
  test(`screenshot clients-result at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.goto('/clients')
    await page.getByLabel('Target').selectOption('harbor')
    await page.getByLabel('Entitlement').fill('250')
    await page.getByRole('button', { name: 'Run clients' }).click()
    await expect(page.getByTestId('verdict')).toContainText('clients in')
    await page.screenshot({ path: `test-results/screens/clients-result-${size.width}.png`, fullPage: true })
  })
  test(`screenshot clients-empty-window at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.goto('/clients')
    await page.getByLabel('Target').selectOption('harbor')
    await page.getByLabel('Start (UTC)').fill('2020-01-01')
    await page.getByLabel('End (UTC)').fill('2020-12-31')
    await page.getByRole('button', { name: 'Run clients' }).click()
    await expect(page.getByTestId('verdict')).toContainText('No client activity')
    await page.screenshot({ path: `test-results/screens/clients-empty-window-${size.width}.png`, fullPage: true })
  })
}

for (const size of SIZES) {
  for (const m of ['Count', 'Diff', 'Namespaces']) {
    test(`screenshot consumption-${m.toLowerCase()} at ${size.width}`, async ({ page }) => {
      await page.setViewportSize(size)
      await page.goto('/consumption')
      await page.getByRole('button', { name: m, exact: true }).first().click()
      if (m === 'Diff') {
        await page.getByLabel('Old export', { exact: true }).setInputFiles(F('activity-2025.json'))
        await page.getByLabel('New export', { exact: true }).setInputFiles(F('activity-2026.json'))
      } else {
        await page.getByLabel('Activity export', { exact: true }).setInputFiles(F('activity-2026.json'))
      }
      if (m === 'Count') await page.getByLabel('Filter file', { exact: true }).setInputFiles(F('filter.json'))
      if (m === 'Namespaces') await page.getByLabel('Suggest threshold (percent)').fill('50')
      await page.getByTestId('run').click()
      await expect(page.getByTestId('verdict').getByRole('heading')).toContainText(/clients|prefix/)
      await page.screenshot({ path: `test-results/screens/consumption-${m.toLowerCase()}-${size.width}.png`, fullPage: true })
    })
  }
}

for (const size of SIZES) {
  test(`screenshot saved list, report and dialog at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.goto('/health')
    await page.getByLabel('Target').selectOption('harbor')
    await page.getByRole('button', { name: 'Run doctor' }).click()
    await expect(page.getByTestId('verdict')).toContainText('is healthy.')
    await page.getByTestId('save').click()
    await page.getByLabel('Label', { exact: true }).fill('bad/label')
    await page.getByTestId('save-submit').click()
    await page.screenshot({ path: `test-results/screens/saved-dialog-${size.width}.png` })
    await page.getByLabel('Label', { exact: true }).fill(`Harbor ${size.width}`)
    await page.getByTestId('save-submit').click()
    await expect(page.getByTestId('toast')).toContainText('Saved to')
    await page.screenshot({ path: `test-results/screens/saved-toast-${size.width}.png` })
    await page.goto('/saved')
    await page.getByRole('link', { name: `Harbor_${size.width}` }).click()
    await expect(page.getByTestId('cluster-pane').first()).toBeVisible()
    await page.screenshot({ path: `test-results/screens/saved-report-${size.width}.png`, fullPage: true })
    await page.goto('/saved')
    await expect(page.getByRole('link', { name: `Harbor_${size.width}` })).toBeVisible()
    await page.screenshot({ path: `test-results/screens/saved-list-${size.width}.png`, fullPage: true })
  })
}

for (const size of SIZES) {
  test(`screenshot consumption-input-error at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.goto('/consumption')
    await page.getByLabel('Activity export', { exact: true }).setInputFiles(new URL('./fixtures/not-an-export.json', import.meta.url).pathname)
    await page.getByTestId('run').click()
    await expect(page.getByTestId('input-error')).toContainText('not-an-export.json')
    await page.screenshot({ path: `test-results/screens/consumption-input-error-${size.width}.png`, fullPage: true })
  })
}

test.describe('signed out', () => {
  test.use({ signedIn: false })
  for (const size of SIZES) {
    test(`screenshot login and login-wrong-key at ${size.width}`, async ({ page }) => {
      await page.setViewportSize(size)
      await page.goto('/login')
      await expect(page.getByLabel('Sign-in key', { exact: true })).toBeFocused()
      await page.screenshot({ path: `test-results/screens/login-${size.width}.png`, fullPage: true })
      await page.getByLabel('Sign-in key', { exact: true }).fill('0'.repeat(64))
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(page.getByTestId('login-error')).not.toBeEmpty()
      await page.screenshot({ path: `test-results/screens/login-wrong-key-${size.width}.png`, fullPage: true })
    })
  }
})
