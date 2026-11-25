// routes/dashboard.js – v5  protect only (all roles see dashboard)

const express  = require('express');
const router   = express.Router();
const Product  = require('../models/Product');
const Invoice  = require('../models/Invoice');
const Expense  = require('../models/Expense');
const Customer = require('../models/Customer');
const { protect } = require('../middleware/auth');
const { CASHIER_PRODUCT_EXCLUSION, invoicesForUser, isCashier } = require('../utils/cashierAccess');

router.get('/', protect, async (req, res, next) => {
  try {
    const today      = new Date(); today.setHours(0,0,0,0);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    const isManager  = ['admin','manager'].includes(req.user.role);
    // C15a: a cashier's sales figures, recent invoices and revenue chart cover only that
    // cashier's own sales, and the low-stock list carries no cost price or supplier link.
    const cashier    = isCashier(req.user);
    const ownSales   = cashier ? { soldBy: req.user._id } : {};
    const lowStockQuery = Product.find({ isDeleted:false, $expr:{ $and:[{ $gt:['$quantity',0] },{ $lte:['$quantity','$lowStockThreshold'] }] } }).limit(8);
    if (cashier) lowStockQuery.select(CASHIER_PRODUCT_EXCLUSION);

    // Base queries all roles see
    const baseQueries = [
      Product.countDocuments({ isDeleted:false }),
      Invoice.aggregate([...(cashier ? [{ $match: ownSales }] : []), { $group:{ _id:null, total:{ $sum:'$grandTotal' }, count:{ $sum:1 } } }]),
      Invoice.aggregate([{ $match:{ date:{ $gte:today }, ...ownSales } }, { $group:{ _id:null, total:{ $sum:'$grandTotal' }, count:{ $sum:1 } } }]),
      Invoice.find(ownSales).sort({ date:-1 }).limit(5).populate('customer','name'),
      lowStockQuery,
      Invoice.aggregate([{ $match:{ date:{ $gte: new Date(Date.now()-180*24*60*60*1000) }, ...ownSales } }, { $group:{ _id:{ year:{ $year:'$date' }, month:{ $month:'$date' } }, revenue:{ $sum:'$grandTotal' }, count:{ $sum:1 } } }, { $sort:{ '_id.year':1, '_id.month':1 } }])
    ];

    // Manager/Admin additional queries
    const managerQueries = isManager ? [
      Invoice.aggregate([{ $match:{ date:{ $gte:monthStart } } }, { $group:{ _id:null, total:{ $sum:'$grandTotal' } } }]),
      Expense.aggregate([{ $group:{ _id:null, total:{ $sum:'$amount' } } }]),
      Expense.find().sort({ date:-1 }).limit(5),
      Customer.countDocuments({ creditBalance:{ $gt:0 }, isDeleted:false })
    ] : [Promise.resolve([]), Promise.resolve([]), Promise.resolve([]), Promise.resolve(0)];

    const [totalProducts, salesAgg, todaySalesAgg, recentInvoices, lowStock, monthlyRevenue,
           monthSalesAgg, expensesAgg, recentExpenses, creditCustomers] = await Promise.all([...baseQueries, ...managerQueries]);

    const totalRevenue  = salesAgg[0]?.total   || 0;
    const totalExpenses = expensesAgg[0]?.total || 0;

    res.json({
      success:true,
      data: {
        stats: {
          totalProducts,
          totalRevenue,
          totalSalesCount: salesAgg[0]?.count    || 0,
          todayRevenue:    todaySalesAgg[0]?.total || 0,
          todayCount:      todaySalesAgg[0]?.count || 0,
          monthRevenue:    monthSalesAgg[0]?.total || 0,
          totalExpenses,
          // C15a: no profit figure for a cashier. The dashboard page never reads it.
          ...(cashier ? {} : { profit: totalRevenue - totalExpenses }),
          creditCustomers: typeof creditCustomers === 'number' ? creditCustomers : 0
        },
        recentInvoices: invoicesForUser(recentInvoices, req.user),
        recentExpenses: Array.isArray(recentExpenses) ? recentExpenses : [],
        lowStock,
        monthlyRevenue
      }
    });
  } catch (err) { next(err); }
});

module.exports = router;
