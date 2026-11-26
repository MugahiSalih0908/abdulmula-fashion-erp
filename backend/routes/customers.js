// routes/customers.js – /api/customers

const express  = require('express');
const router   = express.Router();
const Customer = require('../models/Customer');
const Invoice  = require('../models/Invoice');
const { protect, authorize } = require('../middleware/auth');
const { log, recordAudit } = require('../utils/auditLogger');
const { runTransaction } = require('../utils/transactions');
const { getPaginationOptions, escapeRegExp } = require('../utils/queryPagination');
const { invoicesForUser, scopeInvoicesToCashier } = require('../utils/cashierAccess');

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

// Record a credit repayment
router.post('/:id/pay', protect, async (req, res, next) => {
  try {
    const { amount } = req.body;
    const pay = parseFloat(amount);
    if (!pay || pay <= 0) return res.status(400).json({ success: false, message: 'Enter a valid payment amount.' });

    const customer = await Customer.findById(req.params.id);
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });

    customer.creditBalance = Math.max(0, customer.creditBalance - pay);
    await customer.save();
    res.json({ success: true, data: customer, message: `$${pay.toFixed(2)} payment recorded for ${customer.name}.` });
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
