import { test, expect, isPhone, openPage } from './support/fixtures.mjs';

const moreButton = page => page.getByRole('button', { name: 'More navigation' });
const moreSheet = page => page.getByRole('dialog', { name: 'More' });

// An overlay adds its Back-button history entry right after it appears. People
// cannot press Back within those few milliseconds, but automation can.
const waitForOverlayHistoryEntry = page => expect.poll(
  () => page.evaluate(() => Boolean(window.history.state?.__afOverlay))
).toBe(true);

test.describe('phone overlays', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(!isPhone(page), 'The More sheet exists on phones only');
  });

  test('More sheet is a dialog in the overlay layer that traps focus and closes with Escape', async ({ page }) => {
    await openPage(page, '/dashboard');
    await moreButton(page).click();
    const sheet = moreSheet(page);
    await expect(sheet).toBeVisible();
    expect(await sheet.evaluate(element => element.closest('#overlay-root')?.parentElement === document.body)).toBe(true);
    await expect(page.getByRole('button', { name: 'Close more menu' })).toBeFocused();

    for (let press = 0; press < 20; press += 1) {
      await page.keyboard.press(press % 5 === 4 ? 'Shift+Tab' : 'Tab');
      expect(await sheet.evaluate(element => element.contains(document.activeElement)), 'focus stays inside').toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(moreButton(page)).toBeFocused();
  });

  test('the page behind does not scroll while a sheet is open', async ({ page, browserName }) => {
    await openPage(page, '/products');
    const main = page.locator('#main-content');
    await main.evaluate(element => { element.scrollTop = 120; });
    const before = await main.evaluate(element => element.scrollTop);

    await moreButton(page).click();
    await expect(moreSheet(page)).toBeVisible();
    expect(await main.evaluate(element => getComputedStyle(element).overflowY)).toBe('hidden');

    if (browserName === 'chromium') {
      await page.mouse.move(20, 80);
      await page.mouse.wheel(0, 600);
      await page.waitForTimeout(150);
    }
    expect(await main.evaluate(element => element.scrollTop)).toBe(before);

    await page.getByRole('button', { name: 'Close more menu' }).click();
    await expect(moreSheet(page)).toBeHidden();
    expect(await main.evaluate(element => getComputedStyle(element).overflowY)).toBe('auto');
  });

  test('Back closes the open sheet first, then navigates normally', async ({ page }) => {
    await openPage(page, '/pos');
    await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Home' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);

    await moreButton(page).click();
    await expect(moreSheet(page)).toBeVisible();
    await waitForOverlayHistoryEntry(page);

    await page.goBack();
    await expect(moreSheet(page)).toBeHidden();
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.goBack();
    await expect(page).toHaveURL(/\/pos$/);
  });

  test('a page link in More navigates, and one Back press returns', async ({ page }) => {
    await openPage(page, '/dashboard');
    await moreButton(page).click();
    await waitForOverlayHistoryEntry(page);
    await moreSheet(page).getByRole('link', { name: 'Reports' }).click();
    await expect(page).toHaveURL(/\/reports$/);
    await expect(moreSheet(page)).toBeHidden();

    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(moreSheet(page)).toBeHidden();
  });

  test('account details and log out are in More', async ({ page }) => {
    await openPage(page, '/dashboard');
    await moreButton(page).click();
    const sheet = moreSheet(page);
    await expect(sheet.getByText('Sample Admin')).toBeVisible();
    await expect(sheet.getByText('admin@example.invalid')).toBeVisible();
    const logout = sheet.getByRole('button', { name: 'Log out' });
    // Reachable without scrolling, even on the smallest phones: fully on screen
    // and a tap on its centre lands on the button itself.
    await expect.poll(async () => {
      const box = await logout.boundingBox();
      if (!box) return false;
      const onScreen = box.y >= 0 && box.y + box.height <= page.viewportSize().height + 0.5;
      const tappable = await logout.evaluate(
        (element, [x, y]) => element.contains(document.elementFromPoint(x, y)),
        [box.x + box.width / 2, box.y + box.height / 2]
      );
      return onScreen && tappable;
    }).toBe(true);
    await logout.click();
    await expect(page).toHaveURL(/\/login$/);
  });

  test('page sheets use the overlay layer and Back closes them without leaving the page', async ({ page }) => {
    await openPage(page, '/customers');
    await page.getByRole('button', { name: 'Add customer' }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Add customer' });
    await expect(sheet).toBeVisible();
    expect(await sheet.evaluate(element => element.closest('#overlay-root') !== null)).toBe(true);
    await waitForOverlayHistoryEntry(page);

    await page.goBack();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/customers$/);
  });
});
