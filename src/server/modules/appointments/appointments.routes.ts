import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission, hasPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';
import {
  assertOrOverrideSupervisorAvailability,
  eligibleSupervisorWhere,
  findSupervisorConflicts,
  lockSupervisorSchedule,
  pickAutoAssignedSupervisor,
} from '../scheduling/scheduling.service.js';
import { assertAppointmentTransition } from './appointment-workflow.js';

async function assertEligibleSupervisor(
  tx: Parameters<Parameters<typeof withTenantDb>[1]>[0],
  tenantId: string,
  supervisorId: string,
) {
  const sup = await tx.tenantUser.findFirst({
    where: {
      id: supervisorId,
      ...eligibleSupervisorWhere(tenantId),
    },
  });
  if (!sup) {
    throw new NotFoundError('Active supervisor not found in tenant');
  }
  return sup;
}

export async function registerAppointmentRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/appointments/availability',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Scheduling'],
        summary: 'Check open slots and eligible supervisors for a given date',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .refine((val) => {
              const [y, m, d] = val.split('-').map(Number);
              const dt = new Date(Date.UTC(y!, m! - 1, d!));
              return dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d;
            }, 'Invalid calendar date'),
          durationMinutes: z.coerce.number().int().min(15).max(480).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'appointments.read_all');

      const data = await withTenantDb(principal.tenantId, async (tx) => {
        const settings = await tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } });
        const slotMinutes = request.query.durationMinutes ?? settings?.slotDurationMinutes ?? 60;
        const bufferMinutes = settings?.bufferMinutes ?? 30;

        const baseDate = new Date(`${request.query.date}T00:00:00.000Z`);
        const dayEndIstUtc = new Date(baseDate.getTime() + 18 * 3600_000 - 330 * 60_000);
        // Generate standard daytime candidate slots (09:00 to 18:00 IST; configurable per tenant)
        const slots = [];
        for (let hour = 9; hour <= 17; hour += 1) {
          const slotStart = new Date(baseDate.getTime() + hour * 3600_000 - 330 * 60_000); // 09:00 IST -> UTC
          const slotEnd = new Date(slotStart.getTime() + slotMinutes * 60_000);
          if (slotEnd > dayEndIstUtc) continue;
          const pick = await pickAutoAssignedSupervisor({
            tx,
            tenantId: principal.tenantId!,
            start: slotStart,
            end: slotEnd,
            bufferMinutes,
          });
          slots.push({
            start: slotStart.toISOString(),
            end: slotEnd.toISOString(),
            available: pick.candidates.length > 0,
            recommendedSupervisorId: pick.selectedSupervisorId,
            eligibleSupervisors: pick.candidates,
          });
        }

        return { date: request.query.date, slotMinutes, bufferMinutes, slots };
      });

      return reply.status(200).send({ data, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/appointments',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Appointments'],
        summary: 'List appointments (role-scoped: Supervisor sees assigned visits only)',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          from: z.string().datetime().optional(),
          to: z.string().datetime().optional(),
          limit: z.coerce.number().int().min(1).max(200).default(100),
          cursor: z.string().uuid().optional(),
          status: z
            .enum([
              'REQUESTED',
              'SLOT_PROPOSED',
              'CONFIRMED',
              'RESCHEDULE_REQUESTED',
              'COMPLETED',
              'CANCELLED',
              'NO_SHOW',
            ])
            .optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      const canReadAll = hasPermission(principal, 'appointments.read_all');
      const canReadAssigned = hasPermission(principal, 'appointments.read_assigned');
      if (!canReadAll && !canReadAssigned) {
        throw new ForbiddenError('Missing appointments permission');
      }

      const { appointments, nextCursor, hasMore } = await withTenantDb(principal.tenantId, async (tx) => {
        let supervisorFilter: string | undefined;
        if (!canReadAll) {
          const selfMembership = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!selfMembership) throw new ForbiddenError('Membership not found');
          supervisorFilter = selfMembership.id;
        }

        const defaultFrom = new Date(Date.now() - 7 * 24 * 3600_000);
        const defaultTo = new Date(Date.now() + 90 * 24 * 3600_000);
        const rawList = await tx.appointment.findMany({
          where: {
            tenantId: principal.tenantId!,
            ...(supervisorFilter ? { assignedSupervisorId: supervisorFilter } : {}),
            ...(request.query.status ? { status: request.query.status } : {}),
            ...(request.query.from || request.query.to
              ? {
                  scheduledStart: {
                    ...(request.query.from ? { gte: new Date(request.query.from) } : {}),
                    ...(request.query.to ? { lte: new Date(request.query.to) } : {}),
                  },
                }
              : {
                  scheduledStart: { gte: defaultFrom, lte: defaultTo },
                }),
          },
          include: {
            inspection: { select: { id: true, status: true } },
          },
          orderBy: [{ scheduledStart: 'asc' }, { id: 'asc' }],
          take: request.query.limit + 1,
          ...(request.query.cursor ? { cursor: { id: request.query.cursor }, skip: 1 } : {}),
        });

        const hasMoreRows = rawList.length > request.query.limit;
        const list = hasMoreRows ? rawList.slice(0, request.query.limit) : rawList;
        const pageNextCursor = hasMoreRows ? list[list.length - 1]?.id ?? null : null;

        // Enrich with customer, site & supervisor names within same tenant transaction
        const customerIds = [...new Set(list.map((a) => a.customerId))];
        const siteIds = [...new Set(list.map((a) => a.siteId))];
        const supIds = [...new Set(list.map((a) => a.assignedSupervisorId).filter((x): x is string => Boolean(x)))];

        const [customers, sites, sups] = await Promise.all([
          customerIds.length
            ? tx.customer.findMany({
                where: { id: { in: customerIds }, tenantId: principal.tenantId! },
                select: { id: true, fullName: true, phoneE164: true },
              })
            : [],
          siteIds.length
            ? tx.customerSite.findMany({
                where: { id: { in: siteIds }, tenantId: principal.tenantId! },
                select: { id: true, label: true, propertyType: true, addressLine1: true, city: true, accessNotes: true },
              })
            : [],
          supIds.length
            ? tx.tenantUser.findMany({
                where: { id: { in: supIds }, tenantId: principal.tenantId! },
                include: { user: { select: { fullName: true, phone: true } } },
              })
            : [],
        ]);

        const custMap = new Map(customers.map((c) => [c.id, c]));
        const siteMap = new Map(sites.map((s) => [s.id, s]));
        const supMap = new Map(sups.map((s) => [s.id, { id: s.id, fullName: s.user.fullName, phone: s.user.phone }]));

        return {
          appointments: list.map((a) => ({
            ...a,
            customer: custMap.get(a.customerId) ?? null,
            site: siteMap.get(a.siteId) ?? null,
            assignedSupervisor: a.assignedSupervisorId ? supMap.get(a.assignedSupervisorId) ?? null : null,
          })),
          nextCursor: pageNextCursor,
          hasMore: hasMoreRows,
        };
      });

      return reply.status(200).send({
        data: appointments,
        meta: { requestId: request.id, nextCursor, hasMore },
      });
    },
  );

  r.post(
    '/appointments',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Appointments'],
        summary: 'Book/schedule a site visit appointment with atomic conflict check or auto-assignment',
        security: [{ bearerAuth: [] }],
        body: z.object({
          customerId: z.string().uuid(),
          siteId: z.string().uuid(),
          enquiryId: z.string().uuid().optional(),
          scheduledStart: z.string().datetime(),
          scheduledEnd: z.string().datetime(),
          assignedSupervisorId: z.string().uuid().optional(),
          autoAssign: z.boolean().default(true),
          confirmImmediately: z.boolean().default(true),
          allowConflictOverride: z.boolean().default(false),
          overrideReason: z.string().max(300).optional(),
          notes: z.string().max(1000).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'appointments.manage');

      const start = new Date(request.body.scheduledStart);
      const end = new Date(request.body.scheduledEnd);
      if (end <= start) throw new ValidationError('scheduledEnd must be after scheduledStart');

      const created = await withTenantDb(principal.tenantId, async (tx) => {
        const customer = await tx.customer.findFirst({
          where: { id: request.body.customerId, tenantId: principal.tenantId! },
        });
        if (!customer) throw new NotFoundError('Customer not found');

        const site = await tx.customerSite.findFirst({
          where: { id: request.body.siteId, customerId: customer.id, tenantId: principal.tenantId! },
        });
        if (!site) throw new NotFoundError('Customer site not found');

        if (request.body.enquiryId) {
          const enq = await tx.enquiry.findFirst({
            where: { id: request.body.enquiryId, tenantId: principal.tenantId! },
          });
          if (!enq) throw new NotFoundError('Enquiry not found');
          if (enq.customerId !== customer.id) {
            throw new ValidationError('Enquiry does not belong to the specified customer');
          }
        }

        const settings = await tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } });
        const bufferMinutes = settings?.bufferMinutes ?? 30;

        let supervisorId = request.body.assignedSupervisorId ?? null;
        let overridden = false;

        if (supervisorId) {
          await assertEligibleSupervisor(tx, principal.tenantId!, supervisorId);

          const check = await assertOrOverrideSupervisorAvailability({
            tx,
            tenantId: principal.tenantId!,
            supervisorTenantUserId: supervisorId,
            start,
            end,
            bufferMinutes,
            allowConflictOverride: request.body.allowConflictOverride,
            overrideReason: request.body.overrideReason,
          });
          overridden = check.overridden;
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
                tryLockOnly: true,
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
          if (!supervisorId && request.body.confirmImmediately) {
            throw new ValidationError('No supervisor available for the selected slot; choose an alternative slot');
          }
        }

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${principal.tenantId!}:appointment_number`}))`;
        const count = await tx.appointment.count({ where: { tenantId: principal.tenantId! } });
        const appointmentNumber = `APT-${String(count + 1).padStart(4, '0')}`;
        const status = request.body.confirmImmediately && supervisorId ? 'CONFIRMED' : 'REQUESTED';

        const appt = await tx.appointment.create({
          data: {
            tenantId: principal.tenantId!,
            appointmentNumber,
            status,
            enquiryId: request.body.enquiryId ?? null,
            customerId: customer.id,
            siteId: site.id,
            assignedSupervisorId: supervisorId,
            scheduledStart: start,
            scheduledEnd: end,
            notes: request.body.notes ?? null,
            createdByUserId: principal.userId,
            history: {
              create: {
                tenantId: principal.tenantId!,
                eventType: 'CREATED',
                newStatus: status,
                newStart: start,
                newEnd: end,
                newSupervisorId: supervisorId,
                reason: overridden ? `OVERRIDE: ${request.body.overrideReason}` : null,
                changedByUserId: principal.userId,
              },
            },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: overridden ? 'APPOINTMENT_CREATED_WITH_CONFLICT_OVERRIDE' : 'APPOINTMENT_CREATED',
            resourceType: 'appointment',
            resourceId: appt.id,
            metadata: { appointmentNumber, status, assignedSupervisorId: supervisorId, overridden },
            ipAddress: request.ip,
          },
          tx,
        );

        return appt;
      });

      return reply.status(201).send({ data: created, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/appointments/:appointmentId/confirm',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Appointments'],
        summary: 'Confirm a requested/proposed appointment and lock supervisor assignment',
        security: [{ bearerAuth: [] }],
        params: z.object({ appointmentId: z.string().uuid() }),
        body: z
          .object({
            assignedSupervisorId: z.string().uuid().optional(),
            allowConflictOverride: z.boolean().default(false),
            overrideReason: z.string().max(300).optional(),
          })
          .optional(),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'appointments.manage');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM appointments WHERE id = ${request.params.appointmentId}::uuid FOR UPDATE`;
        const existing = await tx.appointment.findFirst({
          where: { id: request.params.appointmentId, tenantId: principal.tenantId! },
          include: { inspection: true },
        });
        if (!existing) throw new NotFoundError('Appointment not found');
        assertAppointmentTransition(existing.status, 'CONFIRMED');

        const supervisorId = request.body?.assignedSupervisorId ?? existing.assignedSupervisorId;
        if (!supervisorId) {
          throw new ValidationError('Supervisor must be assigned before confirming appointment');
        }
        await assertEligibleSupervisor(tx, principal.tenantId!, supervisorId);

        if (existing.inspection && supervisorId !== existing.assignedSupervisorId) {
          await tx.$executeRaw`SELECT 1 FROM inspections WHERE id = ${existing.inspection.id}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
          const lockedInsp = await tx.inspection.findUnique({
            where: { id: existing.inspection.id },
            select: { status: true },
          });
          if (lockedInsp?.status === 'APPROVED') {
            throw new ConflictError('Cannot reassign supervisor after inspection is approved');
          }
          await tx.inspection.update({
            where: { id: existing.inspection.id },
            data: { inspectorTenantUserId: supervisorId },
          });
        }

        const settings = await tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } });
        const check = await assertOrOverrideSupervisorAvailability({
          tx,
          tenantId: principal.tenantId!,
          supervisorTenantUserId: supervisorId,
          start: existing.scheduledStart,
          end: existing.scheduledEnd,
          bufferMinutes: settings?.bufferMinutes ?? 30,
          allowConflictOverride: request.body?.allowConflictOverride,
          overrideReason: request.body?.overrideReason,
          excludeAppointmentId: existing.id,
        });

        const result = await tx.appointment.update({
          where: { id: existing.id },
          data: {
            status: 'CONFIRMED',
            assignedSupervisorId: supervisorId,
            version: { increment: 1 },
            history: {
              create: {
                tenantId: principal.tenantId!,
                eventType: 'CONFIRMED',
                previousStatus: existing.status,
                newStatus: 'CONFIRMED',
                previousSupervisorId: existing.assignedSupervisorId,
                newSupervisorId: supervisorId,
                reason: check.overridden ? `OVERRIDE: ${request.body?.overrideReason}` : null,
                changedByUserId: principal.userId,
              },
            },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'APPOINTMENT_CONFIRMED',
            resourceType: 'appointment',
            resourceId: existing.id,
            metadata: { supervisorId, overridden: check.overridden },
          },
          tx,
        );
        return result;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/appointments/:appointmentId/reschedule',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Appointments'],
        summary: 'Reschedule appointment with conflict check and preserved slot history',
        security: [{ bearerAuth: [] }],
        params: z.object({ appointmentId: z.string().uuid() }),
        body: z.object({
          scheduledStart: z.string().datetime(),
          scheduledEnd: z.string().datetime(),
          assignedSupervisorId: z.string().uuid().optional(),
          reason: z.string().min(2).max(300),
          allowConflictOverride: z.boolean().default(false),
          overrideReason: z.string().max(300).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'appointments.manage');

      const newStart = new Date(request.body.scheduledStart);
      const newEnd = new Date(request.body.scheduledEnd);
      if (newEnd <= newStart) throw new ValidationError('scheduledEnd must be after scheduledStart');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM appointments WHERE id = ${request.params.appointmentId}::uuid FOR UPDATE`;
        const existing = await tx.appointment.findFirst({
          where: { id: request.params.appointmentId, tenantId: principal.tenantId! },
          include: { inspection: true },
        });
        if (!existing) throw new NotFoundError('Appointment not found');
        assertAppointmentTransition(existing.status, 'RESCHEDULE_REQUESTED');

        const supervisorId = request.body.assignedSupervisorId ?? existing.assignedSupervisorId;
        let overridden = false;
        if (supervisorId) {
          await assertEligibleSupervisor(tx, principal.tenantId!, supervisorId);
          const settings = await tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } });
          const check = await assertOrOverrideSupervisorAvailability({
            tx,
            tenantId: principal.tenantId!,
            supervisorTenantUserId: supervisorId,
            start: newStart,
            end: newEnd,
            bufferMinutes: settings?.bufferMinutes ?? 30,
            allowConflictOverride: request.body.allowConflictOverride,
            overrideReason: request.body.overrideReason,
            excludeAppointmentId: existing.id,
          });
          overridden = check.overridden;
        }

        if (existing.inspection && supervisorId && supervisorId !== existing.assignedSupervisorId) {
          await tx.$executeRaw`SELECT 1 FROM inspections WHERE id = ${existing.inspection.id}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
          const lockedInsp = await tx.inspection.findUnique({
            where: { id: existing.inspection.id },
            select: { status: true },
          });
          if (lockedInsp?.status === 'APPROVED') {
            throw new ConflictError('Cannot reassign supervisor after inspection is approved');
          }
          await tx.inspection.update({
            where: { id: existing.inspection.id },
            data: { inspectorTenantUserId: supervisorId },
          });
        }

        const nextStatus =
          existing.status === 'NO_SHOW'
            ? 'RESCHEDULE_REQUESTED'
            : supervisorId
              ? 'CONFIRMED'
              : 'RESCHEDULE_REQUESTED';

        const result = await tx.appointment.update({
          where: { id: existing.id },
          data: {
            scheduledStart: newStart,
            scheduledEnd: newEnd,
            assignedSupervisorId: supervisorId,
            status: nextStatus,
            version: { increment: 1 },
            history: {
              create: {
                tenantId: principal.tenantId!,
                eventType: 'RESCHEDULED',
                previousStatus: existing.status,
                newStatus: nextStatus,
                previousStart: existing.scheduledStart,
                previousEnd: existing.scheduledEnd,
                newStart,
                newEnd,
                previousSupervisorId: existing.assignedSupervisorId,
                newSupervisorId: supervisorId,
                reason: overridden
                  ? `${request.body.reason} | OVERRIDE: ${request.body.overrideReason}`
                  : request.body.reason,
                changedByUserId: principal.userId,
              },
            },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: overridden ? 'APPOINTMENT_RESCHEDULED_WITH_CONFLICT_OVERRIDE' : 'APPOINTMENT_RESCHEDULED',
            resourceType: 'appointment',
            resourceId: existing.id,
            metadata: {
              reason: request.body.reason,
              overridden,
              ...(overridden ? { overrideReason: request.body.overrideReason } : {}),
            },
          },
          tx,
        );
        return result;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/appointments/:appointmentId/cancel',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Appointments'],
        summary: 'Cancel appointment while preserving record & audit history',
        security: [{ bearerAuth: [] }],
        params: z.object({ appointmentId: z.string().uuid() }),
        body: z.object({ reason: z.string().min(2).max(300) }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'appointments.manage');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM appointments WHERE id = ${request.params.appointmentId}::uuid FOR UPDATE`;
        const existing = await tx.appointment.findFirst({
          where: { id: request.params.appointmentId, tenantId: principal.tenantId! },
        });
        if (!existing) throw new NotFoundError('Appointment not found');
        assertAppointmentTransition(existing.status, 'CANCELLED');

        const result = await tx.appointment.update({
          where: { id: existing.id },
          data: {
            status: 'CANCELLED',
            cancelledAt: new Date(),
            cancellationReason: request.body.reason,
            version: { increment: 1 },
            history: {
              create: {
                tenantId: principal.tenantId!,
                eventType: 'CANCELLED',
                previousStatus: existing.status,
                newStatus: 'CANCELLED',
                reason: request.body.reason,
                changedByUserId: principal.userId,
              },
            },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'APPOINTMENT_CANCELLED',
            resourceType: 'appointment',
            resourceId: existing.id,
            metadata: { reason: request.body.reason },
          },
          tx,
        );
        return result;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/appointments/:appointmentId/arrive',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Appointments'],
        summary: 'Mark supervisor arrival and initialize site inspection if needed',
        security: [{ bearerAuth: [] }],
        params: z.object({ appointmentId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      const canManage = hasPermission(principal, 'appointments.manage');
      const canCapture = hasPermission(principal, 'inspections.capture_assigned');
      if (!canManage && !canCapture) throw new ForbiddenError('Insufficient permission');

      const result = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM appointments WHERE id = ${request.params.appointmentId}::uuid FOR UPDATE`;
        const appt = await tx.appointment.findFirst({
          where: { id: request.params.appointmentId, tenantId: principal.tenantId! },
          include: { inspection: true },
        });
        if (!appt) throw new NotFoundError('Appointment not found');

        if (!canManage) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || appt.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('You can only start visits assigned to you');
          }
        }

        if (['CANCELLED', 'COMPLETED', 'NO_SHOW'].includes(appt.status)) {
          throw new ConflictError(`Cannot record arrival for appointment in status ${appt.status}`);
        }

        const updatedAppt = await tx.appointment.update({
          where: { id: appt.id },
          data: { arrivedAt: appt.arrivedAt ?? new Date() },
        });

        let inspection = appt.inspection;
        if (!inspection) {
          const site = await tx.customerSite.findFirst({
            where: { id: appt.siteId, tenantId: principal.tenantId! },
            select: { propertyType: true },
          });
          inspection = await tx.inspection.create({
            data: {
              tenantId: principal.tenantId!,
              appointmentId: appt.id,
              customerId: appt.customerId,
              siteId: appt.siteId,
              inspectorTenantUserId: appt.assignedSupervisorId,
              propertyType: site?.propertyType ?? null,
              status: 'IN_PROGRESS',
            },
          });
        }

        return { appointment: updatedAppt, inspection };
      });

      return reply.status(200).send({ data: result, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/staff/:staffId/unavailability',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Scheduling'],
        summary: 'Record supervisor leave or unavailability block',
        security: [{ bearerAuth: [] }],
        params: z.object({ staffId: z.string().uuid() }),
        body: z.object({
          startsAt: z.string().datetime(),
          endsAt: z.string().datetime(),
          reason: z.string().max(250).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'staff.manage');

      const startsAt = new Date(request.body.startsAt);
      const endsAt = new Date(request.body.endsAt);
      if (endsAt <= startsAt) throw new ValidationError('endsAt must be after startsAt');

      const block = await withTenantDb(principal.tenantId, async (tx) => {
        const staffMember = await tx.tenantUser.findFirst({
          where: { id: request.params.staffId, tenantId: principal.tenantId! },
          select: { id: true },
        });
        if (!staffMember) throw new NotFoundError('Staff member not found in tenant');

        await lockSupervisorSchedule(tx, staffMember.id);
        const conflicts = await findSupervisorConflicts({
          tx,
          tenantId: principal.tenantId!,
          supervisorTenantUserId: staffMember.id,
          start: startsAt,
          end: endsAt,
          bufferMinutes: 0,
        });
        const created = await tx.staffUnavailability.create({
          data: {
            tenantId: principal.tenantId!,
            tenantUserId: staffMember.id,
            startsAt,
            endsAt,
            reason: request.body.reason ?? null,
          },
        });
        return { block: created, existingOverlappingAppointments: conflicts.overlappingAppointments };
      });

      return reply.status(201).send({ data: block, meta: { requestId: request.id } });
    },
  );
}
