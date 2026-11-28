'use strict';
// Stage 0 characterization – invoice deletion (C7, C8, C21), product stock edits and
// products without a cost (C10, C23), customer updates and repayments (C11, C12) and
// supplier updates and payments (C17, C24), recorded at 85f341d BEFORE any Stage 0
// change. Assertions after a "CHANGES at S0-x" comment are the ones that Stage 0
// commit replaces; every other assertion must keep passing.

require('../helpers/harness'); // must be first: applies isolation guards

const crypto = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./fixtures');

let m;
let users;

test.before(async () => {
  m = await fx.startSuite();
  users = await fx.createUsers();
});
test.after(fx.stopSuite);

// Everything an invoice deletion can change, read immediately before and after the attempt.
const saleState = async ({ invoice, product, customer }) => {
  const buyer = customer ? await m.Customer.findById(customer._id).lean() : null;
  return {
    invoiceExists: (await m.Invoice.countDocuments({ _id: invoice._id })) === 1,
    stock: (await m.Product.findById(product._id)).quantity,
    movements: (await m.StockMovement.find({ product: product._id }).sort({ _id: 1 }).lean())
      .map(x => [x.type, x.quantity, x.before, x.after, x.reference]),
    customer: buyer && { creditBalance: buyer.creditBalance, totalPurchases: buyer.totalPurchases }
  };
};
// The users who have an audit entry with this action for the invoice, oldest first.
const auditUsers = async (invoice, action) =>
  (await m.AuditLog.find({ action, entityId: invoice._id }).sort({ _id: 1 }).lean()).map(entry => String(entry.user));

// Polls until the invoice has an audit entry with this action, for an entry the response does not
// wait for. Bounded: after about 5 seconds it returns, and the caller's assertion reports the
// missing entry. Test clocks freeze Date, so the deadline uses performance.now(); setTimeout is
// not mocked.
const waitForAuditEntry = async (invoice, action, { timeoutMs = 5000, intervalMs = 20 } = {}) => {
  const deadline = performance.now() + timeoutMs;
  while (!(await m.AuditLog.exists({ action, entityId: invoice._id })) && performance.now() < deadline) {
    await new Promise(resolve => { setTimeout(resolve, intervalMs); });
  }
};

// The refusal every role receives since S0-1 (C7).
const DELETE_DISABLED = {
  success: false,
  message: 'Invoice deletion is disabled. Invoices are kept as permanent financial records.',
  code: 'INVOICE_DELETE_DISABLED'
};

test('C7 staff cannot delete a paid invoice: 405 INVOICE_DELETE_DISABLED, everything is preserved and the refusal is audited; the offline sale re-sends as a duplicate and its number is not reused (changed at S0-1; numbering changes at S0-6)', async () => {
  const product = await fx.seedProduct({ price: 20, quantity: 10 });
  const customer = await fx.seedCustomer();
  const sale = fx.posSale({ lines: [{ product, quantity: 4 }], customer });
  const created = await fx.api(users.staff).post('/api/invoices', sale);
  assert.equal(created.status, 201);
  const invoice = created.body.data;
  const before = await saleState({ invoice, product, customer });
  assert.deepEqual(before, {
    invoiceExists: true,
    stock: 6,
    movements: [['sale', -4, 10, 6, invoice.invoiceNumber]],
    customer: { creditBalance: 0, totalPurchases: 80 }
  });

  const res = await fx.api(users.staff).delete(`/api/invoices/${invoice._id}`);
  const after = await saleState({ invoice, product, customer });

  // Changed at S0-1 (before: 200 "Invoice deleted and stock restored.", the invoice removed, stock
  // back to 10 with a return movement, purchases reversed and one INVOICE_DELETE entry).
  // 405 INVOICE_DELETE_DISABLED: invoice kept, stock 6, only the sale movement (no return movement),
  // customer balance and purchases unchanged, one refusal entry and no deletion entry.
  assert.deepEqual([res.status, res.body], [405, DELETE_DISABLED]);
  assert.equal(res.headers.allow, 'GET, HEAD');
  assert.deepEqual(after, before);
  assert.deepEqual(await auditUsers(invoice, 'INVOICE_DELETE_REFUSED'), [String(users.staff._id)]);
  const refusal = await m.AuditLog.findOne({ action: 'INVOICE_DELETE_REFUSED', entityId: invoice._id }).lean();
  assert.deepEqual([refusal.entity, refusal.details], ['Invoice', { invoiceNumber: invoice.invoiceNumber }]);
  assert.deepEqual(await auditUsers(invoice, 'INVOICE_DELETE'), []);

  // Changed at S0-1 (before: 409 "The offline price decision was already consumed without a matching
  // invoice.", because the consumed decision outlived the deleted invoice). The invoice is kept, so
  // re-sending the same offline sale returns 200 duplicate with the original invoice and repeats no effect.
  const resend = await fx.api(users.staff).post('/api/invoices', sale);
  assert.deepEqual([resend.status, resend.body.duplicate, resend.body.data._id, resend.body.data.invoiceNumber],
    [200, true, invoice._id, invoice.invoiceNumber]);
  assert.equal(await m.Invoice.countDocuments({ offlineId: sale.offlineId }), 1);
  assert.deepEqual(await saleState({ invoice, product, customer }), before);

  // Changed at S0-1 (before: count-based numbering handed the deleted, latest number to the next
  // sale). The invoice is kept, so its number is never handed out again.
  // CHANGES at S0-6: an atomic shop/year counter replaces the count-based number.
  const next = await fx.api(users.staff).post('/api/invoices', fx.posSale({ lines: [{ product, quantity: 1 }] }));
  assert.equal(next.status, 201);
  assert.notEqual(next.body.data.invoiceNumber, invoice.invoiceNumber);
  assert.equal(await m.Invoice.countDocuments({ invoiceNumber: invoice.invoiceNumber }), 1);
});

test('C8 an invoice with a customer balance due cannot be deleted by admin, manager or staff: 405 INVOICE_DELETE_DISABLED for each, one refusal entry per attempt, and everything is preserved (changed at S0-1)', async () => {
  const product = await fx.seedProduct({ price: 30, quantity: 10 });
  const customer = await fx.seedCustomer();
  const created = await fx.api(users.staff).post('/api/invoices',
    fx.posSale({ lines: [{ product, quantity: 2 }], paymentMethod: 'Credit', customer }));
  assert.equal(created.status, 201);
  const invoice = created.body.data;
  assert.deepEqual(await saleState({ invoice, product, customer }), {
    invoiceExists: true,
    stock: 8,
    movements: [['sale', -2, 10, 8, invoice.invoiceNumber]],
    customer: { creditBalance: 60, totalPurchases: 60 }
  });

  for (const role of ['admin', 'manager', 'staff']) {
    const before = await saleState({ invoice, product, customer });
    const res = await fx.api(users[role]).delete(`/api/invoices/${invoice._id}`);
    // Changed at S0-1 (before: 409 "Invoices with an outstanding balance cannot be deleted because
    // customer repayments are not allocated per invoice."): 405 INVOICE_DELETE_DISABLED for every
    // role, whatever the balance.
    assert.deepEqual([res.status, res.body], [405, DELETE_DISABLED], role);
    assert.equal(res.headers.allow, 'GET, HEAD', role);
    // Stays after S0-1: invoice, stock, the sale movement (no return movement) and the customer's
    // balance and purchases are exactly as they were immediately before the attempt.
    assert.deepEqual(await saleState({ invoice, product, customer }), before, role);
  }
  assert.deepEqual(await auditUsers(invoice, 'INVOICE_DELETE'), []);
  // Changed at S0-1 (before: no entry): one refusal entry per attempt, oldest first.
  assert.deepEqual(await auditUsers(invoice, 'INVOICE_DELETE_REFUSED'),
    [String(users.admin._id), String(users.manager._id), String(users.staff._id)]);
});

test('C21 admin, manager and staff cannot delete a paid invoice: each gets 405 INVOICE_DELETE_DISABLED, everything is preserved and each refusal is audited once (changed at S0-1)', async () => {
  for (const role of ['admin', 'manager', 'staff']) {
    const product = await fx.seedProduct({ price: 10, quantity: 5 });
    const customer = await fx.seedCustomer();
    const created = await fx.api(users.staff).post('/api/invoices', fx.posSale({ lines: [{ product, quantity: 2 }], customer }));
    assert.equal(created.status, 201, role);
    const invoice = created.body.data;
    const before = await saleState({ invoice, product, customer });
    assert.deepEqual(before, {
      invoiceExists: true,
      stock: 3,
      movements: [['sale', -2, 5, 3, invoice.invoiceNumber]],
      customer: { creditBalance: 0, totalPurchases: 20 }
    }, role);

    const res = await fx.api(users[role]).delete(`/api/invoices/${invoice._id}`);
    const after = await saleState({ invoice, product, customer });

    // Changed at S0-1 (before: 200, the invoice removed, stock back to 5 with a return movement,
    // purchases reversed and one INVOICE_DELETE entry). 405 INVOICE_DELETE_DISABLED: invoice kept,
    // stock 3, only the sale movement (no return movement), customer balance and purchases
    // unchanged, one refusal entry for this role's user and no deletion entry.
    assert.deepEqual([res.status, res.body], [405, DELETE_DISABLED], role);
    assert.equal(res.headers.allow, 'GET, HEAD', role);
    assert.deepEqual(after, before, role);
    assert.deepEqual(await auditUsers(invoice, 'INVOICE_DELETE_REFUSED'), [String(users[role]._id)], role);
    assert.deepEqual(await auditUsers(invoice, 'INVOICE_DELETE'), [], role);
  }
});

test('C21b deleting an invoice that does not exist keeps 404 and records nothing; a cashier deleting another employee\'s invoice gets the same 404, while the attempt is recorded internally (S0-1, C15a)', async () => {
  const refusalsBefore = await m.AuditLog.countDocuments({ action: 'INVOICE_DELETE_REFUSED' });
  for (const role of ['admin', 'manager', 'staff']) {
    const missing = fx.objectId();
    const res = await fx.api(users[role]).delete(`/api/invoices/${missing}`);
    assert.deepEqual([res.status, res.body], [404, { success: false, message: 'Invoice not found.' }], role);
    assert.equal(await m.AuditLog.countDocuments({ entityId: missing }), 0, role);
  }
  assert.equal(await m.AuditLog.countDocuments({ action: 'INVOICE_DELETE_REFUSED' }), refusalsBefore);

  // An invoice the admin sold: to a cashier it does not exist (C15a), so the deletion attempt gets
  // exactly the not-found response, with no Allow header and nothing about the invoice. It changes
  // nothing, and the refusal is still recorded internally; the response does not wait for that
  // write, so the test polls for the entry.
  const product = await fx.seedProduct({ price: 10, quantity: 5 });
  const customer = await fx.seedCustomer();
  const created = await fx.api(users.admin).post('/api/invoices', fx.posSale({ lines: [{ product, quantity: 1 }], customer }));
  assert.equal(created.status, 201);
  const invoice = created.body.data;
  const before = await saleState({ invoice, product, customer });
  const res = await fx.api(users.staff).delete(`/api/invoices/${invoice._id}`);
  assert.deepEqual([res.status, res.body], [404, { success: false, message: 'Invoice not found.' }]);
  assert.equal(Object.hasOwn(res.headers, 'allow'), false);
  const body = JSON.stringify(res.body);
  assert.ok(!body.includes(invoice._id) && !body.includes(invoice.invoiceNumber));
  await waitForAuditEntry(invoice, 'INVOICE_DELETE_REFUSED');
  assert.deepEqual(await auditUsers(invoice, 'INVOICE_DELETE_REFUSED'), [String(users.staff._id)]);
  assert.deepEqual(await auditUsers(invoice, 'INVOICE_DELETE'), []);
  assert.deepEqual(await saleState({ invoice, product, customer }), before);
});

test('C10 a manager\'s product edit writes the submitted quantity as absolute stock, so an old form value restores sold units (changes at S0-7)', async () => {
  const product = await fx.seedProduct({ price: 12.5, quantity: 10 });
  assert.equal((await fx.api(users.staff).post('/api/invoices', fx.posSale({ lines: [{ product, quantity: 3 }] }))).status, 201);
  assert.equal((await m.Product.findById(product._id)).quantity, 7);

  // The edit form loaded quantity 10 before the sale and always sends it back
  // (ProductsPage.jsx, productManagement.mjs).
  const res = await fx.api(users.manager).put(`/api/products/${product._id}`, { price: 15, quantity: 10 });

  // CHANGES at S0-7: a changed quantity is refused with 409 STOCK_EDIT_NOT_ALLOWED; stock moves
  // only through the audited stock-adjustment endpoint (reason code, version check, STOCK_ADJUST).
  assert.equal(res.status, 200);
  assert.deepEqual([res.body.data.price, res.body.data.quantity], [15, 10]);
  const adjustments = await m.StockMovement.find({ product: product._id, type: 'adjustment' }).lean();
  assert.deepEqual(adjustments.map(x => [x.quantity, x.before, x.after, x.note, String(x.performedBy)]),
    [[3, 7, 10, 'Manual adjustment', String(users.manager._id)]]);
  const audit = await m.AuditLog.findOne({ action: 'PRODUCT_UPDATE', entityId: String(product._id) }).lean();
  assert.deepEqual([audit.details.before.quantity, audit.details.after.quantity], [7, 10]);
  assert.equal(await m.AuditLog.countDocuments({ action: 'STOCK_ADJUST' }), 0);

  // Stays: an edit without a quantity field leaves stock alone.
  const priceOnly = await fx.api(users.manager).put(`/api/products/${product._id}`, { price: 16 });
  assert.deepEqual([priceOnly.status, priceOnly.body.data.quantity], [200, 10]);
  assert.equal(await m.StockMovement.countDocuments({ product: product._id, type: 'adjustment' }), 1);
});

test('C23 manager-created products with a missing, zero or manager-entered cost can all be sold today; a manager\'s cost counts as known at once, a zero never does, and a manager can overwrite an admin-recorded cost (changes at S0-4, T-5)', async () => {
  // Expected after S0-4 (T-5); the assertions marked CHANGES below are replaced in that commit:
  //  * all three products are created with cost status "pending verification" and no stored cost;
  //  * every sale attempt is rejected until an admin records a genuine cost, and a rejected sale has
  //    no partial effect: no invoice, no stock change and no stock movement;
  //  * a manager's value, at creation or in a later edit, never verifies a cost, and a manager cannot
  //    change a cost that an admin has recorded;
  //  * a zero is never a verified cost, whoever enters it;
  //  * no cost is ever generated automatically;
  //  * once an admin records a genuine positive cost, the product can be sold and its sales carry it.
  const manager = fx.api(users.manager);
  const admin = fx.api(users.admin);
  // The sale's status and its stored cost snapshot. Changed by C15a: the staff response no longer
  // carries the snapshot (before, it was read from the response), so it is read from the stored
  // invoice, and the response is checked to carry none.
  const line = async res => {
    const responseLine = res.body.data?.items?.[0] || {};
    assert.deepEqual(['unitCost', 'costKnown'].filter(field => Object.hasOwn(responseLine, field)), []);
    const stored = res.body.data?._id ? await m.Invoice.findById(res.body.data._id).lean() : null;
    return [res.status, stored?.items?.[0]?.costKnown, stored?.items?.[0]?.unitCost];
  };
  // One sale attempt, with the invoice count, the product's stock quantity and its stock-movement
  // count captured immediately before and immediately after.
  const attemptSale = async product => {
    const read = async () => ({
      invoices: await m.Invoice.countDocuments(),
      stock: (await m.Product.findById(product._id)).quantity,
      movements: await m.StockMovement.countDocuments({ product: product._id })
    });
    const before = await read();
    const res = await fx.api(users.staff).post('/api/invoices', fx.posSale({ lines: [{ product, quantity: 1 }] }));
    return { res, before, after: await read() };
  };
  // Today's effect of every accepted sale: one invoice, stock down by one, one stock movement.
  const oneSale = ({ invoices, stock, movements }) => ({ invoices: invoices + 1, stock: stock - 1, movements: movements + 1 });

  const created = [
    await manager.post('/api/products', { name: 'Stage 0 product without cost', price: 20, category: 'Other', quantity: 5 }),
    await manager.post('/api/products', { name: 'Stage 0 product with zero cost', price: 20, category: 'Other', quantity: 5, costPrice: 0 }),
    await manager.post('/api/products', { name: 'Stage 0 product with manager-entered cost', price: 20, category: 'Other', quantity: 5, costPrice: 9 })
  ];
  // CHANGES at S0-4 (T-5): no cost is stored, and each product carries a pending-verification status.
  assert.deepEqual(created.map(res => [res.status, res.body.data.costPrice]),
    [[201, 0], [201, 0], [201, 9]]); // a missing cost is stored as zero; the manager's 9 is stored as given
  for (const res of created) {
    assert.deepEqual(Object.keys(res.body.data).filter(key => /cost/i.test(key)), ['costPrice']); // no cost-status field
  }
  const [missing, zero, entered] = created.map(res => res.body.data);

  // First sale attempt for each product. Today every sale is accepted, with the normal effects.
  // CHANGES at S0-4 (T-5): each attempt is rejected with no partial effect, so assert.deepEqual(after, before):
  // no invoice is created, the stock quantity does not change and no stock movement is created.
  // Today a missing or zero cost puts no cost on the invoice line (so no cost is generated), while the
  // manager's own 9 counts as a known cost at once, with no approval step.
  for (const [product, expectedLine] of [
    [missing, [201, false, undefined]],
    [zero, [201, false, undefined]],
    [entered, [201, true, 9]]
  ]) {
    const { res, before, after } = await attemptSale(product);
    assert.deepEqual(await line(res), expectedLine, product.name);
    assert.deepEqual(after, oneSale(before), product.name);
  }
  const summary = (await admin.get('/api/reports/summary')).body.data;
  assert.deepEqual([summary.grossProfitAvailable, summary.uncostedInvoiceCount, summary.grossProfit], [false, 2, null]);

  // Today a manager can also change the cost later, and the new value counts as known at once.
  // CHANGES at S0-4 (T-5): the edit is rejected, the product stays pending, and the sale is rejected
  // with no partial effect (assert.deepEqual(after, before)).
  assert.equal((await manager.put(`/api/products/${entered._id}`, { costPrice: 12 })).status, 200);
  const editedSale = await attemptSale(entered);
  assert.deepEqual(await line(editedSale.res), [201, true, 12]);
  assert.deepEqual(editedSale.after, oneSale(editedSale.before));

  // Stays: a zero is never a known cost, even when an admin enters it.
  // CHANGES at S0-4 (T-5): the zero does not verify the cost; the product stays pending, and the sale is
  // rejected with no partial effect (assert.deepEqual(after, before)).
  assert.equal((await admin.put(`/api/products/${zero._id}`, { costPrice: 0 })).status, 200);
  const zeroSale = await attemptSale(zero);
  assert.deepEqual(await line(zeroSale.res), [201, false, undefined]);
  assert.deepEqual(zeroSale.after, oneSale(zeroSale.before));

  // Stays: an admin explicitly records a genuine cost of 11 on the uncosted product, and its next sale
  // carries 11 with the normal effects. CHANGES at S0-4 (T-5): this admin step is what makes it sellable.
  assert.equal((await admin.put(`/api/products/${missing._id}`, { costPrice: 11 })).status, 200);
  const verifiedSale = await attemptSale(missing);
  assert.deepEqual(await line(verifiedSale.res), [201, true, 11]);
  assert.deepEqual(verifiedSale.after, oneSale(verifiedSale.before));

  // A manager then tries to change the admin-recorded cost. Today the change is accepted, the stored
  // cost becomes the manager's 5, and the next sale uses 5.
  // CHANGES at S0-4 (T-5): the manager's change is rejected, the stored cost stays 11, and the next sale
  // uses 11.
  const overwrite = await manager.put(`/api/products/${missing._id}`, { costPrice: 5 });
  assert.deepEqual([overwrite.status, overwrite.body.data.costPrice], [200, 5]);
  assert.equal((await m.Product.findById(missing._id)).costPrice, 5);
  const afterOverwrite = await attemptSale(missing);
  assert.deepEqual(await line(afterOverwrite.res), [201, true, 5]);
  assert.deepEqual(afterOverwrite.after, oneSale(afterOverwrite.before));

  // Stays: nothing else is generated. The zero-cost product still has costPrice 0, and earlier sales
  // are never backfilled, so gross profit stays unavailable for this period.
  assert.equal((await m.Product.findById(zero._id)).costPrice, 0);
  const afterCost = (await admin.get('/api/reports/summary')).body.data;
  assert.deepEqual([afterCost.grossProfitAvailable, afterCost.uncostedInvoiceCount], [false, 3]);
});

// The refusal for any generic customer update outside the approved contact fields (S0-2, C11).
const CUSTOMER_PROTECTED = {
  success: false,
  message: "Only a customer's name, phone, email, address and notes can be updated here.",
  code: 'CUSTOMER_PROTECTED_FIELDS'
};
// A stored customer's contact fields and protected values.
const customerRecord = async customer => {
  const stored = await m.Customer.findById(customer._id).lean();
  return {
    name: stored.name,
    phone: stored.phone ?? null,
    email: stored.email ?? null,
    address: stored.address ?? null,
    notes: stored.notes ?? null,
    creditBalance: stored.creditBalance,
    totalPurchases: stored.totalPurchases,
    isDeleted: stored.isDeleted,
    addedBy: stored.addedBy ? String(stored.addedBy) : null,
    createdAt: stored.createdAt.toISOString()
  };
};
// [user id, details] of each audit entry with this action for the customer, oldest first.
const customerAudit = async (customer, action) =>
  (await m.AuditLog.find({ action, entityId: String(customer._id) }).sort({ _id: 1 }).lean())
    .map(entry => [String(entry.user), entry.details]);

test('C11 admin, manager and staff can update only a customer\'s contact fields: balances, purchase totals and the deleted flag are refused with 400 CUSTOMER_PROTECTED_FIELDS and audited, and accepted updates record before/after values (changed at S0-2)', async () => {
  for (const role of ['admin', 'manager', 'staff']) {
    const client = fx.api(users[role]);
    const userId = String(users[role]._id);
    const customer = await fx.seedCustomer({ creditBalance: 250, totalPurchases: 400 });
    const path = `/api/customers/${customer._id}`;

    // Stays: approved contact fields can be updated.
    const accepted = await client.put(path, { notes: 'Stage 0 synthetic note' });
    assert.deepEqual([accepted.status, accepted.body.data.notes], [200, 'Stage 0 synthetic note'], role);
    const afterNote = await customerRecord(customer);

    // Changed at S0-2 (before: 200, and both balances were overwritten with 0).
    const balances = await client.put(path, { creditBalance: 0, totalPurchases: 0 });
    assert.deepEqual([balances.status, balances.body], [400, CUSTOMER_PROTECTED], role);

    // Changed at S0-2 (before: 200, and the customer disappeared): refused; removing a customer
    // stays an admin/manager DELETE.
    const hidden = await client.put(path, { isDeleted: true });
    assert.deepEqual([hidden.status, hidden.body], [400, CUSTOMER_PROTECTED], role);
    assert.equal((await client.get(path)).status, 200, role);

    // Nothing from the refused requests was stored.
    assert.deepEqual(await customerRecord(customer), afterNote, role);
    assert.deepEqual([afterNote.creditBalance, afterNote.totalPurchases, afterNote.isDeleted], [250, 400, false], role);

    // Changed at S0-2 (before: no entry): each refusal records CUSTOMER_UPDATE_REJECTED with the
    // refused field names only, never their values.
    assert.deepEqual(await customerAudit(customer, 'CUSTOMER_UPDATE_REJECTED'), [
      [userId, { rejectedFields: ['creditBalance', 'totalPurchases'] }],
      [userId, { rejectedFields: ['isDeleted'] }]
    ], role);
    // Changed at S0-2 (before: every accepted request was audited with no details): the accepted
    // update records the before/after values of the fields it changed, in the same transaction as
    // the update (C11c proves the rollback, C11d the retry on a concurrent change).
    assert.deepEqual(await customerAudit(customer, 'CUSTOMER_UPDATE'), [
      [userId, { before: { notes: null }, after: { notes: 'Stage 0 synthetic note' } }]
    ], role);
  }
});

test('C11b the generic customer update refuses anything outside the contact fields (update operators, pipelines, mixed bodies, ownership and timestamps) and stores nothing from a refused request; every role can still update all contact fields, and creation and retrieval are unchanged (S0-2)', async () => {
  const admin = fx.api(users.admin);
  const customer = await fx.seedCustomer({ name: 'Stage 0 C11b customer', creditBalance: 250, totalPurchases: 400 });
  const id = String(customer._id);
  const path = `/api/customers/${id}`;
  const original = await customerRecord(customer);

  const refused = [
    [{ name: 'Renamed', creditBalance: 0 }, ['creditBalance']], // mixed: the allowed name is not applied either
    [{ $set: { creditBalance: 0 } }, ['$set']],
    [{ $inc: { creditBalance: -250, totalPurchases: -400 } }, ['$inc']],
    [{ $unset: { creditBalance: '' } }, ['$unset']],
    [[{ $set: { creditBalance: 0, isDeleted: true } }], ['(update is not a JSON object)']], // an update pipeline
    [{ addedBy: String(users.admin._id) }, ['addedBy']],
    [{ createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z' }, ['createdAt', 'updatedAt']],
    [{ _id: fx.objectId() }, ['_id']],
    [{ isDeleted: false }, ['isDeleted']]
  ];
  for (const [body, fields] of refused) {
    const label = JSON.stringify(body);
    const res = await admin.put(path, body);
    assert.deepEqual([res.status, res.body], [400, CUSTOMER_PROTECTED], label);
    assert.deepEqual(await customerRecord(customer), original, label);
    const [latest] = await m.AuditLog.find({ action: 'CUSTOMER_UPDATE_REJECTED', entityId: id }).sort({ _id: -1 }).limit(1).lean();
    assert.deepEqual(latest?.details, { rejectedFields: fields }, label);
  }
  assert.equal(await m.AuditLog.countDocuments({ action: 'CUSTOMER_UPDATE_REJECTED', entityId: id }), refused.length);
  assert.equal(await m.AuditLog.countDocuments({ action: 'CUSTOMER_UPDATE', entityId: id }), 0);

  // Every role can update every contact field; the schema still trims and lowercases.
  for (const role of ['admin', 'manager', 'staff']) {
    const res = await fx.api(users[role]).put(path, {
      name: `  Stage 0 ${role} name  `, phone: ` +211-${role} `, email: ` ${role.toUpperCase()}@EXAMPLE.INVALID `,
      address: ' Juba ', notes: ` ${role} note `
    });
    assert.equal(res.status, 200, role);
    const stored = await customerRecord(customer);
    assert.deepEqual(
      [stored.name, stored.phone, stored.email, stored.address, stored.notes],
      [`Stage 0 ${role} name`, `+211-${role}`, `${role}@example.invalid`, 'Juba', `${role} note`], role);
    assert.deepEqual([stored.creditBalance, stored.totalPurchases, stored.isDeleted, stored.addedBy, stored.createdAt],
      [250, 400, false, original.addedBy, original.createdAt], role);
  }
  const updates = await customerAudit(customer, 'CUSTOMER_UPDATE');
  assert.deepEqual(updates.map(([user]) => user), ['admin', 'manager', 'staff'].map(role => String(users[role]._id)));
  assert.deepEqual(updates[0][1], {
    before: { name: 'Stage 0 C11b customer', phone: null, email: null, address: null, notes: null },
    after: { name: 'Stage 0 admin name', phone: '+211-admin', email: 'admin@example.invalid', address: 'Juba', notes: 'admin note' }
  });
  assert.deepEqual(updates[1][1], { // the address did not change, so it is not recorded
    before: { name: 'Stage 0 admin name', phone: '+211-admin', email: 'admin@example.invalid', notes: 'admin note' },
    after: { name: 'Stage 0 manager name', phone: '+211-manager', email: 'manager@example.invalid', notes: 'manager note' }
  });

  // Stays: the schema still refuses an empty name, and nothing is stored or audited as an update.
  const beforeEmpty = await customerRecord(customer);
  assert.equal((await admin.put(path, { name: '' })).status, 400);
  assert.deepEqual(await customerRecord(customer), beforeEmpty);
  assert.equal(await m.AuditLog.countDocuments({ action: 'CUSTOMER_UPDATE', entityId: id }), 3);

  // Stays: an unknown or removed customer gets 404, whatever the body, and nothing is audited.
  const missing = fx.objectId();
  for (const body of [{ notes: 'x' }, { creditBalance: 0 }]) {
    const res = await admin.put(`/api/customers/${missing}`, body);
    assert.deepEqual([res.status, res.body], [404, { success: false, message: 'Customer not found.' }]);
  }
  assert.equal(await m.AuditLog.countDocuments({ entityId: missing }), 0);
  const removed = await fx.seedCustomer();
  assert.equal((await admin.delete(`/api/customers/${removed._id}`)).status, 200);
  assert.equal((await admin.put(`/api/customers/${removed._id}`, { isDeleted: false })).status, 404);
  assert.equal((await m.Customer.findById(removed._id).lean()).isDeleted, true);

  // Stays: creation takes only the contact fields (protected values start at their defaults), and
  // retrieval is unchanged.
  const created = await fx.api(users.staff).post('/api/customers', {
    name: 'Stage 0 created customer', phone: '+211-created', creditBalance: 999, totalPurchases: 999, isDeleted: true
  });
  assert.equal(created.status, 201);
  assert.deepEqual(
    [created.body.data.name, created.body.data.phone, created.body.data.creditBalance, created.body.data.totalPurchases, created.body.data.isDeleted],
    ['Stage 0 created customer', '+211-created', 0, 0, false]);
  const fetched = await fx.api(users.staff).get(`/api/customers/${created.body.data._id}`);
  assert.deepEqual([fetched.status, fetched.body.data.name], [200, 'Stage 0 created customer']);
  assert.ok((await fx.api(users.staff).get('/api/customers')).body.data.some(c => c._id === created.body.data._id));
});

test('C11c an accepted customer update and its CUSTOMER_UPDATE entry commit together: when the audit write fails, the update is rolled back and the client gets the generic 500 (S0-2, ADR-0001 §12.4)', async t => {
  const customer = await fx.seedCustomer({ name: 'Stage 0 C11c customer', notes: 'C11c note', creditBalance: 250, totalPurchases: 400 });
  const path = `/api/customers/${customer._id}`;
  const before = await customerRecord(customer);
  const update = { name: 'Stage 0 C11c renamed', notes: 'C11c changed note' };
  const consoleError = t.mock.method(console, 'error', () => {});

  // Every audit write fails, as in T7: a validator on the in-memory test database rejects them all.
  const db = m.AuditLog.db.db;
  await db.command({ collMod: 'auditlogs', validator: { $expr: { $eq: [1, 0] } }, validationLevel: 'strict', validationAction: 'error' });
  let refused;
  try {
    refused = await fx.api(users.manager).put(path, update);
  } finally {
    await db.command({ collMod: 'auditlogs', validator: {}, validationLevel: 'strict', validationAction: 'error' });
  }

  assert.deepEqual([refused.status, refused.body],
    [500, { success: false, message: 'Something went wrong. Check the result before trying again.' }]);
  assert.deepEqual(await customerRecord(customer), before); // the update was rolled back with the audit write
  assert.equal(await m.AuditLog.countDocuments({ action: 'CUSTOMER_UPDATE', entityId: String(customer._id) }), 0);
  const lines = consoleError.mock.calls.map(call => String(call.arguments[0]));
  assert.ok(lines.some(line => line.includes('"event":"audit.write_failed"') && line.includes('"action":"CUSTOMER_UPDATE"')));

  // With the audit store writable again, the same update commits together with its entry.
  const accepted = await fx.api(users.manager).put(path, update);
  assert.equal(accepted.status, 200);
  const after = await customerRecord(customer);
  assert.deepEqual([after.name, after.notes, after.creditBalance, after.totalPurchases], ['Stage 0 C11c renamed', 'C11c changed note', 250, 400]);
  assert.deepEqual(await customerAudit(customer, 'CUSTOMER_UPDATE'), [[String(users.manager._id), {
    before: { name: 'Stage 0 C11c customer', notes: 'C11c note' },
    after: { name: 'Stage 0 C11c renamed', notes: 'C11c changed note' }
  }]]);
});

test('C11d a change made between the transaction\'s read and its write is never recorded against stale values: the write conflicts, the attempt is retried with a fresh read, and before/after record the values actually replaced (S0-2)', async t => {
  const customer = await fx.seedCustomer({ name: 'Stage 0 C11d original', notes: 'C11d original note' });
  const path = `/api/customers/${customer._id}`;
  const findOneAndUpdate = m.Customer.findOneAndUpdate;
  let writes = 0;
  t.mock.method(m.Customer, 'findOneAndUpdate', async function (...args) {
    writes += 1;
    if (writes === 1) {
      // Another writer changes the customer after this attempt's read and before its write.
      await m.Customer.collection.updateOne({ _id: customer._id },
        { $set: { name: 'Stage 0 C11d concurrent', notes: 'C11d concurrent note' } });
    }
    return findOneAndUpdate.apply(this, args);
  });

  const res = await fx.api(users.admin).put(path, { name: 'Stage 0 C11d final' });

  assert.equal(res.status, 200);
  assert.equal(writes, 2); // the first attempt's write conflicted and the transaction was retried
  const stored = await customerRecord(customer);
  assert.deepEqual([stored.name, stored.notes], ['Stage 0 C11d final', 'C11d concurrent note']); // the other change survives
  assert.deepEqual(await customerAudit(customer, 'CUSTOMER_UPDATE'), [[String(users.admin._id), {
    before: { name: 'Stage 0 C11d concurrent' }, // not the stale 'Stage 0 C11d original'
    after: { name: 'Stage 0 C11d final' }
  }]]);
});

// Customer repayments (C12, S0-3): POST /api/customers/:id/payments.
const paymentsPath = customer => `/api/customers/${customer._id ?? customer}/payments`;
const paymentBody = fields => ({ clientRequestId: crypto.randomUUID(), ...fields });
const OVERPAYMENT = {
  success: false,
  message: "The payment is more than the customer's outstanding balance, so nothing was recorded.",
  code: 'CUSTOMER_OVERPAYMENT'
};
const REUSED_REQUEST = { success: false, message: 'This request ID was already used for a different payment.' };
// Changed at S0-3 (cashbook): a Cash repayment needs today's cashbook open, as a cash supplier
// payment does (cashbook.characterization.test.js C13d). Opening an open day is a no-op.
const openCashDay = async () => {
  const res = await fx.api(users.admin).post('/api/cashbook/open');
  assert.ok([200, 201].includes(res.status), `cashbook open: ${res.status}`);
};
// A customer's balance, ledger entries and payment audit entries.
const paymentState = async customer => ({
  creditBalance: (await m.Customer.findById(customer._id).lean()).creditBalance,
  payments: await m.CustomerPayment.countDocuments({ customer: customer._id }),
  audits: await m.AuditLog.countDocuments({ action: 'CUSTOMER_PAYMENT_RECORD', entityId: String(customer._id) })
});

test('C12 a repayment through POST /api/customers/:id/payments changes the balance, writes one ledger entry and one CUSTOMER_PAYMENT_RECORD together, an overpayment is refused with 409, and the old /pay route is gone (changed at S0-3)', async () => {
  await openCashDay();
  for (const role of ['staff', 'manager', 'admin']) {
    const client = fx.api(users[role]);
    const userId = String(users[role]._id);
    const customer = await fx.seedCustomer({ creditBalance: 100 });

    const body = paymentBody({ amount: 30, paymentMethod: 'Cash', reference: ' Receipt 7 ', note: ' Paid at the counter ' });
    const res = await client.post(paymentsPath(customer), body);
    assert.equal(res.status, 201, role);
    const { payment, customer: summary, auditId } = res.body.data;
    assert.deepEqual([payment._id, payment.amount, payment.balanceBefore, payment.balanceAfter, summary.creditBalance],
      [body.clientRequestId, 30, 100, 70, 70], role);

    const entry = await m.CustomerPayment.findById(body.clientRequestId).lean();
    assert.deepEqual(
      [String(entry.customer), entry.paymentMethod, entry.reference, entry.note, String(entry.recordedBy), entry.status],
      [String(customer._id), 'Cash', 'Receipt 7', 'Paid at the counter', userId, 'recorded'], role);
    const audits = await m.AuditLog.find({ action: 'CUSTOMER_PAYMENT_RECORD', entityId: String(customer._id) }).lean();
    assert.deepEqual(audits.map(a => [String(a._id), String(a.user), a.details]), [[auditId, userId, {
      paymentId: body.clientRequestId, amount: 30, paymentMethod: 'Cash', balanceBefore: 100, balanceAfter: 70
    }]], role);

    // An overpayment, even by one cent, is refused and changes nothing.
    const over = await client.post(paymentsPath(customer), paymentBody({ amount: 70.01, paymentMethod: 'Cash' }));
    assert.deepEqual([over.status, over.body], [409, OVERPAYMENT], role);
    assert.deepEqual(await paymentState(customer), { creditBalance: 70, payments: 1, audits: 1 }, role);

    // Paying exactly the outstanding balance clears it; nothing more can be paid after that.
    const exact = await client.post(paymentsPath(customer), paymentBody({ amount: 70, paymentMethod: 'Cash' }));
    assert.deepEqual([exact.status, exact.body.data.customer.creditBalance], [201, 0], role);
    const nothingOwed = await client.post(paymentsPath(customer), paymentBody({ amount: 0.01, paymentMethod: 'Cash' }));
    assert.deepEqual([nothingOwed.status, nothingOwed.body], [409, OVERPAYMENT], role);
    assert.deepEqual(await paymentState(customer), { creditBalance: 0, payments: 2, audits: 2 }, role);
  }

  // Changed at S0-3 (before: the old route subtracted with no ledger or audit, and an overpayment
  // or "Infinity" silently cleared the balance). The route is removed and changes nothing.
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  for (const amount of [30, 150, 'Infinity']) {
    assert.equal((await fx.api(users.staff).post(`/api/customers/${customer._id}/pay`, { amount })).status, 404);
  }
  assert.deepEqual(await paymentState(customer), { creditBalance: 100, payments: 0, audits: 0 });
});

test('C12b invalid repayment requests are refused with 400 and change nothing: zero, negative, non-finite, non-numeric, null, string or sub-cent amounts, missing or malformed request IDs, unsupported payment methods, over-long text, unexpected fields and non-object bodies (S0-3)', async () => {
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  const valid = () => paymentBody({ amount: 10, paymentMethod: 'Cash' });
  const without = field => { const body = valid(); delete body[field]; return body; };
  // Every refusal comes from the input checks, before anything is read or written.
  const AMOUNT = 'Enter a valid payment amount: a number above zero with at most two decimals.';
  const REQUEST_ID = 'A valid request ID is required.';
  const METHOD = 'Choose a payment method: Cash, Mobile Transfer, Bank Transfer.';
  const FIELDS = 'Only clientRequestId, amount, paymentMethod, reference and note can be sent.';
  const cases = [
    ['zero amount', { ...valid(), amount: 0 }, AMOUNT],
    ['negative amount', { ...valid(), amount: -5 }, AMOUNT],
    ['"NaN" amount', { ...valid(), amount: 'NaN' }, AMOUNT],
    ['"Infinity" amount', { ...valid(), amount: 'Infinity' }, AMOUNT],
    ['null amount (how JSON sends NaN and Infinity)', { ...valid(), amount: null }, AMOUNT],
    ['numeric-string amount', { ...valid(), amount: '10' }, AMOUNT],
    ['non-numeric amount', { ...valid(), amount: 'abc' }, AMOUNT],
    ['boolean amount', { ...valid(), amount: true }, AMOUNT],
    ['object amount', { ...valid(), amount: { $gt: 0 } }, AMOUNT],
    ['amount with three decimals', { ...valid(), amount: 10.005 }, AMOUNT],
    ['amount below one cent', { ...valid(), amount: 0.001 }, AMOUNT],
    ['amount outside the supported range', { ...valid(), amount: 1e300 }, AMOUNT],
    ['missing amount', without('amount'), AMOUNT],
    ['missing request ID', without('clientRequestId'), REQUEST_ID],
    ['short request ID', { ...valid(), clientRequestId: 'short' }, REQUEST_ID],
    ['request ID with spaces', { ...valid(), clientRequestId: 'has spaces in it' }, REQUEST_ID],
    ['numeric request ID', { ...valid(), clientRequestId: 12345678 }, REQUEST_ID],
    ['missing payment method', without('paymentMethod'), METHOD],
    ['credit is not a repayment method', { ...valid(), paymentMethod: 'Credit' }, METHOD],
    ['lower-case payment method', { ...valid(), paymentMethod: 'cash' }, METHOD],
    ['reference too long', { ...valid(), reference: 'r'.repeat(101) }, 'The payment reference must be text of at most 100 characters.'],
    ['note too long', { ...valid(), note: 'n'.repeat(301) }, 'The payment note must be text of at most 300 characters.'],
    ['non-text reference', { ...valid(), reference: 7 }, 'The payment reference must be text of at most 100 characters.'],
    ['unexpected creditBalance', { ...valid(), creditBalance: 0 }, FIELDS],
    ['unexpected date', { ...valid(), date: '2020-01-01' }, FIELDS],
    ['array body', [valid()], 'Send the payment as a JSON object.']
  ];
  for (const [label, body, message] of cases) {
    const res = await fx.api(users.staff).post(paymentsPath(customer), body);
    assert.deepEqual([res.status, res.body], [400, { success: false, message }], label);
    assert.deepEqual(await paymentState(customer), { creditBalance: 100, payments: 0, audits: 0 }, label);
  }
});

test('C12c a repayment for an unknown, removed or malformed customer is refused and records nothing (S0-3)', async () => {
  const missing = fx.objectId();
  const body = paymentBody({ amount: 10, paymentMethod: 'Cash' });
  const res = await fx.api(users.staff).post(paymentsPath(missing), body);
  assert.deepEqual([res.status, res.body], [404, { success: false, message: 'Customer not found.' }]);
  assert.equal(await m.CustomerPayment.countDocuments({ _id: body.clientRequestId }), 0);
  assert.equal(await m.AuditLog.countDocuments({ entityId: missing }), 0);

  const removed = await fx.seedCustomer({ creditBalance: 100 });
  assert.equal((await fx.api(users.admin).delete(`/api/customers/${removed._id}`)).status, 200);
  const toRemoved = await fx.api(users.staff).post(paymentsPath(removed), paymentBody({ amount: 10, paymentMethod: 'Cash' }));
  assert.deepEqual([toRemoved.status, toRemoved.body], [404, { success: false, message: 'Customer not found.' }]);
  assert.deepEqual(await paymentState(removed), { creditBalance: 100, payments: 0, audits: 0 });

  const malformed = await fx.api(users.staff).post('/api/customers/not-a-customer-id/payments', paymentBody({ amount: 10, paymentMethod: 'Cash' }));
  assert.deepEqual([malformed.status, malformed.body], [400, { success: false, message: 'Invalid customer ID.' }]);
});

test('C12d a repeated request ID records one payment: the same request returns the recorded payment as a duplicate, and the same ID with another amount, method, reference, customer or user is refused with 409 (S0-3)', async () => {
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  const other = await fx.seedCustomer({ creditBalance: 100 });
  const body = paymentBody({ amount: 25, paymentMethod: 'Mobile Transfer', reference: 'MT-1' });

  const first = await fx.api(users.staff).post(paymentsPath(customer), body);
  assert.equal(first.status, 201);
  const repeat = await fx.api(users.staff).post(paymentsPath(customer), body);
  assert.deepEqual([repeat.status, repeat.body.duplicate, repeat.body.data.payment._id, repeat.body.data.customer.creditBalance],
    [200, true, body.clientRequestId, 75]);
  assert.deepEqual(await paymentState(customer), { creditBalance: 75, payments: 1, audits: 1 });

  const reused = [
    [users.staff, customer, { ...body, amount: 26 }],
    [users.staff, customer, { ...body, paymentMethod: 'Cash' }],
    [users.staff, customer, { ...body, reference: 'MT-2' }],
    [users.staff, other, body],
    [users.manager, customer, body]
  ];
  for (const [user, target, reusedBody] of reused) {
    const res = await fx.api(user).post(paymentsPath(target), reusedBody);
    assert.deepEqual([res.status, res.body], [409, REUSED_REQUEST], JSON.stringify(reusedBody));
  }
  assert.deepEqual(await paymentState(customer), { creditBalance: 75, payments: 1, audits: 1 });
  assert.deepEqual(await paymentState(other), { creditBalance: 100, payments: 0, audits: 0 });
});

test('C12e concurrent repayments on one customer leave the exact balance and can never overpay together (S0-3)', async () => {
  await openCashDay();
  // Two payments that fit together both commit.
  const both = await fx.seedCustomer({ creditBalance: 100 });
  const fitting = await Promise.all([30, 30].map(amount =>
    fx.api(users.staff).post(paymentsPath(both), paymentBody({ amount, paymentMethod: 'Cash' }))));
  assert.deepEqual(fitting.map(res => res.status), [201, 201]);
  assert.deepEqual(await paymentState(both), { creditBalance: 40, payments: 2, audits: 2 });

  // Two payments that would overpay together: exactly one commits, whichever runs first.
  for (let round = 1; round <= 3; round += 1) {
    const customer = await fx.seedCustomer({ creditBalance: 100 });
    const responses = await Promise.all([users.staff, users.manager].map(user =>
      fx.api(user).post(paymentsPath(customer), paymentBody({ amount: 60, paymentMethod: 'Cash' }))));
    assert.deepEqual(responses.map(res => res.status).sort(), [201, 409], `round ${round}`);
    assert.deepEqual(responses.find(res => res.status === 409).body, OVERPAYMENT, `round ${round}`);
    assert.deepEqual(await paymentState(customer), { creditBalance: 40, payments: 1, audits: 1 }, `round ${round}`);
  }

  // The same request sent twice at once records one payment; the other answer is its duplicate.
  const twice = await fx.seedCustomer({ creditBalance: 100 });
  const body = paymentBody({ amount: 10, paymentMethod: 'Cash' });
  const twins = await Promise.all([body, body].map(sent => fx.api(users.staff).post(paymentsPath(twice), sent)));
  assert.deepEqual(twins.map(res => res.status).sort(), [200, 201]);
  assert.equal(twins.find(res => res.status === 200).body.duplicate, true);
  assert.deepEqual(await paymentState(twice), { creditBalance: 90, payments: 1, audits: 1 });
});

test('C12f a repayment and its ledger and audit entries commit together: when the audit write fails, nothing is recorded and the client gets the generic 500; the same request then records once (S0-3, ADR-0001 §12.4)', async t => {
  t.mock.method(console, 'error', () => {});
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  const body = paymentBody({ amount: 40, paymentMethod: 'Bank Transfer' });
  const db = m.AuditLog.db.db;
  await db.command({ collMod: 'auditlogs', validator: { $expr: { $eq: [1, 0] } }, validationLevel: 'strict', validationAction: 'error' });
  let failed;
  try {
    failed = await fx.api(users.staff).post(paymentsPath(customer), body);
  } finally {
    await db.command({ collMod: 'auditlogs', validator: {}, validationLevel: 'strict', validationAction: 'error' });
  }
  assert.deepEqual([failed.status, failed.body],
    [500, { success: false, message: 'Something went wrong. Check the result before trying again.' }]);
  assert.deepEqual(await paymentState(customer), { creditBalance: 100, payments: 0, audits: 0 });

  const retried = await fx.api(users.staff).post(paymentsPath(customer), body);
  assert.deepEqual([retried.status, retried.body.data.payment.paymentMethod], [201, 'Bank Transfer']);
  assert.deepEqual(await paymentState(customer), { creditBalance: 60, payments: 1, audits: 1 });
});

test('C12g repayment arithmetic is exact to the cent: no floating-point residue in balances, ledger entries or the overpayment check (S0-3)', async () => {
  await openCashDay();
  const pay = async (customer, amount) =>
    fx.api(users.staff).post(paymentsPath(customer), paymentBody({ amount, paymentMethod: 'Cash' }));

  const small = await fx.seedCustomer({ creditBalance: 0.3 });
  assert.equal((await pay(small, 0.1)).status, 201);
  assert.equal((await pay(small, 0.2)).status, 201); // 0.3 - 0.1 - 0.2 is exactly 0, not a refusal
  assert.deepEqual(await paymentState(small), { creditBalance: 0, payments: 2, audits: 2 });

  const thirds = await fx.seedCustomer({ creditBalance: 99.99 });
  for (let i = 0; i < 3; i += 1) assert.equal((await pay(thirds, 33.33)).status, 201);
  assert.equal((await m.Customer.findById(thirds._id).lean()).creditBalance, 0);
  const entries = await m.CustomerPayment.find({ customer: thirds._id }).sort({ balanceBefore: -1 }).lean();
  assert.deepEqual(entries.map(e => [e.balanceBefore, e.balanceAfter]), [[99.99, 66.66], [66.66, 33.33], [33.33, 0]]);

  // A balance stored with floating-point residue by older code is owed to the cent.
  const residue = await fx.seedCustomer({ creditBalance: 0.1 + 0.2 }); // 0.30000000000000004
  assert.equal((await pay(residue, 0.3)).status, 201);
  assert.equal((await m.Customer.findById(residue._id).lean()).creditBalance, 0);
});

// The refusal every role receives since C17 for a supplier update outside the six profile fields.
const SUPPLIER_PROTECTED_FIELDS = {
  success: false,
  message: "Only a supplier's name, phone, email, address, company and notes can be updated here.",
  code: 'SUPPLIER_PROTECTED_FIELDS'
};

test('C17 a manager cannot PUT supplier debtBalance or isDeleted: 400 SUPPLIER_PROTECTED_FIELDS, nothing changes and nothing is audited (changed at C17, T-2)', async () => {
  const supplier = await fx.seedSupplier({ debtBalance: 500 });
  const path = `/api/suppliers/${supplier._id}`;
  const stored = async () => m.Supplier.findById(supplier._id).select('+relationRevision').lean();
  const before = await stored();

  const res = await fx.api(users.manager).put(path, { debtBalance: 0 });
  // Changed at C17 (T-2; before: 200 and the balance set to 0). Refused with 400; supplier balances
  // change only through purchase receiving and supplier payments.
  assert.deepEqual([res.status, res.body], [400, SUPPLIER_PROTECTED_FIELDS]);
  assert.deepEqual(await stored(), before);

  const hidden = await fx.api(users.manager).put(path, { isDeleted: true });
  // Changed at C17 (T-2; before: 200 and the supplier hidden). Refused; removing a supplier stays an
  // admin DELETE.
  assert.deepEqual([hidden.status, hidden.body], [400, SUPPLIER_PROTECTED_FIELDS]);
  assert.equal((await fx.api(users.manager).get(path)).status, 200);
  assert.deepEqual(await stored(), before);
  // Changed at C17 (before: two SUPPLIER_UPDATE entries without details). A refused update is not
  // audited: no audit action exists for it.
  assert.equal(await m.AuditLog.countDocuments({ action: 'SUPPLIER_UPDATE', entityId: String(supplier._id) }), 0);

  // Stays: DELETE /api/suppliers/:id is admin-only.
  assert.equal((await fx.api(users.manager).delete(path)).status, 403);
  assert.deepEqual(await stored(), before);
});

test('C24 a manager can receive a purchase order and pay the supplier (payment changes at S0-4)', async () => {
  const admin = fx.api(users.admin);
  const manager = fx.api(users.manager);
  const supplier = await fx.seedSupplier();
  const product = await fx.seedProduct({ price: 25, costPrice: 10, quantity: 0 });
  const order = await admin.post('/api/purchase-orders',
    { supplierId: String(supplier._id), items: [{ productId: String(product._id), quantity: 3, unitCost: 10 }] });
  assert.equal(order.status, 201);
  const orderPath = `/api/purchase-orders/${order.body.data._id}`;
  assert.equal((await admin.patch(`${orderPath}/order`)).status, 200);
  // Stays: managers receive purchase orders (without seeing costs after S0-4).
  assert.equal((await manager.patch(`${orderPath}/receive`)).status, 200);
  assert.equal((await m.Supplier.findById(supplier._id)).debtBalance, 30);

  const paid = await manager.patch(`${orderPath}/pay`,
    { amount: 30, paymentMethod: 'Bank Transfer', reference: 'STAGE0-TRANSFER-1' });

  // CHANGES at S0-4: supplier payments become admin-only; a manager gets 403 and nothing changes.
  assert.equal(paid.status, 200);
  assert.deepEqual([paid.body.data.status, paid.body.data.amountPaid, paid.body.data.balanceDue], ['paid', 30, 0]);
  assert.deepEqual(paid.body.data.payments.map(p => [p.amount, p.paymentMethod, String(p.recordedBy)]),
    [[30, 'Bank Transfer', String(users.manager._id)]]);
  assert.equal((await m.Supplier.findById(supplier._id)).debtBalance, 0);
  // Changed at S0-5a: SUPPLIER_PAYMENT is in the audit schema (C14), so the payment is audited.
  assert.equal(await m.AuditLog.countDocuments({ action: 'SUPPLIER_PAYMENT' }), 1);
});
