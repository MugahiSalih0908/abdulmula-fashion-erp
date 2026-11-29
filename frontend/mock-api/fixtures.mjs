// mock-api/fixtures.mjs
// SAMPLE DATA ONLY for local development and Playwright tests.
// Nothing here comes from, or is ever sent to, MongoDB, Render or any real system.
// Names, e-mails (example.invalid) and phone numbers are placeholders.

const DAY = 24 * 60 * 60 * 1000;
const pad = value => String(value).padStart(2, '0');
export const toDateKey = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export const SAMPLE_USER = Object.freeze({
  _id: 'sample-user-admin',
  name: 'Sample Admin',
  email: 'admin@example.invalid',
  role: 'admin',
  isActive: true,
  isVerified: true
});

const PRODUCT_ROWS = [
  ['Classic cotton polo shirt', 'Men', 18, 9.5, 42, 'M', 'Navy'],
  ['Slim fit chino trousers', 'Men', 24, 12, 18, '32', 'Khaki'],
  ['Linen kaftan', 'Men', 35, 19, 4, 'L', 'White'],
  ['Embroidered jalabiya', 'Men', 40, 22, 0, 'XL', 'Cream'],
  ['Floral maxi dress', 'Women', 32, 15, 26, 'M', 'Rose'],
  ['Silk blend abaya', 'Women', 55, 30, 9, 'L', 'Black'],
  ['Pleated midi skirt', 'Women', 22, 10, 3, 'S', 'Olive'],
  ['Sudanese silk toub – gold trim', 'Sudanese Silk Toub Wraps', 85, 48, 7, 'Free size', 'Gold'],
  ['Sudanese silk toub – classic', 'Sudanese Silk Toub Wraps', 70, 38, 12, 'Free size', 'Emerald'],
  ['Girls party dress', 'Girls', 20, 9, 15, '8Y', 'Pink'],
  ['Boys denim jacket', 'Boys', 26, 13, 2, '10Y', 'Blue'],
  ['Kids hoodie', 'Kids', 16, 7, 30, '6Y', 'Grey'],
  ['Leather sandals', 'Accessories', 19, 8, 22, '42', 'Brown'],
  ['Woven handbag', 'Accessories', 28, 12, 0, 'One size', 'Tan'],
  ['Cotton headscarf', 'Accessories', 8, 3, 60, 'One size', 'Assorted'],
  ['Gift wrapping set', 'Other', 4, 1.5, 40, '—', 'Assorted']
];

const CUSTOMER_ROWS = [
  ['Sample Customer — Amina', '+211 900 000 101', 45],
  ['Sample Customer — Deng', '+211 900 000 102', 0],
  ['Sample Customer — Grace', '+211 900 000 103', 120],
  ['Sample Customer — Lual', '+211 900 000 104', 0],
  ['Sample Customer — Nyibol', '+211 900 000 105', 15],
  ['Sample Customer — Peter', '+211 900 000 106', 0]
];

const SUPPLIER_ROWS = [
  ['Sample Supplier — Textiles', 'Sample Textiles Co.', 250],
  ['Sample Supplier — Footwear', 'Sample Footwear Ltd.', 0],
  ['Sample Supplier — Silk', 'Sample Silk House', 640]
];

export function createFixtures(now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0);
  const daysAgo = days => new Date(today.getTime() - days * DAY);

  const products = PRODUCT_ROWS.map(([name, category, price, costPrice, quantity, size, color], index) => ({
    _id: `sample-product-${index + 1}`,
    name,
    sku: `SMP-${String(index + 1).padStart(3, '0')}`,
    barcode: `6000000000${String(index + 1).padStart(3, '0')}`,
    price,
    costPrice,
    quantity,
    category,
    size,
    color,
    description: 'Sample product for local testing.',
    imageUrl: '',
    lowStockThreshold: 5,
    isDeleted: false,
    supplier: { _id: `sample-supplier-${(index % 3) + 1}`, name: SUPPLIER_ROWS[index % 3][0] },
    createdAt: daysAgo(40 - index).toISOString(),
    updatedAt: daysAgo(index % 5).toISOString()
  }));

  const customers = CUSTOMER_ROWS.map(([name, phone, creditBalance], index) => ({
    _id: `sample-customer-${index + 1}`,
    name,
    phone,
    email: `customer${index + 1}@example.invalid`,
    address: 'Sample address',
    creditBalance,
    totalPurchases: 150 + index * 85,
    notes: '',
    isDeleted: false,
    createdAt: daysAgo(60 - index * 5).toISOString()
  }));

  const suppliers = SUPPLIER_ROWS.map(([name, company, debtBalance], index) => ({
    _id: `sample-supplier-${index + 1}`,
    name,
    company,
    phone: `+211 900 000 2${String(index + 1).padStart(2, '0')}`,
    email: `supplier${index + 1}@example.invalid`,
    address: 'Sample address',
    debtBalance,
    notes: '',
    isDeleted: false,
    createdAt: daysAgo(90 - index * 10).toISOString()
  }));

  const staff = [
    SAMPLE_USER,
    { _id: 'sample-user-manager', name: 'Sample Manager', email: 'manager@example.invalid', role: 'manager', isActive: true, isVerified: true },
    { _id: 'sample-user-cashier-1', name: 'Sample Cashier One', email: 'cashier1@example.invalid', role: 'staff', isActive: true, isVerified: true },
    { _id: 'sample-user-cashier-2', name: 'Sample Cashier Two', email: 'cashier2@example.invalid', role: 'staff', isActive: false, isVerified: true }
  ].map((member, index) => ({ ...member, salary: 0, lastLogin: daysAgo(index).toISOString(), createdAt: daysAgo(120 - index * 20).toISOString() }));

  const payments = ['Cash', 'Cash', 'Mobile Transfer', 'Cash', 'Credit'];
  const sellers = [staff[0], staff[2], staff[1]];
  const invoices = Array.from({ length: 14 }, (_, index) => {
    const date = daysAgo(Math.floor(index * 0.8));
    const lines = [products[index % products.length], products[(index * 3 + 2) % products.length]]
      .filter(product => product.quantity > 0)
      .map((product, lineIndex) => {
        const quantity = 1 + ((index + lineIndex) % 3);
        const discount = lineIndex === 0 && index % 4 === 0 ? 2 : 0;
        return {
          product: product._id,
          productName: product.name,
          sku: product.sku,
          quantity,
          unitPrice: product.price,
          discount,
          lineTotal: product.price * quantity - discount,
          unitCost: product.costPrice,
          costKnown: true
        };
      });
    const subtotal = lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
    const discountTotal = lines.reduce((sum, line) => sum + line.discount, 0);
    const grandTotal = subtotal - discountTotal;
    const paymentMethod = payments[index % payments.length];
    const customer = paymentMethod === 'Credit' || index % 3 === 0 ? customers[index % customers.length] : null;
    const amountPaid = paymentMethod === 'Credit' ? 0 : grandTotal;
    const seller = sellers[index % sellers.length];
    return {
      _id: `sample-invoice-${index + 1}`,
      invoiceNumber: `SAMPLE-${toDateKey(date).replace(/-/g, '')}-${String(index + 1).padStart(4, '0')}`,
      items: lines,
      subtotal,
      discountTotal,
      taxRate: 0,
      taxAmount: 0,
      grandTotal,
      amountPaid,
      balanceDue: grandTotal - amountPaid,
      paymentMethod,
      paymentStatus: amountPaid >= grandTotal ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid',
      customer: customer ? { _id: customer._id, name: customer.name, phone: customer.phone } : undefined,
      customerName: customer?.name,
      note: '',
      soldBy: { _id: seller._id, name: seller.name },
      soldByName: seller.name,
      isSynced: true,
      date: date.toISOString(),
      createdAt: date.toISOString()
    };
  });

  const expenses = [
    ['Shop rent', 'Rent', 300, 2],
    ['Delivery motorbike fuel', 'Transport', 25, 1],
    ['Generator diesel', 'Electricity', 40, 0],
    ['Social media advert', 'Marketing', 30, 5],
    ['Display rack repair', 'Maintenance', 18, 8]
  ].map(([title, category, amount, age], index) => ({
    _id: `sample-expense-${index + 1}`,
    title,
    category,
    amount,
    description: 'Sample expense for local testing.',
    addedBy: { _id: SAMPLE_USER._id, name: SAMPLE_USER.name },
    date: daysAgo(age).toISOString(),
    createdAt: daysAgo(age).toISOString()
  }));

  const purchaseOrders = [
    { status: 'ordered', supplier: suppliers[0], items: [[products[0], 20, 9.5], [products[4], 10, 15]], age: 3 },
    { status: 'received', supplier: suppliers[2], items: [[products[7], 6, 48]], age: 12 }
  ].map((order, index) => {
    const items = order.items.map(([product, quantity, unitCost]) => ({
      product: product._id,
      productName: product.name,
      quantity,
      unitCost,
      lineTotal: quantity * unitCost
    }));
    const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
    return {
      _id: `sample-po-${index + 1}`,
      poNumber: `SAMPLE-PO-${String(index + 1).padStart(4, '0')}`,
      supplier: { _id: order.supplier._id, name: order.supplier.name },
      supplierName: order.supplier.name,
      items,
      subtotal,
      discount: 0,
      grandTotal: subtotal,
      amountPaid: 0,
      balanceDue: subtotal,
      payments: [],
      status: order.status,
      note: '',
      receivedAt: order.status === 'received' ? daysAgo(order.age - 2).toISOString() : undefined,
      createdAt: daysAgo(order.age).toISOString()
    };
  });

  const cashbookHistory = Array.from({ length: 5 }, (_, index) => {
    const date = daysAgo(index + 1);
    return {
      _id: `sample-cashbook-${index + 1}`,
      date: toDateKey(date),
      openingCash: 100,
      closingCash: 100 + 80 + index * 12,
      totalSalesCash: 120 + index * 12,
      totalExpenses: 40,
      isClosed: true,
      currency: 'USD',
      createdAt: date.toISOString()
    };
  });

  const closings = cashbookHistory.slice(0, 3).map((entry, index) => ({
    _id: `sample-closing-${index + 1}`,
    date: entry.date,
    openingCash: entry.openingCash,
    expectedCash: entry.closingCash,
    actualCash: entry.closingCash - (index === 1 ? 5 : 0),
    shortage: index === 1 ? 5 : 0,
    excess: 0,
    totalSales: entry.totalSalesCash,
    totalExpenses: entry.totalExpenses,
    supplierCashPayments: 0,
    status: index === 0 ? 'pending_approval' : 'approved',
    closedBy: SAMPLE_USER._id,
    closedByName: SAMPLE_USER.name,
    createdAt: entry.createdAt
  }));

  const auditLogs = [
    ['LOGIN', 'User'], ['INVOICE_CREATE', 'Invoice'], ['PRODUCT_UPDATE', 'Product'],
    ['EXPENSE_CREATE', 'Expense'], ['CUSTOMER_CREATE', 'Customer'], ['STOCK_ADJUST', 'Product']
  ].map(([action, entity], index) => ({
    _id: `sample-audit-${index + 1}`,
    user: { _id: SAMPLE_USER._id, name: SAMPLE_USER.name, email: SAMPLE_USER.email, role: SAMPLE_USER.role },
    userName: SAMPLE_USER.name,
    action,
    entity,
    entityId: `sample-${entity.toLowerCase()}-1`,
    details: { note: 'Sample audit event' },
    ip: '127.0.0.1',
    createdAt: daysAgo(index * 0.5).toISOString()
  }));

  const emailLogs = [
    ['staff_invitation', 'sent'], ['password_reset', 'delivered'], ['system', 'failed']
  ].map(([category, status], index) => ({
    _id: `sample-email-${index + 1}`,
    recipient: `person${index + 1}@example.invalid`,
    subject: 'Sample email',
    category,
    provider: 'resend',
    status,
    attempts: 1,
    createdAt: daysAgo(index).toISOString()
  }));

  return {
    user: { ...SAMPLE_USER },
    products,
    customers,
    suppliers,
    staff,
    invoices,
    expenses,
    purchaseOrders,
    cashbookToday: null,
    cashbookHistory,
    closings,
    auditLogs,
    emailLogs,
    invitations: [],
    exchangeRate: { usdToSsp: 1300, sspToUsd: 1 / 1300, date: toDateKey(today) }
  };
}
