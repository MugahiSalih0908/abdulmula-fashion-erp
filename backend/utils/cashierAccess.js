// utils/cashierAccess.js – C15a: the data a cashier (role "staff") may receive.
//
// A cashier never receives a product's cost price or supplier link, never receives the cost
// snapshot stored on invoice lines (unitCost, costKnown), and sees only the invoices that
// cashier sold. For admins and managers every helper returns its input unchanged, so their
// responses keep their existing contracts.

const isCashier = user => user?.role === 'staff';

// Product fields a cashier never receives, as a Mongoose exclusion projection.
const CASHIER_PRODUCT_EXCLUSION = '-costPrice -supplier';

// Restricts an invoice filter to the cashier's own sales. The seller condition is added last,
// so no other filter value can widen it.
const scopeInvoicesToCashier = (user, filter = {}) =>
  (isCashier(user) ? { ...filter, soldBy: user._id } : filter);

// Whether the invoice was sold by this user (soldBy may be an ID or a populated user).
const soldByUser = (invoice, user) => {
  const seller = invoice?.soldBy?._id ?? invoice?.soldBy;
  return seller != null && user?._id != null && String(seller) === String(user._id);
};

// A copy of the invoice without the cost snapshot on its lines. The original is not modified.
const withoutLineCosts = invoice => {
  if (!invoice || typeof invoice !== 'object') return invoice;
  const copy = typeof invoice.toJSON === 'function' ? invoice.toJSON() : { ...invoice };
  if (Array.isArray(copy.items)) {
    copy.items = copy.items.map(line => {
      if (!line || typeof line !== 'object') return line;
      const visible = { ...line };
      delete visible.unitCost;
      delete visible.costKnown;
      return visible;
    });
  }
  return copy;
};

const invoiceForUser = (invoice, user) => (isCashier(user) ? withoutLineCosts(invoice) : invoice);

const invoicesForUser = (invoices, user) =>
  (isCashier(user) && Array.isArray(invoices) ? invoices.map(withoutLineCosts) : invoices);

module.exports = {
  CASHIER_PRODUCT_EXCLUSION,
  invoiceForUser,
  invoicesForUser,
  isCashier,
  scopeInvoicesToCashier,
  soldByUser
};
