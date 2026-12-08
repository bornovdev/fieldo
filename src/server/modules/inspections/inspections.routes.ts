import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Prisma } from '@prisma/client';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission, hasPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';
import { calculateMeasurementRecord } from '../measurements/measurement.calculator.js';

const MAX_DECIMAL_12_4 = new Decimal('99999999.9999');
const MAX_DECIMAL_14_4 = new Decimal('9999999999.9999');

function assertDecimalBound(value: number | string | undefined, fieldName: string, max: Decimal, label: string): void {
  if (value === undefined) return;
  let d: Decimal;
  try {
    d = new Decimal(value);
  } catch {
    throw new ValidationError(`Invalid numeric value for ${fieldName}`);
  }
  const rounded = d.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  if (!d.isFinite() || d.abs().gt(max) || rounded.abs().gt(max)) {
    throw new ValidationError(`${fieldName} must be a finite number within ${label} bounds`);
  }
}

function normDim(v: number | string | undefined): string | undefined {
  if (v === undefined) return undefined;
  try {
    return new Decimal(v).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toString();
  } catch {
    throw new ValidationError('Invalid numeric dimension');
  }
}

function validateMeasurementPayloadBounds(
  input: {
    measurementType: string;
    length?: number | string;
    breadth?: number | string;
    height?: number | string;
    count?: number | string;
    directValue?: number | string;
  },
  computed: { calculatedQuantity: string; canonicalQuantity: string },
): void {
  if (input.measurementType !== 'VOLUME' && input.height !== undefined) {
    throw new ValidationError(`height is only allowed for VOLUME measurements`);
  }
  assertDecimalBound(input.length, 'length', MAX_DECIMAL_12_4, 'DECIMAL(12,4)');
  assertDecimalBound(input.breadth, 'breadth', MAX_DECIMAL_12_4, 'DECIMAL(12,4)');
  assertDecimalBound(input.height, 'height', MAX_DECIMAL_12_4, 'DECIMAL(12,4)');
  assertDecimalBound(input.count, 'count', MAX_DECIMAL_12_4, 'DECIMAL(12,4)');
  assertDecimalBound(input.directValue, 'directValue', MAX_DECIMAL_12_4, 'DECIMAL(12,4)');
  assertDecimalBound(computed.calculatedQuantity, 'calculatedQuantity', MAX_DECIMAL_14_4, 'DECIMAL(14,4)');
  assertDecimalBound(computed.canonicalQuantity, 'canonicalQuantity', MAX_DECIMAL_14_4, 'DECIMAL(14,4)');
}

const measurementPayloadSchema = z.object({
  roomId: z.string().uuid().optional(),
  clientRefId: z.string().min(1).max(100).optional(),
  label: z.string().max(120).optional(),
  measurementType: z.enum(['AREA', 'VOLUME', 'PERIMETER', 'COUNT', 'DIRECT_AREA', 'FIXED_QUANTITY']),
  inputUnit: z.string().min(1).max(24),
  length: z.union([z.number(), z.string()]).optional(),
  breadth: z.union([z.number(), z.string()]).optional(),
  height: z.union([z.number(), z.string()]).optional(),
  count: z.union([z.number(), z.string()]).optional(),
  directValue: z.union([z.number(), z.string()]).optional(),
  notes: z.string().max(500).optional(),
  capturedOffline: z.boolean().default(false),
});

async function assertInspectionAccess(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
  canReadAll: boolean,
  inspectionId: string,
  forUpdate = false,
) {
  if (forUpdate) {
    await tx.$executeRaw`SELECT 1 FROM inspections WHERE id = ${inspectionId}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`;
  }
  const inspection = await tx.inspection.findFirst({
    where: { id: inspectionId, tenantId },
  });
  if (!inspection) throw new NotFoundError('Inspection not found');

  if (!canReadAll) {
    const self = await tx.tenantUser.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
    });
    if (!self || inspection.inspectorTenantUserId !== self.id) {
      throw new ForbiddenError('You can only access inspections assigned to you');
    }
  }
  return inspection;
}

export async function registerInspectionRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/inspections',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Inspections'],
        summary: 'List inspections with cursor pagination (role-scoped: Supervisor sees assigned only)',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(50),
          cursor: z.string().uuid().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      const canReadAll = hasPermission(principal, 'inspections.read_all');
      const canCapture = hasPermission(principal, 'inspections.capture_assigned');
      if (!canReadAll && !canCapture) throw new ForbiddenError('Insufficient inspection permission');

      const { limit, cursor } = request.query;

      const { inspections, nextCursor, hasMore } = await withTenantDb(principal.tenantId, async (tx) => {
        let supervisorFilter: string | undefined;
        if (!canReadAll) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self) throw new ForbiddenError('Membership not found');
          supervisorFilter = self.id;
        }

        const rows = await tx.inspection.findMany({
          where: {
            tenantId: principal.tenantId!,
            ...(supervisorFilter ? { inspectorTenantUserId: supervisorFilter } : {}),
          },
          include: {
            appointment: { select: { appointmentNumber: true, scheduledStart: true, scheduledEnd: true } },
            _count: { select: { rooms: true, measurements: true, serviceSelections: true } },
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });

        const hasMoreRows = rows.length > limit;
        const list = hasMoreRows ? rows.slice(0, limit) : rows;
        const pageNextCursor = hasMoreRows ? list[list.length - 1]?.id ?? null : null;

        const custIds = [...new Set(list.map((i) => i.customerId))];
        const siteIds = [...new Set(list.map((i) => i.siteId))];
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
                select: { id: true, label: true, propertyType: true, city: true },
              })
            : [],
        ]);
        const custMap = new Map(customers.map((c) => [c.id, c]));
        const siteMap = new Map(sites.map((s) => [s.id, s]));

        return {
          inspections: list.map((i) => ({
            ...i,
            customer: custMap.get(i.customerId) ?? null,
            site: siteMap.get(i.siteId) ?? null,
          })),
          nextCursor: pageNextCursor,
          hasMore: hasMoreRows,
        };
      });

      return reply.status(200).send({
        data: inspections,
        meta: { requestId: request.id, nextCursor, hasMore },
      });
    },
  );

  r.post(
    '/inspections',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Inspections'],
        summary: 'Start or load inspection for an appointment (optional roomTemplateId pre-fill)',
        security: [{ bearerAuth: [] }],
        body: z.object({
          appointmentId: z.string().uuid(),
          roomTemplateId: z.string().uuid().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      const canManageAll = hasPermission(principal, 'inspections.read_all');
      const canCapture = hasPermission(principal, 'inspections.capture_assigned');
      if (!canManageAll && !canCapture) throw new ForbiddenError('Insufficient inspection permission');

      const inspection = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM appointments WHERE id = ${request.body.appointmentId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const appt = await tx.appointment.findFirst({
          where: { id: request.body.appointmentId, tenantId: principal.tenantId! },
          include: { inspection: true },
        });
        if (!appt) throw new NotFoundError('Appointment not found');
        if (appt.status === 'CANCELLED' || appt.status === 'NO_SHOW') {
          throw new ConflictError(`Cannot start inspection for a ${appt.status.toLowerCase()} appointment`);
        }

        if (!canManageAll) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || appt.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('You can only start inspections for your assigned appointments');
          }
        }

        if (appt.inspection) {
          if (!appt.inspection.propertyType) {
            const site = await tx.customerSite.findFirst({
              where: { id: appt.siteId, tenantId: principal.tenantId! },
              select: { propertyType: true },
            });
            if (site?.propertyType) {
              return tx.inspection.update({
                where: { id: appt.inspection.id },
                data: { propertyType: site.propertyType },
              });
            }
          }
          return appt.inspection;
        }

        const site = await tx.customerSite.findFirst({
          where: { id: appt.siteId, tenantId: principal.tenantId! },
        });

        let templateRooms: Array<{ name: string }> = [];
        if (request.body.roomTemplateId) {
          const tpl = await tx.roomTemplate.findFirst({
            where: { id: request.body.roomTemplateId, tenantId: principal.tenantId! },
          });
          if (!tpl) throw new NotFoundError('Room template not found');
          if (Array.isArray(tpl.roomsJson)) {
            templateRooms = tpl.roomsJson as Array<{ name: string }>;
          }
        }

        return tx.inspection.create({
          data: {
            tenantId: principal.tenantId!,
            appointmentId: appt.id,
            customerId: appt.customerId,
            siteId: appt.siteId,
            inspectorTenantUserId: appt.assignedSupervisorId,
            status: 'IN_PROGRESS',
            propertyType: site?.propertyType ?? null,
            roomTemplateId: request.body.roomTemplateId ?? null,
            ...(templateRooms.length > 0
              ? {
                  rooms: {
                    create: templateRooms.map((rm, idx) => ({
                      tenantId: principal.tenantId!,
                      name: rm.name,
                      sortOrder: idx + 1,
                    })),
                  },
                }
              : {}),
          },
        });
      });

      return reply.status(201).send({ data: inspection, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/inspections/:inspectionId',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Inspections'],
        summary: 'Get full inspection details including rooms, measurements, service selections & media',
        security: [{ bearerAuth: [] }],
        params: z.object({ inspectionId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      const canReadAll = hasPermission(principal, 'inspections.read_all');
      const canCapture = hasPermission(principal, 'inspections.capture_assigned');
      if (!canReadAll && !canCapture) throw new ForbiddenError('Insufficient inspection permission');

      const data = await withTenantDb(principal.tenantId, async (tx) => {
        const authorized = await assertInspectionAccess(
          tx,
          principal.tenantId!,
          principal.userId,
          canReadAll,
          request.params.inspectionId,
        );

        const full = await tx.inspection.findFirst({
          where: {
            id: request.params.inspectionId,
            tenantId: principal.tenantId!,
            ...(!canReadAll ? { inspectorTenantUserId: authorized.inspectorTenantUserId } : {}),
          },
          include: {
            appointment: true,
            rooms: {
              orderBy: { sortOrder: 'asc' },
              include: {
                measurements: { orderBy: { createdAt: 'asc' } },
                serviceSelections: true,
              },
            },
            measurements: { orderBy: { createdAt: 'asc' } },
            serviceSelections: true,
          },
        });

        const [customer, site, media] = await Promise.all([
          tx.customer.findFirst({
            where: { id: full!.customerId, tenantId: principal.tenantId! },
            select: { id: true, fullName: true, phoneE164: true },
          }),
          tx.customerSite.findFirst({
            where: { id: full!.siteId, tenantId: principal.tenantId! },
          }),
          tx.mediaAsset.findMany({
            where: { tenantId: principal.tenantId!, entityType: 'INSPECTION', entityId: full!.id },
            orderBy: { createdAt: 'desc' },
          }),
        ]);

        return { ...full, customer, site, mediaAssets: media };
      });

      return reply.status(200).send({ data, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/inspections/:inspectionId/rooms',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Inspections'],
        summary: 'Add a room to an inspection (supports clientRefId for offline sync)',
        security: [{ bearerAuth: [] }],
        params: z.object({ inspectionId: z.string().uuid() }),
        body: z.object({
          name: z.string().min(1).max(120),
          clientRefId: z.string().min(1).max(100).optional(),
          notes: z.string().max(500).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      const canReadAll = hasPermission(principal, 'inspections.read_all');
      const canCapture = hasPermission(principal, 'inspections.capture_assigned');
      if (!canReadAll && !canCapture) throw new ForbiddenError('Insufficient inspection permission');

      const room = await withTenantDb(principal.tenantId, async (tx) => {
        const insp = await assertInspectionAccess(
          tx,
          principal.tenantId!,
          principal.userId,
          canReadAll,
          request.params.inspectionId,
          true,
        );
        if (insp.status === 'APPROVED' || insp.status === 'SUBMITTED') {
          throw new ConflictError(`Cannot modify rooms on a ${insp.status.toLowerCase()} inspection`);
        }

        if (request.body.clientRefId) {
          const existing = await tx.inspectionRoom.findUnique({
            where: {
              inspectionId_clientRefId: {
                inspectionId: insp.id,
                clientRefId: request.body.clientRefId,
              },
            },
          });
          if (existing) return existing;
        }

        const count = await tx.inspectionRoom.count({ where: { inspectionId: insp.id } });
        const createdRoom = await tx.inspectionRoom.create({
          data: {
            tenantId: principal.tenantId!,
            inspectionId: insp.id,
            clientRefId: request.body.clientRefId ?? null,
            name: request.body.name.trim(),
            sortOrder: count + 1,
            notes: request.body.notes ?? null,
          },
        });
        await tx.inspection.update({ where: { id: insp.id }, data: { version: { increment: 1 } } });
        return createdRoom;
      });

      return reply.status(201).send({ data: room, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/inspections/:inspectionId/rooms/:roomId/duplicate',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Inspections'],
        summary: 'Duplicate an existing room and its measurements',
        security: [{ bearerAuth: [] }],
        params: z.object({ inspectionId: z.string().uuid(), roomId: z.string().uuid() }),
        body: z.object({ newName: z.string().min(1).max(120).optional() }).optional(),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      const canReadAll = hasPermission(principal, 'inspections.read_all');
      const canCapture = hasPermission(principal, 'inspections.capture_assigned');
      if (!canReadAll && !canCapture) throw new ForbiddenError('Insufficient inspection permission');

      const duplicated = await withTenantDb(principal.tenantId, async (tx) => {
        const insp = await assertInspectionAccess(
          tx,
          principal.tenantId!,
          principal.userId,
          canReadAll,
          request.params.inspectionId,
          true,
        );
        if (insp.status === 'APPROVED' || insp.status === 'SUBMITTED') {
          throw new ConflictError(`${insp.status} inspection cannot be edited`);
        }

        const sourceRoom = await tx.inspectionRoom.findFirst({
          where: { id: request.params.roomId, inspectionId: insp.id, tenantId: principal.tenantId! },
          include: { measurements: true },
        });
        if (!sourceRoom) throw new NotFoundError('Room not found');

        const count = await tx.inspectionRoom.count({ where: { inspectionId: insp.id } });
        const createdDup = await tx.inspectionRoom.create({
          data: {
            tenantId: principal.tenantId!,
            inspectionId: insp.id,
            name: request.body?.newName ?? `${sourceRoom.name} (Copy)`,
            sortOrder: count + 1,
            notes: sourceRoom.notes,
            measurements: {
              create: sourceRoom.measurements.map((m) => ({
                tenantId: principal.tenantId!,
                inspectionId: insp.id,
                label: m.label,
                measurementType: m.measurementType,
                inputLength: m.inputLength,
                inputBreadth: m.inputBreadth,
                inputHeight: m.inputHeight,
                inputCount: m.inputCount,
                inputDirectValue: m.inputDirectValue,
                inputUnit: m.inputUnit,
                calculatedQuantity: m.calculatedQuantity,
                calculatedUnit: m.calculatedUnit,
                canonicalQuantity: m.canonicalQuantity,
                canonicalUnit: m.canonicalUnit,
                notes: m.notes,
                capturedByUserId: principal.userId,
              })),
            },
          },
          include: { measurements: true },
        });
        await tx.inspection.update({ where: { id: insp.id }, data: { version: { increment: 1 } } });
        return createdDup;
      });

      return reply.status(201).send({ data: duplicated, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/inspections/:inspectionId/measurements',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Measurements'],
        summary: 'Capture raw dimensions; backend calculates quantity & canonical unit deterministically',
        security: [{ bearerAuth: [] }],
        params: z.object({ inspectionId: z.string().uuid() }),
        body: measurementPayloadSchema,
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      const canReadAll = hasPermission(principal, 'inspections.read_all');
      const canCapture = hasPermission(principal, 'inspections.capture_assigned');
      if (!canReadAll && !canCapture) throw new ForbiddenError('Insufficient inspection permission');

      const normLength = normDim(request.body.length);
      const normBreadth = normDim(request.body.breadth);
      const normHeight = normDim(request.body.height);
      const normCount = normDim(request.body.count);
      const normDirect = normDim(request.body.directValue);

      const computed = calculateMeasurementRecord({
        measurementType: request.body.measurementType,
        inputUnit: request.body.inputUnit,
        length: normLength,
        breadth: normBreadth,
        height: normHeight,
        count: normCount,
        directValue: normDirect,
      });
      validateMeasurementPayloadBounds(
        {
          measurementType: request.body.measurementType,
          length: normLength,
          breadth: normBreadth,
          height: normHeight,
          count: normCount,
          directValue: normDirect,
        },
        computed,
      );

      const saved = await withTenantDb(principal.tenantId, async (tx) => {
        const insp = await assertInspectionAccess(
          tx,
          principal.tenantId!,
          principal.userId,
          canReadAll,
          request.params.inspectionId,
          true,
        );
        if (insp.status === 'APPROVED' || insp.status === 'SUBMITTED') {
          throw new ConflictError(`Cannot add measurements to ${insp.status.toLowerCase()} inspection`);
        }

        if (request.body.roomId) {
          const rm = await tx.inspectionRoom.findFirst({
            where: { id: request.body.roomId, inspectionId: insp.id, tenantId: principal.tenantId! },
          });
          if (!rm) throw new NotFoundError('Room not found in this inspection');
        }

        const dataPayload = {
          tenantId: principal.tenantId!,
          inspectionId: insp.id,
          roomId: request.body.roomId ?? null,
          clientRefId: request.body.clientRefId ?? null,
          label: request.body.label ?? null,
          measurementType: request.body.measurementType,
          inputLength: normLength ?? null,
          inputBreadth: normBreadth ?? null,
          inputHeight: normHeight ?? null,
          inputCount: normCount ?? null,
          inputDirectValue: normDirect ?? null,
          inputUnit: request.body.inputUnit,
          calculatedQuantity: computed.calculatedQuantity,
          calculatedUnit: computed.calculatedUnit,
          canonicalQuantity: computed.canonicalQuantity,
          canonicalUnit: computed.canonicalUnit,
          notes: request.body.notes ?? null,
          capturedByUserId: principal.userId,
          capturedOffline: request.body.capturedOffline,
        };

        if (request.body.clientRefId) {
          const existingMeas = await tx.measurement.findUnique({
            where: {
              inspectionId_clientRefId: {
                inspectionId: insp.id,
                clientRefId: request.body.clientRefId,
              },
            },
            select: { id: true, roomId: true },
          });
          if (existingMeas && existingMeas.roomId !== (request.body.roomId ?? null)) {
            const linkedSelections = await tx.inspectionServiceSelection.count({
              where: { tenantId: principal.tenantId!, measurementId: existingMeas.id },
            });
            if (linkedSelections > 0) {
              throw new ConflictError(
                'Cannot move measurement to another room while service selections reference it',
              );
            }
          }
        }

        const savedMeas = request.body.clientRefId
          ? await tx.measurement.upsert({
              where: {
                inspectionId_clientRefId: {
                  inspectionId: insp.id,
                  clientRefId: request.body.clientRefId,
                },
              },
              update: dataPayload,
              create: dataPayload,
            })
          : await tx.measurement.create({ data: dataPayload });

        await tx.inspection.update({ where: { id: insp.id }, data: { version: { increment: 1 } } });
        return savedMeas;
      });

      return reply.status(201).send({ data: saved, meta: { requestId: request.id } });
    },
  );

  r.put(
    '/inspections/:inspectionId/services',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Inspections'],
        summary: 'Attach required services to an inspection room or site',
        security: [{ bearerAuth: [] }],
        params: z.object({ inspectionId: z.string().uuid() }),
        body: z.object({
          selections: z.array(
            z.object({
              roomId: z.string().uuid().optional(),
              serviceId: z.string().uuid(),
              measurementId: z.string().uuid().optional(),
              notes: z.string().max(400).optional(),
            }),
          ),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      const canReadAll = hasPermission(principal, 'inspections.read_all');
      const canCapture = hasPermission(principal, 'inspections.capture_assigned');
      if (!canReadAll && !canCapture) throw new ForbiddenError('Insufficient inspection permission');

      const selections = await withTenantDb(principal.tenantId, async (tx) => {
        const insp = await assertInspectionAccess(
          tx,
          principal.tenantId!,
          principal.userId,
          canReadAll,
          request.params.inspectionId,
          true,
        );
        if (insp.status === 'APPROVED' || insp.status === 'SUBMITTED') {
          throw new ConflictError(`${insp.status} inspection cannot be edited`);
        }

        await tx.inspectionServiceSelection.deleteMany({
          where: { inspectionId: insp.id, tenantId: principal.tenantId! },
        });

        if (request.body.selections.length === 0) {
          await tx.inspection.update({ where: { id: insp.id }, data: { version: { increment: 1 } } });
          return [];
        }

        const svcIds = [...new Set(request.body.selections.map((s) => s.serviceId))];
        const roomIds = [...new Set(request.body.selections.map((s) => s.roomId).filter((x): x is string => Boolean(x)))];
        const measIds = [...new Set(request.body.selections.map((s) => s.measurementId).filter((x): x is string => Boolean(x)))];

        const [validServices, validRooms, validMeas] = await Promise.all([
          tx.service.findMany({
            where: { id: { in: svcIds }, tenantId: principal.tenantId! },
            select: { id: true },
          }),
          roomIds.length
            ? tx.inspectionRoom.findMany({
                where: { id: { in: roomIds }, inspectionId: insp.id, tenantId: principal.tenantId! },
                select: { id: true },
              })
            : [],
          measIds.length
            ? tx.measurement.findMany({
                where: { id: { in: measIds }, inspectionId: insp.id, tenantId: principal.tenantId! },
                select: { id: true, roomId: true },
              })
            : [],
        ]);
        const validSet = new Set(validServices.map((s) => s.id));
        const validRoomSet = new Set(validRooms.map((rm) => rm.id));
        const measRoomMap = new Map(validMeas.map((m) => [m.id, m.roomId]));
        for (const id of svcIds) {
          if (!validSet.has(id)) throw new ValidationError(`Invalid serviceId ${id}`);
        }
        for (const id of roomIds) {
          if (!validRoomSet.has(id)) throw new ValidationError(`Invalid roomId ${id} for this inspection`);
        }
        for (const id of measIds) {
          if (!measRoomMap.has(id)) throw new ValidationError(`Invalid measurementId ${id} for this inspection`);
        }
        for (const s of request.body.selections) {
          if (s.roomId && s.measurementId && measRoomMap.get(s.measurementId) !== s.roomId) {
            throw new ValidationError(`measurementId ${s.measurementId} does not belong to roomId ${s.roomId}`);
          }
        }

        await tx.inspectionServiceSelection.createMany({
          data: request.body.selections.map((s) => ({
            tenantId: principal.tenantId!,
            inspectionId: insp.id,
            roomId: s.roomId ?? null,
            serviceId: s.serviceId,
            measurementId: s.measurementId ?? null,
            notes: s.notes ?? null,
          })),
        });
        await tx.inspection.update({ where: { id: insp.id }, data: { version: { increment: 1 } } });

        return tx.inspectionServiceSelection.findMany({
          where: { inspectionId: insp.id, tenantId: principal.tenantId! },
        });
      });

      return reply.status(200).send({ data: selections, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/inspections/:inspectionId/sync',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Inspections', 'Mobile'],
        summary: 'Idempotent offline batch sync for rooms & measurements captured on mobile',
        security: [{ bearerAuth: [] }],
        params: z.object({ inspectionId: z.string().uuid() }),
        body: z.object({
          expectedVersion: z.number().int().positive().optional(),
          rooms: z
            .array(
              z.object({
                clientRefId: z.string().min(1).max(100),
                name: z.string().min(1).max(120),
                notes: z.string().max(500).optional(),
              }),
            )
            .default([]),
          measurements: z
            .array(
              measurementPayloadSchema.extend({
                clientRefId: z.string().min(1).max(100),
                roomClientRefId: z.string().max(100).optional(),
              }),
            )
            .default([]),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      const canReadAll = hasPermission(principal, 'inspections.read_all');
      const canCapture = hasPermission(principal, 'inspections.capture_assigned');
      if (!canReadAll && !canCapture) throw new ForbiddenError('Insufficient inspection permission');

      const roomClientRefs = request.body.rooms.map((rm) => rm.clientRefId);
      if (new Set(roomClientRefs).size !== roomClientRefs.length) {
        throw new ValidationError('Duplicate room clientRefId in sync batch');
      }
      const measClientRefs = request.body.measurements.map((m) => m.clientRefId);
      if (new Set(measClientRefs).size !== measClientRefs.length) {
        throw new ValidationError('Duplicate measurement clientRefId in sync batch');
      }

      const synced = await withTenantDb(principal.tenantId, async (tx) => {
        const insp = await assertInspectionAccess(
          tx,
          principal.tenantId!,
          principal.userId,
          canReadAll,
          request.params.inspectionId,
          true,
        );
        const hasBatchItems = request.body.rooms.length > 0 || request.body.measurements.length > 0;
        const isClosed = insp.status === 'APPROVED' || insp.status === 'SUBMITTED';
        const needsReplayCheck = hasBatchItems;

        if (needsReplayCheck) {
          const canCheckReplay =
            request.body.expectedVersion === undefined || insp.version > request.body.expectedVersion;
          if (canCheckReplay) {
            const submittedRoomRefs = new Set(request.body.rooms.map((rm) => rm.clientRefId));
            const extraRoomRefs = [
              ...new Set(
                request.body.measurements
                  .map((m) => m.roomClientRefId)
                  .filter((ref): ref is string => Boolean(ref) && !submittedRoomRefs.has(ref!)),
              ),
            ];

            const [existingRooms, extraRooms, existingMeas] = await Promise.all([
              request.body.rooms.length
                ? tx.inspectionRoom.findMany({
                    where: {
                      inspectionId: insp.id,
                      clientRefId: { in: request.body.rooms.map((rm) => rm.clientRefId) },
                    },
                    select: { id: true, clientRefId: true, name: true, notes: true },
                  })
                : [],
              extraRoomRefs.length
                ? tx.inspectionRoom.findMany({
                    where: {
                      inspectionId: insp.id,
                      clientRefId: { in: extraRoomRefs },
                    },
                    select: { id: true, clientRefId: true },
                  })
                : [],
              request.body.measurements.length
                ? tx.measurement.findMany({
                    where: {
                      inspectionId: insp.id,
                      clientRefId: { in: request.body.measurements.map((m) => m.clientRefId) },
                    },
                    select: {
                      clientRefId: true,
                      roomId: true,
                      label: true,
                      measurementType: true,
                      inputUnit: true,
                      inputLength: true,
                      inputBreadth: true,
                      inputHeight: true,
                      inputCount: true,
                      inputDirectValue: true,
                      calculatedQuantity: true,
                      calculatedUnit: true,
                      notes: true,
                    },
                  })
                : [],
            ]);
            const existingRoomMap = new Map(existingRooms.map((r) => [r.clientRefId!, r]));
            const refToRoomId = new Map<string, string>([
              ...existingRooms.map((r) => [r.clientRefId!, r.id] as const),
              ...extraRooms.map((r) => [r.clientRefId!, r.id] as const),
            ]);
            const existingMeasMap = new Map(existingMeas.map((m) => [m.clientRefId!, m]));

            const sameDecimal = (saved: { toString(): string } | null, incoming: number | string | undefined) => {
              if (saved === null && incoming === undefined) return true;
              if (saved === null || incoming === undefined) return false;
              try {
                const roundedIncoming = new Decimal(incoming).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
                return new Decimal(saved.toString()).equals(roundedIncoming);
              } catch {
                return false;
              }
            };

            const roomsMatch =
              existingRooms.length === request.body.rooms.length &&
              request.body.rooms.every((rm) => {
                const saved = existingRoomMap.get(rm.clientRefId);
                return saved && saved.name === rm.name.trim() && (saved.notes ?? null) === (rm.notes ?? null);
              });

            const measMatch =
              roomsMatch &&
              existingMeas.length === request.body.measurements.length &&
              request.body.measurements.every((m) => {
                const saved = existingMeasMap.get(m.clientRefId);
                if (!saved) return false;
                let expectedRoomId: string | null = null;
                if (m.roomId) {
                  expectedRoomId = m.roomId;
                } else if (m.roomClientRefId) {
                  const resolved = refToRoomId.get(m.roomClientRefId);
                  if (!resolved) return false;
                  expectedRoomId = resolved;
                }
                const computed = calculateMeasurementRecord({
                  measurementType: m.measurementType,
                  inputUnit: m.inputUnit,
                  length: normDim(m.length),
                  breadth: normDim(m.breadth),
                  height: normDim(m.height),
                  count: normDim(m.count),
                  directValue: normDim(m.directValue),
                });
                return (
                  saved.roomId === expectedRoomId &&
                  (saved.label ?? null) === (m.label ?? null) &&
                  saved.measurementType === m.measurementType &&
                  saved.inputUnit === m.inputUnit &&
                  sameDecimal(saved.inputLength, m.length) &&
                  sameDecimal(saved.inputBreadth, m.breadth) &&
                  sameDecimal(saved.inputHeight, m.height) &&
                  sameDecimal(saved.inputCount, m.count) &&
                  sameDecimal(saved.inputDirectValue, m.directValue) &&
                  new Decimal(saved.calculatedQuantity.toString()).equals(new Decimal(computed.calculatedQuantity)) &&
                  saved.calculatedUnit === computed.calculatedUnit &&
                  (saved.notes ?? null) === (m.notes ?? null)
                );
              });

            if (roomsMatch && measMatch) {
              return tx.inspection.findUniqueOrThrow({
                where: { id: insp.id },
                include: {
                  rooms: { orderBy: { sortOrder: 'asc' }, include: { measurements: true } },
                  measurements: true,
                },
              });
            }
          }
          if (isClosed) {
            throw new ConflictError(
              `Offline sync conflict: inspection is already ${insp.status}`,
              'OFFLINE_SYNC_CONFLICT',
            );
          }
          if (request.body.expectedVersion !== undefined && request.body.expectedVersion !== insp.version) {
            throw new ConflictError(
              `Offline sync version conflict: expected ${request.body.expectedVersion}, current ${insp.version}`,
              'OFFLINE_SYNC_CONFLICT',
            );
          }
        }
        if (isClosed) {
          throw new ConflictError(
            `Offline sync conflict: inspection is already ${insp.status}`,
            'OFFLINE_SYNC_CONFLICT',
          );
        }

        if (request.body.rooms.length === 0 && request.body.measurements.length === 0) {
          return tx.inspection.findUniqueOrThrow({
            where: { id: insp.id },
            include: {
              rooms: { orderBy: { sortOrder: 'asc' }, include: { measurements: true } },
              measurements: true,
            },
          });
        }

        const roomByRef = new Map<string, string>();
        for (const rm of request.body.rooms) {
          const upsertedRoom = await tx.inspectionRoom.upsert({
            where: {
              inspectionId_clientRefId: { inspectionId: insp.id, clientRefId: rm.clientRefId },
            },
            update: { name: rm.name.trim(), notes: rm.notes ?? null },
            create: {
              tenantId: principal.tenantId!,
              inspectionId: insp.id,
              clientRefId: rm.clientRefId,
              name: rm.name.trim(),
              notes: rm.notes ?? null,
            },
          });
          roomByRef.set(rm.clientRefId, upsertedRoom.id);
        }

        for (const m of request.body.measurements) {
          const mLen = normDim(m.length);
          const mBr = normDim(m.breadth);
          const mHt = normDim(m.height);
          const mCnt = normDim(m.count);
          const mDir = normDim(m.directValue);
          const computed = calculateMeasurementRecord({
            measurementType: m.measurementType,
            inputUnit: m.inputUnit,
            length: mLen,
            breadth: mBr,
            height: mHt,
            count: mCnt,
            directValue: mDir,
          });
          validateMeasurementPayloadBounds(
            {
              measurementType: m.measurementType,
              length: mLen,
              breadth: mBr,
              height: mHt,
              count: mCnt,
              directValue: mDir,
            },
            computed,
          );
          let resolvedRoomId: string | null = null;
          if (m.roomId) {
            const rm = await tx.inspectionRoom.findFirst({
              where: { id: m.roomId, inspectionId: insp.id, tenantId: principal.tenantId! },
              select: { id: true },
            });
            if (!rm) throw new NotFoundError('Room not found in this inspection');
            resolvedRoomId = rm.id;
          } else if (m.roomClientRefId) {
            const fromBatch = roomByRef.get(m.roomClientRefId);
            if (fromBatch) {
              resolvedRoomId = fromBatch;
            } else {
              const existingRm = await tx.inspectionRoom.findUnique({
                where: {
                  inspectionId_clientRefId: { inspectionId: insp.id, clientRefId: m.roomClientRefId },
                },
                select: { id: true },
              });
              if (!existingRm) {
                throw new ValidationError(`Unresolved roomClientRefId "${m.roomClientRefId}"`);
              }
              resolvedRoomId = existingRm.id;
            }
          }

          const existingSyncMeas = await tx.measurement.findUnique({
            where: {
              inspectionId_clientRefId: {
                inspectionId: insp.id,
                clientRefId: m.clientRefId,
              },
            },
            select: { id: true, roomId: true },
          });
          if (existingSyncMeas && existingSyncMeas.roomId !== resolvedRoomId) {
            const linkedSelections = await tx.inspectionServiceSelection.count({
              where: { tenantId: principal.tenantId!, measurementId: existingSyncMeas.id },
            });
            if (linkedSelections > 0) {
              throw new ConflictError(
                'Cannot move measurement to another room while service selections reference it',
              );
            }
          }

          const mData = {
            tenantId: principal.tenantId!,
            inspectionId: insp.id,
            roomId: resolvedRoomId,
            clientRefId: m.clientRefId,
            label: m.label ?? null,
            measurementType: m.measurementType,
            inputLength: m.length !== undefined ? String(m.length) : null,
            inputBreadth: m.breadth !== undefined ? String(m.breadth) : null,
            inputHeight: m.height !== undefined ? String(m.height) : null,
            inputCount: m.count !== undefined ? String(m.count) : null,
            inputDirectValue: m.directValue !== undefined ? String(m.directValue) : null,
            inputUnit: m.inputUnit,
            calculatedQuantity: computed.calculatedQuantity,
            calculatedUnit: computed.calculatedUnit,
            canonicalQuantity: computed.canonicalQuantity,
            canonicalUnit: computed.canonicalUnit,
            notes: m.notes ?? null,
            capturedByUserId: principal.userId,
            capturedOffline: true,
          };

          await tx.measurement.upsert({
            where: {
              inspectionId_clientRefId: { inspectionId: insp.id, clientRefId: m.clientRefId },
            },
            update: mData,
            create: mData,
          });
        }

        return tx.inspection.update({
          where: { id: insp.id },
          data: { version: { increment: 1 } },
          include: {
            rooms: { orderBy: { sortOrder: 'asc' }, include: { measurements: true } },
            measurements: true,
          },
        });
      });

      return reply.status(200).send({ data: synced, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/inspections/:inspectionId/submit',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Inspections'],
        summary: 'Submit inspection after capturing measurements & services',
        security: [{ bearerAuth: [] }],
        params: z.object({ inspectionId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      const canReadAll = hasPermission(principal, 'inspections.read_all');
      const canCapture = hasPermission(principal, 'inspections.capture_assigned');
      if (!canReadAll && !canCapture) throw new ForbiddenError('Insufficient inspection permission');

      const submitted = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM appointments WHERE id = (SELECT appointment_id FROM inspections WHERE id = ${request.params.inspectionId}::uuid AND tenant_id = ${principal.tenantId!}::uuid) AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const insp = await assertInspectionAccess(
          tx,
          principal.tenantId!,
          principal.userId,
          canReadAll,
          request.params.inspectionId,
          true,
        );
        if (insp.status === 'APPROVED') throw new ConflictError('Inspection already approved');
        if (insp.status === 'SUBMITTED') return insp;

        const appt = await tx.appointment.findFirst({
          where: { id: insp.appointmentId, tenantId: principal.tenantId! },
          select: { id: true, status: true },
        });
        if (!appt) throw new NotFoundError('Appointment not found');
        if (appt.status === 'CANCELLED' || appt.status === 'NO_SHOW') {
          throw new ConflictError(`Cannot submit inspection for ${appt.status} appointment`);
        }

        const measCount = await tx.measurement.count({ where: { inspectionId: insp.id } });
        if (measCount === 0) {
          throw new ValidationError('Capture at least one measurement before submitting inspection');
        }

        const updated = await tx.inspection.update({
          where: { id: insp.id },
          data: { status: 'SUBMITTED', submittedAt: new Date(), version: { increment: 1 } },
        });

        if (appt.status === 'CONFIRMED') {
          await tx.appointment.update({
            where: { id: appt.id },
            data: {
              status: 'COMPLETED',
              completedAt: new Date(),
              version: { increment: 1 },
              history: {
                create: {
                  tenantId: principal.tenantId!,
                  eventType: 'COMPLETED',
                  previousStatus: 'CONFIRMED',
                  newStatus: 'COMPLETED',
                  changedByUserId: principal.userId,
                },
              },
            },
          });
        }

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'INSPECTION_SUBMITTED',
            resourceType: 'inspection',
            resourceId: insp.id,
          },
          tx,
        );
        return updated;
      });

      return reply.status(200).send({ data: submitted, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/inspections/:inspectionId/approve',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Inspections'],
        summary: 'Approve submitted inspection for quotation generation',
        security: [{ bearerAuth: [] }],
        params: z.object({ inspectionId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'inspections.approve');

      const approved = await withTenantDb(principal.tenantId, async (tx) => {
        const insp = await assertInspectionAccess(
          tx,
          principal.tenantId!,
          principal.userId,
          true,
          request.params.inspectionId,
          true,
        );
        if (insp.status !== 'SUBMITTED' && insp.status !== 'REVIEW_REQUIRED') {
          throw new ConflictError(`Cannot approve inspection in status ${insp.status}`);
        }

        const result = await tx.inspection.update({
          where: { id: insp.id },
          data: {
            status: 'APPROVED',
            approvedAt: new Date(),
            approvedByUserId: principal.userId,
            version: { increment: 1 },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'INSPECTION_APPROVED',
            resourceType: 'inspection',
            resourceId: insp.id,
          },
          tx,
        );
        return result;
      });

      return reply.status(200).send({ data: approved, meta: { requestId: request.id } });
    },
  );
}
