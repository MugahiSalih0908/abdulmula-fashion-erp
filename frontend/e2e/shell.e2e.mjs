import { test, expect, isPhone, openPage, simulateSafeAreas } from './support/fixtures.mjs';

const ROUTES = ['/dashboard', '/pos', '/products', '/invoices', '/customers', '/settings'];

test('main pages never scroll sideways', async ({ page }) => {
  for (const route of ROUTES) {
    await openPage(page, route);
    const overflow = await page.evaluate(() => {
      const main = document.getElementById('main-content');
      return {
        page: document.documentElement.scrollWidth - window.innerWidth,
        content: main.scrollWidth - main.clientWidth
      };
    });
    expect.soft(overflow.page, `${route}: page overflow (px)`).toBeLessThanOrEqual(0);
    expect.soft(overflow.content, `${route}: content overflow (px)`).toBeLessThanOrEqual(0);
  }
});

test('navigation adapts: bottom bar + More on phones, sidebar on tablets and desktops', async ({ page }) => {
  await openPage(page, '/dashboard');
  const width = page.viewportSize().width;
  const bottomNav = page.getByRole('navigation', { name: 'Primary navigation' });
  const sidebar = page.getByRole('complementary', { name: 'Main navigation' });

  await expect(page.getByRole('button', { name: 'Open navigation menu' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open account and more navigation' })).toHaveCount(0);

  if (width < 768) {
    await expect(bottomNav).toBeVisible();
    await expect(sidebar).toBeHidden();
    for (const item of await bottomNav.locator('a, button').all()) {
      const box = await item.boundingBox();
      expect(box.width, 'bottom navigation target width').toBeGreaterThanOrEqual(44);
      expect(box.height, 'bottom navigation target height').toBeGreaterThanOrEqual(44);
    }
  } else {
    await expect(bottomNav).toBeHidden();
    await expect(sidebar).toBeVisible();
    const sidebarBox = await sidebar.boundingBox();
    if (width < 1024) expect(sidebarBox.width, 'tablets use the compact icon rail').toBeLessThanOrEqual(80);
    else expect(sidebarBox.width).toBeGreaterThan(200);
  }
});

test('the app bar shows the page title and connection status', async ({ page }) => {
  await openPage(page, '/products');
  const header = page.locator('.app-header');
  await expect(header.locator('.app-page-title')).toHaveText('Products');
  await expect(header.getByRole('status')).toBeVisible();
  const box = await header.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
});

test('page content ends above the bottom navigation', async ({ page }) => {
  test.skip(!isPhone(page), 'Bottom navigation exists on phones only');
  await openPage(page, '/products');
  const result = await page.evaluate(async () => {
    const main = document.getElementById('main-content');
    main.scrollTop = main.scrollHeight;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pageRoot = main.firstElementChild;
    return {
      contentBottom: pageRoot.getBoundingClientRect().bottom,
      navTop: document.querySelector('.bottom-nav').getBoundingClientRect().top
    };
  });
  expect(result.contentBottom).toBeLessThanOrEqual(result.navTop + 1);
});

test('a notch and home indicator are respected', async ({ page }) => {
  test.skip(!isPhone(page), 'Phone safe areas');
  await openPage(page, '/dashboard');
  await simulateSafeAreas(page, { top: 47, bottom: 34 });

  const title = await page.locator('.app-page-title').boundingBox();
  expect(title.y, 'page title sits below the status area').toBeGreaterThanOrEqual(47);

  const viewportHeight = page.viewportSize().height;
  const nav = await page.locator('.bottom-nav').boundingBox();
  expect(Math.round(nav.height)).toBe(64 + 34);
  for (const item of await page.locator('.bottom-nav-item').all()) {
    const box = await item.boundingBox();
    expect(box.y + box.height, 'tab stays above the home indicator').toBeLessThanOrEqual(viewportHeight - 34 + 1);
  }
});
