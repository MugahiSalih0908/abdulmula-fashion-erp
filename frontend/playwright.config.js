// playwright.config.js — npm run test:e2e
//
// Safety: the app is served by scripts/dev-mock.mjs, which points it at the
// local mock API (127.0.0.1:5199, sample data only). Every test also runs a
// network guard (e2e/support/fixtures.mjs) that aborts any request leaving this
// computer and fails the test if one is attempted. Service workers are blocked.
import { defineConfig, devices } from '@playwright/test';

const PORT = 5179;
const baseURL = `http://127.0.0.1:${PORT}`;
const project = (name, use) => ({ name, use });

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.e2e\.mjs$/,
  outputDir: 'test-results',
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 8_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL,
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  webServer: {
    command: `node scripts/dev-mock.mjs --port ${PORT}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe'
  },
  projects: [
    project('android-320', { ...devices['Galaxy S9+'] }),
    project('android-360', { ...devices['Galaxy S8'] }),
    project('ios-375', { ...devices['iPhone 8'] }),
    project('ios-390', { ...devices['iPhone 13'] }),
    project('android-412', { ...devices['Pixel 7'] }),
    project('android-414', { ...devices['Pixel 7'], viewport: { width: 414, height: 896 }, screen: { width: 414, height: 896 } }),
    project('ios-430', { ...devices['iPhone 14 Pro Max'] }),
    project('ios-390-reduced-motion', { ...devices['iPhone 13'], reducedMotion: 'reduce' }),
    project('tablet-768', { ...devices['iPad Mini'] }),
    project('tablet-1024-landscape', { ...devices['iPad Mini landscape'] }),
    project('desktop-1440', { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } })
  ]
});
