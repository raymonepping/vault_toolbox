import { expect, test } from './signed-in.ts'
import type { Page } from '@playwright/test'

// Targets come from tests/stack.ts: harbor_lab (2 clusters, 3 nodes), cold_lab (down),
// spare_lab (token file missing), slow_lab (health answers after 1.5 s).
async function pick(page: Page, id: string) {
  await page.goto('/health')
  await page.getByLabel('Target').selectOption(id)
}
const hero = (page: Page) => page.getByTestId('verdict')
const run = (page: Page) => page.getByRole('button', { name: 'Run doctor' })

test('/ opens Health, with the rail and the version', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/health$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Health' })).toBeVisible()
  const nav = page.getByRole('navigation', { name: 'Main' })
  for (const s of ['Health', 'Clients', 'Consumption', 'Saved']) await expect(nav.getByRole('link', { name: s })).toBeVisible()
  await expect(page.getByTestId('version')).toHaveText(/^Version \d+\.\d+\.\d+$/)
})

test('empty state names the target and what Run does', async ({ page }) => {
  await pick(page, 'harbor')
  await expect(hero(page)).toContainText('Run doctor on harbor_lab.')
  await expect(run(page)).toBeEnabled()
})

test('healthy target: hero reads "<label> is healthy." with cluster and node counts, one glass pane per cluster', async ({ page }) => {
  await pick(page, 'harbor')
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toHaveText('harbor_lab is healthy.')
  await expect(page.getByTestId('verdict-detail')).toContainText('2 clusters, 3 nodes.')
  const panes = page.getByTestId('cluster-pane')
  await expect(panes).toHaveCount(2)
  await expect(panes.nth(0)).toContainText('vault-cluster-harbor')
  await expect(panes.nth(0)).toContainText('2 nodes')
  await expect(panes.nth(1)).toContainText('vault-cluster-pier')
  // No fail or warn: the ok and info rows sit in one closed disclosure, the only finding block.
  const quiet = panes.nth(0).locator('details')
  await expect(quiet.locator('summary')).toHaveText(/^\d+ checks passed \(\d+ ok, \d+ info\)$/)
  await expect(quiet).not.toHaveAttribute('open')
  await expect(panes.nth(0).locator('[data-finding="doctor.license"]')).toBeHidden()
  await quiet.locator('summary').click()
  await expect(panes.nth(0).locator('[data-finding="doctor.license"]')).toContainText('expires in')
  // Severity shows as a word, never colour alone.
  await expect(panes.nth(0).locator('[data-severity="ok"]').first()).toHaveText('ok')
  // A finding about the pane's own cluster shows no subject; node findings show the address.
  await expect(panes.nth(0).locator('[data-finding="doctor.cluster_active"] .finding__subject')).toHaveCount(0)
  await expect(panes.nth(0).locator('[data-finding="doctor.license"] .finding__subject')).toHaveText(/^http:\/\/127\.0\.0\.1:\d+$/)
  // The token is not valid on the second cluster: info, with the skip spelled out.
  await panes.nth(1).locator('summary').click()
  await expect(panes.nth(1).locator('[data-finding="doctor.token_scope"]')).toContainText('token not valid on this cluster')
  await expect(page.getByRole('navigation', { name: 'Downloads' }).getByRole('button', { name: 'doctor.md' })).toBeVisible()
})

test('down target: hero says it is failing, unreachable findings shown, Run enabled again after the run', async ({ page }) => {
  await pick(page, 'cold')
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toHaveText('cold_lab has 2 failing checks.')
  await expect(page.getByTestId('verdict-detail')).toContainText('2 nodes, none reachable.')
  const pane = page.getByTestId('cluster-pane')
  await expect(pane).toHaveCount(1)
  await expect(pane).toContainText('Nodes without a cluster name')
  // Fails lead, in the open; nothing passed, so there is no disclosure.
  await expect(pane.locator('details')).toHaveCount(0)
  const reach = pane.locator('[data-finding="doctor.reachable"]')
  await expect(reach).toHaveCount(2)
  await expect(reach.first()).toBeVisible()
  await expect(reach.first()).toContainText('unreachable')
  await expect(reach.first()).toContainText('check the address, TLS and the network')
  await expect(run(page)).toBeEnabled()
})

test('missing token: picker marks it and the screen shows the token-file fix', async ({ page }) => {
  await page.goto('/health')
  await expect(page.getByLabel('Target').locator('option', { hasText: 'spare_lab (token missing)' })).toHaveCount(1)
  await pick(page, 'spare')
  await expect(page.getByTestId('token-missing')).toBeVisible()
  const fix = page.getByTestId('token-fix')
  await expect(fix).toContainText('The token file for spare_lab is missing')
  await expect(fix).toContainText('vault policy write vault-toolbox-reader policy/vault-toolbox-reader.hcl')
  await expect(fix).toContainText('vault token create -policy=vault-toolbox-reader')
  // Still selectable for Health: doctor runs unauthenticated and warns.
  await expect(run(page)).toBeEnabled()
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toHaveText('spare_lab needs attention: 1 warning.')
  await expect(page.locator('[data-finding="doctor.token"]')).toContainText('no token configured')
  await expect(page.locator('[data-finding="doctor.token"]')).toBeVisible() // the warn leads, outside the disclosure
  await expect(page.getByTestId('cluster-pane').locator('summary')).toHaveText(/checks passed/)
  await expect(fix).toBeVisible()
})

test('Run is disabled while running', async ({ page }) => {
  await pick(page, 'slow')
  await run(page).click()
  await expect(page.locator('[data-state="running"]')).toBeVisible()
  await expect(run(page)).toBeDisabled()
  await expect(page.getByLabel('Target')).toBeDisabled()
  await expect(hero(page)).toContainText('Checking slow_lab.')
  await expect(hero(page).getByRole('heading')).toHaveText('slow_lab is healthy.')
  await expect(run(page)).toBeEnabled()
})

test('picking another target clears the last result', async ({ page }) => {
  await pick(page, 'cold')
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toHaveText(/failing/)
  await page.getByLabel('Target').selectOption('harbor')
  await expect(hero(page)).toContainText('Run doctor on harbor_lab.')
  await expect(page.getByTestId('cluster-pane')).toHaveCount(0)
})

test('keyboard: skip link, then the picker and Run are reachable with Tab', async ({ page }) => {
  await page.goto('/health')
  await expect(run(page)).toBeEnabled() // the SPA has mounted and the targets are in
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#main-content')).toBeFocused()
  await page.getByLabel('Target').focus()
  await page.keyboard.press('Tab')
  await expect(run(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(hero(page).getByRole('heading')).toHaveText(/harbor_lab|cold_lab|spare_lab|slow_lab/)
})

test('glass keeps its blur after the build (standard backdrop-filter survives minifying)', async ({ page }) => {
  await page.goto('/health')
  const blur = await page.locator('.vg-topbar').evaluate((el) => getComputedStyle(el).backdropFilter)
  expect(blur).toContain('blur')
})

test('phone: the bottom tab bar never covers the download buttons', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await pick(page, 'harbor')
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toHaveText('harbor_lab is healthy.')
  // Tabbing down scrolls a link to the nearest edge, the bottom one: it must land above the tab bar.
  for (const name of ['doctor.json', 'doctor.md']) {
    const link = page.getByRole('button', { name })
    await page.evaluate(() => window.scrollTo(0, 0))
    const hit = await link.evaluate((el) => {
      el.scrollIntoView({ block: 'nearest' })
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    })
    expect(hit, name).toBe(true)
  }
  // Scrolled to the very end, the last row is clear of the bar too.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  expect(await page.getByRole('button', { name: 'doctor.md' }).evaluate((el) => {
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  })).toBe(true)
})

test('desktop: the rail runs the full page height', async ({ page }) => {
  await pick(page, 'harbor')
  await run(page).click()
  await expect(hero(page).getByRole('heading')).toHaveText('harbor_lab is healthy.')
  await page.locator('details summary').first().click() // make the page taller than the viewport
  const [rail, doc] = await page.evaluate(() => [
    document.querySelector('.vg-sidebar')!.getBoundingClientRect().height,
    document.documentElement.scrollHeight,
  ])
  expect(doc).toBeGreaterThan(900)
  expect(rail).toBeGreaterThanOrEqual(doc - 1)
  // and its contents stay in view while scrolling
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Health' })).toBeInViewport()
})

test('phone: Sign out stays on the title row; the screen controls wrap below it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/health')
  const title = (await page.getByRole('heading', { level: 1, name: 'Health' }).boundingBox())!
  const out = (await page.getByRole('button', { name: 'Sign out' }).boundingBox())!
  const run = (await page.getByRole('button', { name: 'Run doctor' }).boundingBox())!
  expect(Math.abs((out.y + out.height / 2) - (title.y + title.height / 2))).toBeLessThan(8)
  expect(run.y).toBeGreaterThan(out.y + out.height)
})
