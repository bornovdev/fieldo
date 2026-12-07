import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { ForbiddenError, NotFoundError } from '../../foundation/errors/app-error.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';

export async function registerOrganizationRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/tenant/profile',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Tenant Settings'],
        summary: 'Get current tenant profile and settings',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'tenant.settings.read');

      const data = await withTenantDb(principal.tenantId, async (tx) => {
        const tenant = await tx.tenant.findUnique({
          where: { id: principal.tenantId! },
          include: { settings: true },
        });
        if (!tenant) throw new NotFoundError('Tenant not found');
        return tenant;
      });

      return reply.status(200).send({ data, meta: { requestId: request.id } });
    },
  );

  r.patch(
    '/tenant/settings',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Tenant Settings'],
        summary: 'Update tenant business profile and operational settings',
        security: [{ bearerAuth: [] }],
        body: z.object({
          businessDisplayName: z.string().min(2).max(160).optional(),
          supportPhone: z.string().max(32).nullable().optional(),
          supportEmail: z.string().email().nullable().optional(),
          address: z.string().max(500).nullable().optional(),
          taxIdLabel: z.string().max(32).optional(),
          taxIdValue: z.string().max(64).nullable().optional(),
          defaultTaxRatePercent: z
            .string()
            .regex(/^\d{1,3}(\.\d{1,2})?$/)
            .refine((v) => Number(v) <= 100, 'defaultTaxRatePercent cannot exceed 100')
            .optional(),
          slotDurationMinutes: z.number().int().min(15).max(480).optional(),
          bufferMinutes: z.number().int().min(0).max(240).optional(),
          supervisorCanEditRates: z.boolean().optional(),
          supervisorMaxDiscountPct: z
            .string()
            .regex(/^\d{1,3}(\.\d{1,2})?$/)
            .refine((v) => Number(v) <= 100, 'supervisorMaxDiscountPct cannot exceed 100')
            .optional(),
          supervisorCanRecordPayment: z.boolean().optional(),
          quotationValidityDays: z.number().int().min(1).max(365).optional(),
          workingHoursJson: z.record(z.unknown()).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'tenant.settings.write');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        const { workingHoursJson, ...rest } = request.body;
        const result = await tx.tenantSettings.update({
          where: { tenantId: principal.tenantId! },
          data: {
            ...rest,
            ...(workingHoursJson ? { workingHoursJson: workingHoursJson as Prisma.InputJsonValue } : {}),
          },
        });
        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'TENANT_SETTINGS_UPDATED',
            resourceType: 'tenant_settings',
            resourceId: result.id,
            metadata: { fields: Object.keys(request.body) },
            ipAddress: request.ip,
            correlationId: request.id,
          },
          tx,
        );
        return result;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/audit-logs',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Audit'],
        summary: 'List tenant-scoped audit logs',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(50),
          resourceType: z.string().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'audit.read');

      const logs = await withTenantDb(principal.tenantId, (tx) =>
        tx.auditLog.findMany({
          where: {
            tenantId: principal.tenantId!,
            ...(request.query.resourceType ? { resourceType: request.query.resourceType } : {}),
          },
          orderBy: { createdAt: 'desc' },
          take: request.query.limit,
        }),
      );

      return reply.status(200).send({ data: logs, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/tenant/platform-invoices',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Tenant Settings'],
        summary: 'Read-only list of platform SaaS invoices billed to the current tenant',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'tenant.platform_billing.read');

      const invoices = await withTenantDb(principal.tenantId, (tx) =>
        tx.platformTenantInvoice.findMany({
          where: { tenantId: principal.tenantId!, status: { not: 'DRAFT' }, issuedAt: { not: null } },
          orderBy: { periodEnd: 'desc' },
          include: { payments: true },
        }),
      );

      return reply.status(200).send({ data: invoices, meta: { requestId: request.id } });
    },
  );
}
