import { Decimal } from 'decimal.js';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';

const COMPATIBLE_UNITS: Record<string, { input: string[]; billing: string[] }> = {
  AREA: { input: ['ft', 'm', 'inch'], billing: ['sq_ft', 'sq_m'] },
  VOLUME: { input: ['ft', 'm'], billing: ['cu_ft', 'cu_m'] },
  PERIMETER: { input: ['ft', 'm', 'inch'], billing: ['ft', 'm', 'running_ft'] },
  DIRECT_AREA: { input: ['sq_ft', 'sq_m'], billing: ['sq_ft', 'sq_m'] },
  COUNT: { input: ['unit', 'piece'], billing: ['unit', 'piece'] },
  FIXED_QUANTITY: { input: ['unit', 'piece', 'job', 'hour', 'day'], billing: ['unit', 'piece', 'job', 'hour', 'day', 'fixed'] },
};

export async function registerServiceCatalogueRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/service-categories',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Catalogue'],
        summary: 'List tenant service categories',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'catalogue.read');

      const categories = await withTenantDb(principal.tenantId, (tx) =>
        tx.serviceCategory.findMany({
          where: { tenantId: principal.tenantId! },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          include: { _count: { select: { services: true } } },
        }),
      );
      return reply.status(200).send({ data: categories, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/service-categories',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Catalogue'],
        summary: 'Create a service category',
        security: [{ bearerAuth: [] }],
        body: z.object({
          name: z.string().trim().min(2).max(120),
          description: z.string().max(400).optional(),
          sortOrder: z.number().int().min(-2147483648).max(2147483647).default(0),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'catalogue.write');

      const category = await withTenantDb(principal.tenantId, async (tx) => {
        const dup = await tx.serviceCategory.findUnique({
          where: { tenantId_name: { tenantId: principal.tenantId!, name: request.body.name.trim() } },
        });
        if (dup) throw new ConflictError('Category name already exists');

        return tx.serviceCategory.create({
          data: {
            tenantId: principal.tenantId!,
            name: request.body.name.trim(),
            description: request.body.description ?? null,
            sortOrder: request.body.sortOrder,
          },
        });
      });

      return reply.status(201).send({ data: category, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/services',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Catalogue'],
        summary: 'List configurable services with built-in measurement rules and pricing',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          activeOnly: z
            .enum(['true', 'false'])
            .transform((v) => v === 'true')
            .optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'catalogue.read');

      const services = await withTenantDb(principal.tenantId, (tx) =>
        tx.service.findMany({
          where: {
            tenantId: principal.tenantId!,
            ...(request.query.activeOnly !== undefined ? { isActive: request.query.activeOnly } : {}),
          },
          include: {
            category: { select: { id: true, name: true } },
            checklistTemplate: { select: { id: true, name: true } },
            priceVersions: { orderBy: { versionNumber: 'desc' }, take: 5 },
          },
          orderBy: { name: 'asc' },
        }),
      );

      return reply.status(200).send({ data: services, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/services',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Catalogue'],
        summary: 'Create a configurable service with initial price version',
        security: [{ bearerAuth: [] }],
        body: z.object({
          categoryId: z.string().uuid(),
          name: z.string().trim().min(2).max(160),
          description: z.string().max(600).optional(),
          customerSpecification: z.string().max(1000).optional(),
          measurementType: z.enum([
            'AREA',
            'VOLUME',
            'PERIMETER',
            'COUNT',
            'DIRECT_AREA',
            'FIXED_QUANTITY',
          ]),
          inputUnit: z.string().min(1).max(24),
          billingUnit: z.string().min(1).max(24),
          pricingScope: z.enum(['PER_ROOM', 'PER_SITE', 'PER_ITEM']).default('PER_ROOM'),
          measurementMandatory: z.boolean().default(true),
          defaultRate: z
            .string()
            .regex(/^\d{1,10}(\.\d{1,2})?$/)
            .refine((v) => Number(v) <= 9999999999.99, 'defaultRate exceeds DECIMAL(12,2) bounds'),
          taxRatePercent: z
            .string()
            .regex(/^\d{1,3}(\.\d{1,2})?$/)
            .refine((v) => Number(v) <= 100, 'taxRatePercent cannot exceed 100')
            .optional(),
          estimatedDurationMinutes: z.number().int().positive().max(2147483647).nullable().optional(),
          checklistTemplateId: z.string().uuid().nullable().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'catalogue.write');

      const allowed = COMPATIBLE_UNITS[request.body.measurementType];
      if (
        allowed &&
        (!allowed.input.includes(request.body.inputUnit) || !allowed.billing.includes(request.body.billingUnit))
      ) {
        throw new ValidationError(
          `Incompatible units (${request.body.inputUnit} / ${request.body.billingUnit}) for measurementType ${request.body.measurementType}`,
        );
      }

      const created = await withTenantDb(principal.tenantId, async (tx) => {
        const category = await tx.serviceCategory.findFirst({
          where: { id: request.body.categoryId, tenantId: principal.tenantId! },
        });
        if (!category) throw new NotFoundError('Service category not found');

        if (request.body.checklistTemplateId) {
          const tpl = await tx.checklistTemplate.findFirst({
            where: { id: request.body.checklistTemplateId, tenantId: principal.tenantId! },
            select: { id: true },
          });
          if (!tpl) throw new NotFoundError('Checklist template not found');
        }

        const dup = await tx.service.findUnique({
          where: { tenantId_name: { tenantId: principal.tenantId!, name: request.body.name.trim() } },
        });
        if (dup) throw new ConflictError('Service name already exists');

        const settings = await tx.tenantSettings.findUnique({
          where: { tenantId: principal.tenantId! },
          select: { defaultTaxRatePercent: true },
        });
        const resolvedTaxRate =
          request.body.taxRatePercent ?? settings?.defaultTaxRatePercent.toString() ?? '18.00';

        const service = await tx.service.create({
          data: {
            tenantId: principal.tenantId!,
            ...request.body,
            name: request.body.name.trim(),
            taxRatePercent: resolvedTaxRate,
            currentPriceVersion: 1,
            priceVersions: {
              create: {
                tenantId: principal.tenantId!,
                versionNumber: 1,
                unitRate: request.body.defaultRate,
                taxRatePercent: resolvedTaxRate,
                reason: 'Initial rate',
                createdByUserId: principal.userId,
              },
            },
          },
          include: {
            category: { select: { id: true, name: true } },
            priceVersions: { orderBy: { versionNumber: 'desc' } },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'SERVICE_CREATED',
            resourceType: 'service',
            resourceId: service.id,
            metadata: { name: service.name, defaultRate: request.body.defaultRate },
            ipAddress: request.ip,
          },
          tx,
        );
        return service;
      });

      return reply.status(201).send({ data: created, meta: { requestId: request.id } });
    },
  );

  r.patch(
    '/services/:serviceId',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Catalogue'],
        summary: 'Update service metadata or publish a new rate version (affects new quotes only)',
        security: [{ bearerAuth: [] }],
        params: z.object({ serviceId: z.string().uuid() }),
        body: z.object({
          name: z.string().trim().min(2).max(160).optional(),
          description: z.string().max(600).nullable().optional(),
          customerSpecification: z.string().max(1000).nullable().optional(),
          defaultRate: z
            .string()
            .regex(/^\d{1,10}(\.\d{1,2})?$/)
            .refine((v) => Number(v) <= 9999999999.99, 'defaultRate exceeds DECIMAL(12,2) bounds')
            .optional(),
          taxRatePercent: z
            .string()
            .regex(/^\d{1,3}(\.\d{1,2})?$/)
            .refine((v) => Number(v) <= 100, 'taxRatePercent cannot exceed 100')
            .optional(),
          isActive: z.boolean().optional(),
          rateChangeReason: z.string().max(250).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'catalogue.write');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM services WHERE id = ${request.params.serviceId}::uuid FOR UPDATE`;
        const existing = await tx.service.findFirst({
          where: { id: request.params.serviceId, tenantId: principal.tenantId! },
        });
        if (!existing) throw new NotFoundError('Service not found');

        const priceChanged =
          (request.body.defaultRate !== undefined &&
            !new Decimal(request.body.defaultRate).equals(new Decimal(existing.defaultRate.toString()))) ||
          (request.body.taxRatePercent !== undefined &&
            !new Decimal(request.body.taxRatePercent).equals(new Decimal(existing.taxRatePercent.toString())));

        const nextVersion = priceChanged ? existing.currentPriceVersion + 1 : existing.currentPriceVersion;

        const result = await tx.service.update({
          where: { id: existing.id },
          data: {
            ...(request.body.name ? { name: request.body.name.trim() } : {}),
            ...(request.body.description !== undefined ? { description: request.body.description } : {}),
            ...(request.body.customerSpecification !== undefined
              ? { customerSpecification: request.body.customerSpecification }
              : {}),
            ...(request.body.defaultRate ? { defaultRate: request.body.defaultRate } : {}),
            ...(request.body.taxRatePercent ? { taxRatePercent: request.body.taxRatePercent } : {}),
            ...(request.body.isActive !== undefined ? { isActive: request.body.isActive } : {}),
            currentPriceVersion: nextVersion,
            ...(priceChanged
              ? {
                  priceVersions: {
                    create: {
                      tenantId: principal.tenantId!,
                      versionNumber: nextVersion,
                      unitRate: request.body.defaultRate ?? existing.defaultRate,
                      taxRatePercent: request.body.taxRatePercent ?? existing.taxRatePercent,
                      reason: request.body.rateChangeReason ?? 'Rate update',
                      createdByUserId: principal.userId,
                    },
                  },
                }
              : {}),
          },
          include: {
            category: { select: { id: true, name: true } },
            priceVersions: { orderBy: { versionNumber: 'desc' }, take: 5 },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: priceChanged ? 'SERVICE_PRICE_VERSION_PUBLISHED' : 'SERVICE_UPDATED',
            resourceType: 'service',
            resourceId: existing.id,
            metadata: { nextVersion, defaultRate: result.defaultRate.toString() },
            ipAddress: request.ip,
          },
          tx,
        );
        return result;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/materials',
    {
      preHandler: authenticateRequest,
      schema: { tags: ['Service Catalogue'], summary: 'List materials', security: [{ bearerAuth: [] }] },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'catalogue.read');
      const items = await withTenantDb(principal.tenantId, (tx) =>
        tx.material.findMany({ where: { tenantId: principal.tenantId! }, orderBy: { name: 'asc' } }),
      );
      return reply.status(200).send({ data: items, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/materials',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Catalogue'],
        summary: 'Add material item',
        security: [{ bearerAuth: [] }],
        body: z.object({
          name: z.string().trim().min(2).max(120),
          unit: z.string().min(1).max(24),
          unitCost: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).default('0.00'),
          notes: z.string().max(400).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'catalogue.write');
      const mat = await withTenantDb(principal.tenantId, (tx) =>
        tx.material.create({
          data: { tenantId: principal.tenantId!, ...request.body },
        }),
      );
      return reply.status(201).send({ data: mat, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/room-templates',
    {
      preHandler: authenticateRequest,
      schema: { tags: ['Service Catalogue'], summary: 'List room templates', security: [{ bearerAuth: [] }] },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'catalogue.read');
      const items = await withTenantDb(principal.tenantId, (tx) =>
        tx.roomTemplate.findMany({ where: { tenantId: principal.tenantId! }, orderBy: { name: 'asc' } }),
      );
      return reply.status(200).send({ data: items, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/room-templates',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Service Catalogue'],
        summary: 'Create a room template',
        security: [{ bearerAuth: [] }],
        body: z.object({
          name: z.string().trim().min(2).max(120),
          propertyType: z.string().min(2).max(100),
          rooms: z.array(
            z.object({
              name: z.string().min(1),
              defaultMeasurementType: z.enum([
                'AREA',
                'VOLUME',
                'PERIMETER',
                'COUNT',
                'DIRECT_AREA',
                'FIXED_QUANTITY',
              ]),
              defaultUnit: z.string().min(1),
            }),
          ),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'catalogue.write');
      const item = await withTenantDb(principal.tenantId, (tx) =>
        tx.roomTemplate.create({
          data: {
            tenantId: principal.tenantId!,
            name: request.body.name.trim(),
            propertyType: request.body.propertyType,
            roomsJson: request.body.rooms as unknown as Prisma.InputJsonValue,
          },
        }),
      );
      return reply.status(201).send({ data: item, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/checklist-templates',
    {
      preHandler: authenticateRequest,
      schema: { tags: ['Service Catalogue'], summary: 'List checklist templates', security: [{ bearerAuth: [] }] },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'catalogue.read');
      const items = await withTenantDb(principal.tenantId, (tx) =>
        tx.checklistTemplate.findMany({
          where: { tenantId: principal.tenantId! },
          include: { items: { orderBy: { sortOrder: 'asc' } } },
          orderBy: { name: 'asc' },
        }),
      );
      return reply.status(200).send({ data: items, meta: { requestId: request.id } });
    },
  );
}
