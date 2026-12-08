import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Prisma } from '@prisma/client';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission, hasPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { renderQuotationHtml } from '../../foundation/document-engine/quotation-html.renderer.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { generateOpaqueToken, hashOpaqueToken } from '../../foundation/security/tokens.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';
import { calculateQuotationTotals, type PricingLineInput } from '../pricing/pricing.engine.js';
import {
  convertArea,
  convertLinear,
  convertVolume,
  type AreaUnit,
  type LinearUnit,
  type VolumeUnit,
} from '../../shared-domain/units/units.js';
import { PlaceholderWhatsAppGatewayAdapter } from '../whatsapp/whatsapp.placeholder.js';

const whatsappGateway = new PlaceholderWhatsAppGatewayAdapter();
const MAX_DECIMAL_14_2 = new Decimal('999999999999.99');

function normDec(v: number | string): string {
  return typeof v === 'number' ? String(v) : v.trim();
}

function assertTotalsWithinBounds(totals: {
  subtotalAmount: string;
  discountAmount: string;
  taxAmount: string;
  totalAmount: string;
  lines: Array<{ lineSubtotalAmount: string; taxAmount: string; lineTotalAmount: string }>;
}): void {
  const check = (val: string, label: string) => {
    const d = new Decimal(val);
    if (!d.isFinite() || d.abs().gt(MAX_DECIMAL_14_2)) {
      throw new ValidationError(`${label} exceeds DECIMAL(14,2) bounds`);
    }
  };
  check(totals.subtotalAmount, 'subtotalAmount');
  check(totals.discountAmount, 'discountAmount');
  check(totals.taxAmount, 'taxAmount');
  check(totals.totalAmount, 'totalAmount');
  for (const l of totals.lines) {
    check(l.lineSubtotalAmount, 'lineSubtotalAmount');
    check(l.taxAmount, 'taxAmount');
    check(l.lineTotalAmount, 'lineTotalAmount');
  }
}

const AREA_UNITS = new Set<string>(['sq_ft', 'sq_m']);
const VOL_UNITS = new Set<string>(['cu_ft', 'cu_m']);
const LIN_UNITS = new Set<string>(['ft', 'm', 'inch']);

function convertToBillingUnit(qty: string, fromUnit: string, billingUnit: string): { quantity: string; unit: string } {
  if (fromUnit === billingUnit) return { quantity: qty, unit: fromUnit };
  if (AREA_UNITS.has(fromUnit) && AREA_UNITS.has(billingUnit)) {
    return { quantity: convertArea(qty, fromUnit as AreaUnit, billingUnit as AreaUnit), unit: billingUnit };
  }
  if (VOL_UNITS.has(fromUnit) && VOL_UNITS.has(billingUnit)) {
    return { quantity: convertVolume(qty, fromUnit as VolumeUnit, billingUnit as VolumeUnit), unit: billingUnit };
  }
  if (LIN_UNITS.has(fromUnit) && LIN_UNITS.has(billingUnit)) {
    return { quantity: convertLinear(qty, fromUnit as LinearUnit, billingUnit as LinearUnit), unit: billingUnit };
  }
  return { quantity: qty, unit: fromUnit };
}

function decimalInput(opts: { min?: number; max?: number; maxScale: number; label: string }) {
  return z
    .union([z.number(), z.string()])
    .refine((v) => {
      const s = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : v.trim();
      if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return false;
      const parts = s.split('.');
      if (parts[1] && parts[1].length > opts.maxScale) return false;
      const num = Number(s);
      if (!Number.isFinite(num)) return false;
      if (opts.min !== undefined && num < opts.min) return false;
      if (opts.max !== undefined && num > opts.max) return false;
      return true;
    }, `Invalid ${opts.label}`);
}

const lineInputSchema = z.object({
  roomId: z.string().uuid().nullable().optional(),
  roomName: z.string().max(120).nullable().optional(),
  serviceId: z.string().uuid().nullable().optional(),
  serviceName: z.string().min(1).max(160),
  customerSpecification: z.string().max(1000).nullable().optional(),
  measurementId: z.string().uuid().nullable().optional(),
  quantity: decimalInput({ min: 0.0001, max: 9999999999.9999, maxScale: 4, label: 'quantity' }),
  unit: z.string().min(1).max(24),
  unitRate: decimalInput({ min: 0, max: 9999999999.99, maxScale: 2, label: 'unitRate' }).optional(),
  rateOverrideReason: z.string().max(300).nullable().optional(),
  lineDiscountAmount: decimalInput({ min: 0, max: 9999999999.99, maxScale: 2, label: 'lineDiscountAmount' }).optional(),
  taxRatePercent: decimalInput({ min: 0, max: 100, maxScale: 2, label: 'taxRatePercent' }).optional(),
});

export async function registerQuotationRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/quotations',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Quotations'],
        summary: 'List quotations with cursor pagination (role-scoped: Supervisor sees assigned only)',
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

      const canReadAll = hasPermission(principal, 'quotations.read_all');
      const canReadAssigned = hasPermission(principal, 'quotations.read_assigned');
      if (!canReadAll && !canReadAssigned) throw new ForbiddenError('Insufficient quotation permission');

      const { limit, cursor } = request.query;

      const { list, nextCursor, hasMore } = await withTenantDb(principal.tenantId, async (tx) => {
        let supervisorFilter: string | undefined;
        if (!canReadAll) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self) throw new ForbiddenError('Membership not found');
          supervisorFilter = self.id;
        }

        const rows = await tx.quotation.findMany({
          where: {
            tenantId: principal.tenantId!,
            ...(supervisorFilter ? { assignedSupervisorId: supervisorFilter } : {}),
          },
          include: {
            versions: { orderBy: { versionNumber: 'desc' }, take: 1 },
            decisions: { orderBy: { decidedAt: 'desc' }, take: 1 },
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });

        const hasMoreRows = rows.length > limit;
        const pageRows = hasMoreRows ? rows.slice(0, limit) : rows;
        const pageNextCursor = hasMoreRows ? pageRows[pageRows.length - 1]?.id ?? null : null;

        const custIds = [...new Set(pageRows.map((q) => q.customerId))];
        const siteIds = [...new Set(pageRows.map((q) => q.siteId))];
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

        return {
          list: pageRows.map((q) => ({
            ...q,
            customer: custMap.get(q.customerId) ?? null,
            site: siteMap.get(q.siteId) ?? null,
          })),
          nextCursor: pageNextCursor,
          hasMore: hasMoreRows,
        };
      });

      return reply.status(200).send({ data: list, meta: { requestId: request.id, nextCursor, hasMore } });
    },
  );

  r.post(
    '/quotations',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Quotations'],
        summary: 'Generate a versioned draft quotation from an inspection or explicit lines',
        security: [{ bearerAuth: [] }],
        body: z.object({
          inspectionId: z.string().uuid().optional(),
          customerId: z.string().uuid().optional(),
          siteId: z.string().uuid().optional(),
          discountPercent: decimalInput({ min: 0, max: 100, maxScale: 2, label: 'discountPercent' }).default('0.00'),
          termsAndConditions: z.string().max(2000).optional(),
          inspectionSummaryText: z.string().max(1000).optional(),
          lines: z.array(lineInputSchema).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'quotations.write');

      const isSupervisor = principal.tenantRoleCode === 'SUPERVISOR';
      const canApproveExceptions = hasPermission(principal, 'quotations.approve_exception');

      const created = await withTenantDb(principal.tenantId, async (tx) => {
        const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: principal.tenantId! } });
        const settings = await tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } });

        let customerId = request.body.customerId;
        let siteId = request.body.siteId;
        let enquiryId: string | null = null;
        let assignedSupervisorId: string | null = null;
        const pricingInputs: PricingLineInput[] = [];

        if (request.body.inspectionId) {
          const insp = await tx.inspection.findFirst({
            where: { id: request.body.inspectionId, tenantId: principal.tenantId! },
            include: {
              appointment: true,
              rooms: true,
              measurements: true,
              serviceSelections: true,
            },
          });
          if (!insp) throw new NotFoundError('Inspection not found');

          if (!hasPermission(principal, 'quotations.read_all')) {
            const self = await tx.tenantUser.findUnique({
              where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
            });
            if (!self || insp.inspectorTenantUserId !== self.id) {
              throw new ForbiddenError('Access limited to inspections assigned to you');
            }
          }

          customerId = insp.customerId;
          siteId = insp.siteId;
          enquiryId = insp.appointment.enquiryId;
          assignedSupervisorId = insp.inspectorTenantUserId;

          if (!request.body.lines || request.body.lines.length === 0) {
            // Auto-build lines from inspection serviceSelections + measurements
            const roomMap = new Map(insp.rooms.map((r) => [r.id, r]));
            const measMap = new Map(insp.measurements.map((m) => [m.id, m]));
            const svcIds = [...new Set(insp.serviceSelections.map((s) => s.serviceId))];
            const svcs = svcIds.length
              ? await tx.service.findMany({
                  where: { id: { in: svcIds }, tenantId: principal.tenantId! },
                })
              : [];
            const svcMap = new Map(svcs.map((s) => [s.id, s]));

            if (insp.serviceSelections.length > 0) {
              insp.serviceSelections.forEach((sel, idx) => {
                const svc = svcMap.get(sel.serviceId);
                if (!svc) {
                  throw new NotFoundError('Referenced service in inspection selection not found');
                }
                const room = sel.roomId ? roomMap.get(sel.roomId) : null;
                const meas = sel.measurementId
                  ? measMap.get(sel.measurementId)
                  : insp.measurements.find(
                      (m) => m.roomId === sel.roomId && m.measurementType === svc.measurementType,
                    );
                if (meas && svc.measurementMandatory && meas.measurementType !== svc.measurementType) {
                  throw new ValidationError(
                    `Measurement type ${meas.measurementType} is incompatible with service "${svc.name}" (${svc.measurementType})`,
                  );
                }
                if (!meas && svc.measurementMandatory) {
                  throw new ValidationError(
                    `Compatible ${svc.measurementType} measurement required for service "${svc.name}"`,
                  );
                }

                const converted = meas
                  ? convertToBillingUnit(meas.calculatedQuantity.toString(), meas.calculatedUnit, svc.billingUnit)
                  : { quantity: '1', unit: svc.billingUnit };
                if (meas && svc.measurementMandatory && converted.unit !== svc.billingUnit) {
                  throw new ValidationError(
                    `Measurement unit "${meas.calculatedUnit}" is incompatible with service "${svc.name}" billing unit "${svc.billingUnit}"`,
                  );
                }

                pricingInputs.push({
                  sortOrder: idx + 1,
                  roomId: room?.id ?? null,
                  roomName: room?.name ?? null,
                  serviceId: svc.id,
                  serviceName: svc.name,
                  customerSpecification: svc.customerSpecification,
                  measurementId: meas?.id ?? null,
                  quantity: converted.quantity,
                  unit: converted.unit,
                  catalogUnitRate: svc.defaultRate.toString(),
                  unitRate: svc.defaultRate.toString(),
                  taxRatePercent: svc.taxRatePercent.toString(),
                });
              });
            } else if (insp.measurements.length > 0) {
              const activeServices = await tx.service.findMany({
                where: { tenantId: principal.tenantId!, isActive: true },
                orderBy: { createdAt: 'asc' },
              });

              insp.measurements.forEach((m, idx) => {
                const matchedSvc = activeServices.find(
                  (s) => s.measurementType === m.measurementType && s.billingUnit === m.calculatedUnit,
                );
                if (!matchedSvc) {
                  throw new ValidationError(
                    `No active service found for measurement type ${m.measurementType} (${m.calculatedUnit})`,
                  );
                }
                const room = m.roomId ? roomMap.get(m.roomId) : null;
                pricingInputs.push({
                  sortOrder: idx + 1,
                  roomId: room?.id ?? null,
                  roomName: room?.name ?? null,
                  serviceId: matchedSvc.id,
                  serviceName: matchedSvc.name,
                  customerSpecification: matchedSvc.customerSpecification,
                  measurementId: m.id,
                  quantity: m.calculatedQuantity.toString(),
                  unit: m.calculatedUnit,
                  catalogUnitRate: matchedSvc.defaultRate.toString(),
                  unitRate: matchedSvc.defaultRate.toString(),
                  taxRatePercent: matchedSvc.taxRatePercent.toString(),
                });
              });
            }
          }
        }

        if (!customerId || !siteId) {
          throw new ValidationError('Provide inspectionId or customerId + siteId');
        }

        if (!request.body.inspectionId) {
          const validSite = await tx.customerSite.findFirst({
            where: { id: siteId, customerId, tenantId: principal.tenantId! },
            select: { id: true },
          });
          if (!validSite) {
            throw new NotFoundError('Customer site not found for the specified customer');
          }
        }

        if (request.body.lines && request.body.lines.length > 0) {
          const svcIds = [...new Set(request.body.lines.map((l) => l.serviceId).filter((x): x is string => Boolean(x)))];
          const roomIds = [...new Set(request.body.lines.map((l) => l.roomId).filter((x): x is string => Boolean(x)))];
          const measIds = [...new Set(request.body.lines.map((l) => l.measurementId).filter((x): x is string => Boolean(x)))];
          const [svcs, validRooms, validMeas] = await Promise.all([
            svcIds.length ? tx.service.findMany({ where: { id: { in: svcIds }, tenantId: principal.tenantId! } }) : [],
            roomIds.length
              ? tx.inspectionRoom.findMany({
                  where: {
                    id: { in: roomIds },
                    tenantId: principal.tenantId!,
                    ...(request.body.inspectionId ? { inspectionId: request.body.inspectionId } : {}),
                  },
                  select: { id: true },
                })
              : [],
            measIds.length
              ? tx.measurement.findMany({
                  where: {
                    id: { in: measIds },
                    tenantId: principal.tenantId!,
                    ...(request.body.inspectionId ? { inspectionId: request.body.inspectionId } : {}),
                  },
                  select: { id: true, roomId: true },
                })
              : [],
          ]);
          const svcMap = new Map(svcs.map((s) => [s.id, s]));
          const validRoomSet = new Set(validRooms.map((rm) => rm.id));
          const measRoomMap = new Map(validMeas.map((m) => [m.id, m.roomId]));

          request.body.lines.forEach((l, idx) => {
            if (l.serviceId && !svcMap.has(l.serviceId)) {
              throw new ValidationError(`Invalid serviceId ${l.serviceId}`);
            }
            if (l.roomId && !validRoomSet.has(l.roomId)) {
              throw new ValidationError(`Invalid roomId ${l.roomId}`);
            }
            if (l.measurementId && !measRoomMap.has(l.measurementId)) {
              throw new ValidationError(`Invalid measurementId ${l.measurementId}`);
            }
            if (l.roomId && l.measurementId && measRoomMap.get(l.measurementId) !== l.roomId) {
              throw new ValidationError(`measurementId ${l.measurementId} does not belong to roomId ${l.roomId}`);
            }
            const svc = l.serviceId ? svcMap.get(l.serviceId)! : null;
            const catalogRate = svc ? svc.defaultRate.toString() : normDec(l.unitRate ?? '0');
            const normLineQty = svc
              ? convertToBillingUnit(normDec(l.quantity), l.unit, svc.billingUnit)
              : { quantity: normDec(l.quantity), unit: l.unit };
            if (svc && normLineQty.unit !== svc.billingUnit) {
              throw new ValidationError(
                `Unit "${l.unit}" is incompatible with service "${svc.name}" billing unit "${svc.billingUnit}"`,
              );
            }
            pricingInputs.push({
              sortOrder: idx + 1,
              roomId: l.roomId ?? null,
              roomName: l.roomName ?? null,
              serviceId: l.serviceId ?? null,
              serviceName: svc?.name ?? l.serviceName,
              customerSpecification: l.customerSpecification ?? svc?.customerSpecification ?? null,
              measurementId: l.measurementId ?? null,
              quantity: normLineQty.quantity,
              unit: normLineQty.unit,
              catalogUnitRate: catalogRate,
              unitRate: l.unitRate !== undefined ? normDec(l.unitRate) : catalogRate,
              rateOverrideReason: l.rateOverrideReason ?? null,
              lineDiscountAmount: l.lineDiscountAmount !== undefined ? normDec(l.lineDiscountAmount) : '0',
              taxRatePercent:
                l.taxRatePercent !== undefined
                  ? normDec(l.taxRatePercent)
                  : (svc?.taxRatePercent.toString() ?? settings?.defaultTaxRatePercent.toString() ?? '18.00'),
            });
          });
        }

        const totals = calculateQuotationTotals({
          lines: pricingInputs,
          documentDiscountPercent:
            request.body.discountPercent !== undefined ? normDec(request.body.discountPercent) : '0',
          isSupervisor,
          canApproveExceptions,
          supervisorCanEditRates: settings?.supervisorCanEditRates ?? false,
          supervisorMaxDiscountPct: settings?.supervisorMaxDiscountPct.toString() ?? '0',
        });
        assertTotalsWithinBounds(totals);

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${principal.tenantId!}:quotation_number`}))`;
        const count = await tx.quotation.count({ where: { tenantId: principal.tenantId! } });
        const prefix = settings?.quotationPrefix ?? 'QT';
        const quotationNumber = `${prefix}-${String(count + 1).padStart(4, '0')}`;
        const validDays = settings?.quotationValidityDays ?? 15;
        const validUntil = new Date(Date.now() + validDays * 24 * 3600_000);

        const quotation = await tx.quotation.create({
          data: {
            tenantId: principal.tenantId!,
            quotationNumber,
            customerId,
            siteId,
            inspectionId: request.body.inspectionId ?? null,
            enquiryId,
            assignedSupervisorId,
            status: 'DRAFT',
            currentVersionNumber: 1,
            currency: tenant.defaultCurrency,
            createdByUserId: principal.userId,
            versions: {
              create: {
                tenantId: principal.tenantId!,
                versionNumber: 1,
                status: 'DRAFT',
                isLocked: false,
                subtotalAmount: totals.subtotalAmount,
                discountPercent: totals.discountPercent,
                discountAmount: totals.discountAmount,
                taxAmount: totals.taxAmount,
                totalAmount: totals.totalAmount,
                termsAndConditions:
                  request.body.termsAndConditions ??
                  'Standard deep cleaning service terms apply. Service date is confirmed separately after approval.',
                inspectionSummaryText: request.body.inspectionSummaryText ?? null,
                validUntil,
                requiresInternalApproval: totals.requiresInternalApproval,
                createdByUserId: principal.userId,
                lines: {
                  create: totals.lines.map((l) => ({
                    tenantId: principal.tenantId!,
                    sortOrder: l.sortOrder,
                    roomId: l.roomId ?? null,
                    roomName: l.roomName ?? null,
                    serviceId: l.serviceId ?? null,
                    serviceName: l.serviceName,
                    customerSpecification: l.customerSpecification ?? null,
                    measurementId: l.measurementId ?? null,
                    quantity: l.quantity,
                    unit: l.unit,
                    catalogUnitRate: l.catalogUnitRate,
                    unitRate: l.unitRate,
                    rateOverridden: l.rateOverridden,
                    rateOverrideReason: l.rateOverrideReason ?? null,
                    lineDiscountAmount: l.lineDiscountAmount,
                    lineSubtotalAmount: l.lineSubtotalAmount,
                    taxRatePercent: l.taxRatePercent,
                    taxAmount: l.taxAmount,
                    lineTotalAmount: l.lineTotalAmount,
                  })),
                },
              },
            },
          },
          include: {
            versions: { include: { lines: { orderBy: { sortOrder: 'asc' } } } },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'QUOTATION_CREATED',
            resourceType: 'quotation',
            resourceId: quotation.id,
            metadata: { quotationNumber, totalAmount: totals.totalAmount },
          },
          tx,
        );

        return quotation;
      });

      return reply.status(201).send({ data: created, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/quotations/:quotationId',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Quotations'],
        summary: 'Get quotation with all immutable versions, lines & customer decisions',
        security: [{ bearerAuth: [] }],
        params: z.object({ quotationId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      const canReadAll = hasPermission(principal, 'quotations.read_all');
      const canReadAssigned = hasPermission(principal, 'quotations.read_assigned');
      if (!canReadAll && !canReadAssigned) throw new ForbiddenError('Insufficient quotation permission');

      const data = await withTenantDb(principal.tenantId, async (tx) => {
        const quote = await tx.quotation.findFirst({
          where: { id: request.params.quotationId, tenantId: principal.tenantId! },
          include: {
            versions: {
              orderBy: { versionNumber: 'desc' },
              include: { lines: { orderBy: { sortOrder: 'asc' } } },
            },
            decisions: { orderBy: { decidedAt: 'desc' } },
          },
        });
        if (!quote) throw new NotFoundError('Quotation not found');

        if (!canReadAll) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || quote.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('Access limited to assigned quotations');
          }
        }

        const [customer, site] = await Promise.all([
          tx.customer.findFirst({
            where: { id: quote.customerId, tenantId: principal.tenantId! },
            select: { id: true, fullName: true, phoneE164: true, email: true },
          }),
          tx.customerSite.findFirst({
            where: { id: quote.siteId, tenantId: principal.tenantId! },
          }),
        ]);

        return { ...quote, customer, site };
      });

      return reply.status(200).send({ data, meta: { requestId: request.id } });
    },
  );

  r.patch(
    '/quotations/:quotationId/draft',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Quotations'],
        summary: 'Update current unlocked draft quotation version (rejects locked/sent versions)',
        security: [{ bearerAuth: [] }],
        params: z.object({ quotationId: z.string().uuid() }),
        body: z.object({
          discountPercent: decimalInput({ min: 0, max: 100, maxScale: 2, label: 'discountPercent' }).optional(),
          validUntil: z.string().datetime().nullable().optional(),
          validDays: z.number().int().min(1).max(365).optional(),
          termsAndConditions: z.string().max(2000).optional(),
          inspectionSummaryText: z.string().max(1000).optional(),
          lines: z.array(lineInputSchema).min(1).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'quotations.write');

      const isSupervisor = principal.tenantRoleCode === 'SUPERVISOR';
      const canApproveExceptions = hasPermission(principal, 'quotations.approve_exception');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM quotations WHERE id = ${request.params.quotationId}::uuid FOR UPDATE`;
        const quote = await tx.quotation.findFirst({
          where: { id: request.params.quotationId, tenantId: principal.tenantId! },
          include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
        });
        if (!quote) throw new NotFoundError('Quotation not found');
        if (!hasPermission(principal, 'quotations.read_all')) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || quote.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('Access limited to assigned quotations');
          }
        }

        const activeVersion = quote.versions[0];
        if (!activeVersion || activeVersion.isLocked) {
          throw new ConflictError(
            'Sent quotation versions are immutable; create a new revision instead.',
            'QUOTATION_VERSION_LOCKED',
          );
        }

        const nextValidUntil =
          request.body.validUntil !== undefined
            ? request.body.validUntil
              ? new Date(request.body.validUntil)
              : null
            : request.body.validDays !== undefined
              ? new Date(Date.now() + request.body.validDays * 24 * 3600_000)
              : undefined;

        if (!request.body.lines && request.body.discountPercent === undefined) {
          return tx.quotationVersion.update({
            where: { id: activeVersion.id },
            data: {
              ...(nextValidUntil !== undefined ? { validUntil: nextValidUntil } : {}),
              ...(request.body.termsAndConditions !== undefined
                ? { termsAndConditions: request.body.termsAndConditions }
                : {}),
              ...(request.body.inspectionSummaryText !== undefined
                ? { inspectionSummaryText: request.body.inspectionSummaryText }
                : {}),
            },
            include: { lines: { orderBy: { sortOrder: 'asc' } } },
          });
        }

        const settings = await tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } });
        let pricingInputs: PricingLineInput[];
        if (request.body.lines) {
          const svcIds = [...new Set(request.body.lines.map((l) => l.serviceId).filter((x): x is string => Boolean(x)))];
          const roomIds = [...new Set(request.body.lines.map((l) => l.roomId).filter((x): x is string => Boolean(x)))];
          const measIds = [...new Set(request.body.lines.map((l) => l.measurementId).filter((x): x is string => Boolean(x)))];
          const [svcs, validRooms, validMeas] = await Promise.all([
            svcIds.length ? tx.service.findMany({ where: { id: { in: svcIds }, tenantId: principal.tenantId! } }) : [],
            roomIds.length
              ? tx.inspectionRoom.findMany({
                  where: {
                    id: { in: roomIds },
                    tenantId: principal.tenantId!,
                    ...(quote.inspectionId ? { inspectionId: quote.inspectionId } : {}),
                  },
                  select: { id: true },
                })
              : [],
            measIds.length
              ? tx.measurement.findMany({
                  where: {
                    id: { in: measIds },
                    tenantId: principal.tenantId!,
                    ...(quote.inspectionId ? { inspectionId: quote.inspectionId } : {}),
                  },
                  select: { id: true, roomId: true },
                })
              : [],
          ]);
          const svcMap = new Map(svcs.map((s) => [s.id, s]));
          const validRoomSet = new Set(validRooms.map((rm) => rm.id));
          const measRoomMap = new Map(validMeas.map((m) => [m.id, m.roomId]));

          pricingInputs = request.body.lines.map((l, idx) => {
            if (l.serviceId && !svcMap.has(l.serviceId)) {
              throw new ValidationError(`Invalid serviceId ${l.serviceId}`);
            }
            if (l.roomId && !validRoomSet.has(l.roomId)) {
              throw new ValidationError(`Invalid roomId ${l.roomId}`);
            }
            if (l.measurementId && !measRoomMap.has(l.measurementId)) {
              throw new ValidationError(`Invalid measurementId ${l.measurementId}`);
            }
            if (l.roomId && l.measurementId && measRoomMap.get(l.measurementId) !== l.roomId) {
              throw new ValidationError(`measurementId ${l.measurementId} does not belong to roomId ${l.roomId}`);
            }
            const svc = l.serviceId ? svcMap.get(l.serviceId)! : null;
            const catalogRate = svc ? svc.defaultRate.toString() : normDec(l.unitRate ?? '0');
            const normLineQty = svc
              ? convertToBillingUnit(normDec(l.quantity), l.unit, svc.billingUnit)
              : { quantity: normDec(l.quantity), unit: l.unit };
            if (svc && normLineQty.unit !== svc.billingUnit) {
              throw new ValidationError(
                `Unit "${l.unit}" is incompatible with service "${svc.name}" billing unit "${svc.billingUnit}"`,
              );
            }
            return {
              sortOrder: idx + 1,
              roomId: l.roomId ?? null,
              roomName: l.roomName ?? null,
              serviceId: l.serviceId ?? null,
              serviceName: svc?.name ?? l.serviceName,
              customerSpecification: l.customerSpecification ?? svc?.customerSpecification ?? null,
              measurementId: l.measurementId ?? null,
              quantity: normLineQty.quantity,
              unit: normLineQty.unit,
              catalogUnitRate: catalogRate,
              unitRate: l.unitRate !== undefined ? normDec(l.unitRate) : catalogRate,
              rateOverrideReason: l.rateOverrideReason ?? null,
              lineDiscountAmount: l.lineDiscountAmount !== undefined ? normDec(l.lineDiscountAmount) : '0',
              taxRatePercent:
                l.taxRatePercent !== undefined
                  ? normDec(l.taxRatePercent)
                  : (svc?.taxRatePercent.toString() ?? settings?.defaultTaxRatePercent.toString() ?? '18.00'),
            };
          });
        } else {
          const existingLines = await tx.quotationLine.findMany({
            where: { quotationVersionId: activeVersion.id },
            orderBy: { sortOrder: 'asc' },
          });
          pricingInputs = existingLines.map((l, idx) => ({
            sortOrder: idx + 1,
            roomId: l.roomId,
            roomName: l.roomName,
            serviceId: l.serviceId,
            serviceName: l.serviceName,
            customerSpecification: l.customerSpecification,
            measurementId: l.measurementId,
            quantity: l.quantity.toString(),
            unit: l.unit,
            catalogUnitRate: l.catalogUnitRate.toString(),
            unitRate: l.unitRate.toString(),
            rateOverrideReason: l.rateOverrideReason,
            lineDiscountAmount: l.lineDiscountAmount.toString(),
            taxRatePercent: l.taxRatePercent.toString(),
          }));
        }

        const totals = calculateQuotationTotals({
          lines: pricingInputs,
          documentDiscountPercent:
            request.body.discountPercent !== undefined
              ? normDec(request.body.discountPercent)
              : activeVersion.discountPercent.toString(),
          isSupervisor,
          canApproveExceptions,
          supervisorCanEditRates: settings?.supervisorCanEditRates ?? false,
          supervisorMaxDiscountPct: settings?.supervisorMaxDiscountPct.toString() ?? '0',
        });
        assertTotalsWithinBounds(totals);

        await tx.quotationLine.deleteMany({ where: { quotationVersionId: activeVersion.id } });

        const savedVersion = await tx.quotationVersion.update({
          where: { id: activeVersion.id },
          data: {
            status: 'DRAFT',
            internallyApprovedAt: null,
            internallyApprovedByUserId: null,
            subtotalAmount: totals.subtotalAmount,
            discountPercent: totals.discountPercent,
            discountAmount: totals.discountAmount,
            taxAmount: totals.taxAmount,
            totalAmount: totals.totalAmount,
            requiresInternalApproval: totals.requiresInternalApproval,
            ...(nextValidUntil !== undefined ? { validUntil: nextValidUntil } : {}),
            ...(request.body.termsAndConditions !== undefined
              ? { termsAndConditions: request.body.termsAndConditions }
              : {}),
            ...(request.body.inspectionSummaryText !== undefined
              ? { inspectionSummaryText: request.body.inspectionSummaryText }
              : {}),
            lines: {
              create: totals.lines.map((l) => ({
                tenantId: principal.tenantId!,
                sortOrder: l.sortOrder,
                roomId: l.roomId ?? null,
                roomName: l.roomName ?? null,
                serviceId: l.serviceId ?? null,
                serviceName: l.serviceName,
                customerSpecification: l.customerSpecification ?? null,
                measurementId: l.measurementId ?? null,
                quantity: l.quantity,
                unit: l.unit,
                catalogUnitRate: l.catalogUnitRate,
                unitRate: l.unitRate,
                rateOverridden: l.rateOverridden,
                rateOverrideReason: l.rateOverrideReason ?? null,
                lineDiscountAmount: l.lineDiscountAmount,
                lineSubtotalAmount: l.lineSubtotalAmount,
                taxRatePercent: l.taxRatePercent,
                taxAmount: l.taxAmount,
                lineTotalAmount: l.lineTotalAmount,
              })),
            },
          },
          include: { lines: { orderBy: { sortOrder: 'asc' } } },
        });

        await tx.quotation.update({
          where: { id: quote.id },
          data: { status: 'DRAFT' },
        });

        return savedVersion;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/quotations/:quotationId/approve-internal',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Quotations'],
        summary: 'Approve internal rate/discount exceptions on draft quotation',
        security: [{ bearerAuth: [] }],
        params: z.object({ quotationId: z.string().uuid() }),
        body: z
          .object({
            expectedVersion: z.number().int().positive().optional(),
            expectedUpdatedAt: z.string().datetime().optional(),
          })
          .optional(),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'quotations.approve_exception');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM quotations WHERE id = ${request.params.quotationId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const quote = await tx.quotation.findFirst({
          where: { id: request.params.quotationId, tenantId: principal.tenantId! },
          include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
        });
        if (!quote || !quote.versions[0]) throw new NotFoundError('Quotation not found');
        const v = quote.versions[0];
        if (request.body?.expectedVersion !== undefined && request.body.expectedVersion !== v.versionNumber) {
          throw new ConflictError('Quotation version changed before approval', 'QUOTATION_REVISION_CONFLICT');
        }
        if (
          request.body?.expectedUpdatedAt !== undefined &&
          v.updatedAt.toISOString() !== new Date(request.body.expectedUpdatedAt).toISOString()
        ) {
          throw new ConflictError('Quotation draft was modified before approval', 'QUOTATION_REVISION_CONFLICT');
        }
        if (v.isLocked) throw new ConflictError('Version is already locked/sent');

        await tx.quotationVersion.update({
          where: { id: v.id },
          data: {
            status: 'APPROVED_INTERNALLY',
            requiresInternalApproval: false,
            internallyApprovedByUserId: principal.userId,
            internallyApprovedAt: new Date(),
          },
        });

        const nextQuote = await tx.quotation.update({
          where: { id: quote.id },
          data: { status: 'APPROVED_INTERNALLY' },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'QUOTATION_EXCEPTION_APPROVED',
            resourceType: 'quotation',
            resourceId: quote.id,
            metadata: { versionNumber: v.versionNumber },
          },
          tx,
        );
        return nextQuote;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/quotations/:quotationId/send',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Quotations'],
        summary: 'Lock quotation version immutably, generate secure customer link & queue WhatsApp send',
        security: [{ bearerAuth: [] }],
        params: z.object({ quotationId: z.string().uuid() }),
        body: z
          .object({
            expectedVersion: z.number().int().positive().optional(),
            expectedUpdatedAt: z.string().datetime().optional(),
          })
          .optional(),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'quotations.write');

      const result = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM quotations WHERE id = ${request.params.quotationId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const quote = await tx.quotation.findFirst({
          where: { id: request.params.quotationId, tenantId: principal.tenantId! },
          include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
        });
        if (!quote || !quote.versions[0]) throw new NotFoundError('Quotation not found');
        if (!hasPermission(principal, 'quotations.read_all')) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || quote.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('Access limited to assigned quotations');
          }
        }

        const v = quote.versions[0];
        if (request.body?.expectedVersion !== undefined && request.body.expectedVersion !== v.versionNumber) {
          throw new ConflictError('Quotation version changed before send', 'QUOTATION_REVISION_CONFLICT');
        }
        if (
          request.body?.expectedUpdatedAt !== undefined &&
          v.updatedAt.toISOString() !== new Date(request.body.expectedUpdatedAt).toISOString()
        ) {
          throw new ConflictError('Quotation draft was modified before send', 'QUOTATION_REVISION_CONFLICT');
        }
        if (v.isLocked || !['DRAFT', 'APPROVED_INTERNALLY'].includes(v.status)) {
          throw new ConflictError(
            `Quotation version v${v.versionNumber} is already ${v.status} and cannot be re-sent; create a revision instead`,
            'QUOTATION_VERSION_LOCKED',
          );
        }
        if (v.validUntil && v.validUntil <= new Date()) {
          throw new ConflictError('Quotation validity deadline has already passed; create a new revision', 'QUOTATION_EXPIRED');
        }
        if (v.requiresInternalApproval && !v.internallyApprovedAt) {
          throw new ConflictError(
            'Quotation has unapproved rate/discount exceptions and requires internal approval first',
            'INTERNAL_APPROVAL_REQUIRED',
          );
        }

        const customer = await tx.customer.findFirstOrThrow({
          where: { id: quote.customerId, tenantId: principal.tenantId! },
        });

        const publicToken = generateOpaqueToken(36);
        const publicAccessTokenHash = hashOpaqueToken(publicToken);
        const publicTokenExpiresAt = v.validUntil ?? new Date(Date.now() + 15 * 24 * 3600_000);

        const lockedVersion = await tx.quotationVersion.update({
          where: { id: v.id },
          data: {
            isLocked: true,
            status: 'SENT',
            sentAt: new Date(),
            publicAccessTokenHash,
            publicTokenExpiresAt,
          },
        });

        await tx.quotation.update({
          where: { id: quote.id },
          data: { status: 'SENT' },
        });

        const dispatch = await whatsappGateway.sendDocumentMessage({
          tenantId: principal.tenantId!,
          phoneNumberId: 'PENDING_EXTERNAL_SETUP',
          recipientPhoneE164: customer.phoneE164,
          documentUrl: `/q/${publicToken}`,
          filename: `${quote.quotationNumber}-v${v.versionNumber}.pdf`,
          caption: `Quotation ${quote.quotationNumber} (${quote.currency} ${v.totalAmount})`,
          correlationId: request.id,
        });

        await tx.notificationOutbox.create({
          data: {
            tenantId: principal.tenantId!,
            channel: 'WHATSAPP',
            eventType: 'QUOTATION_SENT',
            payloadJson: {
              quotationId: quote.id,
              quotationVersionId: v.id,
              recipientPhoneE164: customer.phoneE164,
            } as Prisma.InputJsonValue,
            status: 'PENDING_PROVIDER_INTEGRATION',
            correlationId: request.id,
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'QUOTATION_SENT',
            resourceType: 'quotation',
            resourceId: quote.id,
            metadata: { versionNumber: v.versionNumber, totalAmount: v.totalAmount.toString() },
          },
          tx,
        );

        return {
          quotationId: quote.id,
          versionId: lockedVersion.id,
          versionNumber: lockedVersion.versionNumber,
          publicPath: `/q/${publicToken}`,
          dispatchNotice: dispatch.notice,
        };
      });

      return reply.status(200).send({ data: result, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/quotations/:quotationId/reissue-link',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Quotations'],
        summary: 'Reissue a customer approval link for an already-sent quotation version without re-dispatching',
        security: [{ bearerAuth: [] }],
        params: z.object({ quotationId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'quotations.write');

      const result = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM quotations WHERE id = ${request.params.quotationId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const quote = await tx.quotation.findFirst({
          where: { id: request.params.quotationId, tenantId: principal.tenantId! },
          include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
        });
        if (!quote || !quote.versions[0]) throw new NotFoundError('Quotation not found');
        if (!hasPermission(principal, 'quotations.read_all')) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || quote.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('Access limited to assigned quotations');
          }
        }

        const v = quote.versions[0];
        if (!v.isLocked || v.status !== 'SENT') {
          throw new ConflictError('Only an active SENT quotation version can reissue a customer link');
        }
        if (v.validUntil && v.validUntil <= new Date()) {
          throw new ConflictError('Quotation validity deadline has already passed; create a new revision', 'QUOTATION_EXPIRED');
        }

        const publicToken = generateOpaqueToken(36);
        const publicAccessTokenHash = hashOpaqueToken(publicToken);
        const publicTokenExpiresAt = v.validUntil ?? v.publicTokenExpiresAt ?? new Date(Date.now() + 15 * 24 * 3600_000);

        await tx.quotationVersion.update({
          where: { id: v.id },
          data: { publicAccessTokenHash, publicTokenExpiresAt },
        });

        return {
          quotationId: quote.id,
          versionId: v.id,
          versionNumber: v.versionNumber,
          publicPath: `/q/${publicToken}`,
        };
      });

      return reply.status(200).send({ data: result, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/quotations/:quotationId/revisions',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Quotations'],
        summary: 'Create a new editable draft version (v+1) from a locked/sent quotation',
        security: [{ bearerAuth: [] }],
        params: z.object({ quotationId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'quotations.write');

      const createdVersion = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM quotations WHERE id = ${request.params.quotationId}::uuid FOR UPDATE`;
        const quote = await tx.quotation.findFirst({
          where: { id: request.params.quotationId, tenantId: principal.tenantId! },
          include: {
            versions: {
              orderBy: { versionNumber: 'desc' },
              take: 1,
              include: { lines: { orderBy: { sortOrder: 'asc' } } },
            },
          },
        });
        if (!quote || !quote.versions[0]) throw new NotFoundError('Quotation not found');
        if (!hasPermission(principal, 'quotations.read_all')) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || quote.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('Access limited to assigned quotations');
          }
        }

        const prev = quote.versions[0];
        if (!prev.isLocked) {
          throw new ConflictError('Current version is still an unlocked draft; edit it directly');
        }

        const settings = await tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } });
        const validDays = settings?.quotationValidityDays ?? 15;
        const freshValidUntil = new Date(Date.now() + validDays * 24 * 3600_000);

        const nextNum = prev.versionNumber + 1;
        const newVersion = await tx.quotationVersion.create({
          data: {
            tenantId: principal.tenantId!,
            quotationId: quote.id,
            versionNumber: nextNum,
            status: 'DRAFT',
            isLocked: false,
            subtotalAmount: prev.subtotalAmount,
            discountPercent: prev.discountPercent,
            discountAmount: prev.discountAmount,
            taxAmount: prev.taxAmount,
            totalAmount: prev.totalAmount,
            termsAndConditions: prev.termsAndConditions,
            inspectionSummaryText: prev.inspectionSummaryText,
            validUntil: freshValidUntil,
            requiresInternalApproval: prev.requiresInternalApproval,
            createdByUserId: principal.userId,
            lines: {
              create: prev.lines.map((l) => ({
                tenantId: principal.tenantId!,
                sortOrder: l.sortOrder,
                roomId: l.roomId,
                roomName: l.roomName,
                serviceId: l.serviceId,
                serviceName: l.serviceName,
                customerSpecification: l.customerSpecification,
                measurementId: l.measurementId,
                quantity: l.quantity,
                unit: l.unit,
                catalogUnitRate: l.catalogUnitRate,
                unitRate: l.unitRate,
                rateOverridden: l.rateOverridden,
                rateOverrideReason: l.rateOverrideReason,
                lineDiscountAmount: l.lineDiscountAmount,
                lineSubtotalAmount: l.lineSubtotalAmount,
                taxRatePercent: l.taxRatePercent,
                taxAmount: l.taxAmount,
                lineTotalAmount: l.lineTotalAmount,
              })),
            },
          },
          include: { lines: { orderBy: { sortOrder: 'asc' } } },
        });

        await tx.quotation.update({
          where: { id: quote.id },
          data: { status: 'DRAFT', currentVersionNumber: nextNum },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'QUOTATION_REVISION_CREATED',
            resourceType: 'quotation',
            resourceId: quote.id,
            metadata: { versionNumber: nextNum },
          },
          tx,
        );

        return newVersion;
      });

      return reply.status(201).send({ data: createdVersion, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/quotations/:quotationId/document',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Quotations'],
        summary: 'Render printable HTML quotation document from version snapshot',
        security: [{ bearerAuth: [] }],
        params: z.object({ quotationId: z.string().uuid() }),
        produces: ['text/html'],
        response: {
          200: z.string().describe('Printable HTML quotation document'),
        },
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'quotations.read_all');

      const html = await withTenantDb(principal.tenantId, async (tx) => {
        const quote = await tx.quotation.findFirst({
          where: { id: request.params.quotationId, tenantId: principal.tenantId! },
          include: {
            versions: {
              orderBy: { versionNumber: 'desc' },
              take: 1,
              include: { lines: { orderBy: { sortOrder: 'asc' } } },
            },
          },
        });
        if (!quote || !quote.versions[0]) throw new NotFoundError('Quotation not found');
        const v = quote.versions[0];

        const [settings, customer, site] = await Promise.all([
          tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } }),
          tx.customer.findFirstOrThrow({ where: { id: quote.customerId, tenantId: principal.tenantId! } }),
          tx.customerSite.findFirstOrThrow({ where: { id: quote.siteId, tenantId: principal.tenantId! } }),
        ]);

        return renderQuotationHtml({
          businessName: settings?.businessDisplayName ?? 'Fieldo Service Provider',
          businessAddress: settings?.address,
          businessPhone: settings?.supportPhone,
          businessEmail: settings?.supportEmail,
          taxIdLabel: settings?.taxIdLabel,
          taxIdValue: settings?.taxIdValue,
          quotationNumber: quote.quotationNumber,
          versionNumber: v.versionNumber,
          status: v.status,
          currency: quote.currency,
          customerName: customer.fullName,
          customerPhone: customer.phoneE164,
          siteLabel: site.label,
          siteAddress: `${site.addressLine1}, ${site.city}`,
          issuedAt: v.sentAt ? v.sentAt.toISOString().slice(0, 10) : null,
          validUntil: v.validUntil ? v.validUntil.toISOString().slice(0, 10) : null,
          inspectionSummary: v.inspectionSummaryText,
          termsAndConditions: v.termsAndConditions,
          subtotalAmount: v.subtotalAmount.toString(),
          discountPercent: v.discountPercent.toString(),
          discountAmount: v.discountAmount.toString(),
          taxAmount: v.taxAmount.toString(),
          totalAmount: v.totalAmount.toString(),
          lines: v.lines.map((l) => ({
            roomName: l.roomName,
            serviceName: l.serviceName,
            customerSpecification: l.customerSpecification,
            quantity: l.quantity.toString(),
            unit: l.unit,
            unitRate: l.unitRate.toString(),
            lineDiscountAmount: l.lineDiscountAmount.toString(),
            taxRatePercent: l.taxRatePercent.toString(),
            lineTotalAmount: l.lineTotalAmount.toString(),
          })),
        });
      });

      return reply.header('Content-Type', 'text/html; charset=utf-8').status(200).send(html);
    },
  );
}
