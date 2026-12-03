import { Request, Response, NextFunction } from 'express';
import { TalCasesService } from './talCases.service';
import { sendSuccess } from '../../utils/apiResponse.util';

export const listCases = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
    const queryCompanyId = (req.query.companyId as string) || (req.headers['x-company-context'] as string);
    const companyId = queryCompanyId && queryCompanyId !== 'all' ? queryCompanyId : (isSuperAdmin ? undefined : req.user?.effectiveCompanyId);

    const cases = await TalCasesService.listCases(companyId);
    return sendSuccess(res, cases, 200);
  } catch (err) {
    return next(err);
  }
};

export const getCase = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN';
    const companyId = isSuperAdmin ? undefined : req.user?.effectiveCompanyId;

    const talCase = await TalCasesService.getCaseById(req.params.id, companyId);
    return sendSuccess(res, talCase, 200);
  } catch (err) {
    return next(err);
  }
};

export const createCase = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN';
    const companyId = isSuperAdmin ? undefined : req.user?.effectiveCompanyId;

    const talCase = await TalCasesService.createCase(req.body, companyId, req.user?.userId);
    return sendSuccess(res, talCase, 201);
  } catch (err) {
    return next(err);
  }
};

export const scheduleHearing = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN';
    const companyId = isSuperAdmin ? undefined : req.user?.effectiveCompanyId;

    const event = await TalCasesService.scheduleHearing(
      req.params.id,
      companyId,
      req.body,
      req.user?.userId
    );
    return sendSuccess(res, event, 201);
  } catch (err) {
    return next(err);
  }
};

export const completeTask = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const event = await TalCasesService.completeEvent(req.params.id);
    return sendSuccess(res, event, 200);
  } catch (err) {
    return next(err);
  }
};

export const listLawyers = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const lawyers = await TalCasesService.listLawyers();
    return sendSuccess(res, lawyers, 200);
  } catch (err) {
    return next(err);
  }
};

export const createLawyer = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const lawyer = await TalCasesService.createLawyer(req.body, req.user?.userId);
    return sendSuccess(res, lawyer, 201);
  } catch (err) {
    return next(err);
  }
};

export const updateLawyer = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const lawyer = await TalCasesService.updateLawyer(req.params.id, req.body, req.user?.userId);
    return sendSuccess(res, lawyer, 200);
  } catch (err) {
    return next(err);
  }
};

export const deleteLawyer = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await TalCasesService.deleteLawyer(req.params.id, req.user?.userId);
    return sendSuccess(res, result, 200);
  } catch (err) {
    return next(err);
  }
};

export const deleteCase = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
    const companyId = isSuperAdmin ? undefined : req.user?.effectiveCompanyId;
    const result = await TalCasesService.deleteCase(req.params.id, companyId, req.user?.userId);
    return sendSuccess(res, result, 200);
  } catch (err) {
    return next(err);
  }
};

export const uploadCaseDocument = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
    const companyId = isSuperAdmin ? undefined : req.user?.effectiveCompanyId;
    const result = await TalCasesService.addEvidenceDocument(req.params.id, companyId, req.body, req.user?.userId);
    return sendSuccess(res, result, 201);
  } catch (err) {
    return next(err);
  }
};

export const deleteCaseDocument = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
    const companyId = isSuperAdmin ? undefined : req.user?.effectiveCompanyId;
    const url = req.body?.url || (req.query?.url as string);
    const result = await TalCasesService.removeEvidenceDocument(req.params.id, companyId, url, req.user?.userId);
    return sendSuccess(res, result, 200);
  } catch (err) {
    return next(err);
  }
};

