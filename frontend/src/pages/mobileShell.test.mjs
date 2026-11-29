import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = path => readFileSync(path, 'utf8');
const indexHtml = read('index.html');
const viteConfig = read('vite.config.js');
const tailwindConfig = read('tailwind.config.js');
const css = read('src/index.css');
const app = read('src/App.jsx');
const appLayout = read('src/components/layout/AppLayout.jsx');
const bottomNav = read('src/components/layout/BottomNav.jsx');
const button = read('src/components/ui/Button.jsx');
const sheet = read('src/components/ui/Sheet.jsx');
const modal = read('src/components/ui/Modal.jsx');
const toaster = read('src/components/ui/AppToaster.jsx');
const skeleton = read('src/components/ui/Skeleton.jsx');
const portal = read('src/components/overlay/Portal.jsx');

test('iOS uses the default white status bar and Android a white theme colour', () => {
  assert.match(indexHtml, /<meta name="apple-mobile-web-app-status-bar-style" content="default" \/>/);
  assert.doesNotMatch(indexHtml, /black-translucent/);
  assert.equal(indexHtml.match(/name="theme-color"/g)?.length, 1, 'exactly one theme-color meta tag');
  assert.match(indexHtml, /<meta name="theme-color" content="#ffffff" \/>/);
  assert.match(indexHtml, /viewport-fit=cover/);
});

test('only the Vite PWA manifest is used and the app identity is unchanged', () => {
  assert.doesNotMatch(indexHtml, /<link rel="manifest"/, 'vite-plugin-pwa injects the single manifest link');
  assert.equal(existsSync('public/manifest.json'), false);
  assert.match(viteConfig, /start_url:\s+'\/'/);
  assert.match(viteConfig, /scope:\s+'\/'/);
  assert.match(viteConfig, /name:\s+'Abdulmula Fashion ERP'/);
  assert.match(viteConfig, /theme_color:\s+'#ffffff'/);
  assert.match(viteConfig, /icon-192\.png',\s+sizes: '192x192', type: 'image\/png', purpose: 'any'/);
  assert.match(viteConfig, /icon-512\.png',\s+sizes: '512x512', type: 'image\/png', purpose: 'any'/);
  assert.match(viteConfig, /icon-maskable-512\.png', sizes: '512x512', type: 'image\/png', purpose: 'maskable'/);
  assert.equal(existsSync('public/icons/icon-maskable-512.png'), true);
});

test('Button renders icons passed as lucide (forwardRef object) components', () => {
  assert.match(button, /export function isComponentType\(value\)/);
  assert.match(button, /typeof value === 'object' && typeof value\.\$\$typeof === 'symbol'/);
  assert.match(button, /const Icon = isComponentType\(icon\) \? icon : null;/);
  assert.doesNotMatch(button, /typeof icon === 'function' \? icon : null/);
});

test('phones use bottom navigation + More; account and log out live in More, not a duplicate avatar menu', () => {
  assert.doesNotMatch(appLayout, /<Drawer\b/);
  assert.doesNotMatch(appLayout, /Open navigation menu/);
  assert.doesNotMatch(appLayout, /Open account and more navigation/);
  assert.match(appLayout, /className="app-more-account"/);
  assert.match(appLayout, /const logoutFromMore = \(\) => closeMoreThen\(handleLogout\);/);
  assert.match(appLayout, /onClick=\{logoutFromMore\}/);
  assert.match(appLayout, /closeMoreThen\(\(\) => navigate\(to\)\)/);
  assert.match(appLayout, /TABLET_RAIL_QUERY = '\(min-width: 768px\) and \(max-width: 1023\.98px\)'/);
  assert.match(appLayout, /<MotionConfig reducedMotion="user">/);
  // More stays open if it was tapped while the next page was still loading.
  assert.match(appLayout, /moreOpenedAtRef\.current = window\.location\.pathname;/);
  assert.match(appLayout, /location\.pathname !== moreOpenedAtRef\.current/);
  assert.match(appLayout, /<ScrollContainerContext\.Provider value=\{mainRef\}>/);
  assert.match(bottomNav, /layoutId="bottom-nav-indicator"/);
});

test('sheets, modals and the More sheet render in the overlay layer with shared behaviour', () => {
  assert.match(portal, /createPortal\(children, getOverlayRoot\(\)\)/);
  for (const [name, source] of Object.entries({ sheet, modal, appLayout })) {
    assert.match(source, /<Portal>/, name);
    assert.match(source, /useOverlay\(/, name);
  }
});

test('notifications are styled, dismissible, accessible and placed below the status bar', () => {
  assert.match(app, /<AppToaster \/>/);
  assert.doesNotMatch(app, /<Toaster\b/);
  assert.match(toaster, /role=\{isError \? 'alert' : 'status'\}/);
  assert.match(toaster, /aria-label="Dismiss notification"/);
  assert.match(toaster, /top: 'calc\(var\(--sat, 0px\) \+ 10px\)'/);
  assert.match(toaster, /useReducedMotion\(\)/);
  assert.match(css, /\.app-toast-close \{[^}]*width: 44px;[^}]*height: 44px;/s);
});

test('design tokens define safe areas, layering and a single bottom-navigation size', () => {
  assert.match(css, /--sat: env\(safe-area-inset-top, 0px\);/);
  assert.match(css, /--sab: env\(safe-area-inset-bottom, 0px\);/);
  for (const token of ['--z-nav: 30', '--z-backdrop: 40', '--z-sheet: 50', '--z-toast: 60']) {
    assert.ok(css.includes(token), token);
  }
  assert.match(css, /\.bottom-nav \{[^}]*height: calc\(var\(--bottom-nav-h\) \+ var\(--sab\)\);/s);
  assert.match(css, /\.app-main-content \{[^}]*padding-bottom: calc\(var\(--bottom-nav-h\) \+ var\(--sab\)\);/s);
  assert.doesNotMatch(css, /min-height: dvh;/);
  assert.doesNotMatch(css, /\.app-drawer\b/);
});

test('hover effects are limited to real hover devices and loading shimmer respects reduced motion', () => {
  assert.match(tailwindConfig, /hoverOnlyWhenSupported: true/);
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\) \{\s*\.btn-primary:hover/);
  assert.match(css, /\.btn:active:not\(:disabled\) \{\s*transform: scale\(var\(--press-scale\)\);/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.skeleton::after \{/);
});

test('layout-matched skeleton presets are available', () => {
  for (const name of ['SkeletonKpiGrid', 'SkeletonProductGrid', 'SkeletonListRows', 'SkeletonTableRows']) {
    assert.match(skeleton, new RegExp(`export function ${name}\\(`), name);
  }
  assert.match(skeleton, /role="status" aria-live="polite" aria-busy="true"/);
});
