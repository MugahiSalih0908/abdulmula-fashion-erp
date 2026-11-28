// routes/suppliers.js – v5  admin + manager only

const express  = require('express');
const router   = express.Router();
const Supplier = require('../models/Supplier');
const PurchaseOrder = require('../models/PurchaseOrder');
const { protect, authorize } = require('../middleware/auth');
const { log, recordAudit } = require('../utils/auditLogger');
const { runTransaction } = require('../utils/transactions');
const { OPEN_PURCHASE_ORDER_STATUSES, claimLiveSupplier } = require('../utils/supplierGuard');
const { roundMoney } = require('../utils/purchaseOrderValidation');
const { getPaginationOptions, escapeRegExp } = require('../utils/queryPagination');

router.use(protect, authorize('admin','manager'));

router.get('/', async (req, res, next) => {
  try {
    const { search, hasDebt } = req.query;
    const filter = { isDeleted: false };

    if (search && String(search).trim()) {
      const pattern = new RegExp(escapeRegExp(String(search).trim()), 'i');
      filter.$or = [
        { name: pattern },
        { company: pattern },
        { email: pattern },
        { phone: pattern },
        { address: pattern }
      ];
    }
    if (hasDebt === 'true') filter.debtBalance = { $gt: 0 };

    const pagination = getPaginationOptions(req.query);
    if (!pagination) {
      const suppliers = await Supplier.find(filter).sort({ name: 1 });
      return res.json({ success: true, data: suppliers });
    }

    const [suppliers, total, summaryRows] = await Promise.all([
      Supplier.find(filter)
        .select('name phone email address company debtBalance createdAt updatedAt')
        .sort({ name: 1, _id: 1 })
        .skip(pagination.skip)
        .limit(pagination.limit)
        .lean(),
      Supplier.countDocuments(filter),
      Supplier.aggregate([
        { $match: { isDeleted: false } },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            totalDebt: { $sum: { $ifNull: ['$debtBalance', 0] } },
            withDebt: {
              $sum: { $cond: [{ $gt: [{ $ifNull: ['$debtBalance', 0] }, 0] }, 1, 0] }
            },
            withPhone: {
              $sum: { $cond: [{ $ne: [{ $ifNull: ['$phone', ''] }, ''] }, 1, 0] }
            },
            withEmail: {
              $sum: { $cond: [{ $ne: [{ $ifNull: ['$email', ''] }, ''] }, 1, 0] }
            }
          }
        }
      ])
    ]);

    const summary = summaryRows[0] || {
      count: 0,
      totalDebt: 0,
      withDebt: 0,
      withPhone: 0,
      withEmail: 0
    };

    res.json({
      success: true,
      data: suppliers,
      total,
      page: pagination.page,
      limit: pagination.limit,
      totalPages: Math.max(1, Math.ceil(total / pagination.limit)),
      summary
    });
  } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const s = await Supplier.findOne({ _id: req.params.id, isDeleted: false });
    if (!s) return res.status(404).json({ success: false, message: 'Supplier not found.' });
    res.json({ success: true, data: s });
  } catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
  try {
    const { name, phone, email, address, company, notes } = req.body;
    if (!name) return res.status(400).json({ success: false, message: 'Supplier name is required.' });
    const s = await Supplier.create({ name, phone, email, address, company, notes, addedBy: req.user._id });
    await log({ user: req.user, action:'SUPPLIER_CREATE', entity:'Supplier', entityId: s._id, req });
    res.status(201).json({ success: true, data: s });
  } catch (err) { next(err); }
});

// C17 (Stage 0): the generic update accepts only the six profile fields, for admins and managers.
// The debt balance, the deleted flag, ownership, IDs, timestamps, the internal guard counter, update
// operators ($set, $inc, ...), update pipelines (an array body), non-string values, an empty update
// and every other property are refused with 400 SUPPLIER_PROTECTED_FIELDS, and nothing from a
// refused request is stored. A refusal is not audited: no audit action exists for it. Supplier debt
// changes only through receiving and paying purchase orders; removing a supplier stays the admin
// DELETE below.
//
// An accepted update and its SUPPLIER_UPDATE entry commit together in one transaction (ADR-0001
// §12.4–§12.5): if the audit write fails, the update rolls back. The before/after values cover only
// the fields this update changed, as read inside that transaction, so a concurrent change makes the
// write conflict and the attempt is retried with a fresh read, never recorded against stale values.
const SUPPLIER_PROFILE_FIELDS = Object.freeze(['name', 'phone', 'email', 'address', 'company', 'notes']);
const SUPPLIER_PROTECTED_FIELDS = Object.freeze({
  success: false,
  message: "Only a supplier's name, phone, email, address, company and notes can be updated here.",
  code: 'SUPPLIER_PROTECTED_FIELDS'
});

// The fields to $set, or null when the request is refused: a JSON object with at least one field,
// every field on the allowlist and every value a string.
const supplierProfileUpdate = body => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const fields = Object.keys(body);
  if (fields.length === 0) return null;
  const allowed = fields.every(field => SUPPLIER_PROFILE_FIELDS.includes(field) && typeof body[field] === 'string');
  return allowed ? Object.fromEntries(fields.map(field => [field, body[field]])) : null;
};

router.put('/:id', async (req, res, next) => {
  try {
    const update = supplierProfileUpdate(req.body);
    if (!update) return res.status(400).json(SUPPLIER_PROTECTED_FIELDS);

    const supplier = await runTransaction(async session => {
      // Read again inside the transaction on every attempt: these are the values the update changes.
      const stored = await Supplier.findOne({ _id: req.params.id, isDeleted: false }).session(session).lean();
      if (!stored) return null; // missing or deleted: nothing is written
      const updated = await Supplier.findOneAndUpdate(
        { _id: stored._id, isDeleted: false },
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
        action: 'SUPPLIER_UPDATE',
        entity: 'Supplier',
        entityId: updated._id,
        details: { before, after },
        req
      }, { session });
      return updated;
    });
    if (!supplier) return res.status(404).json({ success: false, message: 'Supplier not found.' });
    res.json({ success: true, data: supplier });
  } catch (err) { next(err); }
});

// C17 (Stage 0): deletion stays admin-only and soft. It is refused while the supplier is still owed
// money (its debt balance, rounded to cents, is above zero), and then while any of its purchase
// orders is open (draft, ordered, received or partial); a fully paid order does not block it.
// Deleting never cancels a liability: reports keep counting deleted suppliers' debt, and existing
// orders keep their supplier link. The claim, both checks and the deleted flag run in one
// transaction, so no order can be linked to the supplier while it is being deleted
// (utils/supplierGuard.js); a refusal rolls the claim back. An unknown or already deleted supplier
// gets 404. SUPPLIER_DELETE stays the best-effort log() after the commit (ADR-0001 D5: the deletion
// changes no balance, debt or payment record), so a retried transaction never writes a second one.
// A stored debt balance that is missing or not a finite, non-negative number cannot be judged, so
// the deletion stops with an internal error inside the transaction: the claim and the deleted flag
// roll back, and the client gets the generic 500.
const SUPPLIER_HAS_DEBT = 'This supplier still has an unpaid balance. Settle it before deleting the supplier.';
const SUPPLIER_HAS_OPEN_ORDERS = 'This supplier has open purchase orders. Receive and pay them, or delete unpaid drafts, before deleting the supplier.';

const isValidDebtBalance = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const invalidDebtBalance = () => Object.assign(
  new Error('The supplier debt balance is not a finite, non-negative number.'),
  { name: 'InvalidDebtBalanceError' }
);

// A refusal thrown inside the transaction callback, so the transaction aborts and the claim rolls
// back. Every other error, including the 503 runTransaction() throws when retries run out, goes to
// the error handler.
const refusal = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const isRefusal = error => Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 500;

router.delete('/:id', authorize('admin'), async (req, res, next) => {
  try {
    const deleted = await runTransaction(async session => {
      const supplier = await claimLiveSupplier(req.params.id, session);
      if (!supplier) throw refusal(404, 'Supplier not found.');
      if (!isValidDebtBalance(supplier.debtBalance)) throw invalidDebtBalance();
      if (roundMoney(supplier.debtBalance) > 0) throw refusal(409, SUPPLIER_HAS_DEBT);
      const openOrder = await PurchaseOrder.exists(
        { supplier: supplier._id, status: { $in: OPEN_PURCHASE_ORDER_STATUSES } },
        { session }
      );
      if (openOrder) throw refusal(409, SUPPLIER_HAS_OPEN_ORDERS);

      const result = await Supplier.updateOne(
        { _id: supplier._id, isDeleted: { $ne: true } },
        { $set: { isDeleted: true } },
        { session }
      );
      if (result.modifiedCount !== 1) {
        throw new Error('The supplier could not be marked as deleted inside the transaction.');
      }
      return supplier;
    });

    await log({ user: req.user, action:'SUPPLIER_DELETE', entity:'Supplier', entityId: deleted._id, req });
    res.json({ success: true, message: 'Supplier deleted.' });
  } catch (err) {
    if (isRefusal(err)) return res.status(err.statusCode).json({ success: false, message: err.message });
    next(err);
  }
});

module.exports = router;
