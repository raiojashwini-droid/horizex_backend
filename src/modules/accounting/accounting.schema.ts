import { z } from 'zod';

export const recordPaymentSchema = z.object({
  body: z.object({
    invoiceId: z.string().uuid().optional(),
    tenantId: z.string().uuid('Valid tenant ID is required').optional(),
    bankAccountId: z.string().uuid('Valid bank account ID is required').optional(),
    amount: z.number().positive('Payment amount must be greater than 0'),
    paymentMethod: z.string().optional().default('INTERAC_E_TRANSFER'),
    referenceId: z.string().optional(),
  }),
});

export const createInvoiceSchema = z.object({
  body: z.object({
    leaseId: z.string().uuid('Valid lease ID is required'),
    tenantId: z.string().uuid('Valid tenant ID is required'),
    amountDue: z.number().positive('Amount due must be positive'),
    dueDate: z.string().datetime('Valid due date is required'),
  }),
});

export const createBankAccountSchema = z.object({
  body: z.object({
    companyId: z.string().optional(),
    bankName: z.string().optional().default('General Ledger'),
    accountName: z.string().min(1, 'Account name is required'),
    accountNumber: z.string().min(1, 'Account number is required'),
    routingNumber: z.string().optional(),
    assetType: z.string().optional(),
    initialBalance: z.number().nonnegative().optional().default(0),
    openingBalance: z.union([z.number(), z.string()]).optional(),
  }),
});

export const updateBankAccountSchema = z.object({
  body: z.object({
    companyId: z.string().optional(),
    bankName: z.string().optional(),
    accountName: z.string().optional(),
    accountNumber: z.string().optional(),
    routingNumber: z.string().optional(),
    assetType: z.string().optional(),
    balance: z.number().optional(),
    openingBalance: z.union([z.number(), z.string()]).optional(),
  }),
});

export const createBankTransactionSchema = z.object({
  body: z.object({
    bankAccountId: z.string().uuid('Valid bank account ID is required'),
    type: z.enum(['DEPOSIT', 'WITHDRAWAL', 'EXPENSE', 'ADJUSTMENT']),
    amount: z.number().positive('Amount must be greater than 0'),
    category: z.string().optional(),
    description: z.string().min(1, 'Description is required'),
    referenceId: z.string().optional(),
    transactionDate: z.string().optional(),
  }),
});

export const transferBetweenAccountsSchema = z.object({
  body: z.object({
    fromAccountId: z.string().uuid('Valid source account ID is required'),
    toAccountId: z.string().uuid('Valid destination account ID is required'),
    amount: z.number().positive('Transfer amount must be greater than 0'),
    description: z.string().optional().default('Internal Account Transfer'),
    referenceId: z.string().optional(),
    transferDate: z.string().optional(),
  }),
});

export const reconcileBankAccountSchema = z.object({
  body: z.object({
    statementDate: z.string().min(1, 'Statement date is required'),
    statementBalance: z.number(),
    clearedBalance: z.number(),
    transactionIds: z.array(z.string()).default([]),
    notes: z.string().optional(),
  }),
});

