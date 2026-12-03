import { prisma } from '../../config/db';
import { AppError } from '../../middlewares/errorHandler';
import { createAuditLog } from '../../utils/auditLogger.util';

export class TalCasesService {
  static async listCases(companyId?: string | null) {
    const where: any = {
      property: {
        isActive: true,
        ...(companyId && companyId !== 'all' ? { companyId } : {}),
      },
      unit: { isActive: true },
      tenant: { isActive: true },
    };

    return prisma.talCase.findMany({
      where,
      include: {
        property: { select: { id: true, name: true, address: true, companyId: true } },
        unit: { select: { id: true, unitNumber: true } },
        tenant: { select: { id: true, firstName: true, lastName: true, phone: true } },
        lawyer: { select: { id: true, name: true, firm: true, phone: true, email: true } },
        events: {
          where: { isCompleted: false },
          orderBy: { eventDate: 'asc' },
        },
      },
      orderBy: { filingDate: 'desc' },
    });
  }

  static async getCaseById(id: string, companyId?: string | null) {
    const where: any = { id };
    if (companyId) {
      where.property = { companyId };
    }

    const talCase = await prisma.talCase.findFirst({
      where,
      include: {
        property: true,
        unit: true,
        tenant: true,
        lawyer: true,
        events: { orderBy: { eventDate: 'asc' } },
      },
    });

    if (!talCase) {
      throw new AppError('TAL legal case dossier not found', 404, 'TAL_CASE_NOT_FOUND');
    }

    return talCase;
  }

  static async createCase(
    data: {
      propertyId: string;
      unitId: string;
      tenantId: string;
      docketNumber: string;
      filingDate: string;
      amountClaimed: number;
      evidenceUrls?: string[];
      lawyerId?: string | null;
      lawyerName?: string | null;
    },
    companyId?: string | null,
    actorUserId?: string
  ) {
    const existing = await prisma.talCase.findUnique({
      where: { docketNumber: data.docketNumber },
    });

    if (existing) {
      throw new AppError('A TAL legal case with this docket number already exists', 409, 'DUPLICATE_DOCKET');
    }

    const property = await prisma.property.findFirst({
      where: {
        id: data.propertyId,
        isActive: true,
        ...(companyId ? { companyId } : {}),
      },
    });

    if (!property) {
      throw new AppError('Property not found or access denied', 404, 'PROPERTY_NOT_FOUND');
    }

    let resolvedLawyerName = data.lawyerName || null;
    if (data.lawyerId) {
      const lawyer = await prisma.lawyer.findUnique({ where: { id: data.lawyerId } });
      if (lawyer) {
        resolvedLawyerName = lawyer.firm ? `${lawyer.name} (${lawyer.firm})` : lawyer.name;
      }
    }

    const talCase = await prisma.talCase.create({
      data: {
        propertyId: data.propertyId,
        unitId: data.unitId,
        tenantId: data.tenantId,
        lawyerId: data.lawyerId || null,
        lawyerName: resolvedLawyerName,
        docketNumber: data.docketNumber,
        filingDate: new Date(data.filingDate),
        amountClaimed: data.amountClaimed,
        evidenceUrls: data.evidenceUrls ?? [],
        status: 'FILED',
      },
      include: {
        lawyer: true,
      },
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'FILE_TAL_CASE',
      entityType: 'TalCase',
      entityId: talCase.id,
      newData: talCase,
    });

    return talCase;
  }

  static async scheduleHearing(
    caseId: string,
    companyId: string | null | undefined,
    data: {
      eventDate: string;
      eventType?: string;
      description: string;
    },
    actorUserId?: string
  ) {
    const talCase = await this.getCaseById(caseId, companyId);

    const event = await prisma.caseEvent.create({
      data: {
        caseId: talCase.id,
        eventDate: new Date(data.eventDate),
        eventType: data.eventType ?? 'HEARING',
        description: data.description,
      },
    });

    // Update TAL case status if hearing scheduled
    await prisma.talCase.update({
      where: { id: talCase.id },
      data: { status: 'HEARING_SCHEDULED' },
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'SCHEDULE_TAL_HEARING',
      entityType: 'CaseEvent',
      entityId: event.id,
      newData: event,
    });

    return event;
  }

  static async completeEvent(eventId: string) {
    return prisma.caseEvent.update({
      where: { id: eventId },
      data: { isCompleted: true },
    });
  }

  static async listLawyers() {
    return prisma.lawyer.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
    });
  }

  static async createLawyer(
    data: { name: string; firm?: string | null; phone?: string | null; email?: string | null },
    actorUserId?: string
  ) {
    const lawyer = await prisma.lawyer.create({
      data: {
        name: data.name.trim(),
        firm: data.firm?.trim() || null,
        phone: data.phone?.trim() || null,
        email: data.email?.trim() || null,
      },
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'CREATE_LAWYER',
      entityType: 'Lawyer',
      entityId: lawyer.id,
      newData: lawyer,
    });

    return lawyer;
  }

  static async updateLawyer(
    id: string,
    data: { name?: string; firm?: string | null; phone?: string | null; email?: string | null },
    actorUserId?: string
  ) {
    const existing = await prisma.lawyer.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError('Attorney not found', 404, 'LAWYER_NOT_FOUND');
    }

    const updated = await prisma.lawyer.update({
      where: { id },
      data: {
        ...(data.name !== undefined && { name: data.name.trim() }),
        ...(data.firm !== undefined && { firm: data.firm?.trim() || null }),
        ...(data.phone !== undefined && { phone: data.phone?.trim() || null }),
        ...(data.email !== undefined && { email: data.email?.trim() || null }),
      },
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'UPDATE_LAWYER',
      entityType: 'Lawyer',
      entityId: updated.id,
      oldData: existing,
      newData: updated,
    });

    return updated;
  }

  static async deleteLawyer(id: string, actorUserId?: string) {
    const existing = await prisma.lawyer.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError('Attorney not found', 404, 'LAWYER_NOT_FOUND');
    }

    await prisma.lawyer.update({
      where: { id },
      data: { isActive: false },
    });

    await createAuditLog({
      userId: actorUserId,
      action: 'DELETE_LAWYER',
      entityType: 'Lawyer',
      entityId: id,
      oldData: existing,
    });

    return { success: true, message: 'Attorney deleted successfully' };
  }

  static async deleteCase(id: string, companyId?: string | null, actorUserId?: string) {
    const existing = await this.getCaseById(id, companyId);

    await prisma.caseEvent.deleteMany({ where: { talCase: { id } } });
    await prisma.talCase.delete({ where: { id } });

    await createAuditLog({
      userId: actorUserId,
      action: 'DELETE_TAL_CASE',
      entityType: 'TalCase',
      entityId: id,
      oldData: existing,
    });

    return { success: true, message: 'TAL case deleted successfully' };
  }
}

