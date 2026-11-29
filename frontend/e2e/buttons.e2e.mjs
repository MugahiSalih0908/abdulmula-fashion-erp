import { test, expect, openPage } from './support/fixtures.mjs';

test('the barcode scanner button shows its icon and is easy to tap', async ({ page }) => {
  await openPage(page, '/pos');
  const scan = page.getByRole('button', { name: 'Open barcode scanner or enter a code manually' });
  await expect(scan).toBeVisible();
  await expect(scan.locator('svg')).toHaveCount(1);
  const box = await scan.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
});

test('the dashboard refresh button shows its icon', async ({ page }) => {
  await openPage(page, '/dashboard');
  const refresh = page.getByRole('button', { name: 'Refresh dashboard data' });
  await expect(refresh).toBeVisible();
  await expect(refresh.locator('svg')).toHaveCount(1);
});
