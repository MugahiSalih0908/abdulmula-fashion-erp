// Captures review screenshots for every device project into
// test-results/screenshots/<project>/ (git-ignored). Sample data only.
import path from 'node:path';
import { test, expect, isPhone, openPage } from './support/fixtures.mjs';

const shot = (page, testInfo, name) => page.screenshot({
  path: path.join('test-results', 'screenshots', testInfo.project.name, `${name}.png`)
});

test('capture review screenshots', async ({ page }, testInfo) => {
  await openPage(page, '/dashboard');
  await expect(page.getByText('Business performance')).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, testInfo, '01-dashboard');

  await openPage(page, '/pos');
  const cards = page.locator('button[aria-label^="Add "]');
  await cards.nth(1).click();
  await cards.nth(2).click();
  await expect(page.locator('.app-toast').first()).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, testInfo, '02-pos-with-toast');

  await openPage(page, '/products');
  await page.waitForTimeout(300);
  await shot(page, testInfo, '03-products');

  if (isPhone(page)) {
    await page.getByRole('button', { name: 'More navigation' }).click();
    await expect(page.getByRole('dialog', { name: 'More' })).toBeVisible();
    await page.waitForTimeout(500);
    await shot(page, testInfo, '04-more-sheet');
  }
});
