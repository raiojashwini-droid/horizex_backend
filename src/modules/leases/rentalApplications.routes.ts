import { Router, Request, Response } from 'express';
import { authenticate } from '../../middlewares/auth.middleware';
import { authorizeRoles } from '../../middlewares/rbac.middleware';
import { prisma } from '../../config/db';

const router = Router();
router.use(authenticate);

const ENTITY_TYPE = 'RentalApplication';

const parseRecord = (log: { entityId: string; newData: unknown }) => {
  if (!log.newData) return null;
  try {
    const parsed = typeof log.newData === 'string' ? JSON.parse(log.newData) : (log.newData as Record<string, any>);
    return { ...parsed, id: parsed.id || log.entityId };
  } catch {
    return null;
  }
};

// GET /api/admin/rental-applications
router.get(
  '/',
  authorizeRoles('SUPER_ADMIN', 'ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  async (_req: Request, res: Response) => {
    try {
      const logs = await prisma.auditLog.findMany({
        where: { entityType: ENTITY_TYPE },
        orderBy: { timestamp: 'desc' },
      });
      const applications = logs.map(parseRecord).filter(Boolean);
      return res.json({
        success: true,
        data: applications,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

// POST /api/admin/rental-applications
router.post(
  '/',
  authorizeRoles('SUPER_ADMIN', 'ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  async (req: Request, res: Response) => {
    try {
      const body = req.body;
      const appId = body.id || `APP-${Math.floor(1000 + Math.random() * 9000)}`;
      const newApp = {
        ...body,
        id: appId,
        appliedDate: body.appliedDate || new Date().toISOString().split('T')[0],
        status: body.status || 'PENDING',
      };

      await prisma.auditLog.create({
        data: {
          userId: req.user?.userId || null,
          action: 'CREATE_RENTAL_APPLICATION',
          entityType: ENTITY_TYPE,
          entityId: appId,
          newData: JSON.stringify(newApp),
        },
      });

      return res.status(201).json({
        success: true,
        message: 'Rental application created successfully',
        data: newApp,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

// PUT /api/admin/rental-applications/:id
router.put(
  '/:id',
  authorizeRoles('SUPER_ADMIN', 'ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const existing = await prisma.auditLog.findFirst({
        where: { entityType: ENTITY_TYPE, entityId: id },
      });

      const currentData = existing?.newData
        ? (typeof existing.newData === 'string' ? JSON.parse(existing.newData) : (existing.newData as Record<string, any>))
        : {};
      const updatedApp = {
        ...currentData,
        ...req.body,
        id,
      };

      if (existing) {
        await prisma.auditLog.update({
          where: { id: existing.id },
          data: { newData: JSON.stringify(updatedApp) },
        });
      } else {
        await prisma.auditLog.create({
          data: {
            userId: req.user?.userId || null,
            action: 'CREATE_RENTAL_APPLICATION',
            entityType: ENTITY_TYPE,
            entityId: id,
            newData: JSON.stringify(updatedApp),
          },
        });
      }

      return res.json({
        success: true,
        message: 'Rental application updated successfully',
        data: updatedApp,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

// DELETE /api/admin/rental-applications/:id
router.delete(
  '/:id',
  authorizeRoles('SUPER_ADMIN', 'ADMIN', 'COMPANY_ADMIN', 'PROPERTY_MANAGER'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.auditLog.deleteMany({
        where: { entityType: ENTITY_TYPE, entityId: id },
      });
      return res.json({
        success: true,
        message: 'Rental application deleted successfully',
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

export default router;
