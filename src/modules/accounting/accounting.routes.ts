import { Router } from 'express';
import {
  recordPayment,
  createInvoice,
  updateInvoice,
  deleteInvoice,
  duplicateInvoice,
  listInvoices,
  listPaymentsReceived,
  getOutstandingDues,
  listBankAccounts,
  createBankAccount,
  updateBankAccount,
  deleteBankAccount,
  getAccountTransactions,
  createBankTransaction,
  transferBetweenAccounts,
  reconcileBankAccount,
  getBankReconciliations,
  getAccountReport,
} from './accounting.controller';
import { validateRequest } from '../../middlewares/validate.middleware';
import {
  recordPaymentSchema,
  createBankAccountSchema,
  updateBankAccountSchema,
  createBankTransactionSchema,
  transferBetweenAccountsSchema,
  reconcileBankAccountSchema,
} from './accounting.schema';
import { authenticate } from '../../middlewares/auth.middleware';
import { authorizeRoles } from '../../middlewares/rbac.middleware';

const router = Router();

router.use(authenticate);

// Single Place to Collect Rent
router.post(
  '/payments',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER', 'ACCOUNTANT', 'TENANT'),
  validateRequest(recordPaymentSchema),
  recordPayment
);

router.get(
  '/payments-received',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER', 'ACCOUNTANT', 'OWNER'),
  listPaymentsReceived
);

router.get(
  '/payments',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER', 'ACCOUNTANT', 'OWNER'),
  listPaymentsReceived
);

router.get(
  '/invoices',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER', 'ACCOUNTANT', 'TENANT', 'OWNER'),
  listInvoices
);

router.post(
  '/invoices',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER', 'ACCOUNTANT'),
  createInvoice
);

router.put(
  '/invoices/:id',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER', 'ACCOUNTANT'),
  updateInvoice
);

router.delete(
  '/invoices/:id',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER', 'ACCOUNTANT'),
  deleteInvoice
);

router.post(
  '/invoices/:id/duplicate',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER', 'ACCOUNTANT'),
  duplicateInvoice
);

router.get(
  '/outstanding-dues',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER', 'ACCOUNTANT', 'OWNER'),
  getOutstandingDues
);

// Bank accounts
router.get(
  '/accounts',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTANT'),
  listBankAccounts
);

router.get(
  '/accounts/:id/transactions',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER', 'ACCOUNTANT', 'OWNER'),
  getAccountTransactions
);

router.post(
  '/accounts',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTANT'),
  validateRequest(createBankAccountSchema),
  createBankAccount
);

router.put(
  '/accounts/:id',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTANT'),
  validateRequest(updateBankAccountSchema),
  updateBankAccount
);

router.patch(
  '/accounts/:id',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTANT'),
  validateRequest(updateBankAccountSchema),
  updateBankAccount
);

router.delete(
  '/accounts/:id',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTANT'),
  deleteBankAccount
);

router.post(
  '/transactions',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTANT'),
  validateRequest(createBankTransactionSchema),
  createBankTransaction
);

router.post(
  '/transfers',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTANT'),
  validateRequest(transferBetweenAccountsSchema),
  transferBetweenAccounts
);

router.post(
  '/accounts/:id/reconcile',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTANT'),
  validateRequest(reconcileBankAccountSchema),
  reconcileBankAccount
);

router.get(
  '/accounts/:id/reconciliations',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTANT'),
  getBankReconciliations
);

router.get(
  '/accounts/:id/report',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTANT'),
  getAccountReport
);

export default router;

