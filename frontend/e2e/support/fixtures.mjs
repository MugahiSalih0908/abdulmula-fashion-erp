// e2e/support/fixtures.mjs
// Shared Playwright fixtures:
//  • networkGuard (automatic): only this computer may be contacted. Anything
//    else is aborted before it leaves the browser and fails the test.
//  • page: signed in to the local mock API with its sample token.
import fs from 'node:fs';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export const test = base.extend({
  networkGuard: [async ({ context }, use, testInfo) => {
    const blocked = [];
    const hosts = new Set();
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      hosts.add(url.host);
      if ((url.protocol === 'http:' || url.protocol === 'ws:') && LOCAL_HOSTS.has(url.hostname)) {
        return route.continue();
      }
      blocked.push(route.request().url());
      return route.abort('blockedbyclient');
    });

    await use(blocked);

    // Evidence for the run summary: every host the browser tried to reach.
    const logDir = path.join('test-results', 'network-log');
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(
      path.join(logDir, `worker-${testInfo.workerIndex}.jsonl`),
      `${JSON.stringify({ project: testInfo.project.name, test: testInfo.title, hosts: [...hosts], blocked })}\n`
    );
    expect(blocked, 'requests to anything other than this computer were attempted').toEqual([]);
  }, { auto: true }],

  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('accessToken', 'mock-access-token');
      window.localStorage.setItem('refreshToken', 'mock-refresh-token');
    });
    await use(page);
  }
});

export { expect };

export const isPhone = page => (page.viewportSize()?.width ?? 0) < 768;

export async function openPage(page, route) {
  await page.goto(route);
  await expect(page.locator('#main-content')).toBeVisible();
  await page.waitForLoadState('networkidle');
}

// Simulates an iPhone notch (47px) and home indicator (34px); Playwright cannot emulate env().
export async function simulateSafeAreas(page, { top = 47, bottom = 34 } = {}) {
  await page.addStyleTag({ content: `:root { --sat: ${top}px !important; --sab: ${bottom}px !important; }` });
}
