'use strict';
// utils/supplierGuard.js – the supplier write guard (Stage 0, C17)
//
// Snapshot isolation stops two transactions from both committing only when they write the same
// document. Deleting a supplier writes the supplier; creating a purchase order, moving a draft to
// another supplier or marking a draft as ordered writes the order. Without a shared write, a
// deletion could commit after reading "no open orders" while an order for that supplier was being
// created, and an order could commit after reading "supplier live" while the supplier was being
// deleted.
//
// Each of those transactions therefore claims the supplier first: one atomic findOneAndUpdate that
// matches only a supplier that is not deleted and increments its internal relationRevision
// counter. Whichever of two transactions claims the same supplier second gets a write conflict, and
// runTransaction() retries it with a fresh snapshot, in which it sees the other transaction's
// result (the deletion, or the new open order). The claim is also the existence check, so there is
// no gap between checking the supplier and writing the guard.
//
//  * $inc is required: a $set of an unchanged value writes nothing, so it would never conflict.
//  * timestamps: false, because a claim is not a change to the supplier: updatedAt stays as it is.
//  * The counter is never returned: the schema declares it select: false, a claim returns only the
//    fields its callers use, it has no default (so a new supplier document never carries it), and
//    the supplier update route accepts only the six profile fields.
//  * A claim runs only inside a transaction: outside one it would protect nothing.
//
// Receiving and paying an order do not claim: they settle existing obligations, including those of
// suppliers deleted before C17, and they already write the supplier's debtBalance in their own
// transaction.

const mongoose = require('mongoose');
const Supplier = require('../models/Supplier');

// The purchase-order statuses that still have, or can still create, an obligation to the supplier.
// Only 'paid' is closed. Any of these blocks a supplier deletion.
const OPEN_PURCHASE_ORDER_STATUSES = Object.freeze(['draft', 'ordered', 'received', 'partial']);

const hasActiveTransaction = session =>
  session instanceof mongoose.mongo.ClientSession && !session.hasEnded && session.inTransaction();

// Claims a live supplier inside the caller's transaction. Returns { _id, name, debtBalance }, or
// null when no supplier with this ID exists or it is deleted (then nothing is written).
const claimLiveSupplier = async (supplierId, session) => {
  if (!hasActiveTransaction(session)) {
    throw new Error('claimLiveSupplier() needs an active transaction session.');
  }
  return Supplier.findOneAndUpdate(
    { _id: supplierId, isDeleted: { $ne: true } },
    { $inc: { relationRevision: 1 } },
    { session, new: true, timestamps: false, projection: { name: 1, debtBalance: 1 }, lean: true }
  );
};

module.exports = { OPEN_PURCHASE_ORDER_STATUSES, claimLiveSupplier };
