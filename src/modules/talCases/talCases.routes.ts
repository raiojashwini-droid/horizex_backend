import { Router } from 'express';
import {
  listCases,
  getCase,
  createCase,
  scheduleHearing,
  completeTask,
  listLawyers,
  createLawyer,
  updateLawyer,
  deleteLawyer,
  deleteCase,
  uploadCaseDocument,
  deleteCaseDocument,
} from './talCases.controller';
import { validateRequest } from '../../middlewares/validate.middleware';
import {
  createTalCaseSchema,
  scheduleHearingSchema,
  createLawyerSchema,
  updateLawyerSchema,
} from './talCases.schema';
import { authenticate } from '../../middlewares/auth.middleware';
import { authorizeRoles } from '../../middlewares/rbac.middleware';

const router = Router();

router.use(authenticate);

// Attorneys / Lawyers CRUD (placed before /:id so /lawyers is never treated as an ID)
router.get(
  '/lawyers',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  listLawyers
);

router.post(
  '/lawyers',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  validateRequest(createLawyerSchema),
  createLawyer
);

router.put(
  '/lawyers/:id',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  validateRequest(updateLawyerSchema),
  updateLawyer
);

router.delete(
  '/lawyers/:id',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  deleteLawyer
);

router.get(
  '/',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  listCases
);

router.post(
  '/',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  validateRequest(createTalCaseSchema),
  createCase
);

router.get(
  '/:id',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  getCase
);

router.post(
  '/:id/hearings',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  validateRequest(scheduleHearingSchema),
  scheduleHearing
);

router.put(
  '/tasks/:id',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  completeTask
);

router.post(
  '/:id/documents',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  uploadCaseDocument
);

router.delete(
  '/:id/documents',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  deleteCaseDocument
);

router.delete(
  '/:id',
  authorizeRoles('SUPER_ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  deleteCase
);

export default router;

