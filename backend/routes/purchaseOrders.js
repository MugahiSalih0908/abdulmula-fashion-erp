// routes/purchaseOrders.js – controlled order, receiving and supplier-payment workflow
// Create/order/receive/pay = admin + manager | Edit/delete draft = admin only

const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const PurchaseOrder = require('../models/PurchaseOrder');
const Product = require('../models/Product');
const Supplier = require('../models/Supplier');
const StockMovement = require('../models/StockMovement');
const CashBook = require('../models/CashBook');
const CashClosing = require('../models/CashClosing');
const { protect, authorize } = require('../middleware/auth');
const { log, recordAudit } = require('../utils/auditLogger');
const { runTransaction } = require('../utils/transactions');
const { claimLiveSupplier } = require('../utils/supplierGuard');
const {
  calculatePurchaseOrderTotals,
  normalizeSupplierPayment,
  roundMoney
} = require('../utils/purchaseOrderValidation');

router.use(protect, authorize('admin', 'manager'));

const sendValidationError = (res, error) => res.status(error.statusCode || 400).json({
  success: false,
  message: error.message
});

// C17: a refusal thrown inside a runTransaction() callback, so the transaction aborts and the
// supplier claim (utils/supplierGuard.js) rolls back. In the routes that use runTransaction(), only a
// 4xx refusal is answered here; every other error, including the 503 runTransaction() throws when
// retries run out, goes to the error handler, which sends it and writes its log line.
const refusal = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const isRefusal = error => Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 500;

const resolveOrderLines = async (items, session) => {
  const totals = calculatePurchaseOrderTotals(items);
  const lineItems = [];

  for (const item of totals.items) {
    if (!mongoose.isValidObjectId(item.productId)) {
      throw Object.assign(new Error('Choose a valid product for each line item.'), { statusCode: 400 });
    }

    const product = await Product.findOne({
      _id: item.productId,
      isDeleted: { $ne: true }
    }).session(session || null);

    if (!product) {
      throw Object.assign(new Error('One of the selected products is no longer available.'), { statusCode: 404 });
    }

    const lineTotal = roundMoney(item.quantity * item.unitCost);
    lineItems.push({
      product: product._id,
      productName: product.name,
      quantity: item.quantity,
      unitCost: item.unitCost,
      lineTotal
    });
  }

  const calculated = calculatePurchaseOrderTotals(totals.items, 0);
  return {
    lineItems,
    subtotal: calculated.subtotal
  };
};

/* ── GET /api/purchase-orders ─────────────────────────────────── */
router.get('/', async (req, res, next) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));
    const filter = {};

    if (req.query.supplier) {
      if (!mongoose.isValidObjectId(req.query.supplier)) {
        return res.status(400).json({ success: false, message: 'Invalid supplier filter.' });
      }
      filter.supplier = req.query.supplier;
    }

    if (req.query.status && req.query.status !== 'all') {
      const statuses = ['draft', 'ordered', 'received', 'partial', 'paid'];
      if (!statuses.includes(req.query.status)) {
        return res.status(400).json({ success: false, message: 'Invalid purchase order status filter.' });
      }
      filter.status = req.query.status;
    }

    const [orders, total] = await Promise.all([
      PurchaseOrder.find(filter)
        .populate('supplier', 'name phone email')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      PurchaseOrder.countDocuments(filter)
    ]);

    res.json({ success: true, data: orders, total, page, limit });
  } catch (error) {
    next(error);
  }
});

/* ── GET /api/purchase-orders/:id ─────────────────────────────── */
router.get('/:id', async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid purchase order ID.' });
    }
    const po = await PurchaseOrder.findById(req.params.id)
      .populate('supplier', 'name phone email')
      .populate('payments.recordedBy', 'name');
    if (!po) return res.status(404).json({ success: false, message: 'Purchase order not found.' });
    res.json({ success: true, data: po });
  } catch (error) {
    next(error);
  }
});

/* ── POST /api/purchase-orders ────────────────────────────────── */
// C17: the supplier claim (utils/supplierGuard.js), the order and PURCHASE_ORDER_CREATE commit
// together in one transaction (ADR-0001 §12.4–§12.5). A supplier deleted before or while the order
// is created gives 404 and no order; an audit-write failure leaves no order. The refusals, their
// messages and their order are unchanged.
router.post('/', async (req, res, next) => {
  try {
    const { supplierId, items, discount, note } = req.body || {};
    if (!mongoose.isValidObjectId(supplierId)) {
      return res.status(400).json({ success: false, message: 'Choose a valid supplier.' });
    }

    const po = await runTransaction(async session => {
      const supplier = await claimLiveSupplier(supplierId, session);
      if (!supplier) throw refusal(404, 'Supplier not found.');

      const totals = calculatePurchaseOrderTotals(items, discount);
      if (String(note || '').trim().length > 400) {
        throw refusal(400, 'Purchase order note must be 400 characters or fewer.');
      }

      const { lineItems } = await resolveOrderLines(totals.items, session);
      // A new document on every attempt: nothing from an aborted attempt is reused.
      const [created] = await PurchaseOrder.create([{
        supplier: supplier._id,
        supplierName: supplier.name,
        items: lineItems,
        subtotal: totals.subtotal,
        discount: totals.discount,
        grandTotal: totals.grandTotal,
        amountPaid: 0,
        balanceDue: totals.grandTotal,
        status: 'draft',
        note: String(note || '').trim(),
        createdBy: req.user._id
      }], { session });

      await recordAudit({
        user: req.user,
        action: 'PURCHASE_ORDER_CREATE',
        entity: 'PurchaseOrder',
        entityId: created._id,
        details: { poNumber: created.poNumber, grandTotal: created.grandTotal },
        req
      }, { session });
      return created;
    });

    res.status(201).json({ success: true, data: po, message: 'Draft purchase order created.' });
  } catch (error) {
    if (isRefusal(error)) return sendValidationError(res, error);
    next(error);
  }
});

/* ── PUT /api/purchase-orders/:id – draft only, admin only ────── */
// C17: one transaction loads the draft, claims the target supplier (the current one when no
// supplierId is sent, so a draft of a deleted supplier can only be moved to a live one), saves the
// draft and records PURCHASE_ORDER_UPDATE; an audit-write failure leaves the draft unchanged. The
// previous supplier is not claimed: moving a draft away from it cannot link anything to it. The
// refusals, their messages and their order are unchanged.
router.put('/:id', authorize('admin'), async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid purchase order ID.' });
    }

    const po = await runTransaction(async session => {
      // Loaded inside the transaction on every attempt, so a retry never reuses a document.
      const order = await PurchaseOrder.findById(req.params.id).session(session);
      if (!order) throw refusal(404, 'Purchase order not found.');
      if (order.status !== 'draft' || order.payments?.length) {
        throw refusal(409, 'Only unpaid draft purchase orders can be edited.');
      }

      const supplierId = req.body?.supplierId || String(order.supplier);
      if (!mongoose.isValidObjectId(supplierId)) throw refusal(400, 'Choose a valid supplier.');
      const supplier = await claimLiveSupplier(supplierId, session);
      if (!supplier) throw refusal(404, 'Supplier not found.');

      const items = req.body?.items || order.items.map(item => ({
        productId: String(item.product),
        quantity: item.quantity,
        unitCost: item.unitCost
      }));
      const totals = calculatePurchaseOrderTotals(items, req.body?.discount ?? order.discount);
      const note = req.body?.note === undefined ? order.note : String(req.body.note || '').trim();
      if (note.length > 400) {
        throw refusal(400, 'Purchase order note must be 400 characters or fewer.');
      }
      const { lineItems } = await resolveOrderLines(totals.items, session);

      order.supplier = supplier._id;
      order.supplierName = supplier.name;
      order.items = lineItems;
      order.subtotal = totals.subtotal;
      order.discount = totals.discount;
      order.grandTotal = totals.grandTotal;
      order.balanceDue = totals.grandTotal;
      order.note = note;
      await order.save({ session });

      await recordAudit({
        user: req.user,
        action: 'PURCHASE_ORDER_UPDATE',
        entity: 'PurchaseOrder',
        entityId: order._id,
        details: { poNumber: order.poNumber },
        req
      }, { session });
      return order;
    });

    res.json({ success: true, data: po, message: 'Draft purchase order updated.' });
  } catch (error) {
    if (isRefusal(error)) return sendValidationError(res, error);
    next(error);
  }
});

/* ── DELETE /api/purchase-orders/:id – draft only, admin only ── */
router.delete('/:id', authorize('admin'), async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid purchase order ID.' });
    }
    const po = await PurchaseOrder.findById(req.params.id);
    if (!po) return res.status(404).json({ success: false, message: 'Purchase order not found.' });
    if (po.status !== 'draft' || po.payments?.length) {
      return res.status(409).json({ success: false, message: 'Only unpaid draft purchase orders can be deleted.' });
    }

    await PurchaseOrder.findByIdAndDelete(req.params.id);
    await log({
      user: req.user,
      action: 'PURCHASE_ORDER_DELETE',
      entity: 'PurchaseOrder',
      entityId: po._id,
      details: { poNumber: po.poNumber },
      req
    });
    res.json({ success: true, message: 'Draft purchase order deleted.' });
  } catch (error) {
    next(error);
  }
});

/* ── PATCH /api/purchase-orders/:id/order – draft to ordered ─── */
// C17: marking a draft as ordered turns it into an obligation to its supplier, so the supplier is
// claimed in the same transaction (utils/supplierGuard.js). A draft whose supplier was deleted
// (before C17, when deletion had no checks) gets 404 "Supplier not found." and stays a draft, and a
// deletion of the supplier at the same moment is serialized with it. PURCHASE_ORDER_ORDERED stays
// the best-effort log() after the commit, as before (it moves into the transaction with
// S0-5b-backend, ADR-0001 §12.10).
router.patch('/:id/order', async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid purchase order ID.' });
    }
    const po = await runTransaction(async session => {
      // Loaded inside the transaction on every attempt, so a retry never reuses a document.
      const order = await PurchaseOrder.findById(req.params.id).session(session);
      if (!order) throw refusal(404, 'Purchase order not found.');
      if (order.status !== 'draft') {
        throw refusal(409, 'Only draft purchase orders can be marked as ordered.');
      }
      if (!(await claimLiveSupplier(order.supplier, session))) throw refusal(404, 'Supplier not found.');

      order.status = 'ordered';
      await order.save({ session });
      return order;
    });

    await log({
      user: req.user,
      action: 'PURCHASE_ORDER_ORDERED',
      entity: 'PurchaseOrder',
      entityId: po._id,
      details: { poNumber: po.poNumber },
      req
    });
    res.json({ success: true, data: po, message: 'Purchase order marked as ordered.' });
  } catch (error) {
    if (isRefusal(error)) return sendValidationError(res, error);
    next(error);
  }
});

/* ── PATCH /api/purchase-orders/:id/receive – ordered only ───── */
router.patch('/:id/receive', async (req, res, next) => {
  const session = await mongoose.startSession();
  try {
    let receivedOrder;

    await session.withTransaction(async () => {
      if (!mongoose.isValidObjectId(req.params.id)) {
        throw Object.assign(new Error('Invalid purchase order ID.'), { statusCode: 400 });
      }

      const po = await PurchaseOrder.findById(req.params.id).session(session);
      if (!po) throw Object.assign(new Error('Purchase order not found.'), { statusCode: 404 });
      if (po.status !== 'ordered') {
        throw Object.assign(new Error('Only ordered purchase orders can be received.'), { statusCode: 409 });
      }

      const supplier = await Supplier.findById(po.supplier).session(session);
      if (!supplier) throw Object.assign(new Error('The supplier linked to this order no longer exists.'), { statusCode: 409 });

      for (const item of po.items) {
        const product = await Product.findById(item.product).session(session);
        if (!product || product.isDeleted) {
          throw Object.assign(new Error('A product on this purchase order no longer exists. No stock was changed.'), { statusCode: 409 });
        }

        const before = Number(product.quantity) || 0;
        product.quantity = before + item.quantity;
        product.costPrice = item.unitCost;
        await product.save({ session });
        await StockMovement.create([{
          product: item.product,
          type: 'purchase',
          quantity: item.quantity,
          before,
          after: product.quantity,
          reference: po.poNumber,
          note: 'Purchase received – ' + po.poNumber,
          performedBy: req.user._id
        }], { session });
      }

      supplier.debtBalance = Number(supplier.debtBalance || 0) + Number(po.balanceDue || 0);
      await supplier.save({ session });

      // C17 F-1 (Option A, approved by the owner on 28 November 2026): receiving settles an order
      // with nothing left to pay, without recording a payment (no payment entry, cash movement or
      // SUPPLIER_PAYMENT). The decision uses the order's figures as stored, read again here without
      // Mongoose's casting and schema defaults, so a missing, null, non-numeric or non-finite
      // figure can never count as 0. The order is settled only when:
      //  * grandTotal, amountPaid and balanceDue are each a finite number, not below 0;
      //  * the total less payments is not below 0 before rounding: an overpaid order is never
      //    settled, even when it is overpaid by less than half a cent, which roundMoney() would
      //    turn into -0, a value equal to 0;
      //  * the total less payments and the stored balance due both round to 0.
      // Every other order stays 'received': a positive balance (0.01 included), and an overpaid,
      // inconsistent or malformed record, which a person must reconcile.
      const stored = await PurchaseOrder.findById(po._id)
        .select('grandTotal amountPaid balanceDue')
        .session(session)
        .lean();
      const isStoredAmount = value => Number.isFinite(value) && value >= 0;
      const outstanding = isStoredAmount(stored?.grandTotal) && isStoredAmount(stored?.amountPaid)
        ? stored.grandTotal - stored.amountPaid
        : Number.NaN;
      const nothingLeftToPay =
        Number.isFinite(outstanding) && outstanding >= 0 && roundMoney(outstanding) === 0 &&
        isStoredAmount(stored?.balanceDue) && roundMoney(stored.balanceDue) === 0;
      po.status = nothingLeftToPay ? 'paid' : 'received';
      po.receivedAt = new Date();
      await po.save({ session });
      receivedOrder = po;
    });

    await log({
      user: req.user,
      action: 'PURCHASE_ORDER_RECEIVE',
      entity: 'PurchaseOrder',
      entityId: receivedOrder._id,
      details: { poNumber: receivedOrder.poNumber, grandTotal: receivedOrder.grandTotal },
      req
    });
    res.json({ success: true, data: receivedOrder, message: 'Goods received and stock updated.' });
  } catch (error) {
    if (error.statusCode) return sendValidationError(res, error);
    next(error);
  } finally {
    await session.endSession();
  }
});

/* ── PATCH /api/purchase-orders/:id/pay – received only ──────── */
router.patch('/:id/pay', async (req, res, next) => {
  const session = await mongoose.startSession();
  try {
    let updatedOrder;
    let payment;

    await session.withTransaction(async () => {
      if (!mongoose.isValidObjectId(req.params.id)) {
        throw Object.assign(new Error('Invalid purchase order ID.'), { statusCode: 400 });
      }

      const po = await PurchaseOrder.findById(req.params.id).session(session);
      if (!po) throw Object.assign(new Error('Purchase order not found.'), { statusCode: 404 });

      payment = normalizeSupplierPayment(req.body, {
        balanceDue: po.balanceDue,
        status: po.status
      });

      if (payment.paymentMethod === 'Cash') {
        const paymentDate = payment.date.toISOString().slice(0, 10);
        const cashbook = await CashBook.findOne({ date: paymentDate }).session(session);
        if (!cashbook) {
          throw Object.assign(new Error('Open the cashbook for this date before recording a cash supplier payment.'), { statusCode: 409 });
        }
        if (cashbook.isClosed) {
          throw Object.assign(new Error('This cashbook day is already closed. Record the payment through an approved adjustment workflow.'), { statusCode: 409 });
        }
        const pendingClosing = await CashClosing.findOne({
          date: paymentDate,
          status: { $in: ['pending_approval', 'approved'] }
        }).session(session);
        if (pendingClosing) {
          throw Object.assign(new Error('This cashbook day has a closing submitted or approved. Resolve the closing before recording another cash payment.'), { statusCode: 409 });
        }
      }

      const supplier = await Supplier.findById(po.supplier).session(session);
      if (!supplier) throw Object.assign(new Error('The supplier linked to this order no longer exists.'), { statusCode: 409 });

      po.payments.push({ ...payment, recordedBy: req.user._id });
      po.amountPaid = roundMoney(Number(po.amountPaid || 0) + payment.amount);
      po.balanceDue = Math.max(0, roundMoney(Number(po.grandTotal) - po.amountPaid));
      po.status = po.balanceDue === 0 ? 'paid' : 'partial';
      await po.save({ session });

      const supplierDebt = Number(supplier.debtBalance || 0);
      if (supplierDebt + 0.000001 < payment.amount) {
        throw Object.assign(new Error('The supplier account balance is lower than this purchase order balance. Reconcile the supplier account before recording payment.'), { statusCode: 409 });
      }
      supplier.debtBalance = Math.max(0, roundMoney(supplierDebt - payment.amount));
      await supplier.save({ session });
      updatedOrder = po;
    });

    await log({
      user: req.user,
      action: 'SUPPLIER_PAYMENT',
      entity: 'PurchaseOrder',
      entityId: updatedOrder._id,
      details: {
        poNumber: updatedOrder.poNumber,
        amount: payment.amount,
        paymentMethod: payment.paymentMethod,
        reference: payment.reference
      },
      req
    });

    res.json({
      success: true,
      data: updatedOrder,
      message: 'Supplier payment recorded.'
    });
  } catch (error) {
    if (error.statusCode) return sendValidationError(res, error);
    next(error);
  } finally {
    await session.endSession();
  }
});

module.exports = router;
