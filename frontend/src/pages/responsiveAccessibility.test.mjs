import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(path, 'utf8');

const appLayout = read('src/components/layout/AppLayout.jsx');
const sheet = read('src/components/ui/Sheet.jsx');
const css = read('src/index.css');
// Shared overlay behaviour (moved out of each overlay in Phase 1 of the mobile UI work).
const overlayHook = read('src/components/overlay/useOverlay.js');
const overlayStack = read('src/components/overlay/overlayStack.mjs');
const focusTrap = read('src/hooks/useFocusTrap.js');
const scrollLock = read('src/hooks/useScrollLock.js');

const pageSources = {
  customers: read('src/pages/CustomersPage.jsx'),
  suppliers: read('src/pages/SuppliersPage.jsx'),
  expenses: read('src/pages/ExpensesPage.jsx'),
  purchaseOrders: read('src/pages/PurchaseOrdersPage.jsx'),
  invoices: read('src/pages/InvoicesPage.jsx'),
  reports: read('src/pages/ReportsPage.jsx')
};

test('application shell has one content landmark target and a keyboard skip link', () => {
  assert.match(appLayout, /className="app-skip-link" href="#main-content"/);
  // The scroll container may also carry a ref (shared with pages), but it must keep
  // its class, id and programmatic-focus tabIndex on the same element.
  assert.match(appLayout, /<div className="app-main-content" id="main-content" tabIndex=\{-1\}(?: ref=\{mainRef\})?>/);
  assert.doesNotMatch(appLayout, /<main className="app-main-content"/);
});

test('shared overlay behaviour handles Escape, traps focus, restores focus and locks scrolling', () => {
  // Escape closes only the topmost overlay (handled once, in the shared stack).
  assert.match(overlayStack, /event\.key !== 'Escape'/);
  assert.match(overlayStack, /top\.requestClose\('escape'\)/);
  // Tab cycles inside the overlay and focus returns to where it was.
  assert.match(focusTrap, /event\.key !== 'Tab'/);
  assert.match(focusTrap, /last\.focus\(\)/);
  assert.match(focusTrap, /first\.focus\(\)/);
  assert.match(focusTrap, /previouslyFocused\.focus\(/);
  // Scrolling is locked on <body> and on the app shell's real scroller.
  assert.match(scrollLock, /document\.body\.style\.overflow = 'hidden'/);
  assert.match(scrollLock, /APP_SCROLLER_ID = 'main-content'/);
  assert.match(scrollLock, /scroller\.style\.overflowY = 'hidden'/);
  // The hook wires all of the above together.
  assert.match(overlayHook, /useFocusTrap\(containerRef/);
  assert.match(overlayHook, /useScrollLock\(/);
  assert.match(overlayHook, /overlayManager\.open\(/);
});

test('reusable sheets expose modal semantics and use the shared overlay behaviour', () => {
  assert.match(sheet, /role="dialog"/);
  assert.match(sheet, /aria-modal="true"/);
  assert.match(sheet, /<Portal>/);
  assert.match(sheet, /useOverlay\(\{ open, onClose: requestClose, containerRef: dialogRef/);
});

test('phone navigation has no hamburger drawer and the More sheet is an accessible dialog', () => {
  assert.doesNotMatch(appLayout, /import Drawer/);
  assert.doesNotMatch(appLayout, /app-mobile-menu-button/);
  assert.doesNotMatch(appLayout, /app-mobile-profile-button/);
  assert.match(appLayout, /className="app-more-sheet"\s+role="dialog"\s+aria-modal="true"/);
});

test('more navigation dialog traps focus and restores scroll and focus', () => {
  assert.match(appLayout, /moreDialogRef/);
  assert.match(appLayout, /moreCloseRef/);
  assert.match(appLayout, /aria-modal="true"/);
  assert.match(appLayout, /useOverlay\(\{\s*open: moreOpen,\s*onClose: closeMore,\s*containerRef: moreDialogRef,\s*initialFocusRef: moreCloseRef/);
});

test('layout defines phone, compact-phone and desktop breakpoints with safe-area handling', () => {
  assert.match(css, /min-width:\s*320px/);
  assert.match(css, /@media\s*\(max-width:\s*359px\)/);
  assert.match(css, /@media\s*\(max-width:\s*640px\)/);
  assert.match(css, /@media\s*\(min-width:\s*1024px\)/);
  assert.match(css, /env\(safe-area-inset-bottom/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test('business pages retain responsive desktop and mobile list layouts', () => {
  for (const [name, source] of Object.entries(pageSources)) {
    assert.match(source, /sm:/, name + ' should define a small-screen layout');
    assert.match(source, /lg:/, name + ' should define a desktop layout');
  }
  assert.match(pageSources.customers, /lg:hidden/);
  assert.match(pageSources.suppliers, /lg:hidden/);
  assert.match(pageSources.expenses, /lg:hidden/);
  assert.match(pageSources.purchaseOrders, /sm:grid-cols-2/);
  assert.match(pageSources.invoices, /lg:hidden/);
});

test('new business forms use explicit labels for primary input fields', () => {
  for (const [name, source] of Object.entries({
    customers: pageSources.customers,
    suppliers: pageSources.suppliers,
    expenses: pageSources.expenses,
    purchaseOrders: pageSources.purchaseOrders
  })) {
    assert.match(source, /<label htmlFor=/, name + ' should label primary form controls');
  }
});


const adminPageSources = {
  settings: read('src/pages/SettingsPage.jsx'),
  audit: read('src/pages/AuditLogsPage.jsx'),
  adminStyles: read('src/pages/adminWorkspace.css')
};

test('remaining administration pages use the shared premium workspace shell', () => {
  assert.match(adminPageSources.settings, /admin-page admin-settings-page/);
  assert.match(adminPageSources.audit, /admin-page admin-audit-page/);
  assert.match(adminPageSources.adminStyles, /\.admin-settings-profile/);
  assert.match(adminPageSources.adminStyles, /\.admin-audit-hero/);
  assert.match(adminPageSources.adminStyles, /@media \(max-width: 639px\)/);
  assert.match(adminPageSources.adminStyles, /@media \(min-width: 1024px\)/);
});

test('settings keeps accessible account, password and exchange-rate form labels', () => {
  assert.match(adminPageSources.settings, /htmlFor="settings-profile-name"/);
  assert.match(adminPageSources.settings, /htmlFor="settings-profile-email"/);
  assert.match(adminPageSources.settings, /htmlFor="settings-new-password"/);
  assert.match(adminPageSources.settings, /htmlFor="settings-confirm-password"/);
  assert.match(adminPageSources.settings, /htmlFor="settings-exchange-rate"/);
  assert.match(adminPageSources.settings, /isAdmin \?/);
  assert.match(adminPageSources.settings, /administrator-managed/);
});

test('audit logs clearly state that search is page-scoped and events are read-only', () => {
  assert.match(adminPageSources.audit, /search scans the/);
  assert.match(adminPageSources.audit, /read-only/);
  assert.match(adminPageSources.audit, /aria-pressed=/);
  assert.match(adminPageSources.audit, /<details className="admin-audit-details">/);
});


test('phase 17 keeps route splitting, skeleton loading, and mobile-safe navigation', () => {
  const app = read('src/App.jsx');
  const fallback = read('src/components/PageLoadingFallback.jsx');
  assert.ok(app.includes("const DashboardPage = lazy(() => import('./pages/DashboardPage'));"));
  assert.ok(app.includes('<Suspense fallback={<PageLoadingFallback />}>'));
  assert.ok(fallback.includes('page-loading-card'));
  assert.ok(css.includes('.bottom-nav-item svg'));
  assert.ok(css.includes('env(safe-area-inset-bottom'));
  assert.equal(css.includes('fonts.googleapis.com'), false);
});

test('phase 17 directory screens use server-side pagination and debounced search', () => {
  const pagination = read('src/components/ui/PaginationBar.jsx');
  const hook = read('src/hooks/useDebouncedValue.js');
  for (const [name, source] of Object.entries(pageSources)) {
    if (['customers', 'suppliers', 'expenses'].includes(name)) {
      assert.ok(source.includes('useDebouncedValue'), name + ' should debounce search');
      assert.ok(source.includes('limit: 25'), name + ' should request a bounded page');
      assert.ok(source.includes('<PaginationBar'), name + ' should expose page controls');
    }
  }
  assert.ok(hook.includes('setTimeout'));
  assert.ok(pagination.includes('onPageChange'));
});

test('authentication profile fetch shares a single in-flight request', () => {
  const authStore = read('src/store/authStore.js');
  assert.ok(authStore.includes('let fetchMeInFlight = null'));
  assert.ok(authStore.includes('if (fetchMeInFlight) return fetchMeInFlight'));
  assert.ok(authStore.includes('get().accessToken === token'));
});


test('product catalogue uses server pagination without changing legacy POS calls', () => {
  const products = read('src/pages/ProductsPage.jsx');
  const route = read('../backend/routes/products.js');
  assert.ok(products.includes('limit:25'));
  assert.ok(products.includes('<PaginationBar'));
  assert.ok(products.includes('healthyStock'));
  assert.ok(route.includes('paginationRequested'));
  assert.ok(route.includes('totalPages: Math.max(1, Math.ceil(total / pageSize))'));
  assert.ok(route.includes("findQuery.populate('supplier', 'name')"));
  assert.ok(route.includes("findQuery.select('name sku barcode price costPrice quantity"));
});
