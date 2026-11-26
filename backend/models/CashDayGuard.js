// models/CashDayGuard.js – Stage 0, S0-3: one record per cashbook day, whether or not that day's
// cashbook exists.
//
// Its _id is the day itself (YYYY-MM-DD, the server's UTC date, like every cashbook day), so
// MongoDB's default unique _id index identifies it and no other index is added (ADR-0001 D12).
// Every customer repayment (cash, mobile and bank) and every closing submission for the day
// increments cashRevision inside its transaction (utils/cashDay.js). Any two of them therefore
// write one shared document and can never both commit unseen by each other. The counter counts
// nothing, is never returned by the API, and the record is never deleted.

const mongoose = require('mongoose');

const cashDayGuardSchema = new mongoose.Schema({
  _id:          { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  cashRevision: { type: Number, required: true, default: 0, min: 0 }
}, {
  collection: 'cashdayguards',
  versionKey: false,
  timestamps: { createdAt: true, updatedAt: false }
});

module.exports = mongoose.model('CashDayGuard', cashDayGuardSchema);
