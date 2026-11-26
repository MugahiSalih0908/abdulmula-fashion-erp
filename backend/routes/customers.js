// routes/customers.js – /api/customers

const express  = require('express');
const mongoose = require('mongoose');
const router   = express.Router();
const Customer = require('../models/Customer');
const CustomerPayment = require('../models/CustomerPayment');
const Invoice  = require('../models/Invoice');
const { protect, authorize } = require('../middleware/auth');
const { log, recordAudit } = require('../utils/auditLogger');
const { runTransaction } = require('../utils/transactions');
const { bumpCashDayGuard, cashDayOf, cashDayRefusal, ensureCashDayGuard } = require('../utils/cashDay');
const { getPaginationOptions, escapeRegExp } = require('../utils/queryPagination');
const { invoicesForUser, scopeInvoicesToCashier } = require('../utils/cashierAccess');
// Shared cent-exact money helpers (the same module invoices use for customer balances).
const invoiceCalculations = import('../../shared/invoiceCalculations.mjs');

router.get('/', protect, async (req, res, next) => {
  try {
    const { search, hasCredit } = req.query;
    const filter = { isDeleted: false };

    if (search && String(search).trim()) {
      const pattern = new RegExp(escapeRegExp(String(search).trim()), 'i');
      filter.$or = [
        { name: pattern },
        { phone: pattern },
        { email: pattern },
        { address: pattern }
      ];
    }
    if (hasCredit === 'true') filter.creditBalance = { $gt: 0 };

    const pagination = getPaginationOptions(req.query);
    if (!pagination) {
      const customers = await Customer.find(filter).sort({ name: 1 });
      return res.json({ success: true, data: customers });
    }

    const [customers, total, summaryRows] = await Promise.all([
      Customer.find(filter)
        .select('name phone email address creditBalance totalPurchases createdAt updatedAt')
        .sort({ name: 1, _id: 1 })
        .skip(pagination.skip)
        .limit(pagination.limit)
        .lean(),
      Customer.countDocuments(filter),
      Customer.aggregate([
        { $match: { isDeleted: false } },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            totalPurchases: { $sum: { $ifNull: ['$totalPurchases', 0] } },
            outstandingCredit: { $sum: { $ifNull: ['$creditBalance', 0] } },
            withCredit: {
              $sum: { $cond: [{ $gt: [{ $ifNull: ['$creditBalance', 0] }, 0] }, 1, 0] }
            },
            withEmail: {
              $sum: { $cond: [{ $ne: [{ $ifNull: ['$email', ''] }, ''] }, 1, 0] }
            },
            withPhone: {
              $sum: { $cond: [{ $ne: [{ $ifNull: ['$phone', ''] }, ''] }, 1, 0] }
            }
          }
        }
      ])
    ]);

    const summary = summaryRows[0] || {
      count: 0,
      totalPurchases: 0,
      outstandingCredit: 0,
      withCredit: 0,
      withEmail: 0,
      withPhone: 0
    };

    res.json({
      success: true,
      data: customers,
      total,
      page: pagination.page,
      limit: pagination.limit,
      totalPages: Math.max(1, Math.ceil(total / pagination.limit)),
      summary
    });
  } catch (err) { next(err); }
});

router.get('/:id', protect, async (req, res, next) => {
  try {
    const customer = await Customer.findOne({ _id: req.params.id, isDeleted: false });
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });

    // C15a: a cashier sees only the invoices that cashier sold to this customer, without line costs.
    const invoices = await Invoice.find(scopeInvoicesToCashier(req.user, { customer: req.params.id }))
      .sort({ date: -1 })
      .limit(20);
    res.json({ success: true, data: customer, invoices: invoicesForUser(invoices, req.user) });
  } catch (err) { next(err); }
});

router.post('/', protect, async (req, res, next) => {
  try {
    const { name, phone, email, address, notes } = req.body;
    if (!name) return res.status(400).json({ success: false, message: 'Name is required.' });

    const customer = await Customer.create({ name: name.trim(), phone, email, address, notes, addedBy: req.user._id });
    await log({ user: req.user, action: 'CUSTOMER_CREATE', entity: 'Customer', entityId: customer._id, req });
    res.status(201).json({ success: true, data: customer });
  } catch (err) { next(err); }
});

// C11 (Stage 0, S0-2): the generic update accepts only the approved contact fields, for every role.
// Balances, purchase totals, the deleted flag, ownership, timestamps, update operators ($set, $inc,
// ...) and update pipelines (an array body) are refused, and nothing from a refused request is
// stored. Balances change only through sales and repayments; removing a customer stays the
// admin/manager DELETE below.
//
// An accepted update and its CUSTOMER_UPDATE entry commit together in one transaction (ADR-0001
// §12.4–§12.5): if the audit write fails, the update rolls back. The before/after values come from
// the customer as read inside that transaction, so a concurrent change makes the write conflict and
// the attempt is retried with a fresh read, never recorded against stale values. A refusal changes
// nothing, so it stays a best-effort log() entry outside any transaction.
const CUSTOMER_PROFILE_FIELDS = Object.freeze(['name', 'phone', 'email', 'address', 'notes']);
const CUSTOMER_PROTECTED_FIELDS = Object.freeze({
  success: false,
  message: "Only a customer's name, phone, email, address and notes can be updated here.",
  code: 'CUSTOMER_PROTECTED_FIELDS'
});

// The request fields outside the allowlist; an update that is not a plain object is refused whole.
const refusedCustomerFields = body => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return ['(update is not a JSON object)'];
  return Object.keys(body).filter(field => !CUSTOMER_PROFILE_FIELDS.includes(field));
};

router.put('/:id', protect, async (req, res, next) => {
  try {
    const current = await Customer.findOne({ _id: req.params.id, isDeleted: false }).lean();
    if (!current) return res.status(404).json({ success: false, message: 'Customer not found.' });

    const refused = refusedCustomerFields(req.body);
    if (refused.length) {
      // The audit entry names the refused fields (at most 20, each at most 64 characters), never
      // their values.
      await log({
        user: req.user,
        action: 'CUSTOMER_UPDATE_REJECTED',
        entity: 'Customer',
        entityId: current._id,
        details: { rejectedFields: refused.slice(0, 20).map(field => String(field).slice(0, 64)) },
        req
      });
      return res.status(400).json(CUSTOMER_PROTECTED_FIELDS);
    }

    // Only the allowlisted fields the client sent, always as a plain $set.
    const update = Object.fromEntries(CUSTOMER_PROFILE_FIELDS
      .filter(field => Object.hasOwn(req.body, field))
      .map(field => [field, req.body[field]]));

    const customer = await runTransaction(async session => {
      // Read again inside the transaction on every attempt: these are the values the update changes.
      const stored = await Customer.findOne({ _id: current._id, isDeleted: false }).session(session).lean();
      if (!stored) return null; // removed meanwhile
      const updated = await Customer.findOneAndUpdate(
        { _id: current._id, isDeleted: false },
        { $set: update },
        { new: true, runValidators: true, session }
      );
      if (!updated) return null;

      // Before/after values of the fields this update changed.
      const before = {};
      const after = {};
      for (const field of Object.keys(update)) {
        const was = stored[field] ?? null;
        const now = updated[field] ?? null;
        if (was !== now) {
          before[field] = was;
          after[field] = now;
        }
      }
      await recordAudit({
        user: req.user,
        action: 'CUSTOMER_UPDATE',
        entity: 'Customer',
        entityId: updated._id,
        details: { before, after },
        req
      }, { session });
      return updated;
    });
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });
    res.json({ success: true, data: customer });
  } catch (err) { next(err); }
});

// ── Customer repayments (C12, Stage 0 S0-3) ─────────────────────────────────────────────────
// POST /api/customers/:id/payments records one repayment against a customer's credit balance.
//  * The body is { clientRequestId, amount, paymentMethod, reference?, note? } and nothing else.
//  * amount is a JSON number above zero with at most two decimals; balances use the shared
//    cent-exact helpers, so no floating-point residue is stored.
//  * An overpayment is refused with 409 and changes nothing: a balance never goes below zero.
//  * The balance change, the ledger entry and CUSTOMER_PAYMENT_RECORD commit in one transaction.
//    A concurrent change to the customer makes the write conflict, and the attempt is retried
//    with a fresh balance, so concurrent payments can never overpay together.
//  * The ledger entry's _id is the request ID: a repeat returns the recorded payment as a
//    duplicate, and the same ID with any other customer, user or details is refused with 409.
//  * A Cash repayment follows the cash-day rules of cash supplier payments (utils/cashDay.js):
//    today's cashbook must be open, not closed and without a submitted or approved closing, or it
//    is refused with 409 and changes nothing. It records that day as its cashDate, and the cash
//    closing counts it in expected cash. Mobile and bank repayments skip these rules and never
//    count in expected cash; the closing reports them separately by their UTC date.
//  * Every repayment writes its day's guard record (utils/cashDay.js), which exists whether or not
//    the day has a cashbook, so a closing counts exactly the repayments that commit before it.
//    A repeated request ID is answered before the cash-day rules, so a retry after the day closed
//    still receives the recorded payment.
// The old POST /:id/pay (no ledger or audit, silent over-reduction, "Infinity" accepted) is gone.
// Still to come in S0-3: the admin-only reversal with a mandatory reason.
const PAYMENT_REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;
const PAYMENT_FIELDS = Object.freeze(['clientRequestId', 'amount', 'paymentMethod', 'reference', 'note']);
const PAYMENT_METHODS = CustomerPayment.schema.path('paymentMethod').enumValues;
const PAYMENT_TEXT_LIMITS = Object.freeze({ reference: 100, note: 300 });

const refusePayment = message => ({ success: false, message });
const OVERPAYMENT = Object.freeze({
  success: false,
  message: "The payment is more than the customer's outstanding balance, so nothing was recorded.",
  code: 'CUSTOMER_OVERPAYMENT'
});

// A number above zero that is already exact to the cent. Out-of-range values make the shared
// helper throw, which also counts as invalid.
const isCentAmount = (amount, addCurrency) => {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return false;
  try {
    return addCurrency(amount) === amount;
  } catch {
    return false;
  }
};

// Validates the whole body before anything is read or written. Returns { error } or { payment }.
const readPayment = (body, addCurrency) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: refusePayment('Send the payment as a JSON object.') };
  }
  if (Object.keys(body).some(field => !PAYMENT_FIELDS.includes(field))) {
    return { error: refusePayment('Only clientRequestId, amount, paymentMethod, reference and note can be sent.') };
  }
  const { clientRequestId, amount, paymentMethod } = body;
  if (typeof clientRequestId !== 'string' || !PAYMENT_REQUEST_ID.test(clientRequestId)) {
    return { error: refusePayment('A valid request ID is required.') };
  }
  if (!isCentAmount(amount, addCurrency)) {
    return { error: refusePayment('Enter a valid payment amount: a number above zero with at most two decimals.') };
  }
  if (!PAYMENT_METHODS.includes(paymentMethod)) {
    return { error: refusePayment(`Choose a payment method: ${PAYMENT_METHODS.join(', ')}.`) };
  }
  const payment = { requestId: clientRequestId, amount, paymentMethod };
  for (const [field, limit] of Object.entries(PAYMENT_TEXT_LIMITS)) {
    if (body[field] === undefined || body[field] === null) continue;
    if (typeof body[field] !== 'string' || body[field].trim().length > limit) {
      return { error: refusePayment(`The payment ${field} must be text of at most ${limit} characters.`) };
    }
    if (body[field].trim()) payment[field] = body[field].trim();
  }
  return { payment };
};

// Whether a stored ledger entry is this exact request (customer, user and every detail).
const samePayment = (entry, payment, customerId, user) =>
  String(entry.customer) === String(customerId) &&
  String(entry.recordedBy) === String(user._id) &&
  entry.amount === payment.amount &&
  entry.paymentMethod === payment.paymentMethod &&
  (entry.reference ?? null) === (payment.reference ?? null) &&
  (entry.note ?? null) === (payment.note ?? null);

const customerSummary = customer => customer && ({
  _id: customer._id, name: customer.name, creditBalance: customer.creditBalance
});

// A duplicate key on the ledger insert: another request with this ID committed first.
class PaymentIdTakenError extends Error {
  constructor() {
    super('A payment with this request ID was recorded concurrently.');
    this.name = 'PaymentIdTakenError';
  }
}

router.post('/:id/payments', protect, async (req, res, next) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) {
      return res.status(400).json(refusePayment('Invalid customer ID.'));
    }
    const { addCurrency, subtractCurrency } = await invoiceCalculations;
    const { error, payment } = readPayment(req.body, addCurrency);
    if (error) return res.status(400).json(error);
    const customerId = new mongoose.Types.ObjectId(req.params.id);
    // One instant per request, so the entry's date, its cash day and the guarded day always agree,
    // even when a retry runs after midnight. The day's guard record must exist before the
    // transaction starts; creating it creates nothing else.
    const recordedAt = new Date();
    const businessDay = cashDayOf(recordedAt);
    await ensureCashDayGuard(businessDay);

    let outcome;
    try {
      outcome = await runTransaction(async session => {
        // A repeated request ID is answered from the ledger before any balance check.
        const existing = await CustomerPayment.findById(payment.requestId).session(session).lean();
        if (existing) {
          const current = await Customer.findById(existing.customer).session(session).lean();
          return { kind: 'replay', entry: existing, customer: current };
        }

        const customer = await Customer.findOne({ _id: customerId, isDeleted: false }).session(session).lean();
        if (!customer) return { kind: 'notFound' };
        const balanceBefore = addCurrency(customer.creditBalance || 0);
        if (payment.amount > balanceBefore) return { kind: 'overpayment' };
        const balanceAfter = subtractCurrency(balanceBefore, payment.amount);

        const cashDate = payment.paymentMethod === 'Cash' ? businessDay : undefined;
        if (cashDate) {
          const refusal = await cashDayRefusal(cashDate, session);
          if (refusal) return { kind: 'cashDay', refusal };
        }

        const updated = await Customer.findOneAndUpdate(
          { _id: customerId, isDeleted: false },
          { $set: { creditBalance: balanceAfter } },
          { new: true, session }
        );
        if (!updated) return { kind: 'notFound' };
        // The write shared with the day's closing (utils/cashDay.js): a closing that commits after
        // this attempt started makes it conflict, and the retry reads the day again (a cash
        // repayment is then refused above; a mobile or bank one is recorded after that closing).
        await bumpCashDayGuard(businessDay, session);

        let entry;
        try {
          [entry] = await CustomerPayment.create([{
            _id: payment.requestId,
            customer: customerId,
            customerName: customer.name,
            amount: payment.amount,
            paymentMethod: payment.paymentMethod,
            reference: payment.reference,
            note: payment.note,
            balanceBefore,
            balanceAfter,
            recordedBy: req.user._id,
            recordedByName: req.user.name,
            date: recordedAt,
            cashDate
          }], { session });
        } catch (insertError) {
          throw insertError?.code === 11000 ? new PaymentIdTakenError() : insertError;
        }

        const audit = await recordAudit({
          user: req.user,
          action: 'CUSTOMER_PAYMENT_RECORD',
          entity: 'Customer',
          entityId: customerId,
          details: {
            paymentId: payment.requestId,
            amount: payment.amount,
            paymentMethod: payment.paymentMethod,
            balanceBefore,
            balanceAfter
          },
          req
        }, { session });
        return { kind: 'recorded', entry, customer: updated, auditId: audit._id };
      });
    } catch (transactionError) {
      if (!(transactionError instanceof PaymentIdTakenError)) throw transactionError;
      // The same request ID committed concurrently: answer from the committed ledger entry.
      const committed = await CustomerPayment.findById(payment.requestId).lean();
      outcome = committed
        ? { kind: 'replay', entry: committed, customer: await Customer.findById(committed.customer).lean() }
        : { kind: 'unconfirmed' };
    }

    switch (outcome.kind) {
      case 'recorded':
        return res.status(201).json({
          success: true,
          message: 'Payment recorded.',
          data: { payment: outcome.entry, customer: customerSummary(outcome.customer), auditId: outcome.auditId }
        });
      case 'replay':
        if (!samePayment(outcome.entry, payment, customerId, req.user)) {
          return res.status(409).json(refusePayment('This request ID was already used for a different payment.'));
        }
        return res.status(200).json({
          success: true,
          duplicate: true,
          message: 'This payment was already recorded.',
          data: { payment: outcome.entry, customer: customerSummary(outcome.customer) }
        });
      case 'overpayment':
        return res.status(409).json(OVERPAYMENT);
      case 'cashDay':
        return res.status(409).json(outcome.refusal);
      case 'notFound':
        return res.status(404).json(refusePayment('Customer not found.'));
      default:
        return res.status(503).json(refusePayment("This payment could not be confirmed. Check the customer's balance before trying again."));
    }
  } catch (err) { next(err); }
});

router.delete('/:id', protect, authorize('admin', 'manager'), async (req, res, next) => {
  try {
    const customer = await Customer.findByIdAndUpdate(req.params.id, { isDeleted: true }, { new: true });
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });
    await log({ user: req.user, action: 'CUSTOMER_DELETE', entity: 'Customer', entityId: customer._id, req });
    res.json({ success: true, message: 'Customer deleted.' });
  } catch (err) { next(err); }
});

module.exports = router;
