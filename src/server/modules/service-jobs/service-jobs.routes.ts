import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { Decimal } from 'decimal.js';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission, hasPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { getEnv } from '../../foundation/config/env.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { generateOpaqueToken, hashOpaqueToken } from '../../foundation/security/tokens.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';
import { roundMoney } from '../../shared-domain/money/money.js';
import {
  assertEligibleSupervisor,
  assertOrOverrideSupervisorAvailability,
  pickAutoAssignedSupervisor,
} from '../scheduling/scheduling.service.js';
import { PlaceholderWhatsAppGatewayAdapter } from '../whatsapp/whatsapp.placeholder.js';

const whatsappGateway = new PlaceholderWhatsAppGatewayAdapter();

export async function registerServiceJobRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/service-bookings',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Bookings'],
        summary: 'List service bookings awaiting or scheduled for service date confirmation',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'jobs.read_all');

      const bookings = await withTenantDb(principal.tenantId, async (tx) => {
        const rows = await tx.serviceBooking.findMany({
          where: { tenantId: principal.tenantId! },
          include: { job: { select: { id: true, jobNumber: true, status: true } } },
          orderBy: { createdAt: 'desc' },
        });
        const custIds = [...new Set(rows.map((b) => b.customerId))];
        const siteIds = [...new Set(rows.map((b) => b.siteId))];
        const [customers, sites] = await Promise.all([
          custIds.length
            ? tx.customer.findMany({
                where: { id: { in: custIds }, tenantId: principal.tenantId! },
                select: { id: true, fullName: true, phoneE164: true },
              })
            : [],
          siteIds.length
            ? tx.customerSite.findMany({
                where: { id: { in: siteIds }, tenantId: principal.tenantId! },
                select: { id: true, label: true, city: true },
              })
            : [],
        ]);
        const custMap = new Map(customers.map((c) => [c.id, c]));
        const siteMap = new Map(sites.map((s) => [s.id, s]));
        return rows.map((b) => ({
          ...b,
          customer: custMap.get(b.customerId) ?? null,
          site: siteMap.get(b.siteId) ?? null,
        }));
      });

      return reply.status(200).send({ data: bookings, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/service-bookings',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Bookings'],
        summary: 'Create a service booking from a CUSTOMER_APPROVED quotation',
        security: [{ bearerAuth: [] }],
        body: z.object({
          quotationId: z.string().uuid(),
          proposedDate: z.string().datetime().optional(),
          notes: z.string().max(500).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'jobs.manage');

      const booking = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM quotations WHERE id = ${request.body.quotationId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const quote = await tx.quotation.findFirst({
          where: { id: request.body.quotationId, tenantId: principal.tenantId! },
          include: {
            versions: { orderBy: { versionNumber: 'desc' }, take: 1 },
            decisions: { where: { decision: 'CUSTOMER_APPROVED' }, orderBy: { decidedAt: 'desc' }, take: 1 },
          },
        });
        if (!quote || !quote.versions[0]) throw new NotFoundError('Quotation not found');
        if (quote.status !== 'CUSTOMER_APPROVED') {
          throw new ConflictError(
            'Service booking requires a CUSTOMER_APPROVED quotation',
            'QUOTATION_NOT_APPROVED',
          );
        }

        const existing = await tx.serviceBooking.findFirst({
          where: { tenantId: principal.tenantId!, quotationId: quote.id },
        });
        if (existing) throw new ConflictError('A service booking already exists for this quotation');

        const proposedDate = request.body.proposedDate
          ? new Date(request.body.proposedDate)
          : quote.decisions[0]?.preferredServiceDate ?? null;

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${principal.tenantId!}:booking_number`}))`;
        const count = await tx.serviceBooking.count({ where: { tenantId: principal.tenantId! } });
        const bookingNumber = `BKG-${String(count + 1).padStart(4, '0')}`;
        const approvedVersion = quote.versions.find((v) => v.status === 'CUSTOMER_APPROVED');
        if (!approvedVersion) {
          throw new ConflictError('No customer-approved quotation version found');
        }

        try {
          return await tx.serviceBooking.create({
            data: {
              tenantId: principal.tenantId!,
              bookingNumber,
              quotationId: quote.id,
              quotationVersionId: approvedVersion.id,
              customerId: quote.customerId,
              siteId: quote.siteId,
              status: proposedDate ? 'DATE_PROPOSED' : 'AWAITING_DATE',
              proposedDate,
              notes: request.body.notes ?? null,
              createdByUserId: principal.userId,
            },
          });
        } catch (err) {
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            throw new ConflictError('A service booking already exists for this quotation');
          }
          throw err;
        }
      });

      return reply.status(201).send({ data: booking, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/service-bookings/:bookingId/confirm-date',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Bookings'],
        summary: 'Confirm service date & create scheduled ServiceJob with snapshotted scope',
        security: [{ bearerAuth: [] }],
        params: z.object({ bookingId: z.string().uuid() }),
        body: z.object({
          scheduledStart: z.string().datetime(),
          scheduledEnd: z.string().datetime(),
          assignedSupervisorId: z.string().uuid().optional(),
          autoAssign: z.boolean().default(true),
          allowConflictOverride: z.boolean().default(false),
          overrideReason: z.string().max(300).optional(),
          teamNotes: z.string().max(500).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'jobs.manage');

      const start = new Date(request.body.scheduledStart);
      const end = new Date(request.body.scheduledEnd);
      if (end <= start) throw new ValidationError('scheduledEnd must be after scheduledStart');

      const job = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM service_bookings WHERE id = ${request.params.bookingId}::uuid FOR UPDATE`;
        const booking = await tx.serviceBooking.findFirst({
          where: { id: request.params.bookingId, tenantId: principal.tenantId! },
          include: { job: true },
        });
        if (!booking) throw new NotFoundError('Service booking not found');
        if (booking.job) throw new ConflictError('Service job already created for this booking');

        const settings = await tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } });
        const bufferMinutes = settings?.bufferMinutes ?? 30;

        let supervisorId = request.body.assignedSupervisorId ?? null;
        if (supervisorId) {
          await assertEligibleSupervisor(tx, principal.tenantId!, supervisorId);
          await assertOrOverrideSupervisorAvailability({
            tx,
            tenantId: principal.tenantId!,
            supervisorTenantUserId: supervisorId,
            start,
            end,
            bufferMinutes,
            allowConflictOverride: request.body.allowConflictOverride,
            overrideReason: request.body.overrideReason,
          });
        } else if (request.body.autoAssign) {
          const pick = await pickAutoAssignedSupervisor({
            tx,
            tenantId: principal.tenantId!,
            start,
            end,
            bufferMinutes,
          });
          for (const candidate of pick.candidates) {
            try {
              await assertOrOverrideSupervisorAvailability({
                tx,
                tenantId: principal.tenantId!,
                supervisorTenantUserId: candidate.tenantUserId,
                start,
                end,
                bufferMinutes,
              });
              supervisorId = candidate.tenantUserId;
              break;
            } catch (err) {
              if (err instanceof ConflictError && err.code === 'SUPERVISOR_SCHEDULE_CONFLICT') {
                continue;
              }
              throw err;
            }
          }
        }

        const version = await tx.quotationVersion.findFirstOrThrow({
          where: { id: booking.quotationVersionId, tenantId: principal.tenantId! },
          include: { quotation: true, lines: { orderBy: { sortOrder: 'asc' } } },
        });

        // Build checklist items from linked service templates, or default completion check
        const serviceIds = version.lines.map((l) => l.serviceId).filter((x): x is string => Boolean(x));
        const services = serviceIds.length
          ? await tx.service.findMany({
              where: { id: { in: serviceIds }, tenantId: principal.tenantId! },
              include: { checklistTemplate: { include: { items: { orderBy: { sortOrder: 'asc' } } } } },
            })
          : [];

        const checklistItems: Array<{ label: string; isRequired: boolean; requiresPhoto: boolean; sortOrder: number }> = [];
        let sortIdx = 1;
        for (const s of services) {
          if (s.checklistTemplate) {
            for (const item of s.checklistTemplate.items) {
              checklistItems.push({
                label: `${s.name}: ${item.label}`,
                isRequired: item.isRequired,
                requiresPhoto: item.requiresPhoto,
                sortOrder: sortIdx++,
              });
            }
          }
        }
        if (checklistItems.length === 0) {
          checklistItems.push(
            { label: 'Pre-service site walk-through completed', isRequired: true, requiresPhoto: false, sortOrder: 1 },
            { label: 'Service execution & final quality check completed', isRequired: true, requiresPhoto: false, sortOrder: 2 },
          );
        }

        await tx.serviceBooking.update({
          where: { id: booking.id },
          data: { status: 'SCHEDULED', confirmedStart: start, confirmedEnd: end },
        });

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${principal.tenantId!}:job_number`}))`;
        const jobCount = await tx.serviceJob.count({ where: { tenantId: principal.tenantId! } });
        const jobNumber = `JOB-${String(jobCount + 1).padStart(4, '0')}`;

        const createdJob = await tx.serviceJob.create({
          data: {
            tenantId: principal.tenantId!,
            jobNumber,
            bookingId: booking.id,
            quotationId: booking.quotationId,
            quotationVersionId: booking.quotationVersionId,
            customerId: booking.customerId,
            siteId: booking.siteId,
            assignedSupervisorId: supervisorId,
            teamNotes: request.body.teamNotes ?? null,
            status: supervisorId ? 'ASSIGNED' : 'SCHEDULED',
            scheduledStart: start,
            scheduledEnd: end,
            currency: version.quotation.currency,
            scopeSnapshotJson: version.lines.map((l) => ({
              roomName: l.roomName,
              serviceName: l.serviceName,
              customerSpecification: l.customerSpecification ?? null,
              quantity: l.quantity.toString(),
              unit: l.unit,
              unitRate: l.unitRate.toString(),
              taxRatePercent: l.taxRatePercent.toString(),
              lineSubtotalAmount: l.lineSubtotalAmount.toString(),
              taxAmount: l.taxAmount.toString(),
              lineTotalAmount: l.lineTotalAmount.toString(),
            })) as Prisma.InputJsonValue,
            checklistResults: {
              create: checklistItems.map((c) => ({
                tenantId: principal.tenantId!,
                ...c,
              })),
            },
          },
          include: { checklistResults: { orderBy: { sortOrder: 'asc' } } },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'SERVICE_JOB_SCHEDULED',
            resourceType: 'service_job',
            resourceId: createdJob.id,
            metadata: { jobNumber, assignedSupervisorId: supervisorId },
          },
          tx,
        );

        return createdJob;
      });

      return reply.status(201).send({ data: job, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/jobs',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Jobs'],
        summary: 'List service jobs (role-scoped: Supervisor sees assigned jobs only)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      const canReadAll = hasPermission(principal, 'jobs.read_all');
      const canExec = hasPermission(principal, 'jobs.execute_assigned');
      if (!canReadAll && !canExec) throw new ForbiddenError('Insufficient job permission');

      const jobs = await withTenantDb(principal.tenantId, async (tx) => {
        let supervisorFilter: string | undefined;
        if (!canReadAll) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self) throw new ForbiddenError('Membership not found');
          supervisorFilter = self.id;
        }

        const list = await tx.serviceJob.findMany({
          where: {
            tenantId: principal.tenantId!,
            ...(supervisorFilter ? { assignedSupervisorId: supervisorFilter } : {}),
          },
          include: {
            checklistResults: { orderBy: { sortOrder: 'asc' } },
            addOns: true,
            invoices: { select: { id: true, invoiceNumber: true, status: true, totalAmount: true } },
            feedback: { select: { id: true, status: true, rating: true, comments: true } },
          },
          orderBy: { scheduledStart: 'desc' },
        });

        const custIds = [...new Set(list.map((j) => j.customerId))];
        const siteIds = [...new Set(list.map((j) => j.siteId))];
        const [customers, sites] = await Promise.all([
          custIds.length
            ? tx.customer.findMany({
                where: { id: { in: custIds }, tenantId: principal.tenantId! },
                select: { id: true, fullName: true, phoneE164: true },
              })
            : [],
          siteIds.length
            ? tx.customerSite.findMany({
                where: { id: { in: siteIds }, tenantId: principal.tenantId! },
                select: { id: true, label: true, city: true, addressLine1: true },
              })
            : [],
        ]);
        const custMap = new Map(customers.map((c) => [c.id, c]));
        const siteMap = new Map(sites.map((s) => [s.id, s]));

        return list.map((j) => ({
          ...j,
          customer: custMap.get(j.customerId) ?? null,
          site: siteMap.get(j.siteId) ?? null,
        }));
      });

      return reply.status(200).send({ data: jobs, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/jobs/:jobId/start',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Jobs'],
        summary: 'Start an assigned/scheduled job',
        security: [{ bearerAuth: [] }],
        params: z.object({ jobId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      const canManage = hasPermission(principal, 'jobs.manage');
      const canExec = hasPermission(principal, 'jobs.execute_assigned');
      if (!canManage && !canExec) throw new ForbiddenError('Insufficient job permission');

      const job = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM service_jobs WHERE id = ${request.params.jobId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const existing = await tx.serviceJob.findFirst({
          where: { id: request.params.jobId, tenantId: principal.tenantId! },
        });
        if (!existing) throw new NotFoundError('Job not found');
        if (!canManage) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || existing.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('Job not assigned to you');
          }
        }
        if (existing.status !== 'SCHEDULED' && existing.status !== 'ASSIGNED' && existing.status !== 'ON_HOLD') {
          throw new ConflictError(`Cannot start job in status ${existing.status}`);
        }
        return tx.serviceJob.update({
          where: { id: existing.id },
          data: {
            status: 'IN_PROGRESS',
            startedAt: existing.startedAt ?? new Date(),
            holdReason: null,
            version: { increment: 1 },
          },
        });
      });

      return reply.status(200).send({ data: job, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/jobs/:jobId/pause',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Jobs'],
        summary: 'Put job ON_HOLD with reason',
        security: [{ bearerAuth: [] }],
        params: z.object({ jobId: z.string().uuid() }),
        body: z.object({ reason: z.string().min(2).max(300) }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      const canManage = hasPermission(principal, 'jobs.manage');
      const canExec = hasPermission(principal, 'jobs.execute_assigned');
      if (!canManage && !canExec) throw new ForbiddenError('Insufficient job permission');

      const job = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM service_jobs WHERE id = ${request.params.jobId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const existing = await tx.serviceJob.findFirst({
          where: { id: request.params.jobId, tenantId: principal.tenantId! },
        });
        if (!existing) throw new NotFoundError('Job not found');
        if (!canManage) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || existing.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('Job not assigned to you');
          }
        }
        if (existing.status !== 'IN_PROGRESS') throw new ConflictError('Only IN_PROGRESS jobs can be paused');

        return tx.serviceJob.update({
          where: { id: existing.id },
          data: { status: 'ON_HOLD', holdReason: request.body.reason, version: { increment: 1 } },
        });
      });
      return reply.status(200).send({ data: job, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/jobs/:jobId/checklist-results',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Jobs'],
        summary: 'Update job checklist item completion status',
        security: [{ bearerAuth: [] }],
        params: z.object({ jobId: z.string().uuid() }),
        body: z.object({
          items: z.array(
            z.object({
              id: z.string().uuid(),
              isCompleted: z.boolean(),
              notes: z.string().max(400).optional(),
            }),
          ),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      const canManage = hasPermission(principal, 'jobs.manage');
      const canExec = hasPermission(principal, 'jobs.execute_assigned');
      if (!canManage && !canExec) throw new ForbiddenError('Insufficient job permission');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM service_jobs WHERE id = ${request.params.jobId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const job = await tx.serviceJob.findFirst({
          where: { id: request.params.jobId, tenantId: principal.tenantId! },
        });
        if (!job) throw new NotFoundError('Job not found');
        if (!canManage) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || job.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('Job not assigned to you');
          }
        }
        if (job.status === 'COMPLETED' || job.status === 'CANCELLED') {
          throw new ConflictError(`Cannot update checklist after job is ${job.status}`);
        }

        for (const item of request.body.items) {
          const res = await tx.jobChecklistResult.updateMany({
            where: { id: item.id, jobId: job.id, tenantId: principal.tenantId! },
            data: {
              isCompleted: item.isCompleted,
              notes: item.notes ?? null,
              completedByUserId: item.isCompleted ? principal.userId : null,
              completedAt: item.isCompleted ? new Date() : null,
            },
          });
          if (res.count === 0) {
            throw new NotFoundError(`Checklist item ${item.id} not found on this job`);
          }
        }
        return tx.jobChecklistResult.findMany({
          where: { jobId: job.id, tenantId: principal.tenantId! },
          orderBy: { sortOrder: 'asc' },
        });
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/jobs/:jobId/add-ons',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Jobs'],
        summary: 'Record authorized additional work on a job without mutating the approved quotation',
        security: [{ bearerAuth: [] }],
        params: z.object({ jobId: z.string().uuid() }),
        body: z.object({
          description: z.string().min(2).max(300),
          quantity: z.union([z.number(), z.string()]),
          unit: z.string().min(1).max(24),
          unitRate: z.union([z.number(), z.string()]),
          taxRatePercent: z.union([z.number(), z.string()]).default('18.00'),
          notes: z.string().max(400).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'jobs.manage');

      let rawQty: Decimal;
      let rawRate: Decimal;
      let rawTaxPct: Decimal;
      try {
        rawQty = new Decimal(typeof request.body.quantity === 'string' ? request.body.quantity.trim() : request.body.quantity);
        rawRate = new Decimal(typeof request.body.unitRate === 'string' ? request.body.unitRate.trim() : request.body.unitRate);
        rawTaxPct = new Decimal(
          typeof request.body.taxRatePercent === 'string'
            ? request.body.taxRatePercent.trim()
            : request.body.taxRatePercent,
        );
      } catch {
        throw new ValidationError('Invalid numeric value for quantity, unitRate, or taxRatePercent');
      }
      if (!rawQty.isFinite() || rawQty.lte(0) || !rawRate.isFinite() || rawRate.lt(0)) {
        throw new ValidationError('Invalid quantity or unitRate');
      }
      if (!rawTaxPct.isFinite() || rawTaxPct.lt(0) || rawTaxPct.gt(100)) {
        throw new ValidationError('taxRatePercent must be between 0 and 100');
      }

      const qty = rawQty.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
      if (qty.lte(0) || qty.gt('9999999999.9999')) {
        throw new ValidationError('quantity must be positive and within DECIMAL(14,4) bounds');
      }
      const rate = rawRate.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      if (rate.gt('9999999999.99')) {
        throw new ValidationError('unitRate exceeds DECIMAL(12,2) bounds');
      }
      const taxPct = rawTaxPct.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

      const sub = qty.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const tax = sub.times(taxPct).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const total = sub.plus(tax);
      if (total.gt('999999999999.99')) {
        throw new ValidationError('Add-on total exceeds DECIMAL(14,2) bounds');
      }

      const addOn = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM service_jobs WHERE id = ${request.params.jobId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const job = await tx.serviceJob.findFirst({
          where: { id: request.params.jobId, tenantId: principal.tenantId! },
          include: { invoices: { where: { status: { not: 'VOID' } }, select: { id: true } } },
        });
        if (!job) throw new NotFoundError('Job not found');
        if (job.status === 'COMPLETED' || job.status === 'CANCELLED') {
          throw new ConflictError(`Cannot add work after job is ${job.status}`);
        }
        if (job.invoices.length > 0) {
          throw new ConflictError('Cannot add work to a job that already has an active invoice');
        }

        const created = await tx.jobAddOn.create({
          data: {
            tenantId: principal.tenantId!,
            jobId: job.id,
            description: request.body.description,
            quantity: qty.toDecimalPlaces(4).toString(),
            unit: request.body.unit,
            unitRate: roundMoney(rate),
            taxRatePercent: taxPct.toFixed(2),
            subtotalAmount: roundMoney(sub),
            taxAmount: roundMoney(tax),
            totalAmount: roundMoney(total),
            approvedByUserId: principal.userId,
            notes: request.body.notes ?? null,
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'JOB_ADDON_APPROVED',
            resourceType: 'service_job',
            resourceId: job.id,
            metadata: { addOnId: created.id, totalAmount: roundMoney(total) },
          },
          tx,
        );
        return created;
      });

      return reply.status(201).send({ data: addOn, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/jobs/:jobId/complete',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Jobs'],
        summary: 'Complete a job after validating required checklist items',
        security: [{ bearerAuth: [] }],
        params: z.object({ jobId: z.string().uuid() }),
        body: z
          .object({
            completionNotes: z.string().max(1000).optional(),
            customerAcknowledgement: z.string().max(300).optional(),
          })
          .optional(),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      const canManage = hasPermission(principal, 'jobs.manage');
      const canExec = hasPermission(principal, 'jobs.execute_assigned');
      if (!canManage && !canExec) throw new ForbiddenError('Insufficient job permission');

      const completed = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM service_jobs WHERE id = ${request.params.jobId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const job = await tx.serviceJob.findFirst({
          where: { id: request.params.jobId, tenantId: principal.tenantId! },
          include: { checklistResults: true },
        });
        if (!job) throw new NotFoundError('Job not found');
        if (!canManage) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || job.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('Job not assigned to you');
          }
        }
        if (job.status === 'COMPLETED' || job.status === 'CANCELLED') {
          throw new ConflictError(`Cannot update checklist after job is ${job.status}`);
        }
        if (job.status !== 'IN_PROGRESS') {
          throw new ConflictError(`Only IN_PROGRESS jobs can be completed (current: ${job.status})`);
        }

        const incompleteRequired = job.checklistResults.filter((c) => c.isRequired && !c.isCompleted);
        if (incompleteRequired.length > 0) {
          throw new ValidationError(
            `Complete all required checklist items before closing (${incompleteRequired.length} remaining)`,
          );
        }

        const needsPhoto = job.checklistResults.some((c) => c.requiresPhoto && (c.isRequired || c.isCompleted));
        if (needsPhoto) {
          const mediaCount = await tx.mediaAsset.count({
            where: {
              tenantId: principal.tenantId!,
              entityType: 'JOB',
              entityId: job.id,
              uploadStatus: 'CONFIRMED',
              mimeType: { startsWith: 'image/' },
            },
          });
          if (mediaCount === 0) {
            throw new ValidationError('At least one job photo is required for checklist items that require photo evidence');
          }
        }

        const updated = await tx.serviceJob.update({
          where: { id: job.id },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            completionNotes: request.body?.completionNotes ?? null,
            customerAcknowledgement: request.body?.customerAcknowledgement ?? null,
            version: { increment: 1 },
          },
        });

        await tx.serviceBooking.update({
          where: { id: job.bookingId },
          data: { status: 'COMPLETED' },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'SERVICE_JOB_COMPLETED',
            resourceType: 'service_job',
            resourceId: job.id,
          },
          tx,
        );

        return updated;
      });

      return reply.status(200).send({ data: completed, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/jobs/:jobId/feedback-request',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Feedback'],
        summary: 'Generate secure customer feedback link /f/:token and queue WhatsApp request',
        security: [{ bearerAuth: [] }],
        params: z.object({ jobId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'jobs.manage');

      const result = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM service_jobs WHERE id = ${request.params.jobId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const job = await tx.serviceJob.findFirst({
          where: { id: request.params.jobId, tenantId: principal.tenantId! },
        });
        if (!job) throw new NotFoundError('Job not found');
        if (job.status !== 'COMPLETED') {
          throw new ConflictError(`Feedback can only be requested for COMPLETED jobs (current: ${job.status})`);
        }

        const customer = await tx.customer.findFirstOrThrow({
          where: { id: job.customerId, tenantId: principal.tenantId! },
        });

        await tx.$executeRaw`SELECT 1 FROM feedback WHERE job_id = ${job.id}::uuid FOR UPDATE`;
        const existingFb = await tx.feedback.findUnique({
          where: { jobId: job.id },
          select: { status: true },
        });
        if (existingFb?.status === 'RECEIVED') {
          throw new ConflictError('Customer feedback has already been submitted for this job');
        }

        const token = generateOpaqueToken(32);
        const tokenHash = hashOpaqueToken(token);
        const expiresAt = new Date(Date.now() + 30 * 24 * 3600_000);

        const fb = await tx.feedback.upsert({
          where: { jobId: job.id },
          update: {
            status: 'REQUESTED',
            publicAccessTokenHash: tokenHash,
            requestedAt: new Date(),
            expiresAt,
          },
          create: {
            tenantId: principal.tenantId!,
            jobId: job.id,
            customerId: job.customerId,
            status: 'REQUESTED',
            publicAccessTokenHash: tokenHash,
            requestedAt: new Date(),
            expiresAt,
          },
        });

        const publicOrigin = getEnv().CORS_ORIGINS.split(',')[0]?.trim() || 'http://localhost:5173';
        const dispatch = await whatsappGateway.sendTextMessage({
          tenantId: principal.tenantId!,
          phoneNumberId: 'PENDING_EXTERNAL_SETUP',
          recipientPhoneE164: customer.phoneE164,
          body: `Thank you for choosing us! Share your feedback here: ${publicOrigin}/f/${token}`,
          correlationId: request.id,
        });

        return { feedback: fb, publicPath: `/f/${token}`, dispatchNotice: dispatch.notice };
      });

      return reply.status(200).send({ data: result, meta: { requestId: request.id } });
    },
  );
}
