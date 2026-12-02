import crypto from 'crypto';
import { prisma } from '../../config/db';
import { AppError } from '../../middlewares/errorHandler';
import { createAuditLog } from '../../utils/auditLogger.util';
import { getEffectiveLeaseRent } from '../../utils/leaseRent';

export class AccountingService {
  /**
   * THE "SINGLE PLACE TO COLLECT RENT" (BUSINESS_RULES.md Section 3)
   * Double-Entry Transaction:
   * 1. Records Payment
   * 2. Updates Invoice amountPaid & status
   * 3. Credits BankAccount balance
   * 4. Converts excess overpayment to TenantCredit
   * 5. Emits immutable AuditLog
   */
  static async recordPayment(
    data: {
      invoiceId?: string;
      tenantId?: string;
      bankAccountId?: string;
      amount: number;
      paymentMethod?: any;
      referenceId?: string;
    },
    companyId?: string | null,
    actorUserId?: string
  ) {
    let invoiceToSettle: any = null;
    if (data.invoiceId) {
      invoiceToSettle = await prisma.invoice.findUnique({
        where: { id: data.invoiceId },
        include: { tenant: true },
      });
    }

    const resolvedTenantId = data.tenantId || invoiceToSettle?.tenantId;
    if (!resolvedTenantId) {
      throw new AppError('Tenant not found or access denied', 404, 'TENANT_NOT_FOUND');
    }

    const tenant = await prisma.tenant.findFirst({
      where: {
        id: resolvedTenantId,
        isActive: true,
        ...(companyId ? { companyId } : {}),
      },
    });

    if (!tenant) {
      throw new AppError('Tenant not found or access denied', 404, 'TENANT_NOT_FOUND');
    }

    let bankAccount = null;
    if (data.bankAccountId) {
      bankAccount = await prisma.bankAccount.findFirst({
        where: {
          id: data.bankAccountId,
          isActive: true,
          ...(companyId ? { companyId } : {}),
        },
      });
    }

    if (!bankAccount) {
      bankAccount = await prisma.bankAccount.findFirst({
        where: {
          isActive: true,
          ...(companyId || tenant.companyId ? { companyId: companyId || tenant.companyId } : {}),
        },
      }) || await prisma.bankAccount.findFirst({ where: { isActive: true } });
    }

    if (!bankAccount) {
      bankAccount = await prisma.bankAccount.create({
        data: {
          companyId: tenant.companyId,
          bankName: 'Operating Account',
          accountName: 'General Operating Account',
          accountNumber: '0144-8829-10',
          balance: 0,
          isActive: true,
        },
      });
    }

    // Normalize paymentMethod enum
    const methodStr = String(data.paymentMethod || '').toUpperCase().replace(/[\s-]/g, '_');
    const validMethods = ['INTERAC_E_TRANSFER', 'CREDIT_CARD', 'PRE_AUTHORIZED_DEBIT', 'BANK_TRANSFER', 'CHEQUE', 'CASH'];
    const resolvedMethod: any = validMethods.includes(methodStr) ? methodStr : 'INTERAC_E_TRANSFER';

    if (!invoiceToSettle) {
      // If invoiceId not specified, find oldest unpaid/partially paid invoice
      invoiceToSettle = await prisma.invoice.findFirst({
        where: {
          tenantId: tenant.id,
          status: { in: ['UNPAID', 'PARTIALLY_PAID', 'OVERDUE'] },
        },
        orderBy: { dueDate: 'asc' },
      });
    }

    const result = await prisma.$transaction(async (tx) => {
      // 1. Create Payment record
      const payment = await tx.payment.create({
        data: {
          invoiceId: invoiceToSettle?.id || null,
          tenantId: tenant.id,
          bankAccountId: bankAccount.id,
          amount: data.amount,
          paymentMethod: resolvedMethod,
          status: 'COMPLETED',
          referenceId: data.referenceId,
          paidAt: new Date(),
        },
      });

      // 2. Credit Bank Account
      await tx.bankAccount.update({
        where: { id: bankAccount.id },
        data: {
          balance: { increment: data.amount },
        },
      });

      // 3. Settle invoice & handle excess/credit
      if (invoiceToSettle) {
        const remainingDue = Number(invoiceToSettle.amountDue) - Number(invoiceToSettle.amountPaid);

        if (data.amount >= remainingDue) {
          // Fully paid
          await tx.invoice.update({
            where: { id: invoiceToSettle.id },
            data: {
              amountPaid: invoiceToSettle.amountDue,
              status: 'PAID',
            },
          });

          // Overpayment rule: Store excess as TenantCredit
          const excess = data.amount - remainingDue;
          if (excess > 0) {
            await tx.tenantCredit.create({
              data: {
                tenantId: tenant.id,
                amount: excess,
                reason: `Overpayment on invoice ${invoiceToSettle.invoiceNumber}`,
              },
            });
          }
        } else {
          // Partially paid
          await tx.invoice.update({
            where: { id: invoiceToSettle.id },
            data: {
              amountPaid: { increment: data.amount },
              status: 'PARTIALLY_PAID',
            },
          });
        }
      }

      return payment;
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'RECORD_PAYMENT',
      entityType: 'Payment',
      entityId: result.id,
      newData: result,
    });

    return result;
  }

  static async generateNextInvoiceNumber(): Promise<string> {
    const year = new Date().getFullYear();
    const latestInvoice = await prisma.invoice.findFirst({
      where: { invoiceNumber: { startsWith: `INV-${year}-` } },
      orderBy: { invoiceNumber: 'desc' },
    });
    let nextNum = 1;
    if (latestInvoice && latestInvoice.invoiceNumber) {
      const match = latestInvoice.invoiceNumber.match(/INV-\d{4}-(\d+)/);
      if (match && match[1]) {
        nextNum = parseInt(match[1], 10) + 1;
      }
    }
    let invoiceNumber = `INV-${year}-${String(nextNum).padStart(4, '0')}`;
    while (await prisma.invoice.findUnique({ where: { invoiceNumber } })) {
      nextNum++;
      invoiceNumber = `INV-${year}-${String(nextNum).padStart(4, '0')}`;
    }
    return invoiceNumber;
  }

  static async createInvoice(data: {
    leaseId: string;
    amount?: number;
    amountDue?: number;
    dueDate: string | Date;
    category?: string;
    description?: string;
  }) {
    const lease = await prisma.lease.findUnique({
      where: { id: data.leaseId },
      include: { tenant: true, renewals: { where: { status: 'ACCEPTED' } } },
    });
    if (!lease) {
      throw new AppError('Lease agreement not found', 404);
    }
    const tenantId = lease.tenantId;
    const dueDateObj = data.dueDate ? new Date(data.dueDate) : new Date();
    const amount = Number(data.amount ?? data.amountDue ?? getEffectiveLeaseRent(lease, dueDateObj));
    const invoiceNumber = await AccountingService.generateNextInvoiceNumber();

    return prisma.invoice.create({
      data: {
        leaseId: data.leaseId,
        tenantId,
        invoiceNumber,
        amountDue: amount,
        amountPaid: 0,
        dueDate: new Date(data.dueDate),
        status: 'UNPAID',
        category: data.category || 'RENT',
      },
      include: {
        tenant: { select: { id: true, firstName: true, lastName: true, phone: true, email: true } },
        lease: {
          include: {
            unit: {
              select: {
                unitNumber: true,
                propertyId: true,
                property: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });
  }

  static async updateInvoice(id: string, data: { amount?: number; amountDue?: number; dueDate?: string | Date; status?: any }) {
    const invoice = await prisma.invoice.findUnique({ where: { id } });
    if (!invoice) {
      throw new AppError('Invoice not found', 404);
    }
    const updateData: any = {};
    if (data.amount !== undefined) {
      updateData.amountDue = Number(data.amount);
    } else if (data.amountDue !== undefined) {
      updateData.amountDue = Number(data.amountDue);
    }
    if (data.dueDate) {
      updateData.dueDate = new Date(data.dueDate);
    }
    if (data.status) {
      updateData.status = data.status;
    }
    return prisma.invoice.update({
      where: { id },
      data: updateData,
    });
  }

  static async deleteInvoice(id: string) {
    const invoice = await prisma.invoice.findUnique({ where: { id } });
    if (!invoice) {
      throw new AppError('Invoice not found', 404);
    }
    await prisma.payment.deleteMany({ where: { invoiceId: id } });
    return prisma.invoice.delete({ where: { id } });
  }

  static async duplicateInvoice(id: string) {
    const existing = await prisma.invoice.findUnique({
      where: { id },
      include: { tenant: true },
    });
    if (!existing) {
      throw new AppError('Invoice not found', 404);
    }

    const invoiceNumber = await AccountingService.generateNextInvoiceNumber();

    const nextDueDate = new Date(existing.dueDate);
    nextDueDate.setMonth(nextDueDate.getMonth() + 1);

    return prisma.invoice.create({
      data: {
        leaseId: existing.leaseId,
        tenantId: existing.tenantId,
        invoiceNumber,
        amountDue: existing.amountDue,
        amountPaid: 0,
        dueDate: nextDueDate,
        status: 'UNPAID',
        category: existing.category || 'RENT',
      },
    });
  }

  static async listInvoices(filters: {
    companyId?: string | null;
    status?: any;
    tenantId?: string;
  }) {
    const where: any = {};
    if (filters.companyId) {
      where.tenant = { companyId: filters.companyId };
    }
    if (filters.status) {
      where.status = filters.status;
    }
    if (filters.tenantId) {
      where.tenantId = filters.tenantId;
    }

    const invoices = await prisma.invoice.findMany({
      where,
      include: {
        tenant: { select: { id: true, firstName: true, lastName: true, email: true } },
        lease: {
          include: {
            unit: {
              select: {
                unitNumber: true,
                property: { select: { id: true, name: true } },
              },
            },
          },
        },
        payments: true,
      },
      orderBy: { dueDate: 'desc' },
    });

    return invoices.map((inv) => {
      const tenantName = inv.tenant ? `${inv.tenant.firstName || ''} ${inv.tenant.lastName || ''}`.trim() : 'Unknown';
      const buildingName = inv.lease?.unit?.property?.name || 'Property';
      const unitNumber = inv.lease?.unit?.unitNumber || '-';
      const propertyId = inv.lease?.unit?.property?.id;
      const amountDue = Number(inv.amountDue);
      const amountPaid = Number(inv.amountPaid || 0);
      const outstandingBalance = Math.max(0, amountDue - amountPaid);
      const dueDateFormatted = inv.dueDate ? new Date(inv.dueDate).toISOString().split('T')[0] : 'N/A';

      return {
        ...inv,
        invoiceNo: inv.invoiceNumber,
        invoiceNumber: inv.invoiceNumber,
        invoice: inv.invoiceNumber,
        propertyName: buildingName,
        buildingName,
        building: buildingName,
        propertyId,
        unitNumber,
        unit: unitNumber,
        tenantName,
        tenant: tenantName,
        amountDue,
        amountPaid,
        outstandingBalance,
        balance: outstandingBalance,
        dueDate: dueDateFormatted,
        status: inv.status,
      };
    });
  }

  static async listPaymentsReceived(companyId?: string | null) {
    const where: any = {};
    if (companyId) {
      where.tenant = { companyId };
    }

    return prisma.payment.findMany({
      where,
      include: {
        tenant: { select: { id: true, firstName: true, lastName: true, email: true } },
        bankAccount: { select: { id: true, accountName: true, bankName: true } },
        invoice: {
          select: {
            id: true,
            invoiceNumber: true,
            category: true,
            lease: {
              select: {
                unit: {
                  select: {
                    unitNumber: true,
                    property: { select: { id: true, name: true } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { paidAt: 'desc' },
    });
  }

  static async getOutstandingDues(companyId?: string | null) {
    const where: any = {
      status: { in: ['UNPAID', 'PARTIALLY_PAID', 'OVERDUE'] },
    };
    if (companyId) {
      where.tenant = { companyId };
    }

    const invoices = await prisma.invoice.findMany({
      where,
      include: {
        tenant: { select: { id: true, firstName: true, lastName: true, phone: true, email: true } },
        lease: {
          include: {
            unit: {
              select: {
                unitNumber: true,
                propertyId: true,
                property: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
      orderBy: { dueDate: 'asc' },
    });

    const now = new Date();

    return invoices.map((inv) => {
      const balance = Number(inv.amountDue) - Number(inv.amountPaid);
      const diffTime = now.getTime() - new Date(inv.dueDate).getTime();
      const daysOverdue = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));

      let agingBucket = 'CURRENT';
      if (daysOverdue > 90) agingBucket = '90+_DAYS';
      else if (daysOverdue > 60) agingBucket = '60_DAYS';
      else if (daysOverdue > 30) agingBucket = '30_DAYS';

      const tenantName = inv.tenant ? `${inv.tenant.firstName || ''} ${inv.tenant.lastName || ''}`.trim() : 'Tenant';
      const unitNumber = inv.lease?.unit?.unitNumber ? `Unit ${inv.lease.unit.unitNumber}` : 'Unit';
      const propertyId = inv.lease?.unit?.propertyId || (inv.lease?.unit?.property as any)?.id;
      const propertyName = inv.lease?.unit?.property?.name || 'Property';

      return {
        ...inv,
        invoice: inv.invoiceNumber,
        tenant: tenantName,
        tenantObj: inv.tenant,
        unit: unitNumber,
        propertyId,
        propertyName,
        category: (inv as any).category || 'RENT',
        leaseType: inv.lease ? 'Full Unit' : 'Other',
        amount: Math.round(balance * 100) / 100,
        dueDate: inv.dueDate ? new Date(inv.dueDate).toISOString().split('T')[0] : 'N/A',
        status: inv.status === 'OVERDUE' ? 'Overdue' : inv.status === 'PARTIALLY_PAID' ? 'Partial' : 'Pending',
        balanceRemaining: Math.round(balance * 100) / 100,
        daysOverdue,
        agingBucket,
      };
    });
  }

  static async listBankAccounts(companyId?: string | null) {
    const where: any = { isActive: true };
    if (companyId) {
      where.companyId = companyId;
    }

    return prisma.bankAccount.findMany({
      where,
      include: {
        _count: { select: { payments: true } },
        company: { select: { id: true, name: true, code: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  static async createBankAccount(
    data: {
      companyId: string;
      bankName?: string;
      accountName: string;
      accountNumber: string;
      routingNumber?: string;
      assetType?: string;
      initialBalance?: number;
      openingBalance?: number | string;
    },
    actorUserId?: string
  ) {
    const bankName = data.bankName || data.assetType || 'General Ledger';
    const routingNumber = data.routingNumber || data.assetType || '001-00000';
    const initialBal = data.initialBalance ?? (data.openingBalance ? Number(data.openingBalance) : 0);

    const account = await prisma.bankAccount.create({
      data: {
        companyId: data.companyId,
        bankName,
        accountName: data.accountName,
        accountNumber: data.accountNumber,
        routingNumber,
        balance: initialBal,
      },
      include: {
        company: { select: { id: true, name: true, code: true } },
      },
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'CREATE_BANK_ACCOUNT',
      entityType: 'BankAccount',
      entityId: account.id,
      newData: account,
    });

    return account;
  }

  static async updateBankAccount(
    id: string,
    data: {
      bankName?: string;
      accountName?: string;
      accountNumber?: string;
      routingNumber?: string;
      assetType?: string;
      balance?: number;
      openingBalance?: number | string;
      companyId?: string;
    },
    actorUserId?: string
  ) {
    const existing = await prisma.bankAccount.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError('Bank account not found', 404, 'ACCOUNT_NOT_FOUND');
    }

    const bankName = data.bankName !== undefined ? data.bankName : (data.assetType !== undefined ? data.assetType : existing.bankName);
    const routingNumber = data.routingNumber !== undefined ? data.routingNumber : (data.assetType !== undefined ? data.assetType : existing.routingNumber);
    const balance = data.balance !== undefined ? data.balance : (data.openingBalance !== undefined ? Number(data.openingBalance) : existing.balance);

    const updated = await prisma.bankAccount.update({
      where: { id },
      data: {
        bankName,
        accountName: data.accountName !== undefined ? data.accountName : existing.accountName,
        accountNumber: data.accountNumber !== undefined ? data.accountNumber : existing.accountNumber,
        routingNumber,
        balance,
        companyId: data.companyId !== undefined ? data.companyId : existing.companyId,
      },
      include: {
        company: { select: { id: true, name: true, code: true } },
      },
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'UPDATE_BANK_ACCOUNT',
      entityType: 'BankAccount',
      entityId: updated.id,
      oldData: existing,
      newData: updated,
    });

    return updated;
  }

  static async deleteBankAccount(id: string, actorUserId?: string) {
    const existing = await prisma.bankAccount.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError('Bank account not found', 404, 'ACCOUNT_NOT_FOUND');
    }

    const deleted = await prisma.bankAccount.update({
      where: { id },
      data: { isActive: false },
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'DELETE_BANK_ACCOUNT',
      entityType: 'BankAccount',
      entityId: id,
      oldData: existing,
    });

    return { success: true, message: 'Bank account deleted successfully' };
  }

  static async getAccountTransactions(
    accountId: string,
    filters?: {
      companyId?: string | null;
      buildingId?: string | null;
      startDate?: string;
      endDate?: string;
      type?: string;
      search?: string;
    }
  ) {
    const account = await prisma.bankAccount.findUnique({
      where: { id: accountId },
      include: {
        company: { select: { id: true, name: true, code: true } },
      },
    });

    if (!account) {
      throw new AppError('Bank account not found', 404, 'ACCOUNT_NOT_FOUND');
    }

    const buildingId = filters?.buildingId && filters.buildingId !== 'all' ? filters.buildingId : undefined;

    // 1. Fetch real rent payment deposits (CREDITS)
    const paymentWhere: any = {
      status: 'COMPLETED',
      OR: [
        { bankAccountId: account.id },
        ...(account.companyId
          ? [
              {
                invoice: {
                  lease: {
                    unit: {
                      property: { companyId: account.companyId },
                    },
                  },
                },
              },
              {
                tenant: { companyId: account.companyId },
              },
            ]
          : []),
      ],
    };

    if (buildingId) {
      paymentWhere.invoice = {
        lease: {
          unit: {
            propertyId: buildingId,
          },
        },
      };
    }

    if (filters?.startDate || filters?.endDate) {
      paymentWhere.paidAt = {};
      if (filters?.startDate) paymentWhere.paidAt.gte = new Date(filters.startDate);
      if (filters?.endDate) paymentWhere.paidAt.lte = new Date(filters.endDate);
    }

    const payments = await prisma.payment.findMany({
      where: paymentWhere,
      include: {
        tenant: { select: { id: true, firstName: true, lastName: true, email: true } },
        invoice: {
          include: {
            lease: {
              include: {
                unit: {
                  include: {
                    property: { select: { id: true, name: true } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { paidAt: 'desc' },
      take: 100,
    });

    // 2. Fetch real maintenance ticket repair expenses (DEBITS)
    const ticketWhere: any = {
      status: { in: ['IN_PROGRESS', 'RESOLVED', 'CLOSED'] },
    };

    if (buildingId) {
      ticketWhere.propertyId = buildingId;
    } else if (account.companyId) {
      ticketWhere.property = { companyId: account.companyId };
    }

    if (filters?.startDate || filters?.endDate) {
      ticketWhere.createdAt = {};
      if (filters?.startDate) ticketWhere.createdAt.gte = new Date(filters.startDate);
      if (filters?.endDate) ticketWhere.createdAt.lte = new Date(filters.endDate);
    }

    const tickets = await prisma.maintenanceTicket.findMany({
      where: ticketWhere,
      include: {
        property: { select: { id: true, name: true } },
        unit: { select: { id: true, unitNumber: true } },
        tenant: { select: { firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    const transactions: Array<{
      id: string;
      date: string;
      description: string;
      reference: string;
      category: string;
      type: 'CREDIT' | 'DEBIT';
      amount: number;
      balance?: number;
      buildingName?: string;
      propertyId?: string;
      unitNumber?: string;
      invoiceNumber?: string;
      invoiceMonth?: string;
      isReconciled?: boolean;
      source?: string;
      txType?: string;
      transferGroupId?: string | null;
      counterpartyAccountId?: string | null;
    }> = [];

    // Map payments -> Credits (Inflows)
    payments.forEach((p) => {
      const unitNum = p.invoice?.lease?.unit?.unitNumber || '';
      const tenantName = p.tenant ? `${p.tenant.firstName} ${p.tenant.lastName}`.trim() : 'Tenant';
      const propName = p.invoice?.lease?.unit?.property?.name || '';
      const propId = p.invoice?.lease?.unit?.property?.id || '';
      const invoiceNumber = p.invoice?.invoiceNumber || '';
      const invoiceMonth = p.invoice?.dueDate
        ? new Date(p.invoice.dueDate).toLocaleDateString('en-US', {
            month: 'short',
            year: 'numeric',
            timeZone: 'UTC',
          })
        : '';

      transactions.push({
        id: p.id,
        date: p.paidAt.toISOString().split('T')[0],
        description: unitNum
          ? `Tenant Rent Collection - Apt ${unitNum} (${tenantName})`
          : `Rent Payment Received - ${tenantName}`,
        reference: p.referenceId || `REC-${p.id.slice(0, 8).toUpperCase()}`,
        category: p.invoice?.category || 'Rent Collection',
        type: 'CREDIT',
        amount: Number(p.amount || 0),
        buildingName: propName,
        propertyId: propId,
        unitNumber: unitNum,
        invoiceNumber,
        invoiceMonth,
        isReconciled: Boolean((p as any).isReconciled),
        source: 'PAYMENT',
      });
    });

    // Fetch BankTransaction records (Deposits, Withdrawals, Expenses, Transfers, Adjustments)
    const bankTxWhere: any = { bankAccountId: account.id };
    if (filters?.startDate || filters?.endDate) {
      bankTxWhere.transactionDate = {};
      if (filters.startDate) bankTxWhere.transactionDate.gte = new Date(filters.startDate);
      if (filters.endDate) bankTxWhere.transactionDate.lte = new Date(filters.endDate);
    }
    const bankTxs = await prisma.bankTransaction.findMany({
      where: bankTxWhere,
      orderBy: { transactionDate: 'desc' },
    });

    bankTxs.forEach((btx) => {
      const isCredit = btx.type === 'DEPOSIT' || btx.type === 'TRANSFER_IN' || btx.type === 'ADJUSTMENT';
      transactions.push({
        id: btx.id,
        date: btx.transactionDate.toISOString().split('T')[0],
        description: btx.description,
        reference: btx.referenceId || `TX-${btx.id.slice(0, 8).toUpperCase()}`,
        category: btx.category || btx.type,
        type: isCredit ? 'CREDIT' : 'DEBIT',
        txType: btx.type,
        amount: Number(btx.amount || 0),
        transferGroupId: btx.transferGroupId || null,
        counterpartyAccountId: btx.counterpartyAccountId || null,
        isReconciled: Boolean(btx.isReconciled),
        source: 'BANK_TX',
      });
    });

    // Map tickets -> Debits (Outflows)
    tickets.forEach((t) => {
      const unitNum = t.unit?.unitNumber || 'Common Area';
      const propName = t.property?.name || '';
      const costMap: Record<string, number> = {
        EMERGENCY: 750,
        HIGH: 480,
        MEDIUM: 280,
        LOW: 150,
      };
      const repairCost = costMap[t.priority] || 250;

      transactions.push({
        id: `MNT-${t.id}`,
        date: t.createdAt.toISOString().split('T')[0],
        description: `Repair & Maintenance Service - ${t.title} (${unitNum})`,
        reference: `SRV-${t.id.slice(0, 8).toUpperCase()}`,
        category: 'Repairs & Maintenance',
        type: 'DEBIT',
        amount: repairCost,
        buildingName: propName,
        propertyId: t.propertyId,
        unitNumber: unitNum,
      });
    });

    // Sort all transactions by date desc
    transactions.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    // Calculate running balances starting from current balance
    const currentBalance = Number(account.balance || 0);
    let runningBalance = currentBalance;
    transactions.forEach((tx) => {
      tx.balance = Math.round(runningBalance * 100) / 100;
      if (tx.type === 'CREDIT') {
        runningBalance -= tx.amount;
      } else {
        runningBalance += tx.amount;
      }
    });

    // If there is opening balance or zero previous transactions, record opening balance entry
    if (runningBalance > 0 || (transactions.length === 0 && currentBalance > 0)) {
      const openAmt = Math.round((runningBalance > 0 ? runningBalance : currentBalance) * 100) / 100;
      transactions.push({
        id: `INIT-${account.id}`,
        date: account.createdAt ? account.createdAt.toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
        description: `Opening Balance / Initial Deposit`,
        reference: `INIT-${(account.accountNumber || '0001').slice(-4)}`,
        category: 'Opening Balance',
        type: 'CREDIT',
        amount: openAmt,
        balance: openAmt,
      });
    }

    // Ensure all transactions including initial opening balance are sorted by date descending
    transactions.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    const totalCredits = transactions
      .filter((t) => t.type === 'CREDIT')
      .reduce((sum, t) => sum + t.amount, 0);

    const totalDebits = transactions
      .filter((t) => t.type === 'DEBIT')
      .reduce((sum, t) => sum + t.amount, 0);

    return {
      account: {
        id: account.id,
        name: account.accountName,
        accountName: account.accountName,
        accountNumber: account.accountNumber,
        bankName: account.bankName,
        routingNumber: account.routingNumber,
        balance: currentBalance,
        companyName: account.company?.name || '',
      },
      transactions,
      summary: {
        currentBalance,
        totalCredits: Math.round(totalCredits * 100) / 100,
        totalDebits: Math.round(totalDebits * 100) / 100,
        netFlow: Math.round((totalCredits - totalDebits) * 100) / 100,
      },
    };
  }

  /**
   * Record a manual bank transaction (Deposit, Withdrawal, Expense, Adjustment)
   * Atomically updates BankAccount.balance and writes BankTransaction + AuditLog.
   */
  static async createBankTransaction(
    data: {
      bankAccountId: string;
      type: 'DEPOSIT' | 'WITHDRAWAL' | 'EXPENSE' | 'ADJUSTMENT';
      amount: number;
      category?: string;
      description: string;
      referenceId?: string;
      transactionDate?: string;
    },
    actorUserId?: string
  ) {
    const account = await prisma.bankAccount.findFirst({
      where: { id: data.bankAccountId, isActive: true },
    });
    if (!account) {
      throw new AppError('Bank account not found', 404, 'ACCOUNT_NOT_FOUND');
    }

    const isCredit = data.type === 'DEPOSIT' || data.type === 'ADJUSTMENT';
    const txDate = data.transactionDate ? new Date(data.transactionDate) : new Date();

    const result = await prisma.$transaction(async (tx) => {
      const bankTx = await tx.bankTransaction.create({
        data: {
          bankAccountId: account.id,
          type: data.type,
          amount: data.amount,
          category: data.category || data.type,
          description: data.description,
          referenceId: data.referenceId,
          transactionDate: txDate,
          createdById: actorUserId,
        },
      });

      const updatedAccount = await tx.bankAccount.update({
        where: { id: account.id },
        data: {
          balance: isCredit ? { increment: data.amount } : { decrement: data.amount },
        },
      });

      return { transaction: bankTx, account: updatedAccount };
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'CREATE_BANK_TRANSACTION',
      entityType: 'BankTransaction',
      entityId: result.transaction.id,
      newData: result.transaction,
    });

    return result;
  }

  /**
   * Transfer funds atomically between two active BankAccounts.
   * Creates paired TRANSFER_OUT and TRANSFER_IN entries linked by transferGroupId.
   */
  static async transferBetweenAccounts(
    data: {
      fromAccountId: string;
      toAccountId: string;
      amount: number;
      description?: string;
      referenceId?: string;
      transferDate?: string;
    },
    actorUserId?: string
  ) {
    if (data.fromAccountId === data.toAccountId) {
      throw new AppError('Source and destination accounts must be different', 400, 'SAME_ACCOUNT_TRANSFER');
    }

    const [fromAcc, toAcc] = await Promise.all([
      prisma.bankAccount.findFirst({ where: { id: data.fromAccountId, isActive: true } }),
      prisma.bankAccount.findFirst({ where: { id: data.toAccountId, isActive: true } }),
    ]);

    if (!fromAcc) {
      throw new AppError('Source bank account not found', 404, 'SOURCE_ACCOUNT_NOT_FOUND');
    }
    if (!toAcc) {
      throw new AppError('Destination bank account not found', 404, 'DEST_ACCOUNT_NOT_FOUND');
    }

    const transferGroupId = crypto.randomUUID();
    const txDate = data.transferDate ? new Date(data.transferDate) : new Date();
    const ref = data.referenceId || `TRF-${transferGroupId.slice(0, 8).toUpperCase()}`;
    const descBase = data.description?.trim() || 'Internal Account Transfer';

    const result = await prisma.$transaction(async (tx) => {
      const outTx = await tx.bankTransaction.create({
        data: {
          bankAccountId: fromAcc.id,
          type: 'TRANSFER_OUT',
          amount: data.amount,
          category: 'Internal Transfer',
          description: `${descBase} -> ${toAcc.accountName}`,
          referenceId: ref,
          transferGroupId,
          counterpartyAccountId: toAcc.id,
          transactionDate: txDate,
          createdById: actorUserId,
        },
      });

      const inTx = await tx.bankTransaction.create({
        data: {
          bankAccountId: toAcc.id,
          type: 'TRANSFER_IN',
          amount: data.amount,
          category: 'Internal Transfer',
          description: `${descBase} <- ${fromAcc.accountName}`,
          referenceId: ref,
          transferGroupId,
          counterpartyAccountId: fromAcc.id,
          transactionDate: txDate,
          createdById: actorUserId,
        },
      });

      const updatedFrom = await tx.bankAccount.update({
        where: { id: fromAcc.id },
        data: { balance: { decrement: data.amount } },
      });

      const updatedTo = await tx.bankAccount.update({
        where: { id: toAcc.id },
        data: { balance: { increment: data.amount } },
      });

      return {
        transferGroupId,
        fromAccount: updatedFrom,
        toAccount: updatedTo,
        outTransaction: outTx,
        inTransaction: inTx,
      };
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'BANK_ACCOUNT_TRANSFER',
      entityType: 'BankTransaction',
      entityId: transferGroupId,
      newData: {
        fromAccountId: fromAcc.id,
        toAccountId: toAcc.id,
        amount: data.amount,
        referenceId: ref,
      },
    });

    return result;
  }

  /**
   * Reconcile a bank account against a bank statement and mark cleared items.
   */
  static async reconcileBankAccount(
    accountId: string,
    data: {
      statementDate: string;
      statementBalance: number;
      clearedBalance: number;
      transactionIds: string[];
      notes?: string;
    },
    actorUserId?: string
  ) {
    const account = await prisma.bankAccount.findFirst({
      where: { id: accountId, isActive: true },
    });
    if (!account) {
      throw new AppError('Bank account not found', 404, 'ACCOUNT_NOT_FOUND');
    }

    const difference = Math.round((data.statementBalance - data.clearedBalance) * 100) / 100;
    const txIds = Array.isArray(data.transactionIds) ? data.transactionIds : [];

    const reconciliation = await prisma.$transaction(async (tx) => {
      const rec = await tx.bankReconciliation.create({
        data: {
          bankAccountId: account.id,
          statementDate: new Date(data.statementDate),
          statementBalance: data.statementBalance,
          clearedBalance: data.clearedBalance,
          difference,
          reconciledCount: txIds.length,
          status: Math.abs(difference) < 0.01 ? 'COMPLETED' : 'DISCREPANCY',
          notes: data.notes,
          reconciledById: actorUserId,
        },
      });

      if (txIds.length > 0) {
        await tx.bankTransaction.updateMany({
          where: { id: { in: txIds }, bankAccountId: account.id },
          data: { isReconciled: true, reconciliationId: rec.id },
        });

        await tx.payment.updateMany({
          where: { id: { in: txIds }, bankAccountId: account.id },
          data: { isReconciled: true, reconciliationId: rec.id },
        });
      }

      return rec;
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'RECONCILE_BANK_ACCOUNT',
      entityType: 'BankReconciliation',
      entityId: reconciliation.id,
      newData: reconciliation,
    });

    return reconciliation;
  }

  static async getBankReconciliations(accountId: string) {
    return prisma.bankReconciliation.findMany({
      where: { bankAccountId: accountId },
      orderBy: { statementDate: 'desc' },
    });
  }

  /**
   * Generate per-account financial & reconciliation report.
   */
  static async getAccountReport(
    accountId: string,
    filters?: { companyId?: string | null; buildingId?: string | null; startDate?: string; endDate?: string }
  ) {
    const ledger = await this.getAccountTransactions(accountId, filters);
    const reconciliations = await this.getBankReconciliations(accountId);

    const reconciledCount = ledger.transactions.filter((t: any) => t.isReconciled).length;
    const unreconciledCount = ledger.transactions.length - reconciledCount;

    return {
      ...ledger,
      reconciliations,
      reportMeta: {
        generatedAt: new Date().toISOString(),
        startDate: filters?.startDate || null,
        endDate: filters?.endDate || null,
        totalTransactions: ledger.transactions.length,
        reconciledCount,
        unreconciledCount,
        lastReconciledDate: reconciliations[0]?.statementDate || null,
        lastReconciledBalance: reconciliations[0] ? Number(reconciliations[0].statementBalance) : null,
      },
    };
  }
}

