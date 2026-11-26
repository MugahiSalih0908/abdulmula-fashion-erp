import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { expectedClosingCash, toFiniteAmount } from './cashClosingCalculations.mjs';

// The cash-closing preview (cashClosingCalculations.mjs, used by CashClosingPage.jsx) against the
// server's closing formula (POST /api/cashbook/close in backend/routes/cashbook.js). The functions
// are imported and called directly. The page and module sources are read as text only, to check
// how the page uses the functions; no source is evaluated.
const page = readFileSync(new URL('./CashClosingPage.jsx', import.meta.url), 'utf8');
const calculations = readFileSync(new URL('./cashClosingCalculations.mjs', import.meta.url), 'utf8');

// The server's formula, term for term and in the same order, written with the live snapshot's
// names for the same totals (cashSales = livesCashSales, recordedExpenses = liveExpenses).
const serverExpectedCash = ({ openingCash, livesCashSales, customerCashRepayments, liveExpenses, cashSupplierPayments }) =>
  Number(openingCash || 0) + livesCashSales + customerCashRepayments - liveExpenses - cashSupplierPayments;

// The preview before customerCashRepayments existed.
const previousPreview = today => (Number(today?.openingCash) || 0) + (Number(today?.livesCashSales) || 0) -
  (Number(today?.liveExpenses) || 0) - (Number(today?.cashSupplierPayments) || 0);

// The backend's C13 example (cashbook.characterization.test.js), where the server's closing is 600.
const EXAMPLE = { openingCash: 100, livesCashSales: 500, customerCashRepayments: 80, liveExpenses: 30, cashSupplierPayments: 50 };

test('cash closing preview matches the server formula for the example: opening 100 + cash sales 500 + cash repayments 80 − expenses 30 − supplier payments 50 = 600', () => {
  assert.equal(serverExpectedCash(EXAMPLE), 600);
  assert.equal(expectedClosingCash(EXAMPLE), 600);
  // A full /api/cashbook/today snapshot carries more fields; only the five totals count.
  const snapshot = { _id: 'cashbook-1', date: '2026-11-23', isClosed: false, closingCash: 0, totalSalesCash: 0,
    totalExpenses: 0, totalReceived: 0, currency: 'USD', ...EXAMPLE };
  assert.equal(expectedClosingCash(snapshot), 600);
});

test('cash closing preview counts cash repayments exactly once and never counts mobile or bank repayments', () => {
  const withoutRepayments = { ...EXAMPLE, customerCashRepayments: 0 };
  assert.equal(expectedClosingCash(withoutRepayments), 520);
  assert.equal(expectedClosingCash(EXAMPLE) - expectedClosingCash(withoutRepayments), 80); // once, not twice
  // The server reports Cash repayments only. Any other repayment figure a response might carry
  // is not drawer cash and changes nothing.
  assert.equal(expectedClosingCash({ ...EXAMPLE, customerMobileRepayments: 40, customerBankRepayments: 60,
    nonCashRepayments: 100, customerRepayments: 180 }), 600);
  assert.doesNotMatch(page, /Mobile Transfer|Bank Transfer/);
  assert.doesNotMatch(calculations, /Mobile Transfer|Bank Transfer/);
});

test('cash closing preview treats a missing customerCashRepayments (an older server response) as 0 and gives the same figure as before', () => {
  const older = { openingCash: 100, livesCashSales: 500, liveExpenses: 30, cashSupplierPayments: 50 };
  for (const repayments of [undefined, null, '', 'not a number']) {
    const snapshot = repayments === undefined ? older : { ...older, customerCashRepayments: repayments };
    assert.equal(expectedClosingCash(snapshot), 520, String(repayments));
  }
  for (const snapshot of [older, { openingCash: 0.1, livesCashSales: 0.2, liveExpenses: 0.15, cashSupplierPayments: 0.05 },
    { openingCash: 1234.56, livesCashSales: 789.01, liveExpenses: 12.34, cashSupplierPayments: 0.99 }, {}, undefined, null]) {
    assert.equal(expectedClosingCash(snapshot), previousPreview(snapshot), JSON.stringify(snapshot));
  }
});

test('cash closing preview adds the terms in the server order, so cent amounts give exactly the server result', () => {
  const cases = [
    { openingCash: 0.1, livesCashSales: 0.2, customerCashRepayments: 0.3, liveExpenses: 0.15, cashSupplierPayments: 0.05 },
    { openingCash: 1234.56, livesCashSales: 789.01, customerCashRepayments: 45.67, liveExpenses: 12.34, cashSupplierPayments: 0.99 },
    { openingCash: 0, livesCashSales: 33.33, customerCashRepayments: 33.33, liveExpenses: 66.66, cashSupplierPayments: 0 },
    { openingCash: 19.99, livesCashSales: 0, customerCashRepayments: 0.01, liveExpenses: 0, cashSupplierPayments: 20 }
  ];
  for (const snapshot of cases) {
    assert.equal(expectedClosingCash(snapshot), serverExpectedCash(snapshot), JSON.stringify(snapshot));
  }
});

test('cash closing page uses one calculation for the Expected cash card and the close-day form, and the form shows customer cash repayments as their own line', () => {
  assert.ok(page.includes("import { expectedClosingCash, toFiniteAmount } from './cashClosingCalculations.mjs';"));
  assert.doesNotMatch(page, /function expectedClosingCash|function toFiniteAmount/); // one definition, in the module
  assert.ok(page.includes('const supplierCashPayments = toFiniteAmount(today?.cashSupplierPayments);'));
  assert.ok(page.includes('const customerCashRepayments = toFiniteAmount(today?.customerCashRepayments);'));
  assert.ok(page.includes('const netCash = expectedClosingCash(today);'));
  assert.ok(page.includes('<Metric label="Expected cash" value={money(netCash, fmt)} detail="Opening + cash sales + cash repayments − outflows"'));
  assert.ok(page.includes('netCash={netCash}\n') || page.includes('netCash={netCash}\r\n'));
  assert.ok(page.includes('customerCashRepayments={customerCashRepayments}'));
  // The form shows the value and compares the count with netCash; it never adds the value again.
  assert.ok(page.includes('function CloseDayForm({ openingCash, netCash, customerCashRepayments, customerMobileRepayments, customerBankRepayments, supplierCashPayments,'));
  assert.ok(page.includes('<strong className="tabular-nums">{fmt(customerCashRepayments || 0)}</strong>'));
  assert.ok(page.includes('const diff = Number.isFinite(actualCash) ? actualCash - netCash : null;'));
  const additions = source => (source.match(/[+-]\s*[\w?.()]*customerCashRepayments/g) || []).length;
  assert.deepEqual([additions(calculations), additions(page)], [1, 0], 'added once, in the module only');
  // The form's lines, in order, with the existing styling.
  const line = label => page.indexOf(`<span className="text-[var(--color-text-muted)]">${label}</span>`);
  const order = ['Opening cash', 'Customer cash repayments', 'Cash supplier payments', 'Expected closing cash'].map(line);
  assert.ok(order.every(index => index > 0), JSON.stringify(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test('cash closing preview counts NaN, ±Infinity, -0 and values that cannot be converted as 0, in every term', () => {
  const throwing = [Symbol('amount'), Object.create(null), { valueOf() { throw new Error('no value'); } },
    { [Symbol.toPrimitive]() { throw new Error('no primitive'); } }];
  const label = value => { try { return String(value); } catch { return `unconvertible ${typeof value}`; } };
  for (const value of [Number.NaN, Infinity, -Infinity, 'Infinity', '-Infinity', 1e309, -1e309, -0, '-0', ...throwing]) {
    let amount;
    assert.doesNotThrow(() => { amount = toFiniteAmount(value); }, label(value));
    assert.equal(amount, 0, label(value)); // strict equality: +0, never -0
  }
  // Each term on its own: the result is the formula with that term as 0.
  const cases = [
    ['openingCash', -Infinity, 500],
    ['livesCashSales', Number.NaN, 100],
    ['customerCashRepayments', Infinity, 520],
    ['liveExpenses', Symbol('expenses'), 630],
    ['cashSupplierPayments', Object.create(null), 650]
  ];
  for (const [term, value, expected] of cases) {
    let result;
    assert.doesNotThrow(() => { result = expectedClosingCash({ ...EXAMPLE, [term]: value }); }, term);
    assert.equal(result, expected, term);
  }
});

test('cash closing form shows customer mobile and bank repayments from the server as their own lines, normalized to 0 when missing, and they never change expected cash', () => {
  assert.ok(page.includes('const customerMobileRepayments = toFiniteAmount(today?.customerMobileRepayments);'));
  assert.ok(page.includes('const customerBankRepayments = toFiniteAmount(today?.customerBankRepayments);'));
  assert.ok(page.includes('customerMobileRepayments={customerMobileRepayments}'));
  assert.ok(page.includes('customerBankRepayments={customerBankRepayments}'));
  assert.ok(page.includes('<strong className="tabular-nums">{fmt(customerMobileRepayments || 0)}</strong>'));
  assert.ok(page.includes('<strong className="tabular-nums">{fmt(customerBankRepayments || 0)}</strong>'));
  // Shown after the expected-cash breakdown, in the same line style, never inside it.
  const line = label => page.indexOf(`<span className="text-[var(--color-text-muted)]">${label}</span>`);
  const order = ['Expected closing cash', 'Customer mobile repayments', 'Customer bank repayments'].map(line);
  assert.ok(order.every(index => index > 0), JSON.stringify(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // Never added to or subtracted from anything, in the page or the calculation module.
  for (const name of ['customerMobileRepayments', 'customerBankRepayments']) {
    const arithmetic = new RegExp(`[+-]\\s*[\\w?.()]*${name}|${name}\\s*[+-]`, 'g');
    assert.deepEqual([(page.match(arithmetic) || []).length, (calculations.match(arithmetic) || []).length], [0, 0], name);
  }
  // Missing in an older response: shown as 0, and expected cash is the cash formula alone.
  assert.deepEqual([toFiniteAmount(undefined), toFiniteAmount(null)], [0, 0]);
  for (const nonCash of [{}, { customerMobileRepayments: 40, customerBankRepayments: 60 }, { customerMobileRepayments: 1e6, customerBankRepayments: -5 }]) {
    assert.equal(expectedClosingCash({ ...EXAMPLE, ...nonCash }), 600, JSON.stringify(nonCash));
  }
});

test('toFiniteAmount() converts every other value exactly as the previous Number(value) || 0 did', () => {
  for (const value of [0, 12.5, -3, 600, 0.1, 1e300, '12.5', ' 7 ', '', 'abc', '1,234.50', '0x10', null, undefined,
    [], ['5'], true, false, 10n]) {
    assert.equal(toFiniteAmount(value), Number(value) || 0, typeof value === 'bigint' ? '10n' : JSON.stringify(value));
  }
});
