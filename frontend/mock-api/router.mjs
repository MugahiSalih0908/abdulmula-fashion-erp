// mock-api/router.mjs
// In-memory request handler for the local mock API (SAMPLE DATA ONLY).
// Pure logic, no network or database access: it is used by mock-api/server.mjs
// and unit-tested in src/pages/mockApi.test.mjs.
import { createFixtures, toDateKey } from './fixtures.mjs';

const MOCK_ACCESS_TOKEN = 'mock-access-token';
const MOCK_REFRESH_TOKEN = 'mock-refresh-token';
const DAY = 24 * 60 * 60 * 1000;

const ok = (body, status = 200) => ({ status, body: { success: true, ...body } });
const fail = (status, message, extra = {}) => ({ status, body: { success: false, message, ...extra } });
const sum = (rows, pick) => rows.reduce((total, row) => total + (Number(pick(row)) || 0), 0);
const round2 = value => Math.round((Number(value) || 0) * 100) / 100;

function paginate(rows, query, defaultLimit = 50) {
  const page = Math.max(1, Number.parseInt(query.get('page'), 10) || 1);
  const limit = Math.min(500, Math.max(1, Number.parseInt(query.get('limit'), 10) || defaultLimit));
  const total = rows.length;
  return { data: rows.slice((page - 1) * limit, page * limit), total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

function matchesSearch(value, search) {
  return !search || String(value || '').toLowerCase().includes(search.toLowerCase());
}

function inDateRange(dateValue, query) {
  const startDate = query.get('startDate');
  const endDate = query.get('endDate');
  const key = toDateKey(new Date(dateValue));
  return (!startDate || key >= startDate) && (!endDate || key <= endDate);
}

export function createMockApi({ now = () => new Date() } = {}) {
  const db = createFixtures(now());
  let sequence = 1000;
  const nextId = prefix => `${prefix}-${++sequence}`;

  const activeProducts = () => db.products.filter(product => !product.isDeleted);
  const isLow = product => product.quantity > 0 && product.quantity <= product.lowStockThreshold;

  function productSummary() {
    const rows = activeProducts();
    return {
      productCount: rows.length,
      unitsOnHand: sum(rows, row => row.quantity),
      lowStockCount: rows.filter(isLow).length,
      outOfStockCount: rows.filter(row => row.quantity === 0).length,
      inventoryCostValue: round2(sum(rows, row => row.costPrice * row.quantity))
    };
  }

  function reportSummary(query) {
    const invoices = db.invoices.filter(invoice => inDateRange(invoice.date, query));
    const expenses = db.expenses.filter(expense => inDateRange(expense.date, query));
    const revenue = round2(sum(invoices, invoice => invoice.grandTotal));
    const expenseTotal = round2(sum(expenses, expense => expense.amount));
    const byPaymentMap = new Map();
    const productMap = new Map();
    for (const invoice of invoices) {
      const payment = byPaymentMap.get(invoice.paymentMethod) || { _id: invoice.paymentMethod, total: 0, count: 0 };
      payment.total = round2(payment.total + invoice.grandTotal);
      payment.count += 1;
      byPaymentMap.set(invoice.paymentMethod, payment);
      for (const line of invoice.items) {
        const product = productMap.get(line.product) || { _id: line.product, name: line.productName, qty: 0, revenue: 0 };
        product.qty += line.quantity;
        product.revenue = round2(product.revenue + line.lineTotal);
        productMap.set(line.product, product);
      }
    }
    const netSales = round2(sum(invoices, invoice => sum(invoice.items, line => line.lineTotal)));
    const cogs = round2(sum(invoices, invoice => sum(invoice.items, line => line.unitCost * line.quantity)));
    return {
      period: { start: query.get('startDate'), end: query.get('endDate') },
      revenue,
      expenses: expenseTotal,
      profit: round2(revenue - expenseTotal),
      salesCount: invoices.length,
      totalDiscount: round2(sum(invoices, invoice => invoice.discountTotal)),
      byPayment: [...byPaymentMap.values()],
      topProducts: [...productMap.values()].sort((a, b) => b.qty - a.qty).slice(0, 10),
      totalCreditOwed: round2(sum(db.customers, customer => customer.creditBalance)),
      totalSupplierDebt: round2(sum(db.suppliers, supplier => supplier.debtBalance)),
      netSales,
      costOfGoodsSold: cogs,
      grossProfitAvailable: true,
      grossProfit: round2(netSales - cogs),
      costedInvoiceCount: invoices.length,
      uncostedInvoiceCount: 0
    };
  }

  function dailyRows(days = 30) {
    const since = now().getTime() - (days - 1) * DAY;
    const sales = new Map();
    const spend = new Map();
    for (const invoice of db.invoices) {
      if (new Date(invoice.date).getTime() < since) continue;
      const key = toDateKey(new Date(invoice.date));
      const row = sales.get(key) || { _id: key, revenue: 0, count: 0 };
      row.revenue = round2(row.revenue + invoice.grandTotal);
      row.count += 1;
      sales.set(key, row);
    }
    for (const expense of db.expenses) {
      const key = toDateKey(new Date(expense.date));
      const row = spend.get(key) || { _id: key, total: 0 };
      row.total = round2(row.total + expense.amount);
      spend.set(key, row);
    }
    const byKey = (a, b) => a._id.localeCompare(b._id);
    return { salesByDay: [...sales.values()].sort(byKey), expByDay: [...spend.values()].sort(byKey) };
  }

  function monthlyRows() {
    const months = new Map();
    for (const invoice of db.invoices) {
      const date = new Date(invoice.date);
      const key = `${date.getFullYear()}-${date.getMonth() + 1}`;
      const row = months.get(key) || { _id: { year: date.getFullYear(), month: date.getMonth() + 1 }, revenue: 0, count: 0 };
      row.revenue = round2(row.revenue + invoice.grandTotal);
      row.count += 1;
      months.set(key, row);
    }
    return [...months.values()];
  }

  function createInvoice(body, user) {
    if (!Array.isArray(body?.items) || body.items.length === 0) return fail(400, 'At least one item is required.');
    if (body.offlineId) {
      const existing = db.invoices.find(invoice => invoice.offlineId === body.offlineId);
      if (existing) return ok({ data: existing, duplicate: true });
    }
    const lines = [];
    for (const item of body.items) {
      const product = db.products.find(candidate => candidate._id === item.productId && !candidate.isDeleted);
      if (!product) return fail(404, 'Product not found.');
      const quantity = Number(item.quantity) || 0;
      if (quantity < 1 || quantity > product.quantity) return fail(409, `Not enough stock for ${product.name}.`);
      const discount = Number(item.discount) || 0;
      lines.push({ product: product._id, productName: product.name, sku: product.sku, quantity, unitPrice: product.price, discount, lineTotal: round2(product.price * quantity - discount), unitCost: product.costPrice, costKnown: true });
    }
    for (const line of lines) db.products.find(product => product._id === line.product).quantity -= line.quantity;
    const subtotal = round2(sum(lines, line => line.unitPrice * line.quantity));
    const discountTotal = round2(sum(lines, line => line.discount));
    const taxRate = Number(body.taxRate) || 0;
    const taxAmount = round2((subtotal - discountTotal) * taxRate / 100);
    const grandTotal = round2(subtotal - discountTotal + taxAmount);
    const amountPaid = body.paymentMethod === 'Credit' ? 0 : grandTotal;
    const date = now();
    const invoice = {
      _id: nextId('sample-invoice'),
      invoiceNumber: `SAMPLE-${toDateKey(date).replace(/-/g, '')}-${String(db.invoices.length + 1).padStart(4, '0')}`,
      items: lines,
      subtotal,
      discountTotal,
      taxRate,
      taxAmount,
      grandTotal,
      amountPaid,
      balanceDue: round2(grandTotal - amountPaid),
      paymentMethod: body.paymentMethod || 'Cash',
      paymentStatus: amountPaid >= grandTotal ? 'paid' : 'unpaid',
      offlineId: body.offlineId,
      soldBy: { _id: user._id, name: user.name },
      soldByName: user.name,
      date: date.toISOString(),
      createdAt: date.toISOString()
    };
    db.invoices.unshift(invoice);
    return ok({ data: invoice }, 201);
  }

  function crud(collection, prefix, segments, method, body) {
    const [, id] = segments;
    const rows = db[collection];
    if (method === 'POST' && !id) {
      const record = { _id: nextId(prefix), ...body, isDeleted: false, createdAt: now().toISOString() };
      rows.unshift(record);
      return ok({ data: record }, 201);
    }
    const record = rows.find(row => row._id === id);
    if (!record) return fail(404, 'Not found.');
    if (method === 'PUT' || method === 'PATCH') {
      Object.assign(record, body, { _id: record._id });
      return ok({ data: record });
    }
    if (method === 'DELETE') {
      record.isDeleted = true;
      return ok({ message: 'Deleted.' });
    }
    return ok({ data: record });
  }

  function handle({ method = 'GET', pathname = '/', query = new URLSearchParams(), body = {}, headers = {} }) {
    const path = pathname.replace(/\/+$/, '') || '/';
    if (!path.startsWith('/api')) return fail(404, 'Not found.');
    const segments = path.slice('/api/'.length).split('/').filter(Boolean);
    const [resource] = segments;

    if (path === '/api/health') return ok({ version: 'mock', env: 'mock', service: 'Abdulmula Fashion ERP mock API (sample data only)' });

    // ── Public auth endpoints ───────────────────────────────────
    if (resource === 'auth' && method === 'POST') {
      const action = segments[1];
      if (action === 'login') return ok({ data: { user: db.user, accessToken: MOCK_ACCESS_TOKEN, refreshToken: MOCK_REFRESH_TOKEN } });
      if (action === 'refresh') return ok({ data: { accessToken: MOCK_ACCESS_TOKEN, refreshToken: MOCK_REFRESH_TOKEN } });
      if (['forgot-password', 'activate', 'reset-password', 'logout', 'logout-all'].includes(action)) {
        return ok({ message: 'Sample response from the local mock API.' });
      }
    }
    if (resource === 'invitations' && ['validate', 'accept'].includes(segments[1])) {
      return fail(404, 'Invitations are not available in the local mock API.', { code: 'INVALID_TOKEN' });
    }

    // ── Everything else requires a bearer token ─────────────────
    const authorization = headers.authorization || headers.Authorization || '';
    if (!String(authorization).startsWith('Bearer ')) return fail(401, 'Not authenticated. Please log in.');
    const user = db.user;

    switch (resource) {
      case 'auth':
        if (segments[1] === 'me') return ok({ data: user });
        break;

      case 'dashboard': {
        const todayKey = toDateKey(now());
        const todays = db.invoices.filter(invoice => toDateKey(new Date(invoice.date)) === todayKey);
        const monthStart = new Date(now().getFullYear(), now().getMonth(), 1).getTime();
        const totalRevenue = round2(sum(db.invoices, invoice => invoice.grandTotal));
        const totalExpenses = round2(sum(db.expenses, expense => expense.amount));
        return ok({
          data: {
            stats: {
              totalProducts: activeProducts().length,
              totalRevenue,
              totalSalesCount: db.invoices.length,
              todayRevenue: round2(sum(todays, invoice => invoice.grandTotal)),
              todayCount: todays.length,
              monthRevenue: round2(sum(db.invoices.filter(invoice => new Date(invoice.date).getTime() >= monthStart), invoice => invoice.grandTotal)),
              totalExpenses,
              profit: round2(totalRevenue - totalExpenses),
              creditCustomers: db.customers.filter(customer => customer.creditBalance > 0).length
            },
            recentInvoices: db.invoices.slice(0, 5),
            recentExpenses: db.expenses.slice(0, 5),
            lowStock: activeProducts().filter(isLow).slice(0, 8),
            monthlyRevenue: monthlyRows()
          }
        });
      }

      case 'products': {
        const [, id, sub] = segments;
        if (method === 'GET' && id === 'barcode') {
          const product = activeProducts().find(candidate => candidate.barcode === sub);
          return product ? ok({ data: product }) : fail(404, 'No product found for this barcode.');
        }
        if (method === 'GET' && id && sub === 'movements') {
          return ok({ data: [{ _id: nextId('sample-movement'), product: id, type: 'opening', quantity: 10, before: 0, after: 10, note: 'Sample opening stock', createdAt: now().toISOString() }] });
        }
        if (method === 'GET' && !id) {
          const search = query.get('search');
          const category = query.get('category');
          let rows = activeProducts().filter(product => matchesSearch(product.name, search) || matchesSearch(product.sku, search) || matchesSearch(product.barcode, search));
          if (category && !['all', 'All'].includes(category)) rows = rows.filter(product => product.category === category);
          if (query.get('outOfStock') === 'true') rows = rows.filter(product => product.quantity === 0);
          if (query.get('lowStock') === 'true') rows = rows.filter(isLow);
          if (query.get('healthyStock') === 'true') rows = rows.filter(product => product.quantity > product.lowStockThreshold);
          rows = [...rows].sort((a, b) => a.name.localeCompare(b.name));
          const pageResult = paginate(rows, query, 500);
          return ok({ ...pageResult, ...(query.has('page') ? { summary: productSummary() } : {}) });
        }
        return crud('products', 'sample-product', segments, method, body);
      }

      case 'customers': {
        const [, id, sub] = segments;
        if (method === 'GET' && !id) {
          const search = query.get('search');
          const rows = db.customers.filter(customer => !customer.isDeleted && (matchesSearch(customer.name, search) || matchesSearch(customer.phone, search)));
          return ok(paginate(rows, query, 100));
        }
        if (method === 'GET' && id) {
          const customer = db.customers.find(candidate => candidate._id === id && !candidate.isDeleted);
          if (!customer) return fail(404, 'Customer not found.');
          return ok({ data: customer, invoices: db.invoices.filter(invoice => invoice.customer?._id === id).slice(0, 20) });
        }
        if (method === 'POST' && id && sub === 'pay') {
          const customer = db.customers.find(candidate => candidate._id === id);
          if (!customer) return fail(404, 'Customer not found.');
          customer.creditBalance = Math.max(0, round2(customer.creditBalance - (Number(body.amount) || 0)));
          return ok({ data: customer, message: 'Sample payment recorded.' });
        }
        return crud('customers', 'sample-customer', segments, method, body);
      }

      case 'suppliers': {
        const [, id] = segments;
        if (method === 'GET' && !id) {
          const search = query.get('search');
          return ok(paginate(db.suppliers.filter(supplier => !supplier.isDeleted && matchesSearch(supplier.name, search)), query, 100));
        }
        return crud('suppliers', 'sample-supplier', segments, method, body);
      }

      case 'invoices': {
        const [, id] = segments;
        if (method === 'POST' && !id) return createInvoice(body, user);
        if (method === 'GET' && !id) {
          let rows = db.invoices.filter(invoice => inDateRange(invoice.date, query));
          const paymentMethod = query.get('paymentMethod');
          if (paymentMethod && paymentMethod !== 'all') rows = rows.filter(invoice => invoice.paymentMethod === paymentMethod);
          const result = paginate(rows, query, 50);
          return ok({ ...result, totalRevenue: round2(sum(rows, invoice => invoice.grandTotal)) });
        }
        if (method === 'GET' && id) {
          const invoice = db.invoices.find(candidate => candidate._id === id);
          return invoice ? ok({ data: invoice }) : fail(404, 'Invoice not found.');
        }
        return fail(405, 'Not supported by the local mock API.');
      }

      case 'expenses': {
        const [, id] = segments;
        if (method === 'GET' && !id) {
          const category = query.get('category');
          const rows = db.expenses.filter(expense => (!category || category === 'all' || expense.category === category) && inDateRange(expense.date, query));
          const result = paginate(rows, query, 25);
          return ok({ data: result.data, total: result.total, totalCount: result.total, totalPages: result.totalPages, page: result.page });
        }
        return crud('expenses', 'sample-expense', segments, method, body);
      }

      case 'purchase-orders': {
        const [, id] = segments;
        if (method === 'GET' && !id) return ok(paginate(db.purchaseOrders, query, 25));
        return crud('purchaseOrders', 'sample-po', segments, method, body);
      }

      case 'cashbook': {
        const action = segments[1];
        if (method === 'GET' && action === 'today') {
          return db.cashbookToday
            ? ok({ data: { ...db.cashbookToday, livesCashSales: 0, liveExpenses: 0, cashSupplierPayments: 0 } })
            : ok({ data: null, code: 'CASHBOOK_NOT_OPEN', message: 'No cashbook entry is open for today.' });
        }
        if (method === 'GET' && action === 'closings') return ok({ data: db.closings });
        if (method === 'GET' && action === 'history') return ok({ data: db.cashbookHistory });
        if (method === 'GET' && action === 'rate') return ok({ data: db.exchangeRate });
        if (method === 'POST' && action === 'open') {
          db.cashbookToday ||= { _id: nextId('sample-cashbook'), date: toDateKey(now()), openingCash: 100, closingCash: 0, isClosed: false, currency: 'USD' };
          return ok({ data: { ...db.cashbookToday, livesCashSales: 0, liveExpenses: 0, cashSupplierPayments: 0 }, message: "Today's cashbook opened (sample)." }, 201);
        }
        if (method === 'POST' && action === 'rate') {
          const usdToSsp = Number(body.usdToSsp);
          if (!Number.isFinite(usdToSsp) || usdToSsp < 1) return fail(400, 'Enter a valid exchange rate of at least 1.');
          db.exchangeRate = { usdToSsp, sspToUsd: 1 / usdToSsp, date: toDateKey(now()) };
          return ok({ data: db.exchangeRate, message: 'Exchange rate updated (sample).' });
        }
        if (method === 'POST') return ok({ message: 'Sample response from the local mock API.' });
        break;
      }

      case 'reports': {
        const report = segments[1];
        if (report === 'summary') return ok({ data: reportSummary(query) });
        if (report === 'daily') return ok({ data: dailyRows() });
        if (report === 'monthly') return ok({ data: monthlyRows() });
        if (report === 'inventory') {
          const rows = activeProducts();
          return ok({
            data: {
              totalProducts: rows.length,
              lowStock: rows.filter(isLow).sort((a, b) => a.quantity - b.quantity).slice(0, 20),
              deadStock: rows.filter(row => row.quantity === 0).slice(0, 20),
              inventoryValue: { atCost: round2(sum(rows, row => row.costPrice * row.quantity)), atRetail: round2(sum(rows, row => row.price * row.quantity)) }
            }
          });
        }
        if (report === 'staff-performance') {
          const sellers = new Map();
          for (const invoice of db.invoices.filter(row => inDateRange(row.date, query))) {
            const row = sellers.get(invoice.soldBy._id) || { _id: invoice.soldBy._id, name: invoice.soldByName, revenue: 0, count: 0 };
            row.revenue = round2(row.revenue + invoice.grandTotal);
            row.count += 1;
            sellers.set(invoice.soldBy._id, row);
          }
          return ok({ data: [...sellers.values()].map(row => ({ ...row, avgSale: round2(row.revenue / row.count) })) });
        }
        if (report === 'categories') {
          const categories = new Map();
          for (const invoice of db.invoices.filter(row => inDateRange(row.date, query))) {
            for (const line of invoice.items) {
              const category = db.products.find(product => product._id === line.product)?.category || 'Other';
              const row = categories.get(category) || { _id: category, revenue: 0, qty: 0 };
              row.revenue = round2(row.revenue + line.lineTotal);
              row.qty += line.quantity;
              categories.set(category, row);
            }
          }
          return ok({ data: [...categories.values()].sort((a, b) => b.revenue - a.revenue) });
        }
        break;
      }

      case 'staff': {
        const [, id, sub] = segments;
        if (id === 'system' && sub === 'audit-logs') return ok(paginate(db.auditLogs, query, 50));
        if (method === 'GET' && !id) {
          return ok({ data: db.staff.map(member => {
            const sales = db.invoices.filter(invoice => invoice.soldBy._id === member._id);
            return { ...member, salesCount: sales.length, salesTotal: round2(sum(sales, invoice => invoice.grandTotal)) };
          }) });
        }
        if (method === 'GET' && id && sub === 'sales') {
          const sales = db.invoices.filter(invoice => invoice.soldBy._id === id);
          return ok({ ...paginate(sales, query, 30), totalRevenue: round2(sum(sales, invoice => invoice.grandTotal)) });
        }
        if (method === 'GET' && id) {
          const member = db.staff.find(candidate => candidate._id === id);
          if (!member) return fail(404, 'Staff not found.');
          return ok({ data: { member, recentSales: db.invoices.filter(invoice => invoice.soldBy._id === id).slice(0, 10), auditLogs: db.auditLogs.slice(0, 5), monthStats: { total: 0, count: 0 } } });
        }
        return crud('staff', 'sample-user', segments, method, body);
      }

      case 'email-logs':
        if (method === 'GET') return ok({ ...paginate(db.emailLogs, query, 25), summary: {} });
        return ok({ message: 'E-mail is disabled in the local mock API.' });

      case 'invitations':
        if (method === 'GET') return ok({ data: db.invitations, stats: { pending: 0, accepted: 0, expired: 0, total: 0 } });
        return fail(400, 'Invitations are not available in the local mock API.');

      default:
        break;
    }

    return fail(404, `${method} ${path} is not available in the local mock API.`);
  }

  return { handle };
}
