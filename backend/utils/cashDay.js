'use strict';
// utils/cashDay.js – cash-day rules for cash customer repayments, and the per-day guard that keeps a
// cash closing consistent with every repayment of its day (Stage 0, S0-3; ADR-0001 §6.1 item 3 and
// finding A1).
//
// A cash repayment puts money in the drawer, so it follows the cash-day rules that cash supplier
// payments follow in routes/purchaseOrders.js (that route is not changed here): the day's
// cashbook must be open, not closed, and without a submitted or approved closing. Mobile and bank
// repayments never reach the drawer and are never refused for the day's state.
//
// Snapshot isolation stops two transactions from both committing only when they write the same
// document, so reading the cashbook or the closing is not enough. Every repayment and every
// closing submission therefore increments its day's CashDayGuard record inside its transaction.
// The record exists independently of the day's cashbook, so this holds on a day that had no
// cashbook when the repayment started. Whichever of the two writes the guard second conflicts and
// is retried with a fresh read, which gives exactly two outcomes:
//  * the repayment wrote first: it commits first, and the closing (retried) counts it;
//  * the closing wrote first: it commits first without the repayment; on its retry a cash
//    repayment sees the submitted closing and is refused, and a mobile or bank repayment is
//    recorded after the closing, which stays as submitted (the live totals show it).
//
// The guard record is created before the transaction starts (ensureCashDayGuard), because a
// transaction cannot safely be the first to insert a document another transaction may insert at
// the same moment. Inside the transaction it is only updated (bumpCashDayGuard).

const CashBook = require('../models/CashBook');
const CashClosing = require('../models/CashClosing');
const CashDayGuard = require('../models/CashDayGuard');

// The cashbook day of an instant: the server's UTC date, as todayStr() in routes/cashbook.js and
// the cash supplier-payment check use. Juba business days (AD-08) come in a later stage.
const cashDayOf = instant => instant.toISOString().slice(0, 10);

const CASH_DAY_REFUSALS = Object.freeze({
  notOpen: Object.freeze({
    success: false,
    message: "Open today's cashbook before recording a cash repayment. Nothing was recorded.",
    code: 'CASHBOOK_NOT_OPEN'
  }),
  closed: Object.freeze({
    success: false,
    message: "Today's cashbook is already closed, so this cash repayment was not recorded.",
    code: 'CASHBOOK_DAY_CLOSED'
  }),
  closingSubmitted: Object.freeze({
    success: false,
    message: "Today's cash closing has already been submitted, so this cash repayment was not recorded.",
    code: 'CASHBOOK_CLOSING_SUBMITTED'
  })
});

// The refusal for a cash movement into `date`, or null when the day accepts it. Reads through the
// caller's transaction session.
const cashDayRefusal = async (date, session) => {
  const cashbook = await CashBook.findOne({ date }).session(session).lean();
  if (!cashbook) return CASH_DAY_REFUSALS.notOpen;
  if (cashbook.isClosed) return CASH_DAY_REFUSALS.closed;
  const submitted = await CashClosing.exists({ date, status: { $in: ['pending_approval', 'approved'] } }).session(session);
  return submitted ? CASH_DAY_REFUSALS.closingSubmitted : null;
};

// Creates the day's guard record if it does not exist yet. Called before runTransaction(), never
// inside one. It creates nothing else: no cashbook and no closing. Two requests creating the same
// day's record at once are both fine, because a duplicate _id means the record exists.
const ensureCashDayGuard = async date => {
  try {
    await CashDayGuard.updateOne({ _id: date }, { $setOnInsert: { cashRevision: 0 } }, { upsert: true });
  } catch (error) {
    if (error?.code !== 11000) throw error;
  }
};

// Increments the day's guard inside the caller's transaction (see the header). The record was
// created before the transaction started; if it is missing, the guard would be missing, so the
// transaction is stopped instead.
const bumpCashDayGuard = async (date, session) => {
  const guard = await CashDayGuard.findOneAndUpdate({ _id: date }, { $inc: { cashRevision: 1 } }, { session, new: true, lean: true });
  if (!guard) throw new Error('The cash-day guard was not found inside the transaction.');
};

module.exports = { CASH_DAY_REFUSALS, bumpCashDayGuard, cashDayOf, cashDayRefusal, ensureCashDayGuard };
