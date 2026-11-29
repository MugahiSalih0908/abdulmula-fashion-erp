import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockApi } from '../../mock-api/router.mjs';
import { MOCK_API_HOST, MOCK_API_PORT } from '../../mock-api/server.mjs';

const read = path => readFileSync(path, 'utf8');
const mockSources = {
  fixtures: read('mock-api/fixtures.mjs'),
  router: read('mock-api/router.mjs'),
  server: read('mock-api/server.mjs'),
  devScript: read('scripts/dev-mock.mjs')
};
const auth = { authorization: 'Bearer mock-access-token' };

test('the mock API listens only on this computer, on the approved port', () => {
  assert.equal(MOCK_API_HOST, '127.0.0.1');
  assert.equal(MOCK_API_PORT, 5199);
  assert.match(mockSources.server, /server\.listen\(port, MOCK_API_HOST/);
});

test('mock API code has no database driver, credentials or production addresses', () => {
  for (const [name, source] of Object.entries(mockSources)) {
    assert.doesNotMatch(source, /from ['"](?:mongoose|mongodb)['"]|require\(|MONGO_URI|JWT_SECRET|process\.env\.(?!VITE_API_URL|VITE_ALLOW_REMOTE_DEV_API|MOCK_API_PORT)/, name);
    assert.doesNotMatch(source, /onrender\.com|abdulmulafashion\.com|vercel\.app/i, name);
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map(match => match[1]);
    for (const specifier of imports) {
      assert.ok(['node:http', 'node:url', 'node:path', 'vite'].includes(specifier) || specifier.startsWith('./') || specifier.startsWith('../mock-api/'), `${name} imports ${specifier}`);
    }
    assert.doesNotMatch(source, /https:\/\//, `${name} must not reference remote https URLs`);
    for (const [url] of source.matchAll(/http:\/\/[^\s'"`]+/g)) {
      assert.match(url, /^http:\/\/(?:127\.0\.0\.1|localhost|\(\?:localhost\|127\\\.0\\\.0\\\.1\)|\$\{MOCK_API_HOST\})/, `${name}: ${url}`);
    }
  }
});

test('npm run dev:mock points the app at the local mock API only', () => {
  assert.match(mockSources.devScript, /process\.env\.VITE_API_URL = `http:\/\/\$\{MOCK_API_HOST\}:\$\{MOCK_API_PORT\}\/api`/);
  assert.match(mockSources.devScript, /delete process\.env\.VITE_ALLOW_REMOTE_DEV_API/);
  assert.match(mockSources.devScript, /host: '127\.0\.0\.1'/);
});

test('signed-in endpoints require a bearer token', () => {
  const api = createMockApi();
  assert.equal(api.handle({ method: 'GET', pathname: '/api/auth/me' }).status, 401);
  const me = api.handle({ method: 'GET', pathname: '/api/auth/me', headers: auth });
  assert.equal(me.status, 200);
  assert.match(me.body.data.email, /@example\.invalid$/);
});

test('sample data is clearly labelled and never loads remote images', () => {
  const api = createMockApi();
  const products = api.handle({ method: 'GET', pathname: '/api/products', query: new URLSearchParams('limit=500'), headers: auth }).body.data;
  assert.ok(products.length >= 10);
  assert.ok(products.every(product => product.imageUrl === ''));
  const customers = api.handle({ method: 'GET', pathname: '/api/customers', headers: auth }).body.data;
  assert.ok(customers.every(customer => customer.name.startsWith('Sample ') && customer.email.endsWith('@example.invalid')));
  const invoices = api.handle({ method: 'GET', pathname: '/api/invoices', headers: auth }).body.data;
  assert.ok(invoices.every(invoice => invoice.invoiceNumber.startsWith('SAMPLE-')));
});

test('paginated product requests include the catalogue summary like the real API', () => {
  const api = createMockApi();
  const result = api.handle({ method: 'GET', pathname: '/api/products', query: new URLSearchParams('page=1&limit=5'), headers: auth });
  assert.equal(result.body.data.length, 5);
  assert.ok(result.body.total > 5);
  assert.equal(typeof result.body.summary.productCount, 'number');
});

test('mock sales stay in memory and repeated offline IDs are de-duplicated', () => {
  const api = createMockApi();
  const products = api.handle({ method: 'GET', pathname: '/api/products', headers: auth }).body.data;
  const product = products.find(candidate => candidate.quantity > 2);
  const originalQuantity = product.quantity;
  const sale = { items: [{ productId: product._id, quantity: 1 }], paymentMethod: 'Cash', offlineId: 'test-offline-1' };
  const first = api.handle({ method: 'POST', pathname: '/api/invoices', body: sale, headers: auth });
  assert.equal(first.status, 201);
  const afterSale = api.handle({ method: 'GET', pathname: `/api/products/${product._id}`, headers: auth }).body.data;
  assert.equal(afterSale.quantity, originalQuantity - 1, 'stock changes only inside this in-memory mock');
  const second = api.handle({ method: 'POST', pathname: '/api/invoices', body: sale, headers: auth });
  assert.equal(second.body.duplicate, true);
  assert.equal(second.body.data._id, first.body.data._id);

  const fresh = createMockApi();
  const freshProduct = fresh.handle({ method: 'GET', pathname: `/api/products/${product._id}`, headers: auth }).body.data;
  assert.equal(freshProduct.quantity, originalQuantity, 'a new mock API instance starts from the original sample data');
});

test('the dashboard and reports respond with the shapes the pages read', () => {
  const api = createMockApi();
  const dashboard = api.handle({ method: 'GET', pathname: '/api/dashboard', headers: auth }).body.data;
  assert.equal(typeof dashboard.stats.todayRevenue, 'number');
  assert.ok(Array.isArray(dashboard.recentInvoices));
  const daily = api.handle({ method: 'GET', pathname: '/api/reports/daily', headers: auth }).body.data;
  assert.ok(Array.isArray(daily.salesByDay));
  const summary = api.handle({ method: 'GET', pathname: '/api/reports/summary', headers: auth }).body.data;
  assert.equal(summary.grossProfitAvailable, true);
  const today = api.handle({ method: 'GET', pathname: '/api/cashbook/today', headers: auth }).body;
  assert.equal(today.code, 'CASHBOOK_NOT_OPEN');
});
