'use strict';
// Stage 0 characterization – cash closing (C13, C22) and expenses on finalized days
// (C19, C20), recorded at 85f341d BEFORE any Stage 0 change. Each test runs on its own
// frozen business day (UTC). Assertions after a "CHANGES at S0-x" comment are the ones
// that Stage 0 commit replaces; every other assertion must keep passing.
// C13b–C13t (added at S0-3) cover customer repayments in the cash closing: cash in expected
// cash, mobile and bank reported separately, day attribution, the cash-day rules, repeats,
// concurrency, the closing race (ADR-0001 A1) on opened and unopened days, and atomicity. All
// data is synthetic.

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

const openToday = async () => {
  const res = await fx.api(users.admin).post('/api/cashbook/open');
  assert.equal(res.status, 201);
  return res.body.data;
};

const closeAndApproveToday = async actualCash => {
  const closed = await fx.api(users.admin).post('/api/cashbook/close', { actualCash });
  assert.equal(closed.status, 200);
  const approved = await fx.api(users.admin).post(`/api/cashbook/approve/${closed.body.data._id}`);
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.status, 'approved');
  return approved.body.data;
};

const closeToday = actualCash => fx.api(users.admin).post('/api/cashbook/close', { actualCash });

// Customer repayments (S0-3): POST /api/customers/:id/payments, counted in the cash closing.
const repay = (user, customer, fields) =>
  fx.api(user).post(`/api/customers/${customer._id}/payments`, { clientRequestId: crypto.randomUUID(), ...fields });
const CASH_DAY = {
  notOpen: { success: false, message: "Open today's cashbook before recording a cash repayment. Nothing was recorded.", code: 'CASHBOOK_NOT_OPEN' },
  closed: { success: false, message: "Today's cashbook is already closed, so this cash repayment was not recorded.", code: 'CASHBOOK_DAY_CLOSED' },
  closingSubmitted: { success: false, message: "Today's cash closing has already been submitted, so this cash repayment was not recorded.", code: 'CASHBOOK_CLOSING_SUBMITTED' }
};
const GENERIC_500 = { success: false, message: 'Something went wrong. Check the result before trying again.' };
// A customer's balance, ledger entries and payment audit entries.
const paymentState = async customer => ({
  creditBalance: (await m.Customer.findById(customer._id).lean()).creditBalance,
  payments: await m.CustomerPayment.countDocuments({ customer: customer._id }),
  audits: await m.AuditLog.countDocuments({ action: 'CUSTOMER_PAYMENT_RECORD', entityId: String(customer._id) })
});
// What the day's closing must count: the sum of its recorded Cash ledger entries.
const ledgerCash = async date => (await m.CustomerPayment.find({ cashDate: date, paymentMethod: 'Cash', status: 'recorded' }).lean())
  .reduce((sum, entry) => sum + entry.amount, 0);
// The day's write-conflict guard (models/CashDayGuard.js, utils/cashDay.js), which no response includes.
const cashRevision = async date => (await m.CashDayGuard.findById(date).lean())?.cashRevision ?? 0;

// Holds the first call of model[method] until release(); `reached` resolves when that call arrives,
// before it runs. Later calls, from another request or the held transaction's retry, run normally.
// node:test restores the method when the test ends.
const holdFirstCall = (t, model, method) => {
  const original = model[method];
  let release;
  let arrive;
  const released = new Promise(resolve => { release = resolve; });
  const reached = new Promise(resolve => { arrive = resolve; });
  let calls = 0;
  t.mock.method(model, method, async function held(...args) {
    calls += 1;
    if (calls === 1) {
      arrive();
      await released;
    }
    return original.apply(this, args);
  });
  return { reached, release, calls: () => calls };
};
// Sends a request and waits until it reaches the held call. Fails, rather than hangs, when the
// request finishes without reaching it.
const sendUntilHeld = async (gate, request) => {
  const response = request.then(res => res);
  const first = await Promise.race([gate.reached.then(() => 'held'), response.then(res => `finished with ${res.status}`)]);
  assert.equal(first, 'held');
  return { response };
};

test('C13 expected cash = opening + Cash invoices + cash customer repayments − all expenses − cash supplier payments: 600 (changed at S0-3; 520 before)', async () => {
  fx.setClock('2026-11-23T10:00:00.000Z');
  await m.CashBook.create({ date: '2026-11-22', openingCash: 0, closingCash: 100, isClosed: true });
  assert.equal((await openToday()).openingCash, 100);

  const item = await fx.seedProduct({ price: 100, costPrice: 60, quantity: 50 });
  const mixedItem = await fx.seedProduct({ price: 50, costPrice: 30, quantity: 10 });
  const customer = await fx.seedCustomer();
  const sales = [
    fx.posSale({ lines: [{ product: item, quantity: 5 }], paymentMethod: 'Cash' }), // 500
    fx.posSale({ lines: [{ product: item, quantity: 2 }], paymentMethod: 'Mobile Transfer' }), // 200
    fx.posSale({ lines: [{ product: item, quantity: 3 }], paymentMethod: 'Credit', customer }), // 300
    fx.posSale({ lines: [{ product: mixedItem, quantity: 3 }], paymentMethod: 'Mixed' }) // 150
  ];
  for (const sale of sales) assert.equal((await fx.api(users.staff).post('/api/invoices', sale)).status, 201);
  assert.equal((await fx.api(users.admin).post('/api/expenses',
    { title: 'Stage 0 transport', amount: 30, category: 'Transport' })).status, 201);

  // Cash supplier payment of 50 through the purchase-order workflow.
  const supplier = await fx.seedSupplier();
  const poItem = await fx.seedProduct({ price: 70, costPrice: 40, quantity: 0 });
  const order = await fx.api(users.admin).post('/api/purchase-orders',
    { supplierId: String(supplier._id), items: [{ productId: String(poItem._id), quantity: 1, unitCost: 50 }] });
  assert.equal(order.status, 201);
  const orderPath = `/api/purchase-orders/${order.body.data._id}`;
  assert.equal((await fx.api(users.admin).patch(`${orderPath}/order`)).status, 200);
  assert.equal((await fx.api(users.admin).patch(`${orderPath}/receive`)).status, 200);
  assert.equal((await fx.api(users.admin).patch(`${orderPath}/pay`, { amount: 50, paymentMethod: 'Cash' })).status, 200);

  // Cash repayment of 80 by the credit customer. Changed at S0-3 (C12): repayments go through the
  // ledger route POST /api/customers/:id/payments (before: POST /pay, which answered 200).
  assert.equal((await fx.api(users.staff).post(`/api/customers/${customer._id}/payments`,
    { clientRequestId: 'stage0-c13-cash-repayment', amount: 80, paymentMethod: 'Cash' })).status, 201);

  const res = await fx.api(users.admin).post('/api/cashbook/close', { actualCash: 600 });

  assert.equal(res.status, 200);
  const { expectedCash, totalSales, totalExpenses, supplierCashPayments, customerCashRepayments, excess, shortage, status } = res.body.data;
  // Changed at S0-3: expected cash adds the 80 cash repayment, recorded as customerCashRepayments
  // (before: expectedCash 520, excess 80). CHANGES at S0-3 (S0-D): Cash invoices count the amount
  // actually paid (C22). Reporting non-cash repayments separately awaits the owner's decision.
  assert.deepEqual({ expectedCash, customerCashRepayments, excess, shortage },
    { expectedCash: 600, customerCashRepayments: 80, excess: 0, shortage: 0 });
  assert.deepEqual({ totalSales, totalExpenses, supplierCashPayments, status },
    { totalSales: 500, totalExpenses: 30, supplierCashPayments: 50, status: 'pending_approval' });
  // Changed at S0-3: mobile and bank repayments are reported separately (none here; the Mobile
  // Transfer invoice is a sale, not a repayment).
  assert.deepEqual([res.body.data.customerMobileRepayments, res.body.data.customerBankRepayments], [0, 0]);
  // Changed at S0-5a: CASHBOOK_CLOSING_SUBMIT is in the audit schema (C14), so log() stores it.
  // Changed at S0-3: stored inside the closing transaction (with recordAudit), with the repayments.
  const submitted = await m.AuditLog.find({ action: 'CASHBOOK_CLOSING_SUBMIT' }).lean();
  assert.deepEqual(submitted.map(({ details }) =>
    [details.expectedCash, details.customerCashRepayments, details.customerMobileRepayments, details.customerBankRepayments]), [[600, 80, 0, 0]]);
});

test('C13b mobile and bank repayments are recorded without a cash day, reported separately and leave expected cash unchanged; the live snapshot and the closing keep every existing field, add the three repayment totals (0 for older closings) and never return the guard (S0-3)', async () => {
  const date = '2026-12-02';
  fx.setClock(`${date}T10:00:00.000Z`);
  const { openingCash } = await openToday();
  const customer = await fx.seedCustomer({ creditBalance: 500 });
  assert.equal((await repay(users.staff, customer, { amount: 40, paymentMethod: 'Mobile Transfer' })).status, 201);
  assert.equal((await repay(users.manager, customer, { amount: 60, paymentMethod: 'Bank Transfer' })).status, 201);
  assert.deepEqual(await paymentState(customer), { creditBalance: 400, payments: 2, audits: 2 });
  assert.deepEqual((await m.CustomerPayment.find({ customer: customer._id }).lean()).map(entry => 'cashDate' in entry), [false, false]);

  const today = (await fx.api(users.admin).get('/api/cashbook/today')).body.data;
  for (const key of ['date', 'openingCash', 'isClosed', 'livesCashSales', 'liveExpenses', 'cashSupplierPayments']) assert.ok(key in today, key);
  assert.deepEqual([today.customerCashRepayments, today.customerMobileRepayments, today.customerBankRepayments, 'cashRevision' in today],
    [0, 40, 60, false]);

  const closed = await closeToday(openingCash);
  assert.equal(closed.status, 200);
  const closing = closed.body.data;
  for (const key of ['_id', 'date', 'openingCash', 'expectedCash', 'actualCash', 'shortage', 'excess', 'totalSales',
    'totalExpenses', 'supplierCashPayments', 'status', 'notes', 'closedBy', 'closedByName', 'createdAt', 'updatedAt']) {
    assert.ok(key in closing, key);
  }
  assert.deepEqual([closing.expectedCash, closing.customerCashRepayments, closing.shortage, closing.excess], [openingCash, 0, 0, 0]);
  assert.deepEqual([closing.customerMobileRepayments, closing.customerBankRepayments], [40, 60]);
  // The day's guard was written by both repayments and by the closing.
  assert.equal(await cashRevision(date), 3);
  const history = (await fx.api(users.admin).get('/api/cashbook/history')).body.data;
  assert.ok(history.length > 0 && history.every(entry => !('cashRevision' in entry)));

  // A closing stored before S0-3 has none of the repayment fields and reads 0 for each.
  await m.CashClosing.collection.insertOne({ date: '2026-10-01', openingCash: 0, expectedCash: 0, actualCash: 0, closedBy: users.admin._id, status: 'approved' });
  const closings = (await fx.api(users.admin).get('/api/cashbook/closings')).body.data;
  const older = closings.find(entry => entry.date === '2026-10-01');
  assert.deepEqual([older.customerCashRepayments, older.customerMobileRepayments, older.customerBankRepayments], [0, 0, 0]);
});

test('C13c a cash repayment counts once, in the UTC cashbook day it was recorded on, up to the last millisecond of that day; only recorded Cash ledger entries of that day count (S0-3)', async () => {
  const customer = await fx.seedCustomer({ creditBalance: 1000 });
  fx.setClock('2026-12-03T10:00:00.000Z');
  const first = await openToday();
  assert.equal((await repay(users.staff, customer, { amount: 10, paymentMethod: 'Cash' })).status, 201);
  assert.equal((await repay(users.staff, customer, { amount: 50, paymentMethod: 'Mobile Transfer' })).status, 201);
  fx.setClock('2026-12-03T23:59:59.999Z');
  const late = await repay(users.staff, customer, { amount: 3, paymentMethod: 'Cash' });
  assert.deepEqual([late.status, late.body.data.payment.cashDate], [201, '2026-12-03']);
  const firstClosing = (await closeToday(0)).body.data;
  assert.deepEqual([firstClosing.customerCashRepayments, firstClosing.expectedCash], [13, first.openingCash + 13]);

  fx.setClock('2026-12-04T00:00:00.000Z');
  const second = await openToday();
  const next = await repay(users.staff, customer, { amount: 7, paymentMethod: 'Cash' });
  assert.deepEqual([next.status, next.body.data.payment.cashDate], [201, '2026-12-04']);
  // Written straight to the collection, past the route: an entry that is no longer 'recorded' (the
  // future reversal) and a non-cash entry carrying a cash day. Neither may count.
  const other = await fx.seedCustomer({ creditBalance: 1000 });
  const synthetic = { customer: other._id, amount: 500, balanceBefore: 1000, balanceAfter: 500, recordedBy: users.admin._id, date: new Date(), cashDate: '2026-12-04' };
  await m.CustomerPayment.collection.insertMany([
    { _id: 'stage0-c13c-not-recorded', ...synthetic, paymentMethod: 'Cash', status: 'reversed' },
    { _id: 'stage0-c13c-mobile-with-cash-day', ...synthetic, paymentMethod: 'Mobile Transfer', status: 'recorded' }
  ]);
  assert.equal((await fx.api(users.admin).get('/api/cashbook/today')).body.data.customerCashRepayments, 7);
  const secondClosing = (await closeToday(0)).body.data;
  assert.deepEqual([secondClosing.customerCashRepayments, secondClosing.expectedCash], [7, second.openingCash + 7]);
  assert.equal((await m.CashClosing.findOne({ date: '2026-12-03' }).lean()).customerCashRepayments, 13); // unchanged
  assert.deepEqual(await paymentState(customer), { creditBalance: 930, payments: 4, audits: 4 });
});

test('C13d a cash repayment follows the cash supplier-payment day rules: with no cashbook today, a submitted closing or an approved day both are refused with 409 and nothing is recorded; mobile and bank repayments are still recorded (S0-3)', async () => {
  // A received purchase order with 100 due, for the cash supplier payments.
  fx.setClock('2026-12-05T10:00:00.000Z');
  const supplier = await fx.seedSupplier();
  const poItem = await fx.seedProduct({ price: 70, costPrice: 40, quantity: 0 });
  const order = await fx.api(users.admin).post('/api/purchase-orders',
    { supplierId: String(supplier._id), items: [{ productId: String(poItem._id), quantity: 2, unitCost: 50 }] });
  assert.equal(order.status, 201);
  const orderPath = `/api/purchase-orders/${order.body.data._id}`;
  assert.equal((await fx.api(users.admin).patch(`${orderPath}/order`)).status, 200);
  assert.equal((await fx.api(users.admin).patch(`${orderPath}/receive`)).status, 200);
  const customer = await fx.seedCustomer({ creditBalance: 100 });

  // The last column: how often a non-cash repayment writes the day's guard record. Every repayment
  // writes it, whatever the day's state; the closing is never written.
  const states = [
    ['no cashbook today', '2026-12-05', async () => {}, 'Mobile Transfer',
      'Open the cashbook for this date before recording a cash supplier payment.', CASH_DAY.notOpen, 1],
    ['closing submitted', '2026-12-06', async () => { await openToday(); assert.equal((await closeToday(0)).status, 200); }, 'Bank Transfer',
      'This cashbook day has a closing submitted or approved. Resolve the closing before recording another cash payment.', CASH_DAY.closingSubmitted, 1],
    ['day approved and closed', '2026-12-07', async () => { await openToday(); await closeAndApproveToday(0); }, 'Mobile Transfer',
      'This cashbook day is already closed. Record the payment through an approved adjustment workflow.', CASH_DAY.closed, 1]
  ];
  for (const [label, date, prepare, nonCash, supplierMessage, refusal, nonCashGuardWrites] of states) {
    fx.setClock(`${date}T10:00:00.000Z`);
    await prepare();
    const before = await paymentState(customer);
    const day = [await cashRevision(date), await m.CashClosing.findOne({ date }).lean()];

    const supplierPayment = await fx.api(users.admin).patch(`${orderPath}/pay`, { amount: 10, paymentMethod: 'Cash' });
    assert.deepEqual([supplierPayment.status, supplierPayment.body.message], [409, supplierMessage], label);
    const cash = await repay(users.staff, customer, { amount: 10, paymentMethod: 'Cash' });
    assert.deepEqual([cash.status, cash.body], [409, refusal], label);
    assert.deepEqual(await paymentState(customer), before, label);
    assert.deepEqual([await cashRevision(date), await m.CashClosing.findOne({ date }).lean()], day, label);

    const other = await repay(users.staff, customer, { amount: 5, paymentMethod: nonCash });
    assert.equal(other.status, 201, label);
    assert.deepEqual(await paymentState(customer),
      { creditBalance: before.creditBalance - 5, payments: before.payments + 1, audits: before.audits + 1 }, label);
    assert.deepEqual([await cashRevision(date), await m.CashClosing.findOne({ date }).lean()], [day[0] + nonCashGuardWrites, day[1]], label);
  }
});

test('C13e a repeated cash repayment counts once, and a retry after the closing was submitted still receives the recorded payment as a duplicate without changing the closing; a new cash repayment is refused (S0-3)', async () => {
  const date = '2026-12-08';
  fx.setClock(`${date}T10:00:00.000Z`);
  const { openingCash } = await openToday();
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  const body = { clientRequestId: 'stage0-c13e-cash-replay', amount: 20, paymentMethod: 'Cash' };
  const send = () => fx.api(users.staff).post(`/api/customers/${customer._id}/payments`, body);

  assert.equal((await send()).status, 201);
  const again = await send();
  assert.deepEqual([again.status, again.body.duplicate], [200, true]);
  const closing = (await closeToday(openingCash + 20)).body.data;
  assert.deepEqual([closing.customerCashRepayments, closing.expectedCash, closing.excess, closing.shortage], [20, openingCash + 20, 0, 0]);
  const stored = [await cashRevision(date), await m.CashClosing.findOne({ date }).lean()];

  const afterClosing = await send();
  assert.deepEqual([afterClosing.status, afterClosing.body.duplicate, afterClosing.body.data.payment.cashDate], [200, true, date]);
  const fresh = await repay(users.staff, customer, { amount: 20, paymentMethod: 'Cash' });
  assert.deepEqual([fresh.status, fresh.body], [409, CASH_DAY.closingSubmitted]);
  assert.deepEqual(await paymentState(customer), { creditBalance: 80, payments: 1, audits: 1 });
  assert.deepEqual([await cashRevision(date), await m.CashClosing.findOne({ date }).lean()], stored);
});

test('C13f concurrent cash repayments from different customers on one day each count exactly once; one the busy day could not take after three attempts gets 503 and records nothing (S0-3)', async () => {
  const date = '2026-12-09';
  fx.setClock(`${date}T10:00:00.000Z`);
  const { openingCash } = await openToday();
  const amounts = [11, 22.5, 33.25]; // exact in binary, so the expected sums are exact
  const customers = [];
  for (const amount of amounts) customers.push(await fx.seedCustomer({ creditBalance: 100 + amount }));

  const responses = await Promise.all(customers.map((customer, i) => repay(users.staff, customer, { amount: amounts[i], paymentMethod: 'Cash' })));
  let committed = 0;
  for (const [i, res] of responses.entries()) {
    assert.ok([201, 503].includes(res.status), `status ${res.status}`);
    const recorded = res.status === 201;
    if (recorded) committed += amounts[i];
    assert.deepEqual(await paymentState(customers[i]),
      recorded ? { creditBalance: 100, payments: 1, audits: 1 } : { creditBalance: 100 + amounts[i], payments: 0, audits: 0 });
  }
  assert.ok(committed > 0, 'at least one concurrent repayment commits');
  const closing = (await closeToday(0)).body.data;
  assert.deepEqual([closing.customerCashRepayments, closing.expectedCash], [committed, openingCash + committed]);
  assert.equal(closing.customerCashRepayments, await ledgerCash(date));
});

test('C13g a cash repayment that checked the open day just before a closing committed conflicts, is retried and refused, so the closing never misses it (S0-3, ADR-0001 A1)', { timeout: 60000 }, async t => {
  const date = '2026-12-10';
  fx.setClock(`${date}T10:00:00.000Z`);
  const { openingCash } = await openToday();
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  // Holds the repayment's balance write: by then its transaction has found the day open with no
  // closing, and has written nothing.
  const gate = holdFirstCall(t, m.Customer, 'findOneAndUpdate');
  const pending = await sendUntilHeld(gate, repay(users.staff, customer, { amount: 25, paymentMethod: 'Cash' }));

  const closed = await closeToday(openingCash);
  gate.release();
  const paid = await pending.response;

  assert.equal(closed.status, 200);
  assert.deepEqual([closed.body.data.customerCashRepayments, closed.body.data.expectedCash], [0, openingCash]);
  assert.deepEqual([paid.status, paid.body], [409, CASH_DAY.closingSubmitted]);
  assert.deepEqual(await paymentState(customer), { creditBalance: 100, payments: 0, audits: 0 });
  assert.equal((await m.CashClosing.findOne({ date }).lean()).customerCashRepayments, 0);
  assert.equal(await ledgerCash(date), 0);
});

test('C13h a closing that read the day\'s totals just before a cash repayment committed conflicts and is retried, so it counts the repayment (S0-3, ADR-0001 A1)', { timeout: 60000 }, async t => {
  const date = '2026-12-11';
  fx.setClock(`${date}T10:00:00.000Z`);
  const { openingCash } = await openToday();
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  // Holds the closing's write to the day's guard: by then its transaction has read the totals.
  const gate = holdFirstCall(t, m.CashDayGuard, 'findOneAndUpdate');
  const pending = await sendUntilHeld(gate, closeToday(openingCash + 25));

  const paid = await repay(users.staff, customer, { amount: 25, paymentMethod: 'Cash' }); // its write to the day is not held
  gate.release();
  const closed = await pending.response;

  assert.equal(paid.status, 201);
  const { customerCashRepayments, expectedCash, excess, shortage } = closed.body.data;
  assert.deepEqual([closed.status, customerCashRepayments, expectedCash, excess, shortage], [200, 25, openingCash + 25, 0, 0]);
  assert.equal(gate.calls(), 3); // the held write, the repayment's write, and the closing's retried write
  assert.equal(await m.AuditLog.countDocuments({ action: 'CASHBOOK_CLOSING_SUBMIT', entityId: closed.body.data._id }), 1);
});

test('C13i a closing and a cash repayment sent at the same moment never disagree: in every round the closing counts exactly the cash repayments that were recorded (S0-3)', { timeout: 120000 }, async () => {
  for (let round = 1; round <= 5; round += 1) {
    const date = `2026-12-${String(13 + round).padStart(2, '0')}`;
    fx.setClock(`${date}T10:00:00.000Z`);
    const { openingCash } = await openToday();
    const customer = await fx.seedCustomer({ creditBalance: 100 });

    const [closed, paid] = await Promise.all([closeToday(0), repay(users.staff, customer, { amount: 25, paymentMethod: 'Cash' })]);

    assert.equal(closed.status, 200, `round ${round}`);
    assert.ok([201, 409, 503].includes(paid.status), `round ${round}: status ${paid.status}`);
    if (paid.status === 409) assert.deepEqual(paid.body, CASH_DAY.closingSubmitted, `round ${round}`);
    const recorded = paid.status === 201 ? 25 : 0;
    const stored = await m.CashClosing.findOne({ date }).lean();
    assert.deepEqual([stored.customerCashRepayments, stored.expectedCash], [recorded, openingCash + recorded], `round ${round}`);
    assert.equal(await ledgerCash(date), recorded, `round ${round}`);
    assert.deepEqual(await paymentState(customer),
      recorded ? { creditBalance: 75, payments: 1, audits: 1 } : { creditBalance: 100, payments: 0, audits: 0 }, `round ${round}`);
  }
});

test('C13j a cash repayment and a closing each commit with their audit entry or not at all: when the audit write fails, both get the generic 500 and the balance, ledger, closing and day guard are unchanged; the same requests then succeed once (S0-3, ADR-0001 §12.4)', async t => {
  t.mock.method(console, 'error', () => {});
  const date = '2026-12-20';
  fx.setClock(`${date}T10:00:00.000Z`);
  const { openingCash } = await openToday();
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  const body = { clientRequestId: 'stage0-c13j-cash-repayment', amount: 15, paymentMethod: 'Cash' };
  const send = () => fx.api(users.staff).post(`/api/customers/${customer._id}/payments`, body);
  const db = m.AuditLog.db.db;
  let paid;
  let closed;
  await db.command({ collMod: 'auditlogs', validator: { $expr: { $eq: [1, 0] } }, validationLevel: 'strict', validationAction: 'error' });
  try {
    paid = await send();
    closed = await closeToday(openingCash);
  } finally {
    await db.command({ collMod: 'auditlogs', validator: {}, validationLevel: 'strict', validationAction: 'error' });
  }
  assert.deepEqual([paid.status, paid.body], [500, GENERIC_500]);
  assert.deepEqual([closed.status, closed.body], [500, GENERIC_500]);
  assert.deepEqual(await paymentState(customer), { creditBalance: 100, payments: 0, audits: 0 });
  assert.deepEqual([await m.CashClosing.countDocuments({ date }), await cashRevision(date)], [0, 0]);

  assert.equal((await send()).status, 201);
  const closing = (await closeToday(openingCash + 15)).body.data;
  assert.deepEqual([closing.customerCashRepayments, closing.expectedCash, closing.excess, closing.shortage], [15, openingCash + 15, 0, 0]);
  assert.equal(await cashRevision(date), 2);
  assert.equal(await m.AuditLog.countDocuments({ action: 'CASHBOOK_CLOSING_SUBMIT', entityId: closing._id }), 1);
});

// The three repayment totals of a snapshot, closing record or audit entry: [cash, mobile, bank].
const repaymentTotals = data => [data.customerCashRepayments, data.customerMobileRepayments, data.customerBankRepayments];

test('C13k cash, mobile and bank repayments are totalled separately in the live snapshot, the closing record, its response and its audit entry; mobile and bank repayments count by their UTC date, only recorded entries count, and expected cash includes cash only (S0-3)', async () => {
  const date = '2026-12-21';
  const customer = await fx.seedCustomer({ creditBalance: 1000 });
  fx.setClock(`${date}T10:00:00.000Z`);
  const { openingCash } = await openToday();
  for (const [amount, paymentMethod] of [[10, 'Cash'], [20, 'Mobile Transfer'], [2.5, 'Mobile Transfer'], [30, 'Bank Transfer']]) {
    assert.equal((await repay(users.staff, customer, { amount, paymentMethod })).status, 201, paymentMethod);
  }
  fx.setClock(`${date}T23:59:59.999Z`); // the day's last millisecond counts in the day
  assert.equal((await repay(users.staff, customer, { amount: 4, paymentMethod: 'Bank Transfer' })).status, 201);
  fx.setClock('2026-12-22T00:00:00.000Z'); // the next day's first millisecond does not
  assert.equal((await repay(users.staff, customer, { amount: 8, paymentMethod: 'Mobile Transfer' })).status, 201);
  // Written straight to the collection, past the route: mobile and bank entries of the day that are
  // no longer 'recorded' (the future reversal) never count.
  const other = await fx.seedCustomer({ creditBalance: 1000 });
  const synthetic = { customer: other._id, amount: 500, balanceBefore: 1000, balanceAfter: 500, recordedBy: users.admin._id,
    status: 'reversed', date: new Date(`${date}T12:00:00.000Z`) };
  await m.CustomerPayment.collection.insertMany([
    { _id: 'stage0-c13k-mobile-not-recorded', ...synthetic, paymentMethod: 'Mobile Transfer' },
    { _id: 'stage0-c13k-bank-not-recorded', ...synthetic, paymentMethod: 'Bank Transfer' }
  ]);

  fx.setClock(`${date}T23:59:59.999Z`);
  assert.deepEqual(repaymentTotals((await fx.api(users.admin).get('/api/cashbook/today')).body.data), [10, 22.5, 34]);
  const closed = await closeToday(openingCash + 10);
  assert.equal(closed.status, 200);
  const closing = closed.body.data;
  assert.deepEqual(repaymentTotals(closing), [10, 22.5, 34]);
  assert.deepEqual([closing.expectedCash, closing.excess, closing.shortage], [openingCash + 10, 0, 0]); // cash only
  assert.deepEqual(repaymentTotals(await m.CashClosing.findOne({ date }).lean()), [10, 22.5, 34]);
  const audit = await m.AuditLog.findOne({ action: 'CASHBOOK_CLOSING_SUBMIT', entityId: closing._id }).lean();
  assert.deepEqual([...repaymentTotals(audit.details), audit.details.expectedCash], [10, 22.5, 34, openingCash + 10]);

  // The next day reports its own mobile repayment only.
  fx.setClock('2026-12-22T10:00:00.000Z');
  await openToday();
  assert.deepEqual(repaymentTotals((await fx.api(users.admin).get('/api/cashbook/today')).body.data), [0, 8, 0]);
});

test('C13l a mobile or bank repayment recorded after the closing was submitted or approved is accepted and shown in the live totals, but never changes the stored closing, its audit entry or the day\'s cashbook; only the day\'s guard record is written (S0-3)', async () => {
  const customer = await fx.seedCustomer({ creditBalance: 1000 });
  const submittedDay = '2026-12-23';
  fx.setClock(`${submittedDay}T10:00:00.000Z`);
  await openToday();
  assert.equal((await repay(users.staff, customer, { amount: 15, paymentMethod: 'Mobile Transfer' })).status, 201);
  assert.equal((await closeToday(0)).status, 200);
  const stored = await m.CashClosing.findOne({ date: submittedDay }).lean();
  const storedAudit = await m.AuditLog.find({ action: 'CASHBOOK_CLOSING_SUBMIT', entityId: stored._id }).lean();
  assert.deepEqual(repaymentTotals(stored), [0, 15, 0]);

  for (const [amount, paymentMethod] of [[5, 'Mobile Transfer'], [7, 'Bank Transfer']]) {
    assert.equal((await repay(users.staff, customer, { amount, paymentMethod })).status, 201, `submitted: ${paymentMethod}`);
  }
  assert.deepEqual(repaymentTotals((await fx.api(users.admin).get('/api/cashbook/today')).body.data), [0, 20, 7]);
  assert.deepEqual(await m.CashClosing.findOne({ date: submittedDay }).lean(), stored);
  assert.deepEqual(await m.AuditLog.find({ action: 'CASHBOOK_CLOSING_SUBMIT', entityId: stored._id }).lean(), storedAudit);

  const approvedDay = '2026-12-24';
  fx.setClock(`${approvedDay}T10:00:00.000Z`);
  await openToday();
  assert.equal((await repay(users.staff, customer, { amount: 9, paymentMethod: 'Bank Transfer' })).status, 201);
  assert.deepEqual(repaymentTotals(await closeAndApproveToday(0)), [0, 0, 9]);
  const approvedStored = await m.CashClosing.findOne({ date: approvedDay }).lean();
  const approvedCashbook = await m.CashBook.findOne({ date: approvedDay }).lean();
  const revision = await cashRevision(approvedDay);
  for (const [amount, paymentMethod] of [[3, 'Mobile Transfer'], [4, 'Bank Transfer']]) {
    assert.equal((await repay(users.staff, customer, { amount, paymentMethod })).status, 201, `approved: ${paymentMethod}`);
  }
  assert.deepEqual(repaymentTotals((await fx.api(users.admin).get('/api/cashbook/today')).body.data), [0, 3, 13]);
  assert.deepEqual(await m.CashClosing.findOne({ date: approvedDay }).lean(), approvedStored);
  assert.deepEqual(await m.CashBook.findOne({ date: approvedDay }).lean(), approvedCashbook);
  assert.equal(await cashRevision(approvedDay), revision + 2);
  assert.deepEqual(await paymentState(customer), { creditBalance: 957, payments: 6, audits: 6 });
});

test('C13m a closing that read the day\'s totals just before a mobile repayment committed conflicts and is retried, so it reports the repayment; expected cash is unchanged (S0-3)', { timeout: 60000 }, async t => {
  const date = '2026-12-25';
  fx.setClock(`${date}T10:00:00.000Z`);
  const { openingCash } = await openToday();
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  // Holds the closing's write to the day's guard: by then its transaction has read the totals.
  const gate = holdFirstCall(t, m.CashDayGuard, 'findOneAndUpdate');
  const pending = await sendUntilHeld(gate, closeToday(openingCash));

  const paid = await repay(users.staff, customer, { amount: 25, paymentMethod: 'Mobile Transfer' }); // its write to the day is not held
  gate.release();
  const closed = await pending.response;

  assert.deepEqual([paid.status, closed.status], [201, 200]);
  assert.deepEqual(repaymentTotals(closed.body.data), [0, 25, 0]);
  assert.deepEqual([closed.body.data.expectedCash, closed.body.data.excess, closed.body.data.shortage], [openingCash, 0, 0]);
  assert.equal(gate.calls(), 3); // the held write, the repayment's write, and the closing's retried write
});

test('C13n a bank repayment that read the open day just before a closing committed conflicts, is retried and recorded after that closing, which stays exactly as submitted (S0-3)', { timeout: 60000 }, async t => {
  const date = '2026-12-26';
  fx.setClock(`${date}T10:00:00.000Z`);
  const { openingCash } = await openToday();
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  // Holds the repayment's balance write: by then its transaction has found the day open.
  const gate = holdFirstCall(t, m.Customer, 'findOneAndUpdate');
  const pending = await sendUntilHeld(gate, repay(users.staff, customer, { amount: 25, paymentMethod: 'Bank Transfer' }));

  const closed = await closeToday(openingCash);
  const stored = await m.CashClosing.findOne({ date }).lean();
  gate.release();
  const paid = await pending.response;

  assert.equal(closed.status, 200);
  assert.deepEqual(repaymentTotals(closed.body.data), [0, 0, 0]);
  assert.equal(paid.status, 201);
  assert.equal(gate.calls(), 2); // the held attempt conflicted on the day and was retried
  assert.deepEqual(await m.CashClosing.findOne({ date }).lean(), stored);
  assert.deepEqual(repaymentTotals((await fx.api(users.admin).get('/api/cashbook/today')).body.data), [0, 0, 25]);
  assert.deepEqual(await paymentState(customer), { creditBalance: 75, payments: 1, audits: 1 });
});

test('C13o concurrent cash, mobile and bank repayments on one open day each count once, in their own total; one the busy day could not take after three attempts gets 503 and records nothing (S0-3)', async () => {
  const date = '2026-12-27';
  fx.setClock(`${date}T10:00:00.000Z`);
  const { openingCash } = await openToday();
  const sent = [[11, 'Cash'], [22.5, 'Mobile Transfer'], [33.25, 'Bank Transfer'], [44, 'Mobile Transfer']]; // exact in binary
  const customers = [];
  for (const [amount] of sent) customers.push(await fx.seedCustomer({ creditBalance: 100 + amount }));

  const responses = await Promise.all(sent.map(([amount, paymentMethod], i) => repay(users.staff, customers[i], { amount, paymentMethod })));
  const committed = { Cash: 0, 'Mobile Transfer': 0, 'Bank Transfer': 0 };
  for (const [i, res] of responses.entries()) {
    const [amount, paymentMethod] = sent[i];
    assert.ok([201, 503].includes(res.status), `${paymentMethod}: status ${res.status}`);
    const recorded = res.status === 201;
    if (recorded) committed[paymentMethod] += amount;
    assert.deepEqual(await paymentState(customers[i]),
      recorded ? { creditBalance: 100, payments: 1, audits: 1 } : { creditBalance: 100 + amount, payments: 0, audits: 0 }, paymentMethod);
  }
  assert.ok(responses.some(res => res.status === 201), 'at least one concurrent repayment commits');
  const closing = (await closeToday(0)).body.data;
  assert.deepEqual(repaymentTotals(closing), [committed.Cash, committed['Mobile Transfer'], committed['Bank Transfer']]);
  assert.equal(closing.expectedCash, openingCash + committed.Cash);
});

// Scenarios A (mobile) and B (bank): a non-cash repayment starts while the day has no cashbook, and
// is held before its first write while the day is opened and a closing is submitted. Which of the
// two writes the day's guard record first decides the outcome, and both outcomes are forced here:
//  * closingFirst false: the closing is held before its guard write; the repayment writes the
//    guard and commits first, and the closing conflicts, is retried and counts it;
//  * closingFirst true: the closing writes the guard and commits first; the repayment conflicts,
//    is retried and recorded after the closing, which only the live totals then show.
const raceOnUnopenedDay = async (t, { date, paymentMethod, closingFirst }) => {
  fx.setClock(`${date}T10:00:00.000Z`);
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  const repaymentGate = holdFirstCall(t, m.Customer, 'findOneAndUpdate'); // the repayment's balance write
  const repayment = await sendUntilHeld(repaymentGate, repay(users.staff, customer, { amount: 25, paymentMethod }));
  // The repayment's transaction is under way, and the day still has no cashbook and no closing.
  assert.deepEqual([await m.CashBook.countDocuments({ date }), await m.CashClosing.countDocuments({ date })], [0, 0]);
  const { openingCash } = await openToday();

  if (closingFirst) {
    const closed = await closeToday(openingCash);
    const stored = {
      closing: await m.CashClosing.findOne({ date }).lean(),
      audit: await m.AuditLog.find({ action: 'CASHBOOK_CLOSING_SUBMIT', entityId: closed.body.data._id }).lean()
    };
    repaymentGate.release();
    return { customer, openingCash, closed, paid: await repayment.response, stored, repaymentGate };
  }
  const closingGate = holdFirstCall(t, m.CashDayGuard, 'findOneAndUpdate'); // the closing's guard write
  const closing = await sendUntilHeld(closingGate, closeToday(openingCash));
  repaymentGate.release();
  const paid = await repayment.response; // its guard write is not held
  closingGate.release();
  return { customer, openingCash, closed: await closing.response, paid, closingGate };
};
const ONLY = { 'Mobile Transfer': [0, 25, 0], 'Bank Transfer': [0, 0, 25] }; // [cash, mobile, bank]

for (const [id, scenario, paymentMethod, date] of [['C13p', 'A', 'Mobile Transfer', '2026-12-28'], ['C13q', 'B', 'Bank Transfer', '2026-12-29']]) {
  test(`${id} scenario ${scenario}: a ${paymentMethod} repayment that started while the day had no cashbook, and wrote the day's guard before the day's closing did, commits first and is counted in that closing; expected cash is unchanged (S0-3)`, { timeout: 60000 }, async t => {
    const { customer, openingCash, closed, paid, closingGate } = await raceOnUnopenedDay(t, { date, paymentMethod, closingFirst: false });

    assert.deepEqual([paid.status, closed.status], [201, 200]);
    assert.equal('cashDate' in paid.body.data.payment, false);
    assert.deepEqual(repaymentTotals(closed.body.data), ONLY[paymentMethod]);
    assert.deepEqual([closed.body.data.expectedCash, closed.body.data.excess, closed.body.data.shortage], [openingCash, 0, 0]);
    assert.equal(closingGate.calls(), 3); // the closing's held write, the repayment's write, the closing's retried write
    const audit = await m.AuditLog.findOne({ action: 'CASHBOOK_CLOSING_SUBMIT', entityId: closed.body.data._id }).lean();
    assert.deepEqual(repaymentTotals(audit.details), ONLY[paymentMethod]);
    assert.deepEqual(await paymentState(customer), { creditBalance: 75, payments: 1, audits: 1 });
    assert.equal(await cashRevision(date), 2); // the repayment's write and the closing's committed write
  });
}

for (const [id, scenario, paymentMethod, date] of [['C13r', 'A', 'Mobile Transfer', '2026-12-30'], ['C13s', 'B', 'Bank Transfer', '2026-12-31']]) {
  test(`${id} scenario ${scenario}: a ${paymentMethod} repayment that started while the day had no cashbook, while the day was opened and closed before it wrote the day's guard, conflicts, is retried and recorded after that closing; only the live totals show it, and the closing and its audit entry stay as submitted (S0-3)`, { timeout: 60000 }, async t => {
    const { customer, openingCash, closed, paid, stored, repaymentGate } = await raceOnUnopenedDay(t, { date, paymentMethod, closingFirst: true });

    assert.deepEqual([closed.status, paid.status], [200, 201]);
    assert.deepEqual([...repaymentTotals(closed.body.data), closed.body.data.expectedCash], [0, 0, 0, openingCash]);
    assert.equal(repaymentGate.calls(), 2); // the held attempt conflicted on the guard and was retried
    assert.deepEqual(await m.CashClosing.findOne({ date }).lean(), stored.closing);
    assert.deepEqual(await m.AuditLog.find({ action: 'CASHBOOK_CLOSING_SUBMIT', entityId: stored.closing._id }).lean(), stored.audit);
    assert.deepEqual(repaymentTotals((await fx.api(users.admin).get('/api/cashbook/today')).body.data), ONLY[paymentMethod]);
    assert.deepEqual(await paymentState(customer), { creditBalance: 75, payments: 1, audits: 1 });
    assert.equal(await cashRevision(date), 2); // the closing's write and the repayment's committed write
  });
}

test('C13t scenario D: mobile and bank repayments on a day with no cashbook are recorded at once and create only the day\'s guard record (no cashbook, no closing); a cash repayment is still refused, and once the day is opened its live totals and closing include them (S0-3)', async () => {
  const date = '2026-12-19';
  fx.setClock(`${date}T10:00:00.000Z`);
  const customer = await fx.seedCustomer({ creditBalance: 100 });
  const mobile = await repay(users.staff, customer, { amount: 12, paymentMethod: 'Mobile Transfer' });
  const bank = await repay(users.staff, customer, { amount: 8, paymentMethod: 'Bank Transfer' });

  assert.deepEqual([mobile.status, bank.status], [201, 201]);
  assert.deepEqual(await paymentState(customer), { creditBalance: 80, payments: 2, audits: 2 });
  assert.deepEqual([await m.CashBook.countDocuments({ date }), await m.CashClosing.countDocuments({ date }), await cashRevision(date)], [0, 0, 2]);
  const notOpen = (await fx.api(users.admin).get('/api/cashbook/today')).body;
  assert.deepEqual([notOpen.data, notOpen.code], [null, 'CASHBOOK_NOT_OPEN']);
  const cash = await repay(users.staff, customer, { amount: 5, paymentMethod: 'Cash' });
  assert.deepEqual([cash.status, cash.body, await cashRevision(date)], [409, CASH_DAY.notOpen, 2]);

  const { openingCash } = await openToday();
  assert.deepEqual(repaymentTotals((await fx.api(users.admin).get('/api/cashbook/today')).body.data), [0, 12, 8]);
  const closing = (await closeToday(openingCash)).body.data;
  assert.deepEqual([...repaymentTotals(closing), closing.expectedCash], [0, 12, 8, openingCash]);
});

test('C19 expenses dated on an approved day are accepted, changing its live and reported totals (changes at S0-3, T-6)', async () => {
  fx.setClock('2026-11-24T10:00:00.000Z');
  await openToday();
  await closeAndApproveToday(0);

  const sameDay = await fx.api(users.manager).post('/api/expenses',
    { title: 'Stage 0 same-day expense', amount: 25, category: 'Other' });
  // CHANGES at S0-3 (T-6): refused with 409 because the day is closed.
  assert.equal(sameDay.status, 201);
  const today = (await fx.api(users.admin).get('/api/cashbook/today')).body.data;
  assert.deepEqual([today.isClosed, today.liveExpenses], [true, 25]);
  const closings = (await fx.api(users.admin).get('/api/cashbook/closings')).body.data;
  assert.equal(closings.find(c => c.date === '2026-11-24').totalExpenses, 0); // the approved record is unchanged

  fx.setClock('2026-11-25T10:00:00.000Z');
  const backdated = await fx.api(users.manager).post('/api/expenses',
    { title: 'Stage 0 backdated expense', amount: 40, category: 'Other', date: '2026-11-24T09:00:00.000Z' });
  // CHANGES at S0-3 (T-6): refused with 409.
  assert.equal(backdated.status, 201);
  const daily = (await fx.api(users.admin).get('/api/reports/daily')).body.data;
  assert.equal(daily.expByDay.find(d => d._id === '2026-11-24').total, 65);
});

test('C20 an expense can be deleted from an approved day, changing the day after approval (changes at S0-3, T-6)', async () => {
  fx.setClock('2026-11-26T10:00:00.000Z');
  await openToday();
  const expense = await fx.api(users.manager).post('/api/expenses',
    { title: 'Stage 0 expense to delete', amount: 20, category: 'Other' });
  assert.equal(expense.status, 201);
  const approved = await closeAndApproveToday(0);
  assert.equal(approved.totalExpenses, 20);

  const res = await fx.api(users.manager).delete(`/api/expenses/${expense.body.data._id}`);

  // CHANGES at S0-3 (T-6): refused with 409; the expense and the approved closing stay as recorded.
  assert.equal(res.status, 200);
  assert.equal(await m.Expense.countDocuments({ _id: expense.body.data._id }), 0);
  assert.equal((await fx.api(users.admin).get('/api/cashbook/today')).body.data.liveExpenses, 0);
  assert.equal(await m.AuditLog.countDocuments({ action: 'EXPENSE_DELETE', entityId: expense.body.data._id }), 1);
  assert.equal((await m.CashClosing.findOne({ date: '2026-11-26' })).totalExpenses, 20);
});

test('C22 partly paid Cash invoice (sales value 100, received 40, owed 60): expected cash uses 100 today; after S0-3 (S0-D) expected drawer cash is 40 and the sales value stays 100', async () => {
  fx.setClock('2026-12-01T10:00:00.000Z');
  await m.CashBook.create({ date: '2026-11-30', openingCash: 0, closingCash: 0, isClosed: true });
  assert.equal((await openToday()).openingCash, 0);
  const product = await fx.seedProduct({ price: 100, costPrice: 60, quantity: 5 });
  const customer = await fx.seedCustomer();
  // A direct API request: the current POS never sends amountPaid online and always sends
  // cashReceived for Cash, so it cannot create this invoice itself.
  const sale = { ...fx.posSale({ lines: [{ product, quantity: 1 }], paymentMethod: 'Cash', customer }), amountPaid: 40 };
  delete sale.cashReceived;

  const created = await fx.api(users.staff).post('/api/invoices', sale);

  // Stays: the invoice records sales value 100, cash received 40 and balance owed 60. The 60 is added
  // to the customer's balance: it is owed, not drawer cash.
  assert.equal(created.status, 201);
  const { grandTotal, amountPaid, balanceDue, paymentStatus } = created.body.data;
  assert.deepEqual({ grandTotal, amountPaid, balanceDue, paymentStatus },
    { grandTotal: 100, amountPaid: 40, balanceDue: 60, paymentStatus: 'partial' });
  assert.equal((await m.Customer.findById(customer._id)).creditBalance, 60);

  // Stays: livesCashSales (GET /api/cashbook/today, shown as "Cash sales" on the cash-closing page)
  // is the sales value of Cash invoices.
  assert.equal((await fx.api(users.admin).get('/api/cashbook/today')).body.data.livesCashSales, 100);

  const closed = await fx.api(users.admin).post('/api/cashbook/close', { actualCash: 40 });

  assert.equal(closed.status, 200);
  const closing = closed.body.data;
  // Stays: totalSales on the closing record is the sales value of Cash invoices.
  assert.equal(closing.totalSales, 100);
  // Today the closing has no figure for cash actually received, so expected cash uses the sales value.
  // CHANGES at S0-3 (S0-D): the closing and the live snapshot also report the 40 actually received, in
  // a separate field named in that commit, and expected drawer cash uses it: expectedCash 40
  // (opening 0 + 40 received), shortage 0 and excess 0 for a count of 40. The shared money
  // calculations in shared/invoiceCalculations.mjs do not change.
  assert.deepEqual(Object.keys(closing).filter(key => /receiv/i.test(key)), []);
  assert.deepEqual([closing.expectedCash, closing.shortage, closing.excess], [100, 60, 0]);
});
