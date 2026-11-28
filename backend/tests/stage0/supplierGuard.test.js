'use strict';
// Stage 0, C17 – supplier debt and deletion protection, and the supplier write guard
// (utils/supplierGuard.js). The rules were approved by the owner on 26 November 2026:
//  * SG1–SG3    the supplier profile update: the six profile fields only, before/after audit,
//               refusals that change and audit nothing, and an audit failure that rolls back;
//  * SG2b–SG2e  non-string primitive values, added in the C17 final review of 28 November 2026: the
//               string-only check alone refuses numbers, booleans, and null in an optional field
//               (SG2b–SG2d, guard regressions); null for the required name is also refused by
//               Mongoose's validation (SG2e, a validation test, not a guard regression);
//  * SG4–SG8    supplier deletion: admin only and soft, refused while the debt rounded to cents is
//               above zero (checked first) or while any order is draft, ordered, received or
//               partial; a repeat gets 404; reports keep a deleted supplier's debt; a stored balance
//               that is missing or not a finite, non-negative number stops it with the generic 500;
//  * SG5b       F-1, Option A, approved by the owner: receiving an order with nothing left to pay
//               makes it paid, with no payment, cash movement or SUPPLIER_PAYMENT, so on its own it
//               no longer blocks the deletion; an order with 0.01 due is received as before;
//  * SG5c       F-1's boundary, approved on 28 November 2026: a seeded order that is overpaid, even by
//               less than half a cent, or whose stored figures are missing, null, non-numeric,
//               non-finite or below 0 is never settled on receipt, and nothing is paid;
//  * SG5d–SG5f  F-1, supplemental cases approved on 28 November 2026: each half of the balance check,
//               and the raw stored grandTotal, keeps an inconsistent order from being settled on its own;
//  * SG9–SG10   suppliers deleted before C17 (when deletion had no checks): their obligations stay
//               receivable and payable, their drafts cannot be ordered but can be moved;
//  * SG11–SG12  the guard: never in a response, never settable, no updatedAt change, transaction-only;
//  * SG13–SG15  atomicity and refusal order of purchase-order create and edit;
//  * SG16–SG18  deterministic races, each pair in both orders, using hold points;
//  * SG19–SG23  unsynchronized races, 25 rounds each, checked against invariants;
//  * SG24       a draft of a deleted supplier can still be deleted (last: it removes an order).
// All data is synthetic, on the harness's in-memory MongoDB replica set.

const harness = require('../helpers/harness'); // must be first: applies isolation guards

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const mongoose = require('mongoose');
const fx = require('./fixtures');

let m;
let users;
let guard;
let tx;
let money;

// Application modules load after startSuite() freezes the clock, as in the other Stage 0 files.
test.before(async () => {
  m = await fx.startSuite();
  users = await fx.createUsers();
  guard = require(path.join(harness.BACKEND_ROOT, 'utils', 'supplierGuard'));
  tx = require(path.join(harness.BACKEND_ROOT, 'utils', 'transactions'));
  money = require(path.join(harness.BACKEND_ROOT, 'utils', 'purchaseOrderValidation'));
});
test.after(fx.stopSuite);

const PROTECTED = {
  success: false,
  message: "Only a supplier's name, phone, email, address, company and notes can be updated here.",
  code: 'SUPPLIER_PROTECTED_FIELDS'
};
const NOT_FOUND = { success: false, message: 'Supplier not found.' };
const HAS_DEBT = { success: false, message: 'This supplier still has an unpaid balance. Settle it before deleting the supplier.' };
const HAS_OPEN_ORDERS = {
  success: false,
  message: 'This supplier has open purchase orders. Receive and pay them, or delete unpaid drafts, before deleting the supplier.'
};
const DELETED = { success: true, message: 'Supplier deleted.' };
const BUSY = { success: false, message: 'The system is busy. Please try again.' };
const GENERIC_500 = { success: false, message: 'Something went wrong. Check the result before trying again.' };
const OPEN = ['draft', 'ordered', 'received', 'partial'];
const ROUNDS = 25;

const admin = () => fx.api(users.admin);
const supplierPath = supplier => `/api/suppliers/${supplier._id}`;
const orderPath = order => `/api/purchase-orders/${order._id}`;

// The complete stored supplier, including the guard counter that no response contains.
const storedSupplier = supplier => m.Supplier.findById(supplier._id).select('+relationRevision').lean();
const revisionOf = async supplier => (await storedSupplier(supplier))?.relationRevision ?? 0;
const storedOrder = order => m.PurchaseOrder.findById(order._id).lean();
const auditCount = (action, entityId) => m.AuditLog.countDocuments({ action, entityId: String(entityId) });
const actionCount = action => m.AuditLog.countDocuments({ action });
const openOrdersOf = supplier => m.PurchaseOrder.countDocuments({ supplier: supplier._id, status: { $in: OPEN } });

let orderProduct;
const productForOrders = async () => {
  orderProduct ??= await fx.seedProduct({ price: 25, costPrice: 10, quantity: 0 });
  return orderProduct;
};
const orderBody = async (supplier, fields = {}) => ({
  supplierId: String(supplier._id),
  items: [{ productId: String((await productForOrders())._id), quantity: 2, unitCost: 10 }], // 20
  ...fields
});
const postOrder = async (supplier, fields) => admin().post('/api/purchase-orders', await orderBody(supplier, fields));
const createDraft = async supplier => {
  const res = await postOrder(supplier);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
};
const markOrdered = async order => {
  const res = await admin().patch(`${orderPath(order)}/order`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
};
const receive = async order => {
  const res = await admin().patch(`${orderPath(order)}/receive`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
};
const payByBank = (order, amount) => admin().patch(`${orderPath(order)}/pay`,
  { amount, paymentMethod: 'Bank Transfer', reference: 'STAGE0-C17' });
// A deletion made before C17, when DELETE had no checks: the flag is set directly in the database.
const deleteBeforeC17 = supplier => m.Supplier.updateOne({ _id: supplier._id }, { $set: { isDeleted: true } });
// An order in any status, written through the model, for a status the API reaches only with debt.
const seedOrder = async (supplier, status) => {
  const product = await productForOrders();
  const paidSoFar = { paid: 20, partial: 5 }[status] ?? 0;
  return m.PurchaseOrder.create({
    supplier: supplier._id,
    supplierName: supplier.name,
    items: [{ product: product._id, productName: product.name, quantity: 2, unitCost: 10, lineTotal: 20 }],
    subtotal: 20,
    discount: 0,
    grandTotal: 20,
    amountPaid: paidSoFar,
    balanceDue: 20 - paidSoFar,
    status,
    note: '',
    createdBy: users.admin._id
  });
};

// Fails, rather than hangs, when a request does not finish in time.
const within = async (promise, label, ms = 20000) => {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not finish within ${ms} ms.`)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
};

// Holds the first call of target[method] until release(); `reached` resolves when that call
// arrives, before it runs. Later calls, from another request or the held transaction's retry, run
// normally. node:test restores the method when the test ends. (The same pattern as
// cashbook.characterization.test.js, copied so that file stays unchanged.)
const holdFirstCall = (t, target, method) => {
  const original = target[method];
  let release;
  let arrive;
  const released = new Promise(resolve => { release = resolve; });
  const reached = new Promise(resolve => { arrive = resolve; });
  let calls = 0;
  t.mock.method(target, method, async function held(...args) {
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
  const first = await within(
    Promise.race([gate.reached.then(() => 'held'), response.then(res => `finished with ${res.status}`)]),
    'reaching the hold point');
  assert.equal(first, 'held');
  return { response };
};

// Captures console.error and returns its JSON lines.
const captureLines = t => {
  const consoleError = t.mock.method(console, 'error', () => {});
  return () => consoleError.mock.calls
    .map(call => { try { return JSON.parse(call.arguments.join(' ')); } catch { return null; } })
    .filter(line => line !== null && typeof line === 'object');
};
const exhaustedLines = lines => lines().filter(line =>
  line.event === 'transaction.failed' && line.code === 'TRANSACTION_RETRY_EXHAUSTED');

// ── Profile update ──────────────────────────────────────────────────────────────────────────────

test('SG1 admins and managers update the six profile fields; SUPPLIER_UPDATE records before/after values of the changed fields only; staff get 403; a missing or deleted supplier gets 404 (C17)', async () => {
  const supplier = await fx.seedSupplier({ phone: '0911000001', company: 'Old company', debtBalance: 40 });
  const res = await admin().put(supplierPath(supplier), {
    name: 'C17 supplier renamed',
    phone: '0911000002',
    email: 'Orders@Example.Invalid',
    address: 'Konyo-Konyo market, stall 7',
    company: 'New company',
    notes: 'Delivers on Mondays'
  });
  assert.equal(res.status, 200);
  const { name, phone, email, address, company, notes, debtBalance, isDeleted } = res.body.data;
  assert.deepEqual({ name, phone, email, address, company, notes, debtBalance, isDeleted }, {
    name: 'C17 supplier renamed', phone: '0911000002', email: 'orders@example.invalid',
    address: 'Konyo-Konyo market, stall 7', company: 'New company', notes: 'Delivers on Mondays',
    debtBalance: 40, isDeleted: false
  });
  const first = await m.AuditLog.find({ action: 'SUPPLIER_UPDATE', entityId: String(supplier._id) }).lean();
  assert.equal(first.length, 1);
  assert.equal(String(first[0].user), String(users.admin._id));
  assert.deepEqual(first[0].details, {
    before: { name: supplier.name, phone: '0911000001', email: null, address: null, company: 'Old company', notes: null },
    after: {
      name: 'C17 supplier renamed', phone: '0911000002', email: 'orders@example.invalid',
      address: 'Konyo-Konyo market, stall 7', company: 'New company', notes: 'Delivers on Mondays'
    }
  });

  // A manager: one unchanged field (phone) and one changed field (notes).
  const managerRes = await fx.api(users.manager).put(supplierPath(supplier), { phone: '0911000002', notes: 'Delivers on Tuesdays' });
  assert.equal(managerRes.status, 200);
  const entries = await m.AuditLog.find({ action: 'SUPPLIER_UPDATE', entityId: String(supplier._id) }).sort({ _id: 1 }).lean();
  assert.equal(entries.length, 2);
  assert.equal(String(entries[1].user), String(users.manager._id));
  assert.deepEqual(entries[1].details, { before: { notes: 'Delivers on Mondays' }, after: { notes: 'Delivers on Tuesdays' } });

  // Staff: 403 before anything is read or written.
  const before = await storedSupplier(supplier);
  assert.equal((await fx.api(users.staff).put(supplierPath(supplier), { notes: 'Staff note' })).status, 403);
  assert.deepEqual(await storedSupplier(supplier), before);

  // Missing or deleted: 404, nothing written, nothing audited.
  const missing = await admin().put(`/api/suppliers/${fx.objectId()}`, { notes: 'Nobody' });
  assert.deepEqual([missing.status, missing.body], [404, NOT_FOUND]);
  const gone = await fx.seedSupplier();
  await deleteBeforeC17(gone);
  const goneBefore = await storedSupplier(gone);
  const deleted = await admin().put(supplierPath(gone), { notes: 'Deleted' });
  assert.deepEqual([deleted.status, deleted.body], [404, NOT_FOUND]);
  assert.deepEqual(await storedSupplier(gone), goneBefore);
  assert.equal(await auditCount('SUPPLIER_UPDATE', gone._id), 0);
  assert.equal(await auditCount('SUPPLIER_UPDATE', supplier._id), 2);
});

test('SG2 every protected or unexpected field, operator, pipeline, non-string value, empty or malformed body is refused for admins and managers: 400 SUPPLIER_PROTECTED_FIELDS, the whole supplier document unchanged, no SUPPLIER_UPDATE (C17)', async () => {
  const supplier = await fx.seedSupplier({ debtBalance: 300, phone: '0911000020' });
  await createDraft(supplier); // the claim gives the supplier a stored relationRevision
  const before = await storedSupplier(supplier);
  assert.equal(before.relationRevision, 1);

  const refused = [
    ['debtBalance', { debtBalance: 0 }],
    ['isDeleted', { isDeleted: true }],
    ['addedBy', { addedBy: fx.objectId() }],
    ['createdAt', { createdAt: '2020-01-01T00:00:00.000Z' }],
    ['updatedAt', { updatedAt: '2020-01-01T00:00:00.000Z' }],
    ['_id', { _id: fx.objectId() }],
    ['__v', { __v: 7 }],
    ['relationRevision', { relationRevision: 99 }],
    ['$set operator', { $set: { debtBalance: 0 } }],
    ['$inc operator', { $inc: { debtBalance: -300 } }],
    ['$unset operator', { $unset: { isDeleted: 1 } }],
    ['$rename operator', { $rename: { name: 'company' } }],
    ['$setOnInsert operator', { $setOnInsert: { name: 'Inserted' } }],
    ['profile field with a protected field', { name: 'Mixed', debtBalance: 0 }],
    ['profile field with an operator', { notes: 'Mixed', $set: { isDeleted: true } }],
    ['profile field with relationRevision', { phone: '0911000021', relationRevision: 0 }],
    ['operator in a value', { name: { $gt: '' } }],
    ['object value', { notes: { text: 'Nested' } }],
    ['array value', { notes: ['a', 'b'] }],
    ['number value', { phone: 911000022 }],
    ['boolean value', { company: true }],
    ['null value', { notes: null }],
    ['update pipeline', [{ $set: { debtBalance: 0 } }]],
    ['array body', ['name']],
    ['empty update', {}],
    ['unknown field', { website: 'https://example.invalid' }],
    ['__proto__ field', JSON.parse('{"__proto__": {"isDeleted": true}, "name": "Prototype"}')],
    ['form-encoded protected field', 'debtBalance=0'],
    ['form-encoded operator', '$set[isDeleted]=true']
  ];
  for (const role of ['admin', 'manager']) {
    for (const [label, body] of refused) {
      const res = await fx.api(users[role]).put(supplierPath(supplier), body);
      assert.deepEqual([res.status, res.body], [400, PROTECTED], `${role}: ${label}`);
      assert.deepEqual(await storedSupplier(supplier), before, `${role}: ${label}`);
    }
    // A JSON body that is not an object or an array is refused by the JSON parser (400).
    for (const raw of ['"debtBalance"', '0', 'null']) {
      const res = await fx.api(users[role]).put(supplierPath(supplier), raw).type('json');
      assert.equal(res.status, 400, `${role}: JSON ${raw}`);
      assert.deepEqual(await storedSupplier(supplier), before, `${role}: JSON ${raw}`);
    }
  }
  assert.equal(await auditCount('SUPPLIER_UPDATE', supplier._id), 0);
});

// ── Profile update: non-string primitive values (C17 final review, 28 November 2026) ────────────
// Mongoose casts a number or a boolean sent for a String field to text ("12345", "true"), and
// stores null in a field that isn't required: the update is a $set with runValidators, and only
// name is required (models/Supplier.js). For those values the route's string-only check is the only
// protection, so SG2b–SG2d are regression tests for that check. null for the required name is also
// refused by Mongoose's required validator, so SG2e is a validation test, not a guard regression.
//
// Each case uses its own supplier, so no case can affect another. Every case's response, stored
// supplier and SUPPLIER_UPDATE count are compared at once, and a failure names every case that
// differs from the guard's refusal.
const refusedOneByOne = async cases => {
  const observed = [];
  const expected = [];
  for (const role of ['admin', 'manager']) {
    for (const [field, value] of cases) {
      const label = `${role}: ${field} ${JSON.stringify(value)}`;
      const supplier = await fx.seedSupplier({
        phone: '0911000040', email: 'stage0-supplier@example.invalid', address: 'Konyo-Konyo Market',
        company: 'Stage 0 company', notes: 'Stage 0 notes'
      });
      const before = await storedSupplier(supplier);
      const res = await fx.api(users[role]).put(supplierPath(supplier), { [field]: value });
      observed.push({
        label, status: res.status, body: res.body,
        stored: await storedSupplier(supplier), updates: await auditCount('SUPPLIER_UPDATE', supplier._id)
      });
      expected.push({ label, status: 400, body: PROTECTED, stored: before, updates: 0 });
    }
  }
  const outcome = o => o.body?.code ?? o.body?.message ?? `success: ${o.body?.success}`;
  const differences = observed.flatMap((o, i) => (isDeepStrictEqual(o, expected[i]) ? [] : [
    `${o.label} -> ${o.status} ${outcome(o)}, stored supplier ` +
    `${isDeepStrictEqual(o.stored, expected[i].stored) ? 'unchanged' : 'changed'}, ${o.updates} SUPPLIER_UPDATE`
  ]));
  assert.deepEqual(observed, expected, `not the guard's refusal: ${differences.join('; ')}`);
};

test('SG2b guard regression: a number in any of the six profile fields, which Mongoose would store as text, is refused by the string-only check: 400 SUPPLIER_PROTECTED_FIELDS, the supplier unchanged and no SUPPLIER_UPDATE, for admins and managers (C17)', async () => {
  await refusedOneByOne([
    ['name', 12345], ['phone', 911000041], ['email', 0], ['address', -7], ['company', 1.5], ['notes', 100]
  ]);
});

test('SG2c guard regression: true or false in any of the six profile fields, which Mongoose would store as "true" or "false", is refused by the string-only check: 400 SUPPLIER_PROTECTED_FIELDS, the supplier unchanged and no SUPPLIER_UPDATE, for admins and managers (C17)', async () => {
  await refusedOneByOne([
    ['name', true], ['phone', false], ['email', true], ['address', false], ['company', true], ['notes', false]
  ]);
});

test('SG2d guard regression: null in any of the five optional profile fields, which Mongoose would store, is refused by the string-only check: 400 SUPPLIER_PROTECTED_FIELDS, the supplier unchanged and no SUPPLIER_UPDATE, for admins and managers (C17)', async () => {
  await refusedOneByOne([['phone', null], ['email', null], ['address', null], ['company', null], ['notes', null]]);
});

test('SG2e validation test, not a guard regression: null for the required name is refused with 400 SUPPLIER_PROTECTED_FIELDS, the supplier unchanged and no SUPPLIER_UPDATE; without the string-only check, Mongoose\'s required validator would refuse it too (C17)', async () => {
  // The guard refuses it first, so its body is the one expected. This test doesn't show that the
  // guard is needed for this value.
  await refusedOneByOne([['name', null]]);
});

test('SG3 when the SUPPLIER_UPDATE write fails, the profile update rolls back: generic 500, the supplier unchanged and no entry; the same request then succeeds once (C17, ADR-0001 §12.5)', async t => {
  captureLines(t);
  const supplier = await fx.seedSupplier({ phone: '0911000030' });
  const before = await storedSupplier(supplier);
  const failing = t.mock.method(m.AuditLog, 'create', async () => { throw new Error('Injected audit failure.'); });
  const res = await admin().put(supplierPath(supplier), { phone: '0911000031', notes: 'Rolled back' });
  assert.deepEqual([res.status, res.body], [500, GENERIC_500]);
  assert.deepEqual(await storedSupplier(supplier), before);
  failing.mock.restore();
  assert.equal(await auditCount('SUPPLIER_UPDATE', supplier._id), 0);

  const retried = await admin().put(supplierPath(supplier), { phone: '0911000031', notes: 'Rolled back' });
  assert.equal(retried.status, 200);
  assert.equal((await storedSupplier(supplier)).phone, '0911000031');
  assert.equal(await auditCount('SUPPLIER_UPDATE', supplier._id), 1);
});

// ── Deletion ────────────────────────────────────────────────────────────────────────────────────

test('SG4 an admin soft-deletes a supplier with no debt and no open orders once: 200 and one SUPPLIER_DELETE; a repeat gets 404 with no second entry; managers and staff get 403; an unknown supplier gets 404 (C17)', async () => {
  const supplier = await fx.seedSupplier();
  for (const role of ['manager', 'staff']) {
    assert.equal((await fx.api(users[role]).delete(supplierPath(supplier))).status, 403, role);
  }
  assert.deepEqual(await storedSupplier(supplier), await m.Supplier.findById(supplier._id).lean());
  assert.equal((await storedSupplier(supplier)).isDeleted, false);

  const res = await admin().delete(supplierPath(supplier));
  assert.deepEqual([res.status, res.body], [200, DELETED]);
  const stored = await storedSupplier(supplier);
  assert.equal(stored.isDeleted, true); // soft: the document stays
  assert.equal(stored.relationRevision, 1);
  assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), 1);
  assert.equal((await admin().get(supplierPath(supplier))).status, 404);

  const repeat = await admin().delete(supplierPath(supplier));
  assert.deepEqual([repeat.status, repeat.body], [404, NOT_FOUND]);
  assert.deepEqual(await storedSupplier(supplier), stored);
  assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), 1);

  const unknown = await admin().delete(`/api/suppliers/${fx.objectId()}`);
  assert.deepEqual([unknown.status, unknown.body], [404, NOT_FOUND]);
});

test('SG5 each open order status (draft, ordered, received, partial) blocks the deletion with the open-orders 409 and changes nothing, claim included; a paid order does not block it; moving the last draft away unblocks it (C17)', async () => {
  for (const status of OPEN) {
    const supplier = await fx.seedSupplier();
    await seedOrder(supplier, status);
    const before = await storedSupplier(supplier);
    const res = await admin().delete(supplierPath(supplier));
    assert.deepEqual([res.status, res.body], [409, HAS_OPEN_ORDERS], status);
    assert.deepEqual(await storedSupplier(supplier), before, status); // the claim rolled back too
    assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), 0, status);
  }

  // A fully paid order with a zero balance is history: it stays, linked, and does not block.
  const settled = await fx.seedSupplier();
  const paid = await seedOrder(settled, 'paid');
  const res = await admin().delete(supplierPath(settled));
  assert.deepEqual([res.status, res.body], [200, DELETED]);
  assert.equal(String((await storedOrder(paid)).supplier), String(settled._id));
  const view = await admin().get(orderPath(paid));
  assert.equal(view.body.data.supplier.name, settled.name);

  // The last draft moved to another supplier: the deletion goes through.
  const moving = await fx.seedSupplier();
  const other = await fx.seedSupplier();
  const draft = await createDraft(moving);
  assert.deepEqual((await admin().delete(supplierPath(moving))).body, HAS_OPEN_ORDERS);
  assert.equal((await admin().put(orderPath(draft), { supplierId: String(other._id) })).status, 200);
  assert.deepEqual((await admin().delete(supplierPath(moving))).body, DELETED);
});

test('SG5b an order with nothing to pay (zero unit costs, or a discount of the whole subtotal) becomes paid when received, without a payment: amountPaid and balanceDue stay 0, no payment record, cashbook movement or SUPPLIER_PAYMENT, stock received as usual, and that order alone no longer blocks the supplier\'s deletion; with 0.01 due, receiving is unchanged (C17 F-1, Option A)', async () => {
  // Today's cashbook is open, so its live figures, cash supplier payments included, can be compared.
  const opened = await admin().post('/api/cashbook/open');
  assert.ok([200, 201].includes(opened.status), JSON.stringify(opened.body));
  const cashState = async () => ({
    today: (await admin().get('/api/cashbook/today')).body,
    cashBooks: await m.CashBook.find().sort({ date: 1 }).lean(),
    closings: await m.CashClosing.find().sort({ _id: 1 }).lean(),
    guards: await m.CashDayGuard.find().sort({ _id: 1 }).lean()
  });
  const amounts = po => ({
    subtotal: po.subtotal, discount: po.discount, grandTotal: po.grandTotal, amountPaid: po.amountPaid, balanceDue: po.balanceDue
  });
  const stocked = quantity => fx.seedProduct({ price: 25, costPrice: 10, quantity });

  // Orders the lines from a new supplier, marks the order ordered and receives it. Checks what
  // receiving keeps, whatever the balance: the amounts, no payment record, the stock, supplier debt
  // growing by exactly the balance due, the cashbook, and one audit entry (PURCHASE_ORDER_RECEIVE).
  const orderAndReceive = async (label, lines, discount, expected) => {
    const supplier = await fx.seedSupplier();
    const created = await postOrder(supplier, {
      items: lines.map(({ product, quantity, unitCost }) => ({ productId: String(product._id), quantity, unitCost })),
      discount
    });
    assert.equal(created.status, 201, `${label}: ${JSON.stringify(created.body)}`);
    assert.deepEqual(amounts(created.body.data), expected, label);
    const order = await markOrdered(created.body.data);
    // Ordered, the order is open: on its own it blocks the deletion, which changes nothing.
    const blocked = await admin().delete(supplierPath(supplier));
    assert.deepEqual([blocked.status, blocked.body], [409, HAS_OPEN_ORDERS], label);

    const cashBefore = await cashState();
    assert.ok(cashBefore.today.data, `${label}: today's cashbook is open`);
    const audits = await m.AuditLog.countDocuments();
    const paymentAudits = await actionCount('SUPPLIER_PAYMENT');

    const res = await admin().patch(`${orderPath(order)}/receive`);
    assert.deepEqual([res.status, res.body.success], [200, true], `${label}: ${JSON.stringify(res.body)}`);
    const stored = await storedOrder(order);
    for (const po of [res.body.data, stored]) {
      assert.deepEqual(amounts(po), expected, label);
      assert.deepEqual(po.payments, [], label); // no supplier payment record
    }
    assert.deepEqual(stored.receivedAt, new Date(), label);
    // Each line's quantity is added to its product, with one purchase movement.
    for (const { product, quantity } of lines) {
      const movements = await m.StockMovement.find({ product: product._id }).lean();
      assert.deepEqual(movements.map(mv => [mv.type, mv.quantity, mv.before, mv.after, mv.reference, String(mv.performedBy)]),
        [['purchase', quantity, product.quantity, product.quantity + quantity, order.poNumber, String(users.admin._id)]], label);
      assert.equal((await m.Product.findById(product._id).lean()).quantity, product.quantity + quantity, label);
    }
    assert.equal((await storedSupplier(supplier)).debtBalance, expected.balanceDue, label);
    assert.deepEqual(await cashState(), cashBefore, label); // no cashbook movement
    assert.equal(await m.AuditLog.countDocuments(), audits + 1, label);
    assert.equal(await auditCount('PURCHASE_ORDER_RECEIVE', order._id), 1, label);
    assert.equal(await actionCount('SUPPLIER_PAYMENT'), paymentAudits, label); // no false payment entry
    return { supplier, order, res, stored };
  };

  // Unchanged by F-1: with 0.01 due, the order stays received, the cent becomes supplier debt and
  // blocks the deletion (debt first), and only a recorded payment closes the order.
  const cent = await orderAndReceive('0.01 due', [{ product: await stocked(4), quantity: 2, unitCost: 10 }], 19.99,
    { subtotal: 20, discount: 19.99, grandTotal: 0.01, amountPaid: 0, balanceDue: 0.01 });
  assert.deepEqual([cent.res.body.data.status, cent.stored.status], ['received', 'received'], '0.01 due');
  const owed = await admin().delete(supplierPath(cent.supplier));
  assert.deepEqual([owed.status, owed.body], [409, HAS_DEBT], '0.01 due');
  const settled = await payByBank(cent.order, 0.01);
  assert.deepEqual([settled.status, settled.body.data.status, settled.body.data.balanceDue], [200, 'paid', 0], '0.01 due');
  assert.equal(await auditCount('SUPPLIER_PAYMENT', cent.order._id), 1, '0.01 due');
  assert.deepEqual((await admin().delete(supplierPath(cent.supplier))).body, DELETED, '0.01 due');

  // The two ways the API accepts an order with nothing to pay.
  const nothingDue = [
    ['zero unit costs', [{ product: await stocked(4), quantity: 3, unitCost: 0 }, { product: await stocked(0), quantity: 1, unitCost: 0 }], 0,
      { subtotal: 0, discount: 0, grandTotal: 0, amountPaid: 0, balanceDue: 0 }],
    ['a discount of the whole subtotal', [{ product: await stocked(4), quantity: 2, unitCost: 10 }], 20,
      { subtotal: 20, discount: 20, grandTotal: 0, amountPaid: 0, balanceDue: 0 }]
  ];
  for (const [label, lines, discount, expected] of nothingDue) {
    const { supplier, order, res, stored } = await orderAndReceive(label, lines, discount, expected);
    // F-1 (Option A): with nothing left to pay, receiving makes the order paid. Before F-1 it stayed
    // 'received' for good (with nothing due, no payment can be recorded), so it blocked the deletion.
    assert.deepEqual([res.body.data.status, stored.status], ['paid', 'paid'], label);

    // That order alone no longer blocks its supplier's deletion. It keeps its supplier link, paid.
    const deleted = await admin().delete(supplierPath(supplier));
    assert.deepEqual([deleted.status, deleted.body], [200, DELETED], label);
    const gone = await storedSupplier(supplier);
    assert.deepEqual([gone.isDeleted, gone.debtBalance], [true, 0], label);
    assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), 1, label);
    const kept = await storedOrder(order);
    assert.deepEqual([String(kept.supplier), kept.status, kept.payments], [String(supplier._id), 'paid', []], label);
  }
});

test('SG5c receiving settles an order only when its stored figures are finite, not below 0 and leave nothing to pay: an overpaid order, even by less than half a cent, and a missing, null, non-numeric, non-finite or negative figure are never settled, and nothing is paid (C17 F-1, Option A of 28 November 2026)', async () => {
  // Today's cashbook is open, so its live figures, cash supplier payments included, can be compared.
  const opened = await admin().post('/api/cashbook/open');
  assert.ok([200, 201].includes(opened.status), JSON.stringify(opened.body));
  const cashState = async () => ({
    today: (await admin().get('/api/cashbook/today')).body,
    cashBooks: await m.CashBook.find().sort({ date: 1 }).lean(),
    closings: await m.CashClosing.find().sort({ _id: 1 }).lean(),
    guards: await m.CashDayGuard.find().sort({ _id: 1 }).lean()
  });
  // The order exactly as stored, without Mongoose's casting or schema defaults.
  const rawOrder = order => m.PurchaseOrder.collection.findOne({ _id: order._id });
  const figures = raw => ({ grandTotal: raw.grandTotal, amountPaid: raw.amountPaid, balanceDue: raw.balanceDue, payments: raw.payments });

  // An ordered order of a new supplier for 2 units of a new product (4 in stock), created through the
  // model with consistent figures, then given the case's figures straight in the collection, past
  // Mongoose's casting, schema defaults and minimums: the shape of a record changed by hand or by the
  // first version of the purchase-order routes. Everything stays in the harness's in-memory database.
  const seedOrdered = async ({ unitCost, set = {}, unset = [], supplierDebt = 0 }) => {
    const supplier = await fx.seedSupplier({ debtBalance: supplierDebt });
    const product = await fx.seedProduct({ price: 25, costPrice: 10, quantity: 4 });
    const total = 2 * unitCost;
    const order = await m.PurchaseOrder.create({
      supplier: supplier._id,
      supplierName: supplier.name,
      items: [{ product: product._id, productName: product.name, quantity: 2, unitCost, lineTotal: total }],
      subtotal: total,
      discount: 0,
      grandTotal: total,
      amountPaid: 0,
      balanceDue: total,
      status: 'ordered',
      note: '',
      createdBy: users.admin._id
    });
    const update = {
      ...(Object.keys(set).length > 0 ? { $set: set } : {}),
      ...(unset.length > 0 ? { $unset: Object.fromEntries(unset.map(field => [field, ''])) } : {})
    };
    if (Object.keys(update).length > 0) await m.PurchaseOrder.collection.updateOne({ _id: order._id }, update);
    return { supplier, product, order };
  };

  // expected: 'paid' (received and settled), 'received' (received, not settled) or 'refused' (the
  // existing validation refuses the receipt with 400, so nothing at all changes). persistedDefaults:
  // the schema defaults Mongoose writes when the receipt saves an order whose stored record lacked
  // them (owner decision of 28 November 2026, Option 1).
  const cases = [
    { label: 'consistent figures, all 0 (control)', unitCost: 0, expected: 'paid' },
    { label: 'overpaid: 25 paid on a total of 20, balance due 0', unitCost: 10, set: { amountPaid: 25, balanceDue: 0 }, expected: 'received' },
    { label: 'overpaid by 0.004: the total less payments rounds to -0', unitCost: 10, set: { amountPaid: 20.004, balanceDue: 0 }, expected: 'received' },
    { label: 'amountPaid infinite, balance due 0', unitCost: 10, set: { amountPaid: Infinity, balanceDue: 0 }, expected: 'received' },
    { label: 'grandTotal infinite', unitCost: 0, set: { grandTotal: Infinity }, expected: 'received' },
    { label: 'amountPaid null', unitCost: 0, set: { amountPaid: null }, expected: 'received' },
    { label: 'amountPaid missing', unitCost: 0, unset: ['amountPaid'], persistedDefaults: { amountPaid: 0 }, expected: 'received' },
    { label: 'balanceDue infinite', unitCost: 0, set: { balanceDue: Infinity }, expected: 'received', nonFiniteDebt: true },
    { label: 'balanceDue null', unitCost: 0, set: { balanceDue: null }, expected: 'received' },
    // Settlement safety only, on a zero-value order. What a missing balance due does to the supplier's
    // debt on an order with a positive total is a separate risk (ADR-0001 §14.10, S0-5b).
    { label: 'balanceDue missing', unitCost: 0, unset: ['balanceDue'], persistedDefaults: { balanceDue: 0 }, expected: 'received' },
    { label: 'balanceDue the string "0"', unitCost: 0, set: { balanceDue: '0' }, expected: 'received' },
    { label: 'balanceDue -0.004, which rounds to -0', unitCost: 0, set: { balanceDue: -0.004 }, supplierDebt: 10, expected: 'refused' },
    { label: 'amountPaid NaN', unitCost: 0, set: { amountPaid: Number.NaN }, expected: 'refused' },
    { label: 'balanceDue NaN', unitCost: 0, set: { balanceDue: Number.NaN }, expected: 'refused' }
  ];
  const nonFiniteDebtSuppliers = [];
  try {
    for (const c of cases) {
      const { supplier, product, order } = await seedOrdered(c);
      if (c.nonFiniteDebt) nonFiniteDebtSuppliers.push(supplier._id);
      const before = await rawOrder(order);
      // Raw, before the receipt: a field the case removes is absent from the stored record.
      for (const field of c.unset ?? []) {
        assert.equal(Object.hasOwn(before, field), false, `${c.label}: ${field} is missing before the receipt`);
      }
      const supplierBefore = await storedSupplier(supplier);
      const cashBefore = await cashState();
      assert.ok(cashBefore.today.data, `${c.label}: today's cashbook is open`);
      const audits = await m.AuditLog.countDocuments();
      const paymentAudits = await actionCount('SUPPLIER_PAYMENT');

      const res = await admin().patch(`${orderPath(order)}/receive`);
      const after = await rawOrder(order);
      const movements = await m.StockMovement.find({ product: product._id }).lean();
      const { quantity } = await m.Product.findById(product._id).lean();

      // Whatever the outcome, nothing is paid: the stored figures and payments are unchanged, and no
      // cashbook movement or SUPPLIER_PAYMENT entry is created. The one change: saving the received
      // order writes the schema default of a field the stored record lacked (Mongoose's gh-2558
      // rule). The settlement decision was taken before that save, on the raw record.
      assert.deepEqual(figures(after), { ...figures(before), ...c.persistedDefaults }, c.label);
      assert.deepEqual(await cashState(), cashBefore, c.label);
      assert.equal(await actionCount('SUPPLIER_PAYMENT'), paymentAudits, c.label);

      if (c.expected === 'refused') {
        // The existing validation refuses a record holding a figure it can't accept (NaN, or below
        // 0): 400, and the order, stock, supplier and audit log are exactly as before.
        assert.deepEqual([res.status, res.body.success], [400, false], `${c.label}: ${JSON.stringify(res.body)}`);
        assert.deepEqual(after, before, c.label);
        assert.deepEqual([quantity, movements.length], [product.quantity, 0], c.label);
        assert.deepEqual(await storedSupplier(supplier), supplierBefore, c.label);
        assert.equal(await m.AuditLog.countDocuments(), audits, c.label);
      } else {
        // Received as usual: the stock and its one purchase movement, and one PURCHASE_ORDER_RECEIVE.
        // Only the control is settled.
        assert.deepEqual([res.status, res.body.data?.status, after.status], [200, c.expected, c.expected],
          `${c.label}: ${JSON.stringify(res.body)}`);
        assert.deepEqual(after.receivedAt, new Date(), c.label);
        assert.deepEqual(movements.map(mv => [mv.type, mv.quantity, mv.before, mv.after, mv.reference, String(mv.performedBy)]),
          [['purchase', 2, product.quantity, product.quantity + 2, before.poNumber, String(users.admin._id)]], c.label);
        assert.equal(quantity, product.quantity + 2, c.label);
        assert.equal(await m.AuditLog.countDocuments(), audits + 1, c.label);
        assert.equal(await auditCount('PURCHASE_ORDER_RECEIVE', order._id), 1, c.label);
        if (c.persistedDefaults) {
          // Stored, after: the record now holds the control's figures (all 0), which are settled,
          // yet this order stayed received. The decision used the raw record, where the field was
          // missing.
          assert.deepEqual([after.grandTotal, after.amountPaid, after.balanceDue], [0, 0, 0], c.label);
        }
        // The existing receipt adds the balance due, as loaded, to the supplier's debt: nothing for
        // these zero-value orders, except an infinite balance due. This is no evidence about an
        // order with a positive total whose stored balance due is missing (ADR-0001 §14.10, S0-5b).
        if (!c.nonFiniteDebt) assert.equal((await storedSupplier(supplier)).debtBalance, supplierBefore.debtBalance, c.label);
      }
    }
  } finally {
    // Removing the synthetic supplier whose debt became infinite keeps the supplier debt totals of
    // later tests (SG8) finite, as SG6b does with its invalid balances.
    await m.Supplier.collection.deleteMany({ _id: { $in: nonFiniteDebtSuppliers } });
  }
});

// ── F-1: supplemental boundary cases (owner approval of 28 November 2026) ─────────────────────────
// SG5d–SG5f each seed one ordered order for 2 units of a new product (4 in stock) in the harness's
// in-memory database: created through the model with consistent figures, then given the case's stored
// figures straight in the collection, past Mongoose's casting and validation, as a record changed by
// hand or by older code would be. Each is then received through the API. Each test proves that one
// part of the F-1 rule is needed on its own: without it, the order would be settled.
const rawPurchaseOrder = order => m.PurchaseOrder.collection.findOne({ _id: order._id });
const cashRecords = async () => ({
  today: (await admin().get('/api/cashbook/today')).body,
  cashBooks: await m.CashBook.find().sort({ date: 1 }).lean(),
  closings: await m.CashClosing.find().sort({ _id: 1 }).lean(),
  guards: await m.CashDayGuard.find().sort({ _id: 1 }).lean()
});
const receiveSeededOrder = async ({ unitCost, set }) => {
  // Today's cashbook is open, so its live figures, cash supplier payments included, can be compared.
  const opened = await admin().post('/api/cashbook/open');
  assert.ok([200, 201].includes(opened.status), JSON.stringify(opened.body));
  const supplier = await fx.seedSupplier();
  const product = await fx.seedProduct({ price: 25, costPrice: 10, quantity: 4 });
  const total = 2 * unitCost;
  const order = await m.PurchaseOrder.create({
    supplier: supplier._id,
    supplierName: supplier.name,
    items: [{ product: product._id, productName: product.name, quantity: 2, unitCost, lineTotal: total }],
    subtotal: total,
    discount: 0,
    grandTotal: total,
    amountPaid: 0,
    balanceDue: total,
    status: 'ordered',
    note: '',
    createdBy: users.admin._id
  });
  await m.PurchaseOrder.collection.updateOne({ _id: order._id }, { $set: set });
  const before = await rawPurchaseOrder(order);
  const cashBefore = await cashRecords();
  assert.ok(cashBefore.today.data, "today's cashbook is open");
  const audits = await m.AuditLog.countDocuments();
  const paymentAudits = await actionCount('SUPPLIER_PAYMENT');
  const res = await admin().patch(`${orderPath(order)}/receive`);
  return {
    order, product, before, cashBefore, audits, paymentAudits, res,
    after: await rawPurchaseOrder(order),
    movements: await m.StockMovement.find({ product: product._id }).lean(),
    quantity: (await m.Product.findById(product._id).lean()).quantity
  };
};
// The receipt went through under the existing workflow and the F-1 rule refused to settle the order:
// received, nothing paid, and the stock and receive audit entry exactly as for any receipt.
const assertReceivedNotSettled = async (r, label) => {
  assert.deepEqual([r.res.status, r.res.body.data?.status, r.after.status], [200, 'received', 'received'],
    `${label}: ${JSON.stringify(r.res.body)}`);
  // No payment record, and amountPaid exactly as stored before.
  assert.deepEqual([r.after.payments, r.after.amountPaid], [[], r.before.amountPaid], label);
  // No cashbook movement and no SUPPLIER_PAYMENT entry; one PURCHASE_ORDER_RECEIVE, and nothing else.
  assert.deepEqual(await cashRecords(), r.cashBefore, label);
  assert.equal(await actionCount('SUPPLIER_PAYMENT'), r.paymentAudits, label);
  assert.equal(await m.AuditLog.countDocuments(), r.audits + 1, label);
  assert.equal(await auditCount('PURCHASE_ORDER_RECEIVE', r.order._id), 1, label);
  // The 2 units are added to stock, with one purchase movement.
  assert.equal(r.quantity, r.product.quantity + 2, label);
  assert.deepEqual(r.movements.map(mv => [mv.type, mv.quantity, mv.before, mv.after, mv.reference, String(mv.performedBy)]),
    [['purchase', 2, r.product.quantity, r.product.quantity + 2, r.before.poNumber, String(users.admin._id)]], label);
};

test('SG5d a seeded order with 20 outstanding (grandTotal 20, nothing paid) but a stored balance due of 0 is received and not settled: the total less payments must itself round to 0 (C17 F-1, approved 28 November 2026)', async () => {
  // An inconsistent, legacy-style record: the API always stores balanceDue = grandTotal on an order
  // with no payments. The stored balance due alone (0) would allow settlement; only the rounded total
  // less payments (20) refuses it.
  const r = await receiveSeededOrder({ unitCost: 10, set: { grandTotal: 20, amountPaid: 0, balanceDue: 0 } });
  assert.deepEqual([r.before.grandTotal, r.before.amountPaid, r.before.balanceDue], [20, 0, 0]);
  await assertReceivedNotSettled(r, 'grandTotal 20, amountPaid 0, balanceDue 0');
});

test('SG5e a seeded order whose payments equal its total (grandTotal 20, amountPaid 20) but whose stored balance due is still 20 is received and not settled: the stored balance due must also round to 0 (C17 F-1, approved 28 November 2026)', async () => {
  // An intentionally inconsistent, legacy-style record, not one the API creates: the API records no
  // payment on an ordered order, and the payment route keeps balanceDue equal to the total less
  // payments. The total less payments alone (0) would allow settlement; only the stored balance due
  // cross-check (20) refuses it.
  const r = await receiveSeededOrder({ unitCost: 10, set: { grandTotal: 20, amountPaid: 20, balanceDue: 20 } });
  assert.deepEqual([r.before.grandTotal, r.before.amountPaid, r.before.balanceDue], [20, 20, 20]);
  await assertReceivedNotSettled(r, 'grandTotal 20, amountPaid 20, balanceDue 20');
});

test('SG5f a seeded order whose stored grandTotal is the string "0" or the boolean false, with amountPaid and balanceDue 0, is received and never settled: the decision reads the raw stored value, which Mongoose would cast to 0 (C17 F-1, approved 28 November 2026)', async () => {
  for (const grandTotal of ['0', false]) {
    const label = `grandTotal ${JSON.stringify(grandTotal)}`;
    const r = await receiveSeededOrder({ unitCost: 0, set: { grandTotal } });
    // Raw, before the receipt: the collection really holds the non-numeric value.
    assert.deepEqual([typeof r.before.grandTotal, r.before.grandTotal, r.before.amountPaid, r.before.balanceDue],
      [typeof grandTotal, grandTotal, 0, 0], label);
    // Mongoose accepts the record on the normal path: it casts the value to 0 when it loads the order,
    // so the save passes validation. The F-1 rule reads the raw value and refuses to settle: this is
    // the predicate, not Mongoose validation.
    await assertReceivedNotSettled(r, label);
    // Stored, after: the cast value was never marked modified, so the save left the raw value as it was.
    assert.deepEqual([typeof r.after.grandTotal, r.after.grandTotal], [typeof grandTotal, grandTotal], label);
  }
});

test('SG6 debt blocks the deletion when roundMoney(debtBalance) > 0: 0.005, 0.01 and 500 get the debt 409 and change nothing; 0.004 rounds to 0, is deleted and keeps its stored balance (C17 Q1)', async () => {
  assert.deepEqual([money.roundMoney(0.004), money.roundMoney(0.005), money.roundMoney(0.01)], [0, 0.01, 0.01]);
  for (const debtBalance of [0.005, 0.01, 500]) {
    const supplier = await fx.seedSupplier({ debtBalance });
    const before = await storedSupplier(supplier);
    const res = await admin().delete(supplierPath(supplier));
    assert.deepEqual([res.status, res.body], [409, HAS_DEBT], String(debtBalance));
    assert.deepEqual(await storedSupplier(supplier), before, String(debtBalance));
    assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), 0, String(debtBalance));
  }
  const residue = await fx.seedSupplier({ debtBalance: 0.004 });
  const res = await admin().delete(supplierPath(residue));
  assert.deepEqual([res.status, res.body], [200, DELETED]);
  const stored = await storedSupplier(residue);
  assert.deepEqual([stored.isDeleted, stored.debtBalance], [true, 0.004]);
});

test('SG6b a stored debt balance that is missing, NaN, infinite or negative stops the deletion with the generic 500 inside the transaction: the supplier stays live, its document (relationRevision included) is unchanged and no SUPPLIER_DELETE is written (C17)', async t => {
  const lines = captureLines(t);
  // Written straight to the collection, past the schema's default (0) and minimum (0), which the API
  // and Supplier.create() would apply.
  const invalid = [
    ['missing', {}],
    ['NaN', { debtBalance: Number.NaN }],
    ['infinite', { debtBalance: Number.POSITIVE_INFINITY }], // would otherwise be refused as debt (409)
    ['negative', { debtBalance: -5 }]
  ];
  const seeded = [];
  try {
    for (const [label, balance] of invalid) {
      const _id = new mongoose.Types.ObjectId();
      seeded.push(_id);
      await m.Supplier.collection.insertOne({ _id, name: `Stage 0 C17 ${label} balance`, isDeleted: false, ...balance });
      const supplier = { _id };
      const before = await storedSupplier(supplier);
      assert.equal(Object.hasOwn(before, 'relationRevision'), false, label);

      const res = await admin().delete(supplierPath(supplier));
      assert.deepEqual([res.status, res.body], [500, GENERIC_500], label);
      const after = await storedSupplier(supplier);
      assert.deepEqual(after, before, label); // not deleted, and the claim rolled back
      assert.equal(after.isDeleted, false, label);
      assert.equal(await revisionOf(supplier), 0, label);
      assert.equal(await auditCount('SUPPLIER_DELETE', _id), 0, label);
    }
  } finally {
    // These synthetic records exist only in this test's in-memory database; removing them keeps the
    // supplier debt totals of later tests (SG8) free of the invalid balances.
    await m.Supplier.collection.deleteMany({ _id: { $in: seeded } });
  }
  // Each refusal is the debt-balance error, reported through the error handler as a 500.
  const handled = lines().filter(line => line.event === 'http.error_handled' && line.route === '/api/suppliers/:id');
  assert.deepEqual(handled.map(line => [line.status, line.method, line.error.name]),
    invalid.map(() => [500, 'DELETE', 'InvalidDebtBalanceError']));
});

test('SG7 with both debt and an open order, the debt is reported first; once the order is paid in full the supplier can be deleted (C17 Q2)', async () => {
  const supplier = await fx.seedSupplier();
  const order = await receive(await markOrdered(await createDraft(supplier))); // received, debt 20
  assert.equal((await storedSupplier(supplier)).debtBalance, 20);
  const before = await storedSupplier(supplier);
  const res = await admin().delete(supplierPath(supplier));
  assert.deepEqual([res.status, res.body], [409, HAS_DEBT]);
  assert.deepEqual(await storedSupplier(supplier), before);

  const paid = await payByBank(order, 20);
  assert.equal(paid.status, 200);
  assert.equal(paid.body.data.status, 'paid');
  assert.equal((await storedSupplier(supplier)).debtBalance, 0);
  assert.deepEqual((await admin().delete(supplierPath(supplier))).body, DELETED);
});

test('SG8 reports keep counting a deleted supplier\'s debt (deletion never cancels a liability); the supplier list summary covers active suppliers only (C17)', async () => {
  const legacy = await fx.seedSupplier({ debtBalance: 75 });
  await deleteBeforeC17(legacy);
  const suppliers = await m.Supplier.find().lean();
  const total = suppliers.reduce((sum, s) => sum + (s.debtBalance || 0), 0);
  const active = suppliers.filter(s => !s.isDeleted).reduce((sum, s) => sum + (s.debtBalance || 0), 0);
  assert.ok(total - active >= 75);

  const report = (await admin().get('/api/reports/summary')).body.data;
  assert.ok(Math.abs(report.totalSupplierDebt - total) < 1e-9, `${report.totalSupplierDebt} vs ${total}`);
  const list = (await admin().get('/api/suppliers?page=1&limit=50')).body.summary;
  assert.ok(Math.abs(list.totalDebt - active) < 1e-9, `${list.totalDebt} vs ${active}`);
});

// ── Suppliers deleted before C17 ────────────────────────────────────────────────────────────────

test('SG9 a supplier deleted before C17 keeps its obligations settleable: its ordered, received and partly paid orders can be received and paid, the debt moves exactly, and order views still show the supplier; new orders and deletion get 404 (C17 Q5)', async () => {
  const legacy = await fx.seedSupplier();
  const ordered = await markOrdered(await createDraft(legacy));
  const received = await receive(await markOrdered(await createDraft(legacy)));
  const partial = await receive(await markOrdered(await createDraft(legacy)));
  assert.equal((await payByBank(partial, 5)).body.data.status, 'partial');
  assert.equal((await storedSupplier(legacy)).debtBalance, 35);
  await deleteBeforeC17(legacy);

  assert.equal((await receive(ordered)).status, 'received');
  assert.equal((await storedSupplier(legacy)).debtBalance, 55);
  for (const [order, amount] of [[ordered, 20], [received, 20], [partial, 15]]) {
    const res = await payByBank(order, amount);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.status, 'paid');
  }
  assert.equal((await storedSupplier(legacy)).debtBalance, 0);
  assert.equal((await storedSupplier(legacy)).isDeleted, true);

  // History: the orders keep their link, and both order views show the supplier.
  const view = await admin().get(orderPath(partial));
  assert.deepEqual([view.body.data.supplier.name, view.body.data.supplierName], [legacy.name, legacy.name]);
  const list = await admin().get(`/api/purchase-orders?supplier=${legacy._id}`);
  assert.equal(list.body.total, 3);
  assert.ok(list.body.data.every(order => order.supplier.name === legacy.name));

  // No new order, no reassignment to it and no second deletion.
  const orders = await m.PurchaseOrder.countDocuments();
  const created = await postOrder(legacy);
  assert.deepEqual([created.status, created.body], [404, NOT_FOUND]);
  assert.equal(await m.PurchaseOrder.countDocuments(), orders);
  const live = await fx.seedSupplier();
  const draft = await createDraft(live);
  const moved = await admin().put(orderPath(draft), { supplierId: String(legacy._id) });
  assert.deepEqual([moved.status, moved.body], [404, NOT_FOUND]);
  assert.equal(String((await storedOrder(draft)).supplier), String(live._id));
  assert.deepEqual((await admin().delete(supplierPath(legacy))).body, NOT_FOUND);
  assert.equal(await auditCount('SUPPLIER_DELETE', legacy._id), 0);
});

test('SG10 a draft of a supplier deleted before C17 cannot be marked ordered (404, stays a draft, no entry) or edited in place (404); it can be moved to a live supplier and then ordered (C17 Q5)', async () => {
  const legacy = await fx.seedSupplier();
  const live = await fx.seedSupplier();
  const draft = await createDraft(legacy);
  await deleteBeforeC17(legacy);
  const legacyBefore = await storedSupplier(legacy);
  const draftBefore = await storedOrder(draft);

  const ordered = await admin().patch(`${orderPath(draft)}/order`);
  assert.deepEqual([ordered.status, ordered.body], [404, NOT_FOUND]);
  assert.deepEqual(await storedOrder(draft), draftBefore);
  assert.equal(await auditCount('PURCHASE_ORDER_ORDERED', draft._id), 0);

  const edited = await admin().put(orderPath(draft), { note: 'Edited in place' });
  assert.deepEqual([edited.status, edited.body], [404, NOT_FOUND]);
  assert.deepEqual(await storedOrder(draft), draftBefore);
  assert.deepEqual(await storedSupplier(legacy), legacyBefore);

  const moved = await admin().put(orderPath(draft), { supplierId: String(live._id), note: 'Moved' });
  assert.equal(moved.status, 200);
  assert.deepEqual([moved.body.data.supplier, moved.body.data.supplierName, moved.body.data.note],
    [String(live._id), live.name, 'Moved']);
  assert.equal(await auditCount('PURCHASE_ORDER_UPDATE', draft._id), 1);
  assert.equal((await markOrdered(draft)).status, 'ordered');
  assert.equal(await auditCount('PURCHASE_ORDER_ORDERED', draft._id), 1);
  assert.deepEqual(await storedSupplier(legacy), legacyBefore);
});

// ── The guard ───────────────────────────────────────────────────────────────────────────────────

test('SG11 relationRevision is in no supplier or purchase-order response and no request can set it; a claim leaves the supplier\'s updatedAt unchanged (C17)', async () => {
  fx.setClock('2026-11-24T08:00:00.000Z');
  const responses = [];
  const keep = res => { responses.push(res.body); return res; };

  const created = keep(await admin().post('/api/suppliers', { name: 'C17 privacy supplier', relationRevision: 50 }));
  assert.equal(created.status, 201);
  const supplier = created.body.data;
  const stored = await storedSupplier(supplier);
  assert.equal(Object.hasOwn(stored, 'relationRevision'), false); // not settable on create
  const { updatedAt } = stored;

  // Claims (create, edit, mark ordered) an hour later: updatedAt stays.
  fx.setClock('2026-11-24T09:00:00.000Z');
  const draft = keep(await postOrder(supplier)).body.data;
  keep(await admin().put(orderPath(draft), { note: 'Claimed again' }));
  keep(await admin().patch(`${orderPath(draft)}/order`));
  const claimed = await storedSupplier(supplier);
  assert.deepEqual([claimed.relationRevision, claimed.updatedAt.toISOString()], [3, updatedAt.toISOString()]);

  keep(await admin().patch(`${orderPath(draft)}/receive`));
  keep(await payByBank(draft, 5));
  keep(await admin().put(supplierPath(supplier), { notes: 'Profile change' }));
  keep(await admin().put(supplierPath(supplier), { relationRevision: 0 }));
  keep(await admin().get('/api/suppliers'));
  keep(await admin().get('/api/suppliers?page=1&limit=100'));
  keep(await admin().get('/api/suppliers?hasDebt=true'));
  keep(await admin().get(supplierPath(supplier)));
  keep(await admin().get('/api/purchase-orders'));
  keep(await admin().get(`/api/purchase-orders?supplier=${supplier._id}`));
  keep(await admin().get(orderPath(draft)));
  keep(await admin().get('/api/reports/summary'));
  keep(await admin().get('/api/products'));
  assert.equal((await storedSupplier(supplier)).relationRevision, 3);
  for (const body of responses) assert.ok(!JSON.stringify(body).includes('relationRevision'), JSON.stringify(body));
  assert.ok(responses.every(body => body.success !== undefined));
});

test('SG12 claimLiveSupplier() runs only inside an active transaction, returns only _id, name and debtBalance, returns null for a deleted or unknown supplier, and its increment rolls back with an aborted transaction (C17)', async () => {
  const supplier = await fx.seedSupplier({ debtBalance: 12.5 });
  const refused = { message: 'claimLiveSupplier() needs an active transaction session.' };
  await assert.rejects(guard.claimLiveSupplier(supplier._id), refused);
  await assert.rejects(guard.claimLiveSupplier(supplier._id, {}), refused);
  await assert.rejects(guard.claimLiveSupplier(supplier._id, { inTransaction: () => true, hasEnded: false }), refused);
  const idle = await mongoose.startSession(); // a session with no transaction
  try {
    await assert.rejects(guard.claimLiveSupplier(supplier._id, idle), refused);
  } finally {
    await idle.endSession();
  }
  await assert.rejects(guard.claimLiveSupplier(supplier._id, idle), refused); // an ended session
  assert.equal(await revisionOf(supplier), 0);

  const claimed = await tx.runTransaction(session => guard.claimLiveSupplier(supplier._id, session));
  assert.deepEqual(Object.keys(claimed).sort(), ['_id', 'debtBalance', 'name']);
  assert.deepEqual([String(claimed._id), claimed.name, claimed.debtBalance], [String(supplier._id), supplier.name, 12.5]);
  assert.equal(await revisionOf(supplier), 1);

  await assert.rejects(tx.runTransaction(async session => {
    await guard.claimLiveSupplier(supplier._id, session);
    throw new Error('Stage 0 abort.');
  }), { message: 'Stage 0 abort.' });
  assert.equal(await revisionOf(supplier), 1);

  await deleteBeforeC17(supplier);
  assert.equal(await tx.runTransaction(session => guard.claimLiveSupplier(supplier._id, session)), null);
  assert.equal(await tx.runTransaction(session => guard.claimLiveSupplier(fx.objectId(), session)), null);
  assert.equal(await revisionOf(supplier), 1);

  assert.deepEqual(guard.OPEN_PURCHASE_ORDER_STATUSES, OPEN);
  assert.deepEqual(m.PurchaseOrder.schema.path('status').enumValues.filter(status => !OPEN.includes(status)), ['paid']);
  assert.equal(m.Supplier.schema.path('relationRevision').options.select, false);
  assert.equal(m.Supplier.schema.path('relationRevision').options.default, undefined);
  assert.deepEqual(m.Supplier.schema.indexes().map(([fields]) => fields), [
    { isDeleted: 1, name: 1, _id: 1 },
    { isDeleted: 1, debtBalance: 1 }
  ]);
});

// ── Purchase-order create and edit: atomicity and refusal order ──────────────────────────────────

test('SG13 when PURCHASE_ORDER_CREATE cannot be written, no order is committed and the supplier claim rolls back: generic 500; the same request then succeeds once (C17 Q7)', async t => {
  captureLines(t);
  const supplier = await fx.seedSupplier();
  const body = await orderBody(supplier);
  const before = await storedSupplier(supplier);
  const orders = await m.PurchaseOrder.countDocuments();
  const entries = await actionCount('PURCHASE_ORDER_CREATE');
  const failing = t.mock.method(m.AuditLog, 'create', async () => { throw new Error('Injected audit failure.'); });
  const res = await admin().post('/api/purchase-orders', body);
  assert.deepEqual([res.status, res.body], [500, GENERIC_500]);
  failing.mock.restore();
  assert.equal(await m.PurchaseOrder.countDocuments(), orders);
  assert.deepEqual(await storedSupplier(supplier), before);
  assert.equal(await actionCount('PURCHASE_ORDER_CREATE'), entries);

  const retried = await admin().post('/api/purchase-orders', body);
  assert.equal(retried.status, 201);
  assert.equal(await m.PurchaseOrder.countDocuments(), orders + 1);
  assert.equal(await auditCount('PURCHASE_ORDER_CREATE', retried.body.data._id), 1);
  assert.equal(await revisionOf(supplier), 1);
});

test('SG14 when PURCHASE_ORDER_UPDATE cannot be written, the draft and both suppliers stay exactly as they were: generic 500 (C17 Q7)', async t => {
  captureLines(t);
  const from = await fx.seedSupplier();
  const to = await fx.seedSupplier();
  const draft = await createDraft(from);
  const [draftBefore, fromBefore, toBefore] = [await storedOrder(draft), await storedSupplier(from), await storedSupplier(to)];
  const failing = t.mock.method(m.AuditLog, 'create', async () => { throw new Error('Injected audit failure.'); });
  const res = await admin().put(orderPath(draft), { supplierId: String(to._id), note: 'Rolled back', discount: 5 });
  assert.deepEqual([res.status, res.body], [500, GENERIC_500]);
  failing.mock.restore();
  assert.deepEqual(await storedOrder(draft), draftBefore);
  assert.deepEqual(await storedSupplier(from), fromBefore);
  assert.deepEqual(await storedSupplier(to), toBefore);
  assert.equal(await auditCount('PURCHASE_ORDER_UPDATE', draft._id), 0);
});

test('SG15 create and edit keep their refusal order and messages, and a refused request leaves no order and no claim (C17)', async () => {
  const live = await fx.seedSupplier();
  const gone = await fx.seedSupplier();
  await deleteBeforeC17(gone);
  const product = await productForOrders();
  const orders = await m.PurchaseOrder.countDocuments();
  const send = body => admin().post('/api/purchase-orders', body);
  const cases = [
    ['invalid supplier ID first', { supplierId: 'not-an-id', items: [] }, 400, 'Choose a valid supplier.'],
    ['deleted supplier before invalid items', { supplierId: String(gone._id), items: [] }, 404, 'Supplier not found.'],
    ['unknown supplier', { supplierId: fx.objectId(), items: [] }, 404, 'Supplier not found.'],
    ['invalid items', { supplierId: String(live._id), items: [] }, 400, 'A purchase order must contain between 1 and 100 items.'],
    ['long note', { supplierId: String(live._id), items: [{ productId: String(product._id), quantity: 1, unitCost: 1 }], note: 'x'.repeat(401) },
      400, 'Purchase order note must be 400 characters or fewer.'],
    ['invalid product ID', { supplierId: String(live._id), items: [{ productId: 'nope', quantity: 1, unitCost: 1 }] },
      400, 'Choose a valid product for each line item.'],
    ['unknown product', { supplierId: String(live._id), items: [{ productId: fx.objectId(), quantity: 1, unitCost: 1 }] },
      404, 'One of the selected products is no longer available.']
  ];
  for (const [label, body, status, message] of cases) {
    const res = await send(body);
    assert.deepEqual([res.status, res.body], [status, { success: false, message }], label);
  }
  assert.equal(await m.PurchaseOrder.countDocuments(), orders);
  assert.equal(await revisionOf(live), 0);
  assert.equal(await revisionOf(gone), 0);

  // Edit: an invalid order ID, then not found, then not a draft (before the supplier), then the supplier.
  const draft = await createDraft(live);
  const ordered = await markOrdered(await createDraft(live));
  const revision = await revisionOf(live);
  const edits = [
    ['invalid order ID', '/api/purchase-orders/not-an-id', { note: 'x' }, 400, 'Invalid purchase order ID.'],
    ['unknown order', `/api/purchase-orders/${fx.objectId()}`, { note: 'x' }, 404, 'Purchase order not found.'],
    ['not a draft, before the supplier ID', orderPath(ordered), { supplierId: 'not-an-id' }, 409, 'Only unpaid draft purchase orders can be edited.'],
    ['invalid supplier ID', orderPath(draft), { supplierId: 'not-an-id' }, 400, 'Choose a valid supplier.'],
    ['deleted supplier', orderPath(draft), { supplierId: String(gone._id), items: [] }, 404, 'Supplier not found.'],
    ['invalid items', orderPath(draft), { items: [] }, 400, 'A purchase order must contain between 1 and 100 items.']
  ];
  const draftBefore = await storedOrder(draft);
  for (const [label, url, body, status, message] of edits) {
    const res = await admin().put(url, body);
    assert.deepEqual([res.status, res.body], [status, { success: false, message }], label);
  }
  assert.deepEqual(await storedOrder(draft), draftBefore);
  assert.equal(await revisionOf(live), revision);
  assert.equal(await auditCount('PURCHASE_ORDER_UPDATE', draft._id), 0);

  // Mark ordered keeps its refusals too.
  const twice = await admin().patch(`${orderPath(ordered)}/order`);
  assert.deepEqual([twice.status, twice.body], [409, { success: false, message: 'Only draft purchase orders can be marked as ordered.' }]);
  const nothing = await admin().patch(`/api/purchase-orders/${fx.objectId()}/order`);
  assert.deepEqual([nothing.status, nothing.body], [404, { success: false, message: 'Purchase order not found.' }]);
  assert.equal(await revisionOf(live), revision);
});

// ── Deterministic races ─────────────────────────────────────────────────────────────────────────

test('SG16a create vs deletion: the deletion commits while the create waits before its claim; the create then gets 404 and no order or entry exists (C17)', async t => {
  const supplier = await fx.seedSupplier();
  const body = await orderBody(supplier);
  const entries = await actionCount('PURCHASE_ORDER_CREATE');
  const gate = holdFirstCall(t, m.Supplier, 'findOneAndUpdate'); // the create's claim
  const { response } = await sendUntilHeld(gate, admin().post('/api/purchase-orders', body));
  let deleted;
  try {
    deleted = await within(admin().delete(supplierPath(supplier)), 'the deletion');
  } finally {
    gate.release();
  }
  assert.deepEqual([deleted.status, deleted.body], [200, DELETED]);
  const created = await within(response, 'the create');
  assert.deepEqual([created.status, created.body], [404, NOT_FOUND]);
  assert.equal(await m.PurchaseOrder.countDocuments({ supplier: supplier._id }), 0);
  assert.equal(await actionCount('PURCHASE_ORDER_CREATE'), entries);
  assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), 1);
  assert.equal(await revisionOf(supplier), 1); // the deletion's claim only
});

test('SG16b create vs deletion: while the create holds the claim, the deletion cannot commit (503 after its attempts, nothing written); after the create commits, the deletion is refused (C17)', async t => {
  const lines = captureLines(t);
  const supplier = await fx.seedSupplier();
  const body = await orderBody(supplier);
  const gate = holdFirstCall(t, m.PurchaseOrder, 'create'); // after the create's claim
  const { response } = await sendUntilHeld(gate, admin().post('/api/purchase-orders', body));
  let deleted;
  try {
    deleted = await within(admin().delete(supplierPath(supplier)), 'the deletion');
  } finally {
    gate.release();
  }
  assert.deepEqual([deleted.status, deleted.body], [503, BUSY]);
  assert.equal(exhaustedLines(lines).length, 1);
  const created = await within(response, 'the create');
  assert.equal(created.status, 201);
  const again = await admin().delete(supplierPath(supplier));
  assert.deepEqual([again.status, again.body], [409, HAS_OPEN_ORDERS]);
  assert.equal((await storedSupplier(supplier)).isDeleted, false);
  assert.equal(await m.PurchaseOrder.countDocuments({ supplier: supplier._id }), 1);
  assert.equal(await auditCount('PURCHASE_ORDER_CREATE', created.body.data._id), 1);
  assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), 0);
  assert.equal(await revisionOf(supplier), 1); // only the create's claim committed
});

test('SG16c create vs deletion: while the deletion holds the claim, the create cannot commit (503, no order); after the deletion commits, the create gets 404 (C17)', async t => {
  const lines = captureLines(t);
  const supplier = await fx.seedSupplier();
  const body = await orderBody(supplier);
  const gate = holdFirstCall(t, m.Supplier, 'updateOne'); // the deletion's flag write, after its claim and checks
  const { response } = await sendUntilHeld(gate, admin().delete(supplierPath(supplier)));
  let created;
  try {
    created = await within(admin().post('/api/purchase-orders', body), 'the create');
  } finally {
    gate.release();
  }
  assert.deepEqual([created.status, created.body], [503, BUSY]);
  assert.equal(exhaustedLines(lines).length, 1);
  const deleted = await within(response, 'the deletion');
  assert.deepEqual([deleted.status, deleted.body], [200, DELETED]);
  const again = await admin().post('/api/purchase-orders', body);
  assert.deepEqual([again.status, again.body], [404, NOT_FOUND]);
  assert.equal(await m.PurchaseOrder.countDocuments({ supplier: supplier._id }), 0);
  assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), 1);
  assert.equal(await revisionOf(supplier), 1);
});

test('SG17a moving a draft vs deleting the target: the deletion commits after the move has read the draft; the move conflicts, is retried and gets 404; the draft stays with its supplier (C17)', async t => {
  const from = await fx.seedSupplier();
  const target = await fx.seedSupplier();
  const draft = await createDraft(from);
  const draftBefore = await storedOrder(draft);
  const gate = holdFirstCall(t, m.Supplier, 'findOneAndUpdate'); // the move's claim of the target
  const { response } = await sendUntilHeld(gate, admin().put(orderPath(draft), { supplierId: String(target._id) }));
  let deleted;
  try {
    deleted = await within(admin().delete(supplierPath(target)), 'the deletion');
  } finally {
    gate.release();
  }
  assert.deepEqual([deleted.status, deleted.body], [200, DELETED]);
  const moved = await within(response, 'the move');
  assert.deepEqual([moved.status, moved.body], [404, NOT_FOUND]);
  // The move's first claim conflicted with the committed deletion and its retry found no live supplier:
  // claims were the move's first attempt, the deletion's, and the move's retry.
  assert.equal(gate.calls(), 3);
  assert.deepEqual(await storedOrder(draft), draftBefore);
  assert.equal(await auditCount('PURCHASE_ORDER_UPDATE', draft._id), 0);
  assert.equal(await openOrdersOf(target), 0);
});

test('SG17b moving a draft vs deleting the target: while the move holds the target\'s claim, the deletion cannot commit (503); after the move commits, the deletion is refused (C17)', async t => {
  const lines = captureLines(t);
  const from = await fx.seedSupplier();
  const target = await fx.seedSupplier();
  const draft = await createDraft(from);
  const gate = holdFirstCall(t, m.PurchaseOrder.prototype, 'save'); // after the move's claim
  const { response } = await sendUntilHeld(gate, admin().put(orderPath(draft), { supplierId: String(target._id) }));
  let deleted;
  try {
    deleted = await within(admin().delete(supplierPath(target)), 'the deletion');
  } finally {
    gate.release();
  }
  assert.deepEqual([deleted.status, deleted.body], [503, BUSY]);
  assert.equal(exhaustedLines(lines).length, 1);
  const moved = await within(response, 'the move');
  assert.equal(moved.status, 200);
  assert.equal(String((await storedOrder(draft)).supplier), String(target._id));
  const again = await admin().delete(supplierPath(target));
  assert.deepEqual([again.status, again.body], [409, HAS_OPEN_ORDERS]);
  assert.equal((await storedSupplier(target)).isDeleted, false);
  assert.equal(await auditCount('PURCHASE_ORDER_UPDATE', draft._id), 1);
});

test('SG17c moving a draft vs deleting the target: while the deletion holds the target\'s claim, the move cannot commit (503, draft unchanged); after the deletion commits, the move gets 404 (C17)', async t => {
  const lines = captureLines(t);
  const from = await fx.seedSupplier();
  const target = await fx.seedSupplier();
  const draft = await createDraft(from);
  const draftBefore = await storedOrder(draft);
  const gate = holdFirstCall(t, m.Supplier, 'updateOne'); // the deletion's flag write
  const { response } = await sendUntilHeld(gate, admin().delete(supplierPath(target)));
  let moved;
  try {
    moved = await within(admin().put(orderPath(draft), { supplierId: String(target._id) }), 'the move');
  } finally {
    gate.release();
  }
  assert.deepEqual([moved.status, moved.body], [503, BUSY]);
  assert.equal(exhaustedLines(lines).length, 1);
  assert.deepEqual(await storedOrder(draft), draftBefore);
  const deleted = await within(response, 'the deletion');
  assert.deepEqual([deleted.status, deleted.body], [200, DELETED]);
  const again = await admin().put(orderPath(draft), { supplierId: String(target._id) });
  assert.deepEqual([again.status, again.body], [404, NOT_FOUND]);
  assert.deepEqual(await storedOrder(draft), draftBefore);
  assert.equal(await auditCount('PURCHASE_ORDER_UPDATE', draft._id), 0);
});

test('SG18a mark ordered vs deletion: while marking holds the claim, the deletion cannot commit (503); after the order is placed, the deletion is refused (C17)', async t => {
  const lines = captureLines(t);
  const supplier = await fx.seedSupplier();
  const draft = await createDraft(supplier);
  const gate = holdFirstCall(t, m.PurchaseOrder.prototype, 'save'); // after the claim
  const { response } = await sendUntilHeld(gate, admin().patch(`${orderPath(draft)}/order`));
  let deleted;
  try {
    deleted = await within(admin().delete(supplierPath(supplier)), 'the deletion');
  } finally {
    gate.release();
  }
  assert.deepEqual([deleted.status, deleted.body], [503, BUSY]);
  assert.equal(exhaustedLines(lines).length, 1);
  const ordered = await within(response, 'marking ordered');
  assert.deepEqual([ordered.status, ordered.body.data.status], [200, 'ordered']);
  const again = await admin().delete(supplierPath(supplier));
  assert.deepEqual([again.status, again.body], [409, HAS_OPEN_ORDERS]);
  assert.equal((await storedSupplier(supplier)).isDeleted, false);
  assert.equal(await auditCount('PURCHASE_ORDER_ORDERED', draft._id), 1);
});

test('SG18b mark ordered vs deletion: while the deletion holds the claim, marking cannot commit (503, still a draft); the deletion is then refused for the draft and marking succeeds (C17)', async t => {
  const lines = captureLines(t);
  const supplier = await fx.seedSupplier();
  const draft = await createDraft(supplier);
  const gate = holdFirstCall(t, m.PurchaseOrder, 'exists'); // the deletion's open-order check, after its claim
  const { response } = await sendUntilHeld(gate, admin().delete(supplierPath(supplier)));
  let ordered;
  try {
    ordered = await within(admin().patch(`${orderPath(draft)}/order`), 'marking ordered');
  } finally {
    gate.release();
  }
  assert.deepEqual([ordered.status, ordered.body], [503, BUSY]);
  assert.equal(exhaustedLines(lines).length, 1);
  assert.equal((await storedOrder(draft)).status, 'draft');
  const deleted = await within(response, 'the deletion');
  assert.deepEqual([deleted.status, deleted.body], [409, HAS_OPEN_ORDERS]);
  const again = await admin().patch(`${orderPath(draft)}/order`);
  assert.deepEqual([again.status, again.body.data.status], [200, 'ordered']);
  assert.equal((await storedSupplier(supplier)).isDeleted, false);
  assert.equal(await auditCount('PURCHASE_ORDER_ORDERED', draft._id), 1);
  assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), 0);
});

// ── Unsynchronized races ────────────────────────────────────────────────────────────────────────
// Each round sends both requests at once. Any interleaving is allowed; the invariants are not.

const tally = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };

test(`SG19 create and deletion sent together, ${ROUNDS} rounds: never both succeed; no open order ever points to a deleted supplier; one order and one entry per created order (C17)`, async t => {
  captureLines(t);
  const counts = {};
  for (let round = 0; round < ROUNDS; round += 1) {
    const supplier = await fx.seedSupplier();
    const body = await orderBody(supplier);
    const entries = await actionCount('PURCHASE_ORDER_CREATE');
    const [created, deleted] = await within(Promise.all([
      admin().post('/api/purchase-orders', body),
      admin().delete(supplierPath(supplier))
    ]), `round ${round}`);
    const key = `create ${created.status} / delete ${deleted.status}`;
    tally(counts, key);
    assert.ok(['create 201 / delete 409', 'create 404 / delete 200', 'create 201 / delete 503', 'create 503 / delete 200'].includes(key), key);
    const stored = await storedSupplier(supplier);
    const orders = await m.PurchaseOrder.countDocuments({ supplier: supplier._id });
    assert.equal(orders, created.status === 201 ? 1 : 0, key);
    assert.equal(stored.isDeleted, deleted.status === 200, key);
    if (stored.isDeleted) assert.equal(await openOrdersOf(supplier), 0, key);
    assert.equal(await actionCount('PURCHASE_ORDER_CREATE') - entries, orders, key);
    assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), stored.isDeleted ? 1 : 0, key);
  }
  t.diagnostic(`outcomes: ${JSON.stringify(counts)}`);
});

test(`SG20 moving a draft and deleting the target sent together, ${ROUNDS} rounds: never both succeed; the draft is on the target only if it was moved; a deleted target has no open order (C17)`, async t => {
  captureLines(t);
  const counts = {};
  for (let round = 0; round < ROUNDS; round += 1) {
    const from = await fx.seedSupplier();
    const target = await fx.seedSupplier();
    const draft = await createDraft(from);
    const [moved, deleted] = await within(Promise.all([
      admin().put(orderPath(draft), { supplierId: String(target._id) }),
      admin().delete(supplierPath(target))
    ]), `round ${round}`);
    const key = `move ${moved.status} / delete ${deleted.status}`;
    tally(counts, key);
    assert.ok(['move 200 / delete 409', 'move 404 / delete 200', 'move 200 / delete 503', 'move 503 / delete 200'].includes(key), key);
    const order = await storedOrder(draft);
    assert.equal(String(order.supplier), String(moved.status === 200 ? target._id : from._id), key);
    const stored = await storedSupplier(target);
    assert.equal(stored.isDeleted, deleted.status === 200, key);
    if (stored.isDeleted) assert.equal(await openOrdersOf(target), 0, key);
    assert.equal(await auditCount('PURCHASE_ORDER_UPDATE', draft._id), moved.status === 200 ? 1 : 0, key);
    assert.equal(await auditCount('SUPPLIER_DELETE', target._id), stored.isDeleted ? 1 : 0, key);
  }
  t.diagnostic(`outcomes: ${JSON.stringify(counts)}`);
});

test(`SG21 marking a draft ordered and deleting its supplier sent together, ${ROUNDS} rounds: the deletion never succeeds; the order is placed exactly when marking succeeds (C17)`, async t => {
  captureLines(t);
  const counts = {};
  for (let round = 0; round < ROUNDS; round += 1) {
    const supplier = await fx.seedSupplier();
    const draft = await createDraft(supplier);
    const [ordered, deleted] = await within(Promise.all([
      admin().patch(`${orderPath(draft)}/order`),
      admin().delete(supplierPath(supplier))
    ]), `round ${round}`);
    const key = `order ${ordered.status} / delete ${deleted.status}`;
    tally(counts, key);
    assert.ok([200, 503].includes(ordered.status), key);
    assert.ok([409, 503].includes(deleted.status), key);
    if (deleted.status === 409) assert.deepEqual(deleted.body, HAS_OPEN_ORDERS, key);
    assert.equal((await storedSupplier(supplier)).isDeleted, false, key);
    assert.equal((await storedOrder(draft)).status, ordered.status === 200 ? 'ordered' : 'draft', key);
    assert.equal(await auditCount('PURCHASE_ORDER_ORDERED', draft._id), ordered.status === 200 ? 1 : 0, key);
    assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), 0, key);
  }
  t.diagnostic(`outcomes: ${JSON.stringify(counts)}`);
});

test(`SG22 receiving an order and deleting its supplier sent together, ${ROUNDS} rounds: the deletion never succeeds and the debt equals the received order exactly (C17: no lost debt)`, async t => {
  captureLines(t);
  const counts = {};
  for (let round = 0; round < ROUNDS; round += 1) {
    const supplier = await fx.seedSupplier();
    const order = await markOrdered(await createDraft(supplier));
    const [received, deleted] = await within(Promise.all([
      admin().patch(`${orderPath(order)}/receive`),
      admin().delete(supplierPath(supplier))
    ]), `round ${round}`);
    const key = `receive ${received.status} / delete ${deleted.status}`;
    tally(counts, key);
    assert.equal(received.status, 200, key);
    assert.ok([409, 503].includes(deleted.status), key);
    const stored = await storedSupplier(supplier);
    assert.deepEqual([stored.isDeleted, stored.debtBalance], [false, 20], key);
    assert.equal((await storedOrder(order)).status, 'received', key);
    assert.equal(await m.StockMovement.countDocuments({ reference: order.poNumber }), 1, key);
    assert.equal(await auditCount('PURCHASE_ORDER_RECEIVE', order._id), 1, key);
  }
  t.diagnostic(`outcomes: ${JSON.stringify(counts)}`);
});

test(`SG23 paying an order in full and deleting its supplier sent together, ${ROUNDS} rounds: the payment always lands once, the debt ends at 0, and a deletion succeeds only after the full payment (C17: no lost debt)`, async t => {
  captureLines(t);
  const counts = {};
  for (let round = 0; round < ROUNDS; round += 1) {
    const supplier = await fx.seedSupplier();
    const order = await receive(await markOrdered(await createDraft(supplier)));
    const [paid, deleted] = await within(Promise.all([
      payByBank(order, 20),
      admin().delete(supplierPath(supplier))
    ]), `round ${round}`);
    const key = `pay ${paid.status} / delete ${deleted.status}`;
    tally(counts, key);
    assert.equal(paid.status, 200, key);
    assert.ok([200, 409, 503].includes(deleted.status), key);
    if (deleted.status === 409) assert.deepEqual(deleted.body, HAS_DEBT, key);
    const stored = await storedSupplier(supplier);
    const storedPo = await storedOrder(order);
    assert.deepEqual([stored.debtBalance, storedPo.status, storedPo.amountPaid, storedPo.payments.length], [0, 'paid', 20, 1], key);
    assert.equal(stored.isDeleted, deleted.status === 200, key);
    assert.equal(await auditCount('SUPPLIER_PAYMENT', order._id), 1, key);
    assert.equal(await auditCount('SUPPLIER_DELETE', supplier._id), stored.isDeleted ? 1 : 0, key);
  }
  t.diagnostic(`outcomes: ${JSON.stringify(counts)}`);
});

// Last, because it removes an order: purchase-order numbers still come from a count (S0-6).
test('SG24 an unpaid draft of a supplier deleted before C17 can still be deleted by an admin; the supplier record stays (C17 Q5)', async () => {
  const legacy = await fx.seedSupplier();
  const draft = await createDraft(legacy);
  await deleteBeforeC17(legacy);
  const res = await admin().delete(orderPath(draft));
  assert.deepEqual([res.status, res.body], [200, { success: true, message: 'Draft purchase order deleted.' }]);
  assert.equal(await m.PurchaseOrder.countDocuments({ _id: draft._id }), 0);
  assert.equal(await auditCount('PURCHASE_ORDER_DELETE', draft._id), 1);
  assert.equal((await storedSupplier(legacy)).isDeleted, true);
});
