// Cash-closing preview calculations for CashClosingPage.jsx, tested in cashClosingPreview.test.mjs.

// A total from the cashbook snapshot as a finite number. Anything that is missing, not a number,
// NaN, ±Infinity or -0 counts as 0, and so does a value that cannot be converted at all (such as a
// Symbol or an object whose conversion throws). Every other value converts as Number() does.
export function toFiniteAmount(value) {
  let amount;
  try {
    amount = Number(value);
  } catch {
    return 0;
  }
  return Number.isFinite(amount) && amount !== 0 ? amount : 0;
}

// Expected drawer cash for today's live snapshot, term for term in the server's order
// (POST /api/cashbook/close in backend/routes/cashbook.js): opening + cash sales + cash customer
// repayments − expenses − cash supplier payments. customerCashRepayments holds Cash repayments
// only; mobile and bank repayments never reach the drawer and are not in the snapshot. A missing
// value (a response from an older server) counts as 0.
export function expectedClosingCash(today) {
  return toFiniteAmount(today?.openingCash) + toFiniteAmount(today?.livesCashSales) + toFiniteAmount(today?.customerCashRepayments) -
    toFiniteAmount(today?.liveExpenses) - toFiniteAmount(today?.cashSupplierPayments);
}
