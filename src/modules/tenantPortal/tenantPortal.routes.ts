import { Router, Request, Response } from 'express';
import { prisma } from '../../config/db';
import { authenticate } from '../../middlewares/auth.middleware';
import { uploadBase64Image } from '../../config/cloudinary';
import { hashPassword } from '../../utils/password.util';
import { emitToConversation, emitGlobal } from '../../config/socket';
import { getEffectiveLeaseRent } from '../../utils/leaseRent';
import crypto from 'crypto';

const router = Router();
router.use(authenticate);

// Helper: Resolve tenant by authenticated user's ID or email
async function getTenantFromUser(userId?: string) {
  if (!userId) return null;
  const user = await prisma.user.findUnique({ where: { id: userId } });

  return prisma.tenant.findFirst({
    where: {
      OR: [
        ...(user?.email ? [{ email: { equals: user.email, mode: 'insensitive' as const } }] : []),
        { id: userId },
        ...(user?.id ? [{ id: user.id }] : [])
      ]
    },
    include: {
      company: true,
      leases: {
        where: { isActive: true },
        include: {
          unit: {
            include: {
              property: {
                include: { company: true }
              }
            }
          },
          renewals: {
            where: { status: 'ACCEPTED' }
          }
        },
        orderBy: { startDate: 'desc' }
      }
    }
  });
}

// 1. Profile
router.get('/profile', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    const user = await prisma.user.findUnique({
      where: { id: req.user?.userId },
      select: { firstName: true, lastName: true, email: true, phone: true }
    });

    const activeLease = tenant?.leases?.[0];
    const buildingName = activeLease?.unit?.property?.name || 'Horizex Property';
    const unitNumber = activeLease?.unit?.unitNumber || '';

    let profilePictureUrl = null;
    try {
      const extraNote = await prisma.note.findFirst({
        where: { targetType: 'USER_PROFILE_EXTRA', targetId: req.user?.userId },
      });
      if (extraNote?.content) {
        const parsed = JSON.parse(extraNote.content);
        profilePictureUrl = parsed.profilePictureUrl || null;
      }
    } catch (_) {}

    const firstName = user?.firstName || tenant?.firstName || '';
    const lastName = user?.lastName || tenant?.lastName || '';

    return res.json({
      name: `${firstName} ${lastName}`.trim() || 'Tenant User',
      firstName,
      lastName,
      email: user?.email || tenant?.email || '',
      phone: user?.phone || tenant?.phone || '',
      buildingName,
      unitNumber,
      companyName: activeLease?.unit?.property?.company?.name || 'Horizex Real Estate',
      tenantId: tenant?.id || '',
      profilePictureUrl,
      role: 'TENANT'
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.put('/profile', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { firstName, lastName, phone, password, profilePictureUrl } = req.body;

    const updateUserData: any = {};
    if (firstName !== undefined) updateUserData.firstName = firstName;
    if (lastName !== undefined) updateUserData.lastName = lastName;
    if (phone !== undefined) updateUserData.phone = phone;
    if (password && String(password).trim().length >= 6) {
      updateUserData.passwordHash = await hashPassword(String(password).trim());
    }

    if (userId) {
      await prisma.user.update({
        where: { id: userId },
        data: updateUserData,
      });

      let finalPhotoUrl = profilePictureUrl;
      if (profilePictureUrl && typeof profilePictureUrl === 'string' && profilePictureUrl.startsWith('data:image/')) {
        try {
          const cloudRes = await uploadBase64Image(profilePictureUrl, 'horizex_profiles');
          if (cloudRes?.url) {
            finalPhotoUrl = cloudRes.url;
          }
        } catch (e) {}
      }

      if (finalPhotoUrl) {
        const existingNote = await prisma.note.findFirst({
          where: { targetType: 'USER_PROFILE_EXTRA', targetId: userId },
        });
        if (existingNote) {
          const prev = JSON.parse(existingNote.content || '{}');
          await prisma.note.update({
            where: { id: existingNote.id },
            data: { content: JSON.stringify({ ...prev, profilePictureUrl: finalPhotoUrl }) },
          });
        } else {
          await prisma.note.create({
            data: {
              authorId: userId,
              targetType: 'USER_PROFILE_EXTRA',
              targetId: userId,
              title: 'User Profile Extra',
              content: JSON.stringify({ profilePictureUrl: finalPhotoUrl }),
            },
          });
        }
      }
    }

    const tenant = await getTenantFromUser(userId);
    if (tenant) {
      await prisma.tenant.update({
        where: { id: tenant.id },
        data: {
          ...(firstName !== undefined && { firstName }),
          ...(lastName !== undefined && { lastName }),
          ...(phone !== undefined && { phone }),
        },
      });
    }

    return res.json({
      success: true,
      message: 'Profile updated successfully',
      data: { firstName, lastName, phone }
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

// 2. Dashboard
router.get('/dashboard', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    const tenantUser = req.user?.userId
      ? await prisma.user.findUnique({
          where: { id: req.user.userId },
          select: { firstName: true, lastName: true, email: true },
        })
      : null;

    const tenantName = tenant
      ? `${tenant.firstName} ${tenant.lastName}`.trim()
      : (tenantUser ? `${tenantUser.firstName} ${tenantUser.lastName}`.trim() : 'Tenant');

    const activeLease = tenant?.leases?.find((l: any) => l.status === 'ACTIVE') || tenant?.leases?.[0];

    const invoices = tenant
      ? await prisma.invoice.findMany({
          where: { tenantId: tenant.id },
          orderBy: { dueDate: 'desc' },
        })
      : [];

    const openInvoices = invoices.filter((inv) => inv.status !== 'PAID');

    const openTicketsCount = tenant
      ? await prisma.maintenanceTicket.count({
          where: {
            OR: [
              { tenantId: tenant.id },
              ...(activeLease ? [{ unitId: activeLease.unitId }] : [])
            ],
            status: { notIn: ['CLOSED', 'RESOLVED'] },
          },
        })
      : 0;

    const recentTickets = tenant
      ? await prisma.maintenanceTicket.findMany({
          where: {
            OR: [
              { tenantId: tenant.id },
              ...(activeLease ? [{ unitId: activeLease.unitId }] : [])
            ]
          },
          orderBy: { createdAt: 'desc' },
          take: 3,
          select: {
            id: true,
            title: true,
            status: true,
            priority: true,
            createdAt: true,
          },
        })
      : [];

    const vehicleCount = tenant
      ? await prisma.vehicle.count({
          where: { tenantId: tenant.id },
        })
      : 0;

    const unreadMessagesCount = tenant
      ? await prisma.communicationMessage.count({
          where: {
            recipientId: tenant.id,
            subject: 'ADMIN_MSG:UNREAD',
          },
        })
      : 0;

    // Dynamic calculations based strictly on real database records
    let currentRent = 0;
    let rentDueStatus = 'None';
    let nextDueDate: string | null = null;

    if (activeLease) {
      currentRent = getEffectiveLeaseRent(activeLease);
      if (openInvoices.length > 0) {
        const hasOverdue = openInvoices.some((inv) => new Date(inv.dueDate) < new Date());
        rentDueStatus = hasOverdue ? 'Overdue' : 'Due Soon';
        nextDueDate = openInvoices[0].dueDate ? new Date(openInvoices[0].dueDate).toISOString() : null;
      } else {
        rentDueStatus = 'Paid';
        // Next upcoming cycle (e.g., 1st of upcoming month) if lease is ongoing
        const now = new Date();
        const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
        if (new Date(activeLease.endDate) >= nextMonth) {
          nextDueDate = nextMonth.toISOString();
        } else {
          nextDueDate = null;
        }
      }
    } else if (openInvoices.length > 0) {
      currentRent = openInvoices.reduce((sum, inv) => sum + Number(inv.amountDue || 0), 0);
      const hasOverdue = openInvoices.some((inv) => new Date(inv.dueDate) < new Date());
      rentDueStatus = hasOverdue ? 'Overdue' : 'Due Soon';
      nextDueDate = openInvoices[0].dueDate ? new Date(openInvoices[0].dueDate).toISOString() : null;
    } else {
      currentRent = 0;
      rentDueStatus = 'None';
      nextDueDate = null;
    }

    return res.json({
      tenantName,
      stats: {
        currentRent,
        rentDueStatus,
        leaseStatus: activeLease?.status || 'None',
        leaseExpiry: activeLease?.endDate ? new Date(activeLease.endDate).toISOString() : null,
        openTickets: openTicketsCount,
        recentTickets: recentTickets.map((t) => {
          const displayId = `TCK-${t.id.slice(0, 6).toUpperCase()}`;
          const normStatus = (t.status === 'RESOLVED' || t.status === 'CLOSED') ? 'Resolved' : (t.status === 'IN_PROGRESS' || t.status === 'PENDING_PARTS') ? 'In Progress' : 'Pending';
          const normPriority = (t.priority === 'HIGH' || t.priority === 'EMERGENCY') ? 'High' : (t.priority === 'LOW' ? 'Low' : 'Medium');
          return {
            id: displayId,
            dbId: t.id,
            displayId,
            title: t.title,
            subject: t.title,
            status: normStatus,
            priority: normPriority,
            date: t.createdAt ? new Date(t.createdAt).toISOString().split('T')[0] : '',
          };
        }),
        vehicleCount,
        unauthorizedVehicles: 0,
        nextDueDate,
        unreadCount: unreadMessagesCount,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

// 3. Lease Details
router.get('/lease', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    const lease = tenant?.leases?.find((l: any) => l.status === 'ACTIVE') || tenant?.leases?.[0];

    const adminPhone = lease?.unit?.property?.company?.contactPhone || tenant?.company?.contactPhone || '+1 (514) 555-0199';

    if (!lease) {
      return res.json({
        hasLease: false,
        id: null,
        adminPhone
      });
    }

    const renewals = await prisma.leaseRenewal.findMany({
      where: { leaseId: lease.id },
      orderBy: { noticeSentDate: 'desc' },
    });

    return res.json({
      hasLease: true,
      id: lease.id,
      unit: lease.unit?.unitNumber || 'N/A',
      property: lease.unit?.property?.name || 'Property',
      address: lease.unit?.property?.address || 'Address on file',
      startDate: lease.startDate,
      endDate: lease.endDate,
      monthlyRent: getEffectiveLeaseRent({ ...lease, renewals }),
      rent: getEffectiveLeaseRent({ ...lease, renewals }),
      deposit: Number(lease.depositAmount || 0),
      status: lease.status || 'ACTIVE',
      adminPhone,
      renewals: renewals.map((r) => ({
        id: r.id,
        proposedRent: Number(r.proposedRent || 0),
        proposedEndDate: r.proposedEndDate,
        status: r.status,
        noticeSentDate: r.noticeSentDate,
      })),
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

// 4. Invoices
router.get('/invoices', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    if (!tenant) return res.json([]);

    const invoices = await prisma.invoice.findMany({
      where: { tenantId: tenant.id },
      include: {
        lease: {
          include: {
            unit: {
              include: {
                property: {
                  include: { company: true }
                }
              }
            }
          }
        }
      },
      orderBy: { dueDate: 'desc' }
    });

    const tenantName = `${tenant.firstName} ${tenant.lastName}`.trim();
    const companyName = tenant.company?.name || 'Property Management';

    const formatted = invoices.map(inv => {
      const due = new Date(inv.dueDate);
      const isPast = due < new Date();
      let statusDisplay = 'Due';
      if (inv.status === 'PAID') statusDisplay = 'Paid';
      else if (inv.status === 'PARTIALLY_PAID') statusDisplay = 'Partial';
      else if (isPast) statusDisplay = 'Overdue';

      const propName = inv.lease?.unit?.property?.name || 'Property';
      const unitNum = inv.lease?.unit?.unitNumber || '';
      const comp = inv.lease?.unit?.property?.company?.name || companyName;

      return {
        id: inv.invoiceNumber || `INV-${inv.id.slice(0, 8)}`,
        dbId: inv.id,
        tenantName,
        companyName: comp,
        category: inv.category || 'RENT',
        month: due.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' }),
        date: due.toLocaleDateString('en-CA'),
        dueDate: inv.dueDate,
        amount: Number(inv.amountDue),
        paidAmount: Number(inv.amountPaid),
        balanceDue: Math.max(0, Number(inv.amountDue) - Number(inv.amountPaid)),
        status: statusDisplay,
        unit: unitNum,
        property: propName,
        serviceFees: 0
      };
    });

    return res.json(formatted);
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.get('/invoices/:id/download', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

    const invoice = await prisma.invoice.findFirst({
      where: {
        id: req.params.id,
        tenantId: tenant.id
      },
      include: {
        lease: {
          include: {
            unit: {
              include: {
                property: {
                  include: { company: true }
                }
              }
            }
          }
        }
      }
    });

    if (!invoice) return res.status(404).json({ message: 'Invoice not found' });

    const invNum = invoice.invoiceNumber || `INV-${invoice.id.slice(0, 8)}`;
    const compName = invoice.lease?.unit?.property?.company?.name || tenant.company?.name || 'HORIZEX REAL ESTATE';
    const propName = invoice.lease?.unit?.property?.name || 'Property';
    const unitNum = invoice.lease?.unit?.unitNumber || 'N/A';

    const textContent = `=========================================
${compName.toUpperCase()}
OFFICIAL INVOICE RECEIPT
=========================================
Invoice Number: ${invNum}
Tenant Name:    ${tenant.firstName} ${tenant.lastName}
Property:       ${propName}
Unit:           ${unitNum}
Due Date:       ${new Date(invoice.dueDate).toLocaleDateString('en-CA')}
Total Amount:   $${Number(invoice.amountDue).toFixed(2)}
Amount Paid:    $${Number(invoice.amountPaid).toFixed(2)}
Status:         ${invoice.status}
=========================================
Thank you for your payment.
`;

    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('Content-Disposition', `attachment; filename=invoice-${invNum}.txt`);
    return res.send(textContent);
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

// 5. Pay Rent
router.post('/pay', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

    const { invoiceId, amount, paymentMethod } = req.body;

    const invoice = await prisma.invoice.findFirst({
      where: {
        id: invoiceId,
        tenantId: tenant.id // Enforce tenant isolation
      },
      include: {
        lease: {
          include: {
            unit: {
              include: {
                property: { select: { companyId: true } }
              }
            }
          }
        }
      }
    });

    if (!invoice) {
      return res.status(404).json({ message: 'Invoice not found or unauthorized' });
    }

    const payAmount = Number(amount || invoice.amountDue);
    const targetCompanyId = invoice.lease?.unit?.property?.companyId || tenant.companyId;

    // Ensure a BankAccount exists for recording receipt (prefer matching company)
    let bankAccount = targetCompanyId
      ? await prisma.bankAccount.findFirst({
          where: { companyId: targetCompanyId, isActive: true },
          orderBy: { createdAt: 'asc' },
        })
      : null;

    if (!bankAccount) {
      bankAccount = await prisma.bankAccount.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
      });
    }

    if (!bankAccount) {
      const company = targetCompanyId
        ? await prisma.company.findUnique({ where: { id: targetCompanyId } })
        : await prisma.company.findFirst();
      if (company) {
        bankAccount = await prisma.bankAccount.create({
          data: {
            companyId: company.id,
            bankName: 'Royal Bank of Canada',
            accountName: 'Operating Account',
            accountNumber: '1001-001',
            routingNumber: '00100001'
          }
        });
      }
    }

    if (!bankAccount) {
      return res.status(400).json({ message: 'No operating bank account found to process payment' });
    }

    const newPaid = Number(invoice.amountPaid) + payAmount;
    const isFullyPaid = newPaid >= Number(invoice.amountDue);

    // Record payment, update invoice, and increment bank account balance atomically
    const payment = await prisma.$transaction(async (tx) => {
      const createdPayment = await tx.payment.create({
        data: {
          invoiceId: invoice.id,
          tenantId: tenant.id,
          bankAccountId: bankAccount!.id,
          amount: payAmount,
          paymentMethod: paymentMethod?.toUpperCase() === 'INTERAC' ? 'INTERAC_E_TRANSFER' : (paymentMethod?.toUpperCase() === 'BANK' ? 'BANK_TRANSFER' : 'CREDIT_CARD'),
          status: 'COMPLETED',
          referenceId: `PAY-${Date.now().toString().slice(-6)}`,
        }
      });

      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          amountPaid: newPaid,
          status: isFullyPaid ? 'PAID' : 'PARTIALLY_PAID'
        }
      });

      await tx.bankAccount.update({
        where: { id: bankAccount!.id },
        data: {
          balance: { increment: payAmount }
        }
      });

      return createdPayment;
    });

    return res.json({
      success: true,
      message: 'Payment processed successfully',
      paymentId: payment.id,
      referenceId: payment.referenceId,
      amount: payAmount
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

// 6. Maintenance Tickets
router.get('/tickets', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    if (!tenant) return res.json([]);

    const activeLease = tenant?.leases?.[0];

    const tickets = await prisma.maintenanceTicket.findMany({
      where: {
        OR: [
          { tenantId: tenant.id },
          ...(activeLease ? [{ unitId: activeLease.unitId }] : [])
        ]
      },
      include: {
        unit: true,
        property: true,
        assignee: {
          include: {
            user: { select: { firstName: true, lastName: true, email: true, phone: true } }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return res.json(tickets.map(t => {
      const displayId = `TCK-${t.id.slice(0, 6).toUpperCase()}`;
      const normPriority = (t.priority === 'HIGH' || t.priority === 'EMERGENCY') ? 'High' : (t.priority === 'LOW' ? 'Low' : 'Medium');
      const normStatus = (t.status === 'RESOLVED' || t.status === 'CLOSED') ? 'Resolved' : (t.status === 'IN_PROGRESS' || t.status === 'PENDING_PARTS') ? 'In Progress' : 'Pending';

      const attachments = (t.photoUrls || []).map(url => ({
        url,
        type: (url.match(/\.(mp4|mov|webm)($|\?)/i) || url.startsWith('data:video/')) ? 'video' : 'image'
      }));

      const assigneeName = t.assignee?.user
        ? `${t.assignee.user.firstName || ''} ${t.assignee.user.lastName || ''}`.trim()
        : null;

      return {
        id: displayId,
        dbId: t.id,
        displayId,
        subject: t.title,
        title: t.title,
        desc: t.description,
        description: t.description,
        priority: normPriority,
        rawPriority: t.priority,
        status: normStatus,
        rawStatus: t.status,
        date: t.createdAt.toISOString().split('T')[0],
        createdAt: t.createdAt.toISOString(),
        unitNumber: t.unit?.unitNumber || '',
        propertyName: t.property?.name || '',
        attachments,
        photoUrls: t.photoUrls || [],
        assignee: assigneeName,
        resolutionNote: t.resolutionNote || null,
        resolvedAt: t.resolvedAt ? t.resolvedAt.toISOString().split('T')[0] : null
      };
    }));
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.post('/tickets', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

    const activeLease = tenant.leases?.[0] || await prisma.lease.findFirst({
      where: { tenantId: tenant.id },
      include: { unit: { include: { property: true } } },
      orderBy: { createdAt: 'desc' }
    });

    let finalPropertyId = activeLease?.unit?.propertyId;
    let finalUnitId = activeLease?.unitId;

    if (!finalPropertyId || !finalUnitId) {
      const defaultProp = await prisma.property.findFirst({
        where: tenant.companyId ? { companyId: tenant.companyId, isActive: true } : { isActive: true },
        include: { units: true }
      });
      if (defaultProp) {
        finalPropertyId = defaultProp.id;
        finalUnitId = defaultProp.units?.[0]?.id;
      }
    }

    if (!finalPropertyId || !finalUnitId) {
      return res.status(400).json({ message: 'No property or unit assigned to your account to raise maintenance requests.' });
    }

    const { subject, title, description, priority, photoUrls } = req.body;

    let uploadedUrls: string[] = [];
    if (Array.isArray(photoUrls) && photoUrls.length > 0) {
      for (const item of photoUrls) {
        if (typeof item === 'string') {
          if (item.startsWith('http://') || item.startsWith('https://')) {
            uploadedUrls.push(item);
          } else if (item.startsWith('data:')) {
            try {
              const cloudRes = await uploadBase64Image(item, 'horizex_maintenance_tickets');
              if (cloudRes?.url) {
                uploadedUrls.push(cloudRes.url);
              } else {
                uploadedUrls.push(item);
              }
            } catch (err: any) {
              console.warn('Ticket attachment upload error:', err?.message || err);
              uploadedUrls.push(item);
            }
          }
        }
      }
    }

    const rawPriority = (priority || 'Medium').toString().toUpperCase();
    const cleanPriority = rawPriority === 'EMERGENCY' ? 'EMERGENCY' : (rawPriority === 'HIGH' || rawPriority === 'URGENT') ? 'HIGH' : (rawPriority === 'LOW' ? 'LOW' : 'MEDIUM');

    const ticket = await prisma.maintenanceTicket.create({
      data: {
        title: subject || title || 'Maintenance Request',
        description: description || '',
        priority: cleanPriority as any,
        status: 'SUBMITTED',
        propertyId: finalPropertyId,
        unitId: finalUnitId,
        tenantId: tenant.id,
        photoUrls: uploadedUrls
      },
      include: { unit: true, property: true }
    });

    const displayId = `TCK-${ticket.id.slice(0, 6).toUpperCase()}`;

    return res.status(201).json({
      id: displayId,
      dbId: ticket.id,
      displayId,
      subject: ticket.title,
      title: ticket.title,
      desc: ticket.description,
      description: ticket.description,
      priority: cleanPriority === 'HIGH' ? 'High' : cleanPriority === 'LOW' ? 'Low' : cleanPriority === 'EMERGENCY' ? 'Emergency' : 'Medium',
      status: 'Pending',
      date: ticket.createdAt.toISOString().split('T')[0],
      createdAt: ticket.createdAt.toISOString(),
      unitNumber: ticket.unit?.unitNumber || '',
      propertyName: ticket.property?.name || '',
      attachments: uploadedUrls.map(url => ({
        url,
        type: (url.match(/\.(mp4|mov|webm)($|\?)/i) || url.startsWith('data:video/')) ? 'video' : 'image'
      })),
      photoUrls: uploadedUrls
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

// 7. Vehicles
router.get('/vehicles', async (req: Request, res: Response) => {
  try {
    let tenant: any = await getTenantFromUser(req.user?.userId);

    // Fallback: If user is an Admin/PM testing the portal, find first active tenant with leases
    if (!tenant) {
      tenant = await prisma.tenant.findFirst({
        where: { isActive: true },
        include: {
          company: true,
          leases: {
            where: { isActive: true },
            include: { unit: { include: { property: true } } },
            orderBy: { startDate: 'desc' }
          }
        }
      });
    }

    if (!tenant) return res.json([]);

    const activeLease = tenant.leases?.find((l: any) => l.status === 'ACTIVE' && l.isActive) || tenant.leases?.[0];
    const isLeaseActive = !!activeLease && activeLease.status === 'ACTIVE' && (!activeLease.endDate || new Date(activeLease.endDate) >= new Date());

    const vehicles = await prisma.vehicle.findMany({
      where: { tenantId: tenant.id },
      include: {
        unit: {
          include: {
            property: true
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return res.json(vehicles.map(v => {
      const isAuthorized = isLeaseActive;
      return {
        id: v.id,
        tenantId: v.tenantId,
        unitId: v.unitId,
        make: v.make,
        model: v.model,
        color: v.color || 'Standard',
        licensePlate: v.licensePlate,
        permitNumber: v.permitNumber || 'N/A',
        parkingSpace: v.permitNumber || 'Assigned',
        unitNumber: v.unit?.unitNumber || activeLease?.unit?.unitNumber || '-',
        buildingName: v.unit?.property?.name || activeLease?.unit?.property?.name || 'Horizex Property',
        isAuthorized,
        status: isAuthorized ? 'Authorized' : 'Unauthorized',
        issue: isAuthorized ? null : 'Lease Expired',
        createdAt: v.createdAt,
      };
    }));
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.post('/vehicles', async (req: Request, res: Response) => {
  try {
    let tenant: any = await getTenantFromUser(req.user?.userId);
    if (!tenant) {
      tenant = await prisma.tenant.findFirst({
        where: { isActive: true },
        include: {
          company: true,
          leases: {
            where: { isActive: true },
            include: { unit: true },
            orderBy: { startDate: 'desc' }
          }
        }
      });
    }

    if (!tenant) return res.status(404).json({ message: 'Tenant record not found' });

    const activeLease = tenant.leases?.find((l: any) => l.status === 'ACTIVE' && l.isActive) || tenant.leases?.[0];
    const { make, model, licensePlate, permitNumber, parkingSpace, color } = req.body;

    if (!make?.trim() || !model?.trim() || !licensePlate?.trim()) {
      return res.status(400).json({ message: 'Make, Model, and License Plate are required' });
    }

    const cleanPlate = licensePlate.trim().toUpperCase();

    // Check if plate already registered
    const existing = await prisma.vehicle.findUnique({
      where: { licensePlate: cleanPlate }
    });

    if (existing) {
      return res.status(409).json({ message: 'A vehicle with this license plate is already registered' });
    }

    let unitId = activeLease?.unitId || tenant.leases?.[0]?.unitId;
    if (!unitId) {
      const anyUnit = await prisma.unit.findFirst({ select: { id: true } });
      unitId = anyUnit?.id || '';
    }

    if (!unitId) {
      return res.status(400).json({ message: 'No unit associated with this tenant' });
    }

    const assignedSpace = (parkingSpace || permitNumber || '').trim();

    const newVehicle = await prisma.vehicle.create({
      data: {
        tenantId: tenant.id,
        unitId,
        make: make.trim(),
        model: model.trim(),
        color: color?.trim() || 'Black',
        licensePlate: cleanPlate,
        permitNumber: assignedSpace || null,
      },
      include: {
        unit: {
          include: {
            property: true
          }
        }
      }
    });

    const isLeaseActive = !!activeLease && activeLease.status === 'ACTIVE';

    return res.status(201).json({
      id: newVehicle.id,
      tenantId: newVehicle.tenantId,
      unitId: newVehicle.unitId,
      make: newVehicle.make,
      model: newVehicle.model,
      color: newVehicle.color || 'Standard',
      licensePlate: newVehicle.licensePlate,
      permitNumber: newVehicle.permitNumber || 'N/A',
      parkingSpace: newVehicle.permitNumber || 'Assigned',
      unitNumber: newVehicle.unit?.unitNumber || '-',
      buildingName: newVehicle.unit?.property?.name || 'Horizex Property',
      isAuthorized: isLeaseActive,
      status: isLeaseActive ? 'Authorized' : 'Not Authorized',
      createdAt: newVehicle.createdAt,
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.delete('/vehicles/:id', async (req: Request, res: Response) => {
  try {
    let tenant: any = await getTenantFromUser(req.user?.userId);
    if (!tenant) {
      tenant = await prisma.tenant.findFirst({ where: { isActive: true } });
    }
    if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

    await prisma.vehicle.deleteMany({
      where: {
        id: req.params.id,
        tenantId: tenant.id // Enforce tenant isolation
      }
    });

    return res.json({ success: true, message: 'Vehicle deleted successfully' });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

// 8. Documents
router.get('/documents', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    if (!tenant) return res.json([]);
    const activeLease = tenant?.leases?.[0];

    // Fetch real documents from database
    const dbDocs = await prisma.document.findMany({
      where: {
        OR: [
          { userId: tenant.id },
          { userId: req.user?.userId },
          ...(activeLease ? [{ leaseId: activeLease.id }, { unitId: activeLease.unitId }] : [])
        ],
        isActive: true,
        type: { not: 'Insurance' } // Insurance is kept in insurance section
      },
      orderBy: { createdAt: 'desc' }
    });

    const formatted = dbDocs.map(d => {
      const isCloudinary = d.fileUrl && d.fileUrl.startsWith('http');
      const docUrl = isCloudinary ? d.fileUrl : `/api/tenant/documents/${d.id}/download`;
      return {
        id: d.id,
        name: d.name,
        type: d.type || 'Document',
        date: d.createdAt.toISOString().split('T')[0],
        expiryDate: d.expiryDate,
        fileUrl: docUrl,
        url: docUrl
      };
    });

    // If no custom documents yet, generate real baseline Lease Agreement document ONLY if active lease exists
    if (formatted.length === 0 && activeLease) {
      formatted.push({
        id: `lease-${activeLease.id.slice(0, 8)}`,
        name: `Lease_Agreement_Unit_${activeLease.unit?.unitNumber || '101'}.pdf`,
        type: 'Agreement',
        date: activeLease.startDate ? new Date(activeLease.startDate).toISOString().split('T')[0] : '2026-01-01',
        expiryDate: activeLease.endDate,
        fileUrl: `/api/tenant/documents/lease-${activeLease.id}/download`,
        url: `/api/tenant/documents/lease-${activeLease.id}/download`
      });
    }

    return res.json(formatted);
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.get('/documents/:id/download', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
    const activeLease = tenant?.leases?.[0];

    const docId = req.params.id;
    const disposition = (req.query.disposition as string) === 'inline' ? 'inline' : 'attachment';

    if (docId.startsWith('lease-')) {
      // Generate official lease agreement document text
      const content = `===================================================
HORIZEX REAL ESTATE - OFFICIAL LEASE AGREEMENT
===================================================
Agreement ID:  ${activeLease?.id || 'AGR-DEMO-001'}
Tenant Name:   ${tenant.firstName} ${tenant.lastName}
Tenant Email:  ${tenant.email}
Property:      ${activeLease?.unit?.property?.name || 'Property'}
Unit Number:   ${activeLease?.unit?.unitNumber || 'N/A'}
Lease Term:    ${activeLease?.startDate ? new Date(activeLease.startDate).toLocaleDateString() : 'N/A'} to ${activeLease?.endDate ? new Date(activeLease.endDate).toLocaleDateString() : 'N/A'}
Monthly Rent:  $${getEffectiveLeaseRent(activeLease).toFixed(2)}
Deposit:       $${Number(activeLease?.depositAmount || 0).toFixed(2)}
Status:        ${activeLease?.status || 'ACTIVE'}
===================================================
Executed electronically. Verified by Horizex Property Management.
`;
      res.setHeader('Content-Type', 'text/plain');
      res.setHeader('Content-Disposition', `${disposition}; filename=Lease_Agreement_Unit_${activeLease?.unit?.unitNumber || 'N/A'}.txt`);
      return res.send(content);
    }

    const doc = await prisma.document.findFirst({
      where: {
        id: docId,
        isActive: true,
        OR: [
          { userId: tenant.id },
          { userId: req.user?.userId },
          ...(activeLease ? [{ leaseId: activeLease.id }, { unitId: activeLease.unitId }] : [])
        ]
      }
    });

    if (!doc) {
      return res.status(404).json({ message: 'Document not found' });
    }

    if (doc.fileUrl && doc.fileUrl.startsWith('data:')) {
      const matches = doc.fileUrl.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
      if (matches && matches.length === 3) {
        const mime = matches[1];
        const buffer = Buffer.from(matches[2], 'base64');
        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Disposition', `${disposition}; filename=${encodeURIComponent(doc.name || 'document.pdf')}`);
        return res.send(buffer);
      }
    }

    return res.redirect(doc.fileUrl || '#');
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.post('/documents', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
    const activeLease = tenant?.leases?.[0];

    const { name, type, fileUrl, fileName, fileSize, expiryDate } = req.body;

    let finalFileUrl = fileUrl || null;
    if (finalFileUrl && typeof finalFileUrl === 'string' && finalFileUrl.startsWith('data:')) {
      try {
        const cloudRes = await uploadBase64Image(finalFileUrl, 'horizex_tenant_documents');
        if (cloudRes?.url) finalFileUrl = cloudRes.url;
      } catch (err: any) {
        console.warn('Tenant portal Cloudinary upload skipped/failed:', err?.message || err);
      }
    }

    const doc = await prisma.document.create({
      data: {
        name: name || fileName || 'Tenant_Document.pdf',
        type: type || 'General Document',
        fileUrl: finalFileUrl,
        fileSize: fileSize || '1.0 MB',
        mimeType: fileName?.endsWith('.png') ? 'image/png' : (fileName?.endsWith('.jpg') || fileName?.endsWith('.jpeg') ? 'image/jpeg' : 'application/pdf'),
        expiryDate: expiryDate ? new Date(expiryDate) : null,
        companyId: tenant.companyId,
        propertyId: activeLease?.unit?.propertyId || null,
        unitId: activeLease?.unitId || null,
        userId: tenant.id,
        leaseId: activeLease?.id || null,
        isActive: true
      }
    });

    const isCloudinary = doc.fileUrl && doc.fileUrl.startsWith('http');
    const docUrl = isCloudinary ? doc.fileUrl : `/api/tenant/documents/${doc.id}/download`;

    return res.status(201).json({
      success: true,
      message: 'Document uploaded successfully',
      data: {
        id: doc.id,
        name: doc.name,
        type: doc.type,
        date: doc.createdAt.toISOString().split('T')[0],
        expiryDate: doc.expiryDate,
        fileUrl: docUrl,
        url: docUrl
      }
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

// 9. Insurance
router.get('/insurance', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    if (!tenant) {
      return res.status(404).json({ message: 'Tenant record not found' });
    }
    const activeLease = tenant?.leases?.[0];

    // Find real insurance document in database
    const insuranceDoc = await prisma.document.findFirst({
      where: {
        type: 'Insurance',
        isActive: true,
        OR: [
          { userId: tenant.id },
          { userId: req.user?.userId },
          ...(activeLease ? [{ leaseId: activeLease.id }, { unitId: activeLease.unitId }] : [])
        ]
      },
      orderBy: { createdAt: 'desc' }
    });

    if (insuranceDoc) {
      let meta: any = {};
      if (insuranceDoc.links && typeof insuranceDoc.links === 'object') {
        if (Array.isArray(insuranceDoc.links)) {
          const metaObj = (insuranceDoc.links as any[]).find((l: any) => l.provider || l.policyNumber || l.meta) || (insuranceDoc.links as any[])[0] || {};
          meta = metaObj.meta || metaObj;
        } else {
          meta = insuranceDoc.links;
        }
      }

      const endDate = meta.endDate || (insuranceDoc.expiryDate ? insuranceDoc.expiryDate.toISOString().split('T')[0] : (activeLease?.endDate ? new Date(activeLease.endDate).toISOString().split('T')[0] : null));
      const isExpired = endDate && new Date(endDate) < new Date();

      const isCloudinary = insuranceDoc.fileUrl && insuranceDoc.fileUrl.startsWith('http');
      const docUrl = isCloudinary ? insuranceDoc.fileUrl : (insuranceDoc.fileUrl ? `/api/tenant/documents/${insuranceDoc.id}/download` : null);

      return res.json({
        id: insuranceDoc.id,
        provider: meta.provider || insuranceDoc.name.replace(/\.pdf$/i, '').replace(/_Insurance_Policy$/i, '').replace(/_/g, ' ') || 'Tenant Insurance',
        policyNumber: meta.policyNumber || 'POL-ONFILE',
        coverageType: meta.coverageType || 'Tenant Liability & Contents ($2M)',
        startDate: meta.startDate || (activeLease?.startDate ? new Date(activeLease.startDate).toISOString().split('T')[0] : insuranceDoc.createdAt.toISOString().split('T')[0]),
        endDate: endDate,
        status: isExpired ? 'EXPIRED' : (meta.status || 'Active'),
        verified: meta.verified ?? true,
        rejectionReason: meta.rejectionReason || null,
        documentUrl: docUrl,
        documentName: insuranceDoc.name || 'Insurance_Certificate.pdf'
      });
    }

    return res.json(null);
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.post('/insurance', async (req: Request, res: Response) => {
  try {
    const tenant = await getTenantFromUser(req.user?.userId);
    if (!tenant) {
      return res.status(404).json({ message: 'Tenant not found' });
    }
    const activeLease = tenant?.leases?.[0];
    const { provider, policyNumber, coverageType, startDate, endDate, fileUrl, fileName } = req.body;

    if (!provider || !policyNumber) {
      return res.status(400).json({ message: 'Provider and Policy Number are required' });
    }

    const expiryDate = endDate ? new Date(endDate) : null;
    const meta = {
      provider,
      policyNumber,
      coverageType: coverageType || 'Tenant Liability & Contents ($2M)',
      startDate: startDate || new Date().toISOString().split('T')[0],
      endDate: endDate || null,
      status: 'PENDING_APPROVAL',
      verified: false
    };

    let finalFileUrl = fileUrl || null;
    if (finalFileUrl && typeof finalFileUrl === 'string' && finalFileUrl.startsWith('data:')) {
      try {
        const cloudRes = await uploadBase64Image(finalFileUrl, 'horizex_insurance_documents');
        if (cloudRes?.url) finalFileUrl = cloudRes.url;
      } catch (err: any) {
        console.warn('Tenant portal insurance Cloudinary upload skipped/failed:', err?.message || err);
      }
    }

    const propertyId = activeLease?.unit?.propertyId || (tenant as any).propertyId || null;
    const unitId = activeLease?.unitId || (tenant as any).unitId || null;
    const companyId = tenant.companyId || activeLease?.unit?.property?.companyId || null;

    const entityLinks: any[] = [
      { entityType: 'USER', entityId: tenant.id },
      ...(propertyId ? [{ entityType: 'PROPERTY', entityId: propertyId }] : []),
      ...(unitId ? [{ entityType: 'UNIT', entityId: unitId }] : []),
      ...(activeLease?.id ? [{ entityType: 'LEASE', entityId: activeLease.id }] : []),
      { entityType: 'INSURANCE_META', ...meta }
    ];

    const doc = await prisma.document.create({
      data: {
        name: fileName || `${provider.replace(/\s+/g, '_')}_Insurance_Policy.pdf`,
        type: 'Insurance',
        fileUrl: finalFileUrl,
        fileSize: '1.2 MB',
        mimeType: fileName?.endsWith('.png') ? 'image/png' : (fileName?.endsWith('.jpg') || fileName?.endsWith('.jpeg') ? 'image/jpeg' : 'application/pdf'),
        expiryDate: expiryDate,
        companyId,
        propertyId,
        unitId,
        userId: tenant.id,
        leaseId: activeLease?.id || null,
        links: entityLinks,
        isActive: true
      }
    });

    const isCloudinary = doc.fileUrl && doc.fileUrl.startsWith('http');
    const docUrl = isCloudinary ? doc.fileUrl : (doc.fileUrl ? `/api/tenant/documents/${doc.id}/download` : null);

    return res.json({
      success: true,
      message: 'Insurance policy submitted successfully for review',
      data: {
        id: doc.id,
        ...meta,
        documentUrl: docUrl,
        documentName: doc.name
      }
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

// 10. Reports (Fully matches TenantReports.jsx expectations)
router.get('/reports', async (req: Request, res: Response) => {
  try {
    let tenant: any = await getTenantFromUser(req.user?.userId);

    // Fallback: If user is an Admin/PM testing the portal, find first active tenant with leases
    if (!tenant) {
      tenant = await prisma.tenant.findFirst({
        where: { isActive: true },
        include: {
          company: true,
          leases: {
            where: { isActive: true },
            include: { unit: { include: { property: true } } },
            orderBy: { startDate: 'desc' }
          }
        }
      });
    }

    if (!tenant) {
      tenant = await prisma.tenant.findFirst({
        include: {
          company: true,
          leases: {
            include: { unit: { include: { property: true } } },
            orderBy: { startDate: 'desc' }
          }
        }
      });
    }

    let totalPaid = 0;
    let totalOutstanding = 0;
    const paymentRows: any[] = [];
    const invoiceRows: any[] = [];

    if (tenant) {
      // 1. Fetch payments belonging strictly to this tenant
      const payments = await prisma.payment.findMany({
        where: { tenantId: tenant.id },
        include: { invoice: true },
        orderBy: { paidAt: 'desc' }
      });

      // 2. Fetch invoices belonging strictly to this tenant
      const invoices = await prisma.invoice.findMany({
        where: { tenantId: tenant.id },
        orderBy: { dueDate: 'desc' }
      });

      paymentRows.push(...payments.map(p => {
        const amt = Number(p.amount);
        totalPaid += amt;
        return {
          id: p.id,
          date: p.paidAt.toISOString(),
          invoiceNo: p.invoice?.invoiceNumber || p.referenceId || `PAY-${p.id.slice(0, 8).toUpperCase()}`,
          method: p.paymentMethod === 'INTERAC_E_TRANSFER'
            ? 'Interac e-Transfer'
            : p.paymentMethod === 'BANK_TRANSFER'
            ? 'Bank Transfer'
            : p.paymentMethod === 'CREDIT_CARD'
            ? 'Credit Card'
            : 'Online Payment',
          amount: amt,
          status: 'Completed'
        };
      }));

      // If payments table has 0 rows but invoices has paid amount, extract from invoices
      if (paymentRows.length === 0) {
        const paidInvoices = invoices.filter(inv => Number(inv.amountPaid) > 0);
        for (const inv of paidInvoices) {
          const amt = Number(inv.amountPaid);
          totalPaid += amt;
          paymentRows.push({
            id: `inv-pay-${inv.id}`,
            date: (inv.updatedAt || inv.dueDate).toISOString(),
            invoiceNo: inv.invoiceNumber || `INV-${inv.id.slice(0, 8).toUpperCase()}`,
            method: 'Online Payment',
            amount: amt,
            status: 'Completed'
          });
        }
      }

      invoiceRows.push(...invoices.map(inv => {
        const amt = Number(inv.amountDue);
        const paid = Number(inv.amountPaid);
        const bal = Math.max(0, amt - paid);
        totalOutstanding += bal;

        let st = 'Paid';
        if (bal > 0 && paid > 0) st = 'Partial';
        else if (bal > 0 && new Date(inv.dueDate) < new Date()) st = 'Overdue';
        else if (bal > 0) st = 'Unpaid';

        return {
          id: inv.id,
          date: inv.dueDate.toISOString(),
          invoiceNo: inv.invoiceNumber || `INV-${inv.id.slice(0, 8).toUpperCase()}`,
          month: new Date(inv.dueDate).toLocaleDateString('en-CA', { month: 'long', year: 'numeric' }),
          status: st,
          amount: amt,
          paid: paid,
          balance: bal
        };
      }));
    }

    const activeLease = tenant?.leases?.find((l: any) => l.status === 'ACTIVE' && l.isActive) || tenant?.leases?.[0];
    const propertyName = activeLease?.unit?.property?.name || tenant?.company?.name || 'Horizex Real Estate';
    const unitNumber = activeLease?.unit?.unitNumber || '';

    return res.json({
      tenantInfo: {
        name: tenant ? `${tenant.firstName} ${tenant.lastName}`.trim() : 'Account Statement',
        email: tenant?.email || '',
        propertyName,
        unitNumber,
      },
      reports: [
        {
          id: 'rep-payment-history',
          type: 'payment_history',
          title: 'Payment History Statement',
          description: 'Official record of all rental payments received and processed',
          lastGenerated: paymentRows.length > 0 ? new Date(paymentRows[0].date).toLocaleDateString('en-CA') : new Date().toLocaleDateString('en-CA'),
          data: paymentRows
        },
        {
          id: 'rep-invoice-summary',
          type: 'invoice_summary',
          title: 'Rent Invoices & Charges',
          description: 'Summary of all monthly rent charges, utility allocations and fees',
          lastGenerated: invoiceRows.length > 0 ? new Date(invoiceRows[0].date).toLocaleDateString('en-CA') : new Date().toLocaleDateString('en-CA'),
          data: invoiceRows
        }
      ],
      stats: {
        reportsViewable: 2,
        reportsViewableSub: 'Real-time',
        paidAmount: totalPaid,
        paidCount: paymentRows.length,
        outstandingAmount: totalOutstanding,
        dataLatency: 'Real-time'
      }
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.get('/reports/:type/download', async (req: Request, res: Response) => {
  try {
    let tenant: any = await getTenantFromUser(req.user?.userId);
    if (!tenant) {
      tenant = await prisma.tenant.findFirst({
        where: { isActive: true },
        include: {
          company: true,
          leases: {
            where: { isActive: true },
            include: { unit: { include: { property: true } } },
            orderBy: { startDate: 'desc' }
          }
        }
      });
    }

    if (!tenant) return res.status(404).json({ message: 'Tenant record not found' });

    const { type } = req.params;
    const isPayment = type === 'payment_history';

    if (isPayment) {
      const payments = await prisma.payment.findMany({
        where: { tenantId: tenant.id },
        include: { invoice: true },
        orderBy: { paidAt: 'desc' }
      });

      let csv = 'Payment Date,Receipt / Invoice #,Payment Method,Amount,Status\n';
      payments.forEach(p => {
        const d = new Date(p.paidAt).toLocaleDateString('en-CA');
        const inv = p.invoice?.invoiceNumber || p.referenceId || `PAY-${p.id.slice(0, 8).toUpperCase()}`;
        const m = p.paymentMethod === 'INTERAC_E_TRANSFER' ? 'Interac e-Transfer' : p.paymentMethod === 'BANK_TRANSFER' ? 'Bank Transfer' : 'Online Payment';
        const a = Number(p.amount).toFixed(2);
        csv += `"${d}","${inv}","${m}",${a},"Completed"\n`;
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="payment-history-${tenant.id.slice(0, 8)}.csv"`);
      return res.send(csv);
    } else {
      const invoices = await prisma.invoice.findMany({
        where: { tenantId: tenant.id },
        orderBy: { dueDate: 'desc' }
      });

      let csv = 'Due Date,Invoice #,Billing Month,Amount Due,Amount Paid,Balance,Status\n';
      invoices.forEach(inv => {
        const d = new Date(inv.dueDate).toLocaleDateString('en-CA');
        const num = inv.invoiceNumber || `INV-${inv.id.slice(0, 8).toUpperCase()}`;
        const month = new Date(inv.dueDate).toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
        const due = Number(inv.amountDue).toFixed(2);
        const paid = Number(inv.amountPaid).toFixed(2);
        const bal = Math.max(0, Number(inv.amountDue) - Number(inv.amountPaid)).toFixed(2);
        csv += `"${d}","${num}","${month}",${due},${paid},${bal},"${inv.status}"\n`;
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="invoices-summary-${tenant.id.slice(0, 8)}.csv"`);
      return res.send(csv);
    }
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

// 11. Support Chat / Messages
router.get('/messages', async (req: Request, res: Response) => {
  try {
    let tenant: any = await getTenantFromUser(req.user?.userId);
    const userId = req.user?.userId;

    // Fallback: If user is an Admin/PM testing the portal, find first active tenant
    if (!tenant) {
      tenant = await prisma.tenant.findFirst({
        where: { isActive: true },
        include: { company: true, leases: { where: { isActive: true } } },
      });
    }

    // Resolve support contact
    let supportAdmin = await prisma.user.findFirst({
      where: {
        role: { in: ['PROPERTY_MANAGER', 'COMPANY_ADMIN', 'ADMIN', 'SUPER_ADMIN'] },
        isActive: true,
        ...(tenant?.companyId ? {
          OR: [
            { companyId: tenant.companyId },
            { companyId: null }
          ]
        } : {})
      },
      select: { id: true, firstName: true, lastName: true, email: true, phone: true, role: true },
      orderBy: [{ role: 'asc' }, { firstName: 'asc' }]
    });

    const contactName = supportAdmin ? `${supportAdmin.firstName || ''} ${supportAdmin.lastName || ''}`.trim() : 'Property Support';
    const supportContact = {
      id: supportAdmin?.id || 'support_admin',
      name: contactName ? `${contactName} (Property Support)` : 'Horizex Property Support',
      role: 'Property Management',
      email: supportAdmin?.email || 'support@horizex.com',
      phone: supportAdmin?.phone || '+1 (514) 555-0199',
    };

    if (!tenant) {
      return res.json({
        supportContact,
        messages: [],
      });
    }

    const messages = await prisma.communicationMessage.findMany({
      where: { recipientId: tenant.id },
      orderBy: { sentAt: 'asc' }
    });

    // Mark admin messages as read
    await prisma.communicationMessage.updateMany({
      where: {
        recipientId: tenant.id,
        subject: 'ADMIN_MSG:UNREAD',
      },
      data: {
        subject: 'ADMIN_MSG:READ',
      }
    });

    const formattedMessages = messages.map(m => {
      const isMe = m.senderId === userId || m.subject?.startsWith('TENANT_');
      return {
        id: m.id,
        senderId: isMe ? (userId || 'me') : (m.senderId || supportContact.id),
        receiverId: isMe ? supportContact.id : (userId || 'me'),
        content: m.message,
        message: m.message,
        createdAt: new Date(m.sentAt).toISOString(),
        direction: isMe ? 'OUTBOUND' : 'INBOUND',
        isMe,
      };
    });

    return res.json({
      supportContact,
      messages: formattedMessages,
    });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.post('/messages', async (req: Request, res: Response) => {
  try {
    let tenant: any = await getTenantFromUser(req.user?.userId);
    const userId = req.user?.userId;
    const { content, message } = req.body;
    const bodyText = (content || message || '').trim();

    if (!bodyText) {
      return res.status(400).json({ message: 'Message content cannot be empty' });
    }

    if (!tenant) {
      tenant = await prisma.tenant.findFirst({
        where: { isActive: true },
      });
    }

    if (!tenant) {
      return res.status(404).json({ message: 'Tenant record not found' });
    }

    const comm = await prisma.communicationMessage.create({
      data: {
        senderId: userId,
        recipientId: tenant.id,
        channel: 'SMS',
        subject: 'TENANT_INBOUND:UNREAD',
        message: bodyText,
      }
    });

    const responsePayload = {
      id: comm.id,
      senderId: userId || 'me',
      recipientId: tenant.id,
      receiverId: tenant.id,
      content: comm.message,
      message: comm.message,
      createdAt: new Date(comm.sentAt).toISOString(),
      sentAt: new Date(comm.sentAt).toISOString(),
      direction: 'OUTBOUND',
      isMe: true,
      smsStatus: 'delivered',
    };

    // Broadcast to room for Admin and any other open screens
    emitToConversation(tenant.id, 'new_message', {
      ...responsePayload,
      direction: 'INBOUND', // For the Admin watching this thread
      isMe: false,          // For the Admin watching this thread
    });

    emitGlobal('conversation_updated', {
      id: tenant.id,
      lastMessage: {
        content: comm.message,
        createdAt: new Date(comm.sentAt).toISOString(),
      },
      unreadCountDelta: 1,
    });

    return res.status(201).json(responsePayload);
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

router.post('/messages/read', async (req: Request, res: Response) => {
  try {
    let tenant: any = await getTenantFromUser(req.user?.userId);
    if (!tenant) {
      tenant = await prisma.tenant.findFirst({ where: { isActive: true } });
    }
    if (tenant) {
      await prisma.communicationMessage.updateMany({
        where: {
          recipientId: tenant.id,
          subject: 'ADMIN_MSG:UNREAD',
        },
        data: {
          subject: 'ADMIN_MSG:READ',
        }
      });
    }
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ message: err.message });
  }
});

export default router;
