import { test, expect, isPhone, openPage, simulateSafeAreas } from './support/fixtures.mjs';

test('success notifications appear below the status area, are dismissible and leave checkout free', async ({ page }) => {
  await openPage(page, '/pos');
  if (isPhone(page)) await simulateSafeAreas(page, { top: 47, bottom: 34 });

  await page.locator('button[aria-label^="Add "]').first().click();
  const toast = page.locator('.app-toast').filter({ hasText: 'to cart' });
  await expect(toast).toBeVisible();
  await expect(toast).toHaveAttribute('role', 'status');
  // Measure once the entrance animation has settled (it briefly scales the toast).
  await expect.poll(() => toast.evaluate(element => getComputedStyle(element).transform)).toBe('none');

  const box = await toast.boundingBox();
  if (isPhone(page)) expect(box.y, 'below the simulated notch').toBeGreaterThanOrEqual(47);
  expect(box.y + box.height, 'toasts stay in the top part of the screen').toBeLessThan(page.viewportSize().height / 2);

  const dismiss = toast.getByRole('button', { name: 'Dismiss notification' });
  const dismissBox = await dismiss.boundingBox();
  expect(dismissBox.width).toBeGreaterThanOrEqual(44);
  expect(dismissBox.height).toBeGreaterThanOrEqual(44);
  await dismiss.click();
  await expect(toast).toBeHidden();
});
