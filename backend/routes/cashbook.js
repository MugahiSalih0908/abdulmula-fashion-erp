// routes/cashbook.js – daily cashbook and admin-approved closing workflow

const express = require('express');
const router = express.Router();
const CashBook = require('../models/CashBook');
const CashClosing = require('../models/CashClosing');
const ExchangeRate = require('../models/ExchangeRate');
const Invoice = require('../models/Invoice');
const Expense = require('../models/Expense');
const PurchaseOrder = require('../models/PurchaseOrder');
const CustomerPayment = require('../models/CustomerPayment');
const { protect, authorize } = require('../middleware/auth');
const { log, recordAudit } = require('../utils/auditLogger');
const { runTransaction } = require('../utils/transactions');
const { bumpCashDayGuard, ensureCashDayGuard } = require('../utils/cashDay');
// Shared cent-exact money helpers.
const invoiceCalculations = import('../../shared/invoiceCalculations.mjs');

const todayStr = () => new Date().toISOString().split('T')[0];

router.use(protect, authorize('admin', 'manager'));

const getDateBounds = date => {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(date);
  end.setHours(23, 59, 59, 999);
  return { start, end };
};

// A cashbook day (YYYY-MM-DD) as UTC instants: from its first millisecond up to, not including,
// the first millisecond of the next day, whatever the server's time zone.
const utcDayRange = date => {
  const start = new Date(`${date}T00:00:00.000Z`);
  return { $gte: start, $lt: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
};
const NON_CASH_REPAYMENT_METHODS = Object.freeze(['Mobile Transfer', 'Bank Transfer']);

// The day's totals. With a session (inside a transaction) the reads run one after another through
// it, so all of them see the transaction's snapshot; without one they run in parallel as before.
const getDailyFinancialTotals = async (date, session = null) => {
  const { start, end } = getDateBounds(date);
  const reads = [
    () => Invoice.aggregate([
      { $match: { date: { $gte: start, $lte: end }, paymentMethod: 'Cash' } },
      { $group: { _id: null, total: { $sum: '$grandTotal' } } }
    ]),
    () => Expense.aggregate([
      { $match: { date: { $gte: start, $lte: end } } },
      { $group: { _id: null, total: { $sum: '$amount' } } }
    ]),
    () => PurchaseOrder.aggregate([
      { $unwind: '$payments' },
      { $match: { 'payments.date': { $gte: start, $lte: end }, 'payments.paymentMethod': 'Cash' } },
      { $group: { _id: null, total: { $sum: '$payments.amount' } } }
    ]),
    // Cash customer repayments (S0-3), from the repayment ledger only. Each entry counts once, on
    // the cashbook day it was checked against when it was recorded (cashDate). Mobile and bank
    // repayments have no cash day, and only recorded entries count.
    () => CustomerPayment.aggregate([
      { $match: { cashDate: date, paymentMethod: 'Cash', status: 'recorded' } },
      { $group: { _id: null, total: { $sum: '$amount' } } }
    ]),
    // Mobile and bank customer repayments, reported separately and never part of expected cash:
    // the ledger's recorded entries of each method dated within the day's UTC bounds.
    () => CustomerPayment.aggregate([
      { $match: { paymentMethod: { $in: NON_CASH_REPAYMENT_METHODS }, status: 'recorded', date: utcDayRange(date) } },
      { $group: { _id: '$paymentMethod', total: { $sum: '$amount' } } }
    ])
  ];
  let results;
  if (session) {
    results = [];
    for (const read of reads) results.push(await read().session(session));
  } else {
    results = await Promise.all(reads.map(read => read()));
  }
  const [salesAgg, expenseAgg, supplierPaymentsAgg, repaymentsAgg, nonCashAgg] = results;
  const nonCash = Object.fromEntries(nonCashAgg.map(row => [row._id, row.total]));
  const { addCurrency } = await invoiceCalculations;

  return {
    cashSales: salesAgg[0]?.total || 0,
    recordedExpenses: expenseAgg[0]?.total || 0,
    cashSupplierPayments: supplierPaymentsAgg[0]?.total || 0,
    // Every ledger amount is exact to the cent, so rounding a sum to the cent removes only the
    // floating-point residue of adding them.
    customerCashRepayments: addCurrency(repaymentsAgg[0]?.total || 0),
    customerMobileRepayments: addCurrency(nonCash['Mobile Transfer'] || 0),
    customerBankRepayments: addCurrency(nonCash['Bank Transfer'] || 0)
  };
};

const getCashbookSnapshot = async (date, entry) => {
  const totals = await getDailyFinancialTotals(date);
  return {
    ...entry.toObject(),
    livesCashSales: totals.cashSales,
    liveExpenses: totals.recordedExpenses,
    cashSupplierPayments: totals.cashSupplierPayments,
    customerCashRepayments: totals.customerCashRepayments,
    customerMobileRepayments: totals.customerMobileRepayments,
    customerBankRepayments: totals.customerBankRepayments
  };
};

/* ── GET today ───────────────────────────────────────────────── */
router.get('/today', async (req, res, next) => {
  try {
    const date = todayStr();
    const entry = await CashBook.findOne({ date });
    if (!entry) {
      return res.json({
        success: true,
        data: null,
        code: 'CASHBOOK_NOT_OPEN',
        message: 'No cashbook entry is open for today.'
      });
    }
    res.json({ success: true, data: await getCashbookSnapshot(date, entry) });
  } catch (error) {
    next(error);
  }
});

/* ── POST open today ─────────────────────────────────────────── */
router.post('/open', async (req, res, next) => {
  try {
    const date = todayStr();
    let entry = await CashBook.findOne({ date });
    let created = false;

    if (!entry) {
      const previous = await CashBook.findOne({ date: { $lt: date } }).sort({ date: -1 });
      try {
        entry = await CashBook.create({
          date,
          openingCash: previous?.closingCash || 0,
          openedBy: req.user._id
        });
        created = true;
      } catch (error) {
        if (error.code !== 11000) throw error;
        entry = await CashBook.findOne({ date });
        if (!entry) throw error;
      }
    }

    if (created) {
      await log({
        user: req.user,
        action: 'CASHBOOK_CREATE',
        entity: 'CashBook',
        entityId: entry._id,
        details: { date, openingCash: entry.openingCash },
        req
      });
    }

    res.status(created ? 201 : 200).json({
      success: true,
      data: await getCashbookSnapshot(date, entry),
      message: created ? "Today's cashbook opened." : "Today's cashbook is already open."
    });
  } catch (error) {
    next(error);
  }
});

/* ── POST close day (submit for approval) ────────────────────── */
// Expected cash = opening + Cash invoices + cash customer repayments − expenses − cash supplier
// payments. Mobile and bank repayments are reported beside it and never change it. The checks, the
// totals, the closing and CASHBOOK_CLOSING_SUBMIT run in one transaction (S0-3), which also writes
// the day's guard record (utils/cashDay.js). A repayment that commits while the closing runs makes
// that write conflict, and the retry counts it.
router.post('/close', async (req, res, next) => {
  try {
    const actual = Number(req.body?.actualCash);
    const notes = String(req.body?.notes || '').trim();

    if (!Number.isFinite(actual) || actual < 0) {
      return res.status(400).json({ success: false, message: 'Enter a valid non-negative cash count.' });
    }
    if (notes.length > 500) {
      return res.status(400).json({ success: false, message: 'Closing notes must be 500 characters or fewer.' });
    }

    const date = todayStr();
    await ensureCashDayGuard(date); // created before the transaction; creates nothing else
    const outcome = await runTransaction(async session => {
      const entry = await CashBook.findOne({ date }).session(session);
      if (!entry) return { status: 404, body: { success: false, message: 'No cashbook entry for today.' } };
      if (entry.isClosed) return { status: 409, body: { success: false, message: 'This cashbook day is already closed.' } };

      const totals = await getDailyFinancialTotals(date, session);
      const expectedCash = Number(entry.openingCash || 0) +
        totals.cashSales +
        totals.customerCashRepayments -
        totals.recordedExpenses -
        totals.cashSupplierPayments;
      const diff = actual - expectedCash;

      const existing = await CashClosing.findOne({ date }).session(session);
      if (existing && existing.status === 'approved') {
        return { status: 409, body: { success: false, message: 'Day already closed and approved.' } };
      }

      await bumpCashDayGuard(date, session);
      const closing = await CashClosing.findOneAndUpdate(
        { date },
        {
          date,
          openingCash: entry.openingCash,
          expectedCash,
          actualCash: actual,
          shortage: diff < 0 ? Math.abs(diff) : 0,
          excess: diff > 0 ? diff : 0,
          totalSales: totals.cashSales,
          totalExpenses: totals.recordedExpenses,
          supplierCashPayments: totals.cashSupplierPayments,
          customerCashRepayments: totals.customerCashRepayments,
          customerMobileRepayments: totals.customerMobileRepayments,
          customerBankRepayments: totals.customerBankRepayments,
          status: 'pending_approval',
          notes,
          closedBy: req.user._id,
          closedByName: req.user.name
        },
        { upsert: true, new: true, runValidators: true, session }
      );

      await recordAudit({
        user: req.user,
        action: 'CASHBOOK_CLOSING_SUBMIT',
        entity: 'CashClosing',
        entityId: closing._id,
        details: {
          date,
          expectedCash,
          actualCash: actual,
          diff,
          supplierCashPayments: totals.cashSupplierPayments,
          customerCashRepayments: totals.customerCashRepayments,
          customerMobileRepayments: totals.customerMobileRepayments,
          customerBankRepayments: totals.customerBankRepayments
        },
        req
      }, { session });
      return { status: 200, body: { success: true, data: closing, message: 'Cash closing submitted for approval.' } };
    });

    res.status(outcome.status).json(outcome.body);
  } catch (error) {
    next(error);
  }
});

/* ── POST approve closing – admin only ───────────────────────── */
router.post('/approve/:id', authorize('admin'), async (req, res, next) => {
  try {
    const closing = await CashClosing.findById(req.params.id);
    if (!closing) return res.status(404).json({ success: false, message: 'Closing not found.' });
    if (closing.status === 'approved') return res.status(409).json({ success: false, message: 'Already approved.' });

    closing.status = 'approved';
    closing.approvedBy = req.user._id;
    closing.approvedByName = req.user.name;
    closing.approvedAt = new Date();
    await closing.save();

    await CashBook.findOneAndUpdate(
      { date: closing.date },
      { isClosed: true, closingCash: closing.actualCash, closedBy: req.user._id, closedAt: new Date() }
    );

    await log({
      user: req.user,
      action: 'CASHBOOK_CLOSING_APPROVE',
      entity: 'CashClosing',
      entityId: closing._id,
      details: { approved: true },
      req
    });
    res.json({ success: true, data: closing, message: 'Cash closing approved.' });
  } catch (error) {
    next(error);
  }
});

/* ── GET closings ────────────────────────────────────────────── */
router.get('/closings', async (req, res, next) => {
  try {
    const closings = await CashClosing.find().sort({ date: -1 }).limit(30);
    res.json({ success: true, data: closings });
  } catch (error) {
    next(error);
  }
});

/* ── GET cashbook history ────────────────────────────────────── */
router.get('/history', async (req, res, next) => {
  try {
    const entries = await CashBook.find().sort({ date: -1 }).limit(30);
    res.json({ success: true, data: entries });
  } catch (error) {
    next(error);
  }
});

/* ── Exchange rate ───────────────────────────────────────────── */
router.get('/rate', async (req, res, next) => {
  try {
    const rate = await ExchangeRate.findOne().sort({ createdAt: -1 });
    res.json({ success: true, data: rate || { usdToSsp: 1300, sspToUsd: 0.00077 } });
  } catch (error) {
    next(error);
  }
});

router.post('/rate', async (req, res, next) => {
  try {
    const usdToSsp = Number(req.body?.usdToSsp);
    if (!Number.isFinite(usdToSsp) || usdToSsp < 1) {
      return res.status(400).json({ success: false, message: 'Enter a valid exchange rate of at least 1.' });
    }
    const rate = await ExchangeRate.create({
      date: todayStr(),
      usdToSsp,
      sspToUsd: 1 / usdToSsp,
      setBy: req.user._id
    });
    res.json({ success: true, data: rate, message: 'Exchange rate updated.' });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
