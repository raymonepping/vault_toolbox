// Playwright against the built UI served by `vtbx serve` on 18862, backed by fake Vault labs
// (tests/stack.ts). Uses the installed chromium; never downloads browsers.
import { defineConfig, devices } from '@playwright/test'

const BASE = 'http://127.0.0.1:18862'

export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: BASE,
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node tests/stack.ts',
    url: `${BASE}/api/health`,
    reuseExistingServer: false,
    timeout: 20_000,
    stdout: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 3_000 },
  },
})
