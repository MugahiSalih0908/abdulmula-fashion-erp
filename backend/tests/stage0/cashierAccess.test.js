'use strict';
// tests/stage0/cashierAccess.test.js – C15a cashier data privacy, exercised through the real
// routes on the isolated test harness (synthetic data, in-memory MongoDB, no network).
//
// A cashier (role "staff") must never receive a product's cost price or supplier link, the
// inventory value at cost, the cost snapshot on invoice lines (unitCost, costKnown) or another
// employee's sales. Admin and manager responses keep their existing contracts.

require('../helpers/harness'); // must be first: applies isolation guards

const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./fixtures');

const OTHER_USER_SALE = 'This sale may already be recorded. Ask a manager to verify it before retrying.';

let m;
let users;
let cashierB;
const seed = {};

const assertNoProductCost = (product, label) => {
  for (const field of ['costPrice', 'supplier']) {
    assert.equal(Object.hasOwn(product, field), false, `${label}: ${field} must not be returned`);
  }
};

const assertNoLineCost = (invoice, label) => {
  assert.ok(Array.isArray(invoice.items) && invoice.items.length > 0, `${label}: the invoice has lines`);
  for (const line of invoice.items) {
    for (const field of ['unitCost', 'costKnown']) {
      assert.equal(Object.hasOwn(line, field), false, `${label}: ${field} must not be returned`);
    }
  }
};

const sum = invoices => invoices.reduce((total, invoice) => total + invoice.grandTotal, 0);
const ids = invoices => invoices.map(invoice => String(invoice._id)).sort();
const soldBy = user => invoice => String(invoice.soldBy) === String(user._id);

test.before(async () => {
  m = await fx.startSuite();
  users = await fx.createUsers();
  cashierB = await fx.createUser('staff');
  seed.supplier = await fx.seedSupplier({ phone: 'synthetic-phone' });
  seed.product = await fx.seedProduct({
    price: 12.5, costPrice: 8, quantity: 200, barcode: 'C15A-0001', supplier: seed.supplier._id
  });
  seed.lowStock = await fx.seedProduct({
    price: 10, costPrice: 6, quantity: 2, lowStockThreshold: 5, supplier: seed.supplier._id
  });
  seed.customer = await fx.seedCustomer();

  const sell = async (user, quantity) => {
    const res = await fx.api(user).post('/api/invoices',
      fx.posSale({ lines: [{ product: seed.product, quantity }], customer: seed.customer }));
    assert.equal(res.status, 201);
    return res.body.data;
  };
  seed.saleA1 = await sell(users.staff, 1);
  seed.saleA2 = await sell(users.staff, 2);
  seed.saleB = await sell(cashierB, 3);
  seed.saleAdmin = await sell(users.admin, 4);
});
test.after(fx.stopSuite);

test('C15a staff product reads never include costPrice or supplier, and the summary has no inventoryCostValue', async () => {
  // The stored products carry both fields, so these checks cannot pass by accident.
  const stored = await m.Product.findById(seed.product._id).lean();
  assert.deepEqual([stored.costPrice, String(stored.supplier)], [8, String(seed.supplier._id)]);

  const staff = fx.api(users.staff);
  const productId = String(seed.product._id);
  const listUrls = [
    '/api/products', // the legacy full list the POS uses
    '/api/products?page=1&limit=50', // the paginated management list
    '/api/products?lowStock=true',
    '/api/products?outOfStock=true&limit=500', // the out-of-stock page
    '/api/products?search=Stage',
    '/api/products?category=Other&page=1&limit=10'
  ];
  for (const url of listUrls) {
    const res = await staff.get(url);
    assert.equal(res.status, 200, url);
    for (const product of res.body.data) assertNoProductCost(product, url);
    if (res.body.summary) assert.equal(Object.hasOwn(res.body.summary, 'inventoryCostValue'), false, url);
  }

  const legacy = (await staff.get('/api/products')).body.data;
  assert.ok(legacy.some(product => product._id === productId));
  const paged = (await staff.get('/api/products?page=1&limit=50')).body;
  assert.ok(paged.data.some(product => product._id === productId));
  assert.deepEqual(Object.keys(paged.summary).sort(),
    ['_id', 'lowStockCount', 'outOfStockCount', 'productCount', 'unitsOnHand']);

  for (const url of [`/api/products/${productId}`, '/api/products/barcode/C15A-0001']) {
    const res = await staff.get(url);
    assert.equal(res.status, 200, url);
    assert.equal(res.body.data._id, productId, url);
    assert.equal(res.body.data.price, 12.5, url);
    assertNoProductCost(res.body.data, url);
  }
});

test('C15a admins and managers keep their product cost price, supplier link and inventory value at cost', async () => {
  const productId = String(seed.product._id);
  const inventoryAtCost = (await m.Product.find({ isDeleted: false }).lean())
    .reduce((total, product) => total + (product.costPrice || 0) * (product.quantity || 0), 0);

  for (const role of ['admin', 'manager']) {
    const client = fx.api(users[role]);
    const legacy = (await client.get('/api/products')).body.data.find(product => product._id === productId);
    assert.deepEqual([legacy.costPrice, legacy.supplier?.name], [8, seed.supplier.name], role);

    const paged = (await client.get('/api/products?page=1&limit=50')).body;
    const pagedProduct = paged.data.find(product => product._id === productId);
    assert.deepEqual([pagedProduct.costPrice, pagedProduct.supplier], [8, String(seed.supplier._id)], role);
    assert.equal(paged.summary.inventoryCostValue, inventoryAtCost, role);

    const single = (await client.get(`/api/products/${productId}`)).body.data;
    assert.deepEqual([single.costPrice, single.supplier?.name, single.supplier?.phone],
      [8, seed.supplier.name, 'synthetic-phone'], role);
    const byBarcode = (await client.get('/api/products/barcode/C15A-0001')).body.data;
    assert.deepEqual([byBarcode.costPrice, byBarcode.supplier], [8, String(seed.supplier._id)], role);
  }
});

test('C15a a cashier\'s invoice list, total, revenue and pagination cover only that cashier\'s sales; admins and managers stay shop-wide', async () => {
  const all = await m.Invoice.find().lean();

  for (const cashier of [users.staff, cashierB]) {
    const client = fx.api(cashier);
    const mine = all.filter(soldBy(cashier));
    assert.ok(mine.length > 0);

    const res = await client.get('/api/invoices');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map(invoice => invoice._id).sort(), ids(mine));
    assert.deepEqual([res.body.total, res.body.totalRevenue], [mine.length, sum(mine)]);
    for (const invoice of res.body.data) assertNoLineCost(invoice, 'invoice list');

    // Pagination and filters keep the seller restriction.
    const firstPage = (await client.get('/api/invoices?page=1&limit=1')).body;
    assert.deepEqual([firstPage.data.length, firstPage.total, firstPage.totalRevenue], [1, mine.length, sum(mine)]);
    const filtered = (await client.get('/api/invoices?paymentMethod=Cash&paymentStatus=paid')).body;
    assert.deepEqual(filtered.data.map(invoice => invoice._id).sort(), ids(mine));
  }

  // Cashier A has two invoices, so a second page holds the other one.
  const secondPage = (await fx.api(users.staff).get('/api/invoices?page=2&limit=1')).body;
  assert.deepEqual([secondPage.data.length, secondPage.total], [1, all.filter(soldBy(users.staff)).length]);

  for (const role of ['admin', 'manager']) {
    const res = (await fx.api(users[role]).get('/api/invoices?limit=100')).body;
    assert.deepEqual([res.total, res.totalRevenue], [all.length, sum(all)], role);
    assert.deepEqual(res.data.map(invoice => invoice._id).sort(), ids(all), role);
    const line = res.data.find(invoice => invoice._id === String(seed.saleB._id)).items[0];
    assert.deepEqual([line.unitCost, line.costKnown], [8, true], role);
  }
});

test('C15a a cashier cannot fetch another employee\'s invoice by ID; the cashier\'s own invoice has no line costs', async () => {
  const staff = fx.api(users.staff);
  for (const other of [seed.saleB, seed.saleAdmin]) {
    const res = await staff.get(`/api/invoices/${other._id}`);
    assert.deepEqual([res.status, res.body], [404, { success: false, message: 'Invoice not found.' }]);
  }

  const own = await staff.get(`/api/invoices/${seed.saleA1._id}`);
  assert.equal(own.status, 200);
  assert.equal(own.body.data.soldBy?.name, users.staff.name);
  assertNoLineCost(own.body.data, 'own invoice');

  for (const role of ['admin', 'manager']) {
    const res = await fx.api(users[role]).get(`/api/invoices/${seed.saleB._id}`);
    assert.equal(res.status, 200, role);
    assert.deepEqual([res.body.data.items[0].unitCost, res.body.data.items[0].costKnown], [8, true], role);
  }
});

test('C15a a cashier\'s checkout response and own retry carry no line costs; the stored invoice keeps its cost snapshot', async () => {
  const staff = fx.api(users.staff);
  const sale = fx.posSale({ lines: [{ product: seed.product, quantity: 1 }] });

  const created = await staff.post('/api/invoices', sale);
  assert.equal(created.status, 201);
  assertNoLineCost(created.body.data, 'checkout');
  const stored = await m.Invoice.findById(created.body.data._id).lean();
  assert.deepEqual([stored.items[0].unitCost, stored.items[0].costKnown], [8, true]);

  const retry = await staff.post('/api/invoices', sale);
  assert.deepEqual([retry.status, retry.body.duplicate, retry.body.data._id], [200, true, created.body.data._id]);
  assertNoLineCost(retry.body.data, 'own retry');

  // Managers keep the cost snapshot in their own checkout response.
  const managerSale = await fx.api(users.manager).post('/api/invoices',
    fx.posSale({ lines: [{ product: seed.product, quantity: 1 }] }));
  assert.equal(managerSale.status, 201);
  assert.deepEqual([managerSale.body.data.items[0].unitCost, managerSale.body.data.items[0].costKnown], [8, true]);
});

test('C15a an offline retry never reveals another cashier\'s invoice; admins, managers and the seller still get the original', async () => {
  const sale = fx.posSale({ lines: [{ product: seed.product, quantity: 1 }], customer: seed.customer });
  const created = await fx.api(users.staff).post('/api/invoices', sale);
  assert.equal(created.status, 201);
  const stockAfterSale = (await m.Product.findById(seed.product._id)).quantity;

  // The same sale resent by another cashier: refused, with nothing about the invoice.
  const otherCashier = await fx.api(cashierB).post('/api/invoices', sale);
  assert.deepEqual([otherCashier.status, otherCashier.body], [409, { success: false, message: OTHER_USER_SALE }]);
  const body = JSON.stringify(otherCashier.body);
  assert.ok(!body.includes(created.body.data._id) && !body.includes(created.body.data.invoiceNumber));
  assert.equal(await m.Invoice.countDocuments({ offlineId: sale.offlineId }), 1);
  assert.equal((await m.Product.findById(seed.product._id)).quantity, stockAfterSale);

  // A changed payload under the same ID keeps today's identity conflict, which names no invoice.
  const changed = { ...sale, items: sale.items.map(item => ({ ...item, quantity: 2 })) };
  const conflict = await fx.api(cashierB).post('/api/invoices', changed);
  assert.equal(conflict.status, 409);
  assert.equal(Object.hasOwn(conflict.body, 'data'), false);

  for (const role of ['admin', 'manager']) {
    const res = await fx.api(users[role]).post('/api/invoices', sale);
    assert.deepEqual([res.status, res.body.duplicate, res.body.data._id, res.body.data.soldBy],
      [200, true, created.body.data._id, String(users.staff._id)], role);
    assert.deepEqual([res.body.data.items[0].unitCost, res.body.data.items[0].costKnown], [8, true], role);
  }

  const seller = await fx.api(users.staff).post('/api/invoices', sale);
  assert.deepEqual([seller.status, seller.body.duplicate, seller.body.data._id], [200, true, created.body.data._id]);
  assertNoLineCost(seller.body.data, 'seller retry');
  assert.equal(await m.Invoice.countDocuments({ offlineId: sale.offlineId }), 1);
});

test('C15a concurrent identical sales by two cashiers leave one invoice, and the cashier who did not record it receives none of its data', async () => {
  for (let round = 1; round <= 3; round += 1) {
    const sale = fx.posSale({ lines: [{ product: seed.product, quantity: 1 }] });
    const responses = await Promise.all([users.staff, cashierB].map(user => fx.api(user).post('/api/invoices', sale)));
    const label = `round ${round}: statuses ${responses.map(res => res.status).join(', ')}`;

    assert.equal(await m.Invoice.countDocuments({ offlineId: sale.offlineId }), 1, label);
    const winners = responses.filter(res => res.status === 201);
    assert.equal(winners.length, 1, label);
    const [winner] = winners;
    const loser = responses.find(res => res !== winner);
    assert.equal(loser.status, 409, label);
    assert.equal(Object.hasOwn(loser.body, 'data'), false, label);
    const loserBody = JSON.stringify(loser.body);
    assert.ok(!loserBody.includes(winner.body.data._id) && !loserBody.includes(winner.body.data.invoiceNumber), label);
    assertNoLineCost(winner.body.data, `${label} (winner)`);
  }
});

test('C15a a cashier\'s customer history lists only that cashier\'s invoices, without line costs; admins and managers see all of them', async () => {
  const customerId = String(seed.customer._id);
  const forCustomer = await m.Invoice.find({ customer: seed.customer._id }).lean();
  assert.ok(forCustomer.length <= 20); // the route returns the 20 most recent

  for (const cashier of [users.staff, cashierB]) {
    const res = await fx.api(cashier).get(`/api/customers/${customerId}`);
    assert.equal(res.status, 200);
    const mine = forCustomer.filter(soldBy(cashier));
    assert.ok(mine.length > 0);
    assert.deepEqual(res.body.invoices.map(invoice => invoice._id).sort(), ids(mine));
    for (const invoice of res.body.invoices) assertNoLineCost(invoice, 'customer history');
  }

  for (const role of ['admin', 'manager']) {
    const res = await fx.api(users[role]).get(`/api/customers/${customerId}`);
    assert.deepEqual(res.body.invoices.map(invoice => invoice._id).sort(), ids(forCustomer), role);
    assert.ok(res.body.invoices.every(invoice => invoice.items.every(line => line.costKnown === true)), role);
  }
});

test('C15a a cashier\'s dashboard figures, recent invoices and revenue chart cover only that cashier, with no profit or costs; admins and managers stay shop-wide', async () => {
  const all = await m.Invoice.find().lean(); // every sale is dated at the frozen test instant (today)

  for (const cashier of [users.staff, cashierB]) {
    const mine = all.filter(soldBy(cashier));
    const res = await fx.api(cashier).get('/api/dashboard');
    assert.equal(res.status, 200);
    const { stats, recentInvoices, lowStock, monthlyRevenue } = res.body.data;
    assert.deepEqual(
      [stats.totalRevenue, stats.totalSalesCount, stats.todayRevenue, stats.todayCount],
      [sum(mine), mine.length, sum(mine), mine.length]);
    assert.equal(Object.hasOwn(stats, 'profit'), false);
    assert.deepEqual(monthlyRevenue.map(row => [row.revenue, row.count]), [[sum(mine), mine.length]]);
    assert.equal(recentInvoices.length, Math.min(5, mine.length));
    assert.ok(recentInvoices.every(invoice => invoice.soldBy === String(cashier._id)));
    for (const invoice of recentInvoices) assertNoLineCost(invoice, 'recent invoices');
    assert.ok(lowStock.some(product => product._id === String(seed.lowStock._id)));
    for (const product of lowStock) assertNoProductCost(product, 'low stock');
  }

  for (const role of ['admin', 'manager']) {
    const { stats, recentInvoices, lowStock, monthlyRevenue } = (await fx.api(users[role]).get('/api/dashboard')).body.data;
    assert.deepEqual(
      [stats.totalRevenue, stats.totalSalesCount, stats.todayRevenue, stats.todayCount],
      [sum(all), all.length, sum(all), all.length], role);
    assert.equal(stats.profit, stats.totalRevenue - stats.totalExpenses, role);
    assert.deepEqual(monthlyRevenue.map(row => [row.revenue, row.count]), [[sum(all), all.length]], role);
    assert.equal(recentInvoices.length, 5, role);
    assert.ok(recentInvoices.every(invoice => invoice.items.every(line => line.costKnown === true)), role);
    const low = lowStock.find(product => product._id === String(seed.lowStock._id));
    assert.deepEqual([low.costPrice, low.supplier], [6, String(seed.supplier._id)], role);
  }
});
