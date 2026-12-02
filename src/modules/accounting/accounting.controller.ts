import { Request, Response, NextFunction } from 'express';
import { prisma } from '../../config/db';
import { AccountingService } from './accounting.service';
import { sendSuccess } from '../../utils/apiResponse.util';
import { AppError } from '../../middlewares/errorHandler';

export const recordPayment = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const companyId = req.body.companyId || req.user?.effectiveCompanyId;

    const payment = await AccountingService.recordPayment(req.body, companyId, req.user?.userId);
    return sendSuccess(res, payment, 201);
  } catch (err) {
    return next(err);
  }
};

export const createInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const invoice = await AccountingService.createInvoice(req.body);
    return sendSuccess(res, invoice, 201);
  } catch (err) {
    return next(err);
  }
};

export const updateInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await AccountingService.updateInvoice(req.params.id, req.body);
    return sendSuccess(res, updated, 200);
  } catch (err) {
    return next(err);
  }
};

export const deleteInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const deleted = await AccountingService.deleteInvoice(req.params.id);
    return sendSuccess(res, deleted, 200);
  } catch (err) {
    return next(err);
  }
};

export const duplicateInvoice = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const duplicated = await AccountingService.duplicateInvoice(req.params.id);
    return sendSuccess(res, duplicated, 201);
  } catch (err) {
    return next(err);
  }
};

export const listInvoices = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
    const queryCompanyId = (req.query.companyId as string) || (req.headers['x-company-context'] as string);
    const companyId = queryCompanyId && queryCompanyId !== 'all' ? queryCompanyId : (isSuperAdmin ? undefined : req.user?.effectiveCompanyId);

    const invoices = await AccountingService.listInvoices({
      companyId,
      status: req.query.status,
      tenantId: req.query.tenantId as string | undefined,
    });
    return sendSuccess(res, invoices, 200);
  } catch (err) {
    return next(err);
  }
};

export const listPaymentsReceived = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
    const queryCompanyId = (req.query.companyId as string) || (req.headers['x-company-context'] as string);
    const companyId = queryCompanyId && queryCompanyId !== 'all' ? queryCompanyId : (isSuperAdmin ? undefined : req.user?.effectiveCompanyId);

    const payments = await AccountingService.listPaymentsReceived(companyId);
    return sendSuccess(res, payments, 200);
  } catch (err) {
    return next(err);
  }
};

export const getOutstandingDues = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
    const queryCompanyId = (req.query.companyId as string) || (req.headers['x-company-context'] as string);
    const companyId = queryCompanyId && queryCompanyId !== 'all' ? queryCompanyId : (isSuperAdmin ? undefined : req.user?.effectiveCompanyId);

    const dues = await AccountingService.getOutstandingDues(companyId);
    return sendSuccess(res, dues, 200);
  } catch (err) {
    return next(err);
  }
};

export const listBankAccounts = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
    const companyId = (req.query.companyId as string) || (isSuperAdmin ? undefined : req.user?.effectiveCompanyId);

    const accounts = await AccountingService.listBankAccounts(companyId);
    return sendSuccess(res, accounts, 200);
  } catch (err) {
    return next(err);
  }
};

export const createBankAccount = async (req: Request, res: Response, next: NextFunction) => {
  try {
    let companyId = req.body.companyId || req.user?.effectiveCompanyId;
    if (!companyId) {
      const firstComp = await prisma.company.findFirst({ select: { id: true } });
      companyId = firstComp?.id;
    }
    if (!companyId) {
      throw new AppError('companyId is required', 400, 'COMPANY_ID_REQUIRED');
    }

    const account = await AccountingService.createBankAccount(
      { ...req.body, companyId },
      req.user?.userId
    );
    return sendSuccess(res, account, 201);
  } catch (err) {
    return next(err);
  }
};

export const updateBankAccount = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await AccountingService.updateBankAccount(
      req.params.id,
      req.body,
      req.user?.userId
    );
    return sendSuccess(res, updated, 200);
  } catch (err) {
    return next(err);
  }
};

export const deleteBankAccount = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const deleted = await AccountingService.deleteBankAccount(
      req.params.id,
      req.user?.userId
    );
    return sendSuccess(res, deleted, 200);
  } catch (err) {
    return next(err);
  }
};

export const getAccountTransactions = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
    const companyId = (req.query.companyId as string) || (isSuperAdmin ? undefined : req.user?.effectiveCompanyId);
    const buildingId = (req.query.buildingId as string) || undefined;
    const startDate = (req.query.startDate as string) || undefined;
    const endDate = (req.query.endDate as string) || undefined;
    const type = (req.query.type as string) || undefined;
    const search = (req.query.search as string) || undefined;

    const data = await AccountingService.getAccountTransactions(req.params.id, {
      companyId,
      buildingId,
      startDate,
      endDate,
      type,
      search,
    });

    return sendSuccess(res, data, 200);
  } catch (err) {
    return next(err);
  }
};

export const createBankTransaction = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await AccountingService.createBankTransaction(req.body, req.user?.userId);
    return sendSuccess(res, result, 201);
  } catch (err) {
    return next(err);
  }
};

export const transferBetweenAccounts = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await AccountingService.transferBetweenAccounts(req.body, req.user?.userId);
    return sendSuccess(res, result, 201);
  } catch (err) {
    return next(err);
  }
};

export const reconcileBankAccount = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await AccountingService.reconcileBankAccount(
      req.params.id,
      req.body,
      req.user?.userId
    );
    return sendSuccess(res, result, 201);
  } catch (err) {
    return next(err);
  }
};

export const getBankReconciliations = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await AccountingService.getBankReconciliations(req.params.id);
    return sendSuccess(res, data, 200);
  } catch (err) {
    return next(err);
  }
};

export const getAccountReport = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
    const companyId = (req.query.companyId as string) || (isSuperAdmin ? undefined : req.user?.effectiveCompanyId);
    const buildingId = (req.query.buildingId as string) || undefined;
    const startDate = (req.query.startDate as string) || undefined;
    const endDate = (req.query.endDate as string) || undefined;
    const data = await AccountingService.getAccountReport(req.params.id, {
      companyId,
      buildingId,
      startDate,
      endDate,
    });
    return sendSuccess(res, data, 200);
  } catch (err) {
    return next(err);
  }
};


