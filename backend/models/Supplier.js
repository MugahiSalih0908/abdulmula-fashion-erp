// models/Supplier.js

const mongoose = require('mongoose');

const supplierSchema = new mongoose.Schema({
  name:        { type: String, required: true, trim: true, maxlength: 100 },
  phone:       { type: String, trim: true },
  email:       { type: String, trim: true, lowercase: true },
  address:     { type: String, trim: true },
  company:     { type: String, trim: true },
  debtBalance: { type: Number, default: 0, min: 0 },   // we owe them
  notes:       { type: String, trim: true },
  isDeleted:   { type: Boolean, default: false },
  addedBy:     { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  // C17: the supplier write guard's counter (utils/supplierGuard.js). Internal only: never selected
  // by default and never accepted from a request. It has no default, so a new supplier document
  // never carries it; the first guarded write creates it.
  relationRevision: { type: Number, select: false }
}, { timestamps: true });

supplierSchema.index({ isDeleted: 1, name: 1, _id: 1 });
supplierSchema.index({ isDeleted: 1, debtBalance: 1 });

module.exports = mongoose.model('Supplier', supplierSchema);
