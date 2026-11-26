// models/CustomerPayment.js – C12 (Stage 0, S0-3): the customer repayment ledger.
//
// One document per recorded repayment. Its _id is the client's request ID, so MongoDB's default
// unique _id index lets a repeated request record at most one payment; no other index is added
// (ADR-0001 D12). A repayment only reduces the customer's credit balance, and the balance before
// and after it are stored with the payment. A Cash repayment also records the cashbook day it was
// checked against and is counted in (cashDate); mobile and bank repayments have none.

const mongoose = require('mongoose');

const customerPaymentSchema = new mongoose.Schema({
  _id:            { type: String, required: true }, // the client's request ID
  customer:       { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
  customerName:   { type: String },                 // snapshot
  amount:         { type: Number, required: true, min: 0.01 },
  paymentMethod:  { type: String, enum: ['Cash', 'Mobile Transfer', 'Bank Transfer'], required: true },
  reference:      { type: String, trim: true, maxlength: 100 },
  note:           { type: String, trim: true, maxlength: 300 },
  balanceBefore:  { type: Number, required: true, min: 0 },
  balanceAfter:   { type: Number, required: true, min: 0 },
  status:         { type: String, enum: ['recorded'], default: 'recorded' },
  recordedBy:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  recordedByName: { type: String },
  date:           { type: Date, default: Date.now },
  cashDate:       { type: String, match: /^\d{4}-\d{2}-\d{2}$/, required() { return this.paymentMethod === 'Cash'; } }
}, { timestamps: true });

module.exports = mongoose.model('CustomerPayment', customerPaymentSchema);
