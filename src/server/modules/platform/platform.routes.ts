import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPlatformRole } from '../../foundation/authorization/policy.js';
import { ConflictError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { withPlatformBypassDb } from '../../foundation/tenancy/tenant-context.js';
import {
  computePlatformBillingPreview,
  createPlatformTenant,
  generatePlatformTenantInvoice,
  issuePlatformInvoice,
  listPlatformTenants,
  queryAllTenantsPeriodUsage,
  queryTenantPeriodUsage,
  recordPlatformInvoicePayment,
  updatePlatformTenantStatus,
  upsertTenantBillingConfig,
  voidPlatformInvoice,
} from './platform.service.js';

function defaultPeriodRange(fromStr?: string, toStr?: string): { periodStart: Date; periodEnd: Date } {
  const now = new Date();
  const periodStart = fromStr
    ? new Date(fromStr)
    : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
  const periodEnd = toStr ? new Date(toStr) : now;
  if (Number.isNaN(periodStart.getTime()) || Number.isNaN(periodEnd.getTime())) {
    throw new ValidationError('Invalid date range');
  }
  if (periodStart > periodEnd) {
    throw new ValidationError('periodStart cannot be after periodEnd');
  }
  return { periodStart, periodEnd };
}

export async function registerPlatformRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/platform/tenants',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform'],
        summary: 'List all tenants (PLATFORM_ADMIN / PLATFORM_SUPPORT)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN', 'PLATFORM_SUPPORT']);
      const tenants = await listPlatformTenants();
      return reply.status(200).send({ data: tenants, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/platform/tenants',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform'],
        summary: 'Onboard a new tenant organization with initial owner account',
        security: [{ bearerAuth: [] }],
        body: z.object({
          name: z.string().min(2).max(160),
          slug: z.string().min(2).max(80).regex(/^[a-z0-9-]+$/),
          countryCode: z.string().length(2).default('IN'),
          defaultCurrency: z.string().length(3).default('INR'),
          defaultTimezone: z
            .string()
            .default('Asia/Kolkata')
            .refine((tz) => {
              try {
                new Intl.DateTimeFormat('en-CA', { timeZone: tz });
                return true;
              } catch {
                return false;
              }
            }, 'Invalid IANA timezone'),
          ownerEmail: z.string().email(),
          ownerFullName: z.string().min(2).max(120),
          ownerPassword: z.string().min(8),
          ownerPhone: z.string().max(32).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN']);
      const tenant = await createPlatformTenant({
        ...request.body,
        actorUserId: principal.userId,
        ipAddress: request.ip,
      });
      return reply.status(201).send({ data: tenant, meta: { requestId: request.id } });
    },
  );

  r.patch(
    '/platform/tenants/:tenantId/status',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform'],
        summary: 'Activate, suspend, or deactivate a tenant',
        security: [{ bearerAuth: [] }],
        params: z.object({ tenantId: z.string().uuid() }),
        body: z.object({ status: z.enum(['PENDING', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED']) }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN']);
      const tenant = await updatePlatformTenantStatus({
        actorUserId: principal.userId,
        tenantId: request.params.tenantId,
        status: request.body.status,
        ipAddress: request.ip,
      });
      return reply.status(200).send({ data: tenant, meta: { requestId: request.id } });
    },
  );

  r.put(
    '/platform/tenants/:tenantId/whatsapp',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform'],
        summary: 'Bind WhatsApp phone_number_id to a tenant',
        security: [{ bearerAuth: [] }],
        params: z.object({ tenantId: z.string().uuid() }),
        body: z.object({
          phoneNumberId: z.string().min(3).max(128),
          wabaId: z.string().max(128).optional(),
          displayPhoneNumber: z.string().max(32).optional(),
          businessName: z.string().max(160).optional(),
          externalAccountRef: z.string().max(160).optional(),
          integrationStatus: z.enum(['DISCONNECTED', 'PENDING', 'ACTIVE', 'SUSPENDED']).default('PENDING'),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN']);

      const integration = await withPlatformBypassDb(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${request.body.phoneNumberId}))`;
        const tenant = await tx.tenant.findUnique({ where: { id: request.params.tenantId } });
        if (!tenant) throw new NotFoundError('Tenant not found');

        const existingBinding = await tx.tenantWhatsappIntegration.findUnique({
          where: { phoneNumberId: request.body.phoneNumberId },
          select: { tenantId: true },
        });
        if (existingBinding && existingBinding.tenantId !== tenant.id) {
          throw new ConflictError(
            'WhatsApp phoneNumberId is already bound to another tenant',
            'WHATSAPP_PHONE_IN_USE',
          );
        }

        const result = await tx.tenantWhatsappIntegration.upsert({
          where: { phoneNumberId: request.body.phoneNumberId },
          update: {
            tenantId: tenant.id,
            wabaId: request.body.wabaId ?? null,
            displayPhoneNumber: request.body.displayPhoneNumber ?? null,
            businessName: request.body.businessName ?? null,
            externalAccountRef: request.body.externalAccountRef ?? null,
            integrationStatus: request.body.integrationStatus,
          },
          create: {
            tenantId: tenant.id,
            phoneNumberId: request.body.phoneNumberId,
            wabaId: request.body.wabaId ?? null,
            displayPhoneNumber: request.body.displayPhoneNumber ?? null,
            businessName: request.body.businessName ?? null,
            externalAccountRef: request.body.externalAccountRef ?? null,
            integrationStatus: request.body.integrationStatus,
          },
        });

        await recordAudit(
          {
            tenantId: tenant.id,
            actorUserId: principal.userId,
            action: 'PLATFORM_WHATSAPP_PROVISIONED',
            resourceType: 'tenant_whatsapp_integration',
            resourceId: result.id,
            metadata: { phoneNumberId: request.body.phoneNumberId },
            ipAddress: request.ip,
          },
          tx,
        );

        return result;
      });

      return reply.status(200).send({ data: integration, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/platform/usage',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform Billing'],
        summary: 'Aggregated usage across all tenants (services taken, appointments, customer invoices)',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          from: z.string().optional(),
          to: z.string().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN', 'PLATFORM_SUPPORT']);
      const { periodStart, periodEnd } = defaultPeriodRange(request.query.from, request.query.to);

      const rows = await withPlatformBypassDb(async (tx) => {
        const tenants = await tx.tenant.findMany({
          include: { billingConfig: true },
          orderBy: { name: 'asc' },
        });
        const usageMap = await queryAllTenantsPeriodUsage(tx, tenants, periodStart, periodEnd);
        return tenants.map((t) => {
          const usage = usageMap.get(t.id)!;
          const estimated =
            t.billingConfig && t.billingConfig.billingMode !== 'NONE'
              ? computePlatformBillingPreview({
                  usage,
                  tenantCurrency: t.defaultCurrency,
                  config: t.billingConfig,
                })
              : null;
          return {
            tenantId: t.id,
            tenantName: t.name,
            tenantSlug: t.slug,
            tenantStatus: t.status,
            billingConfig: t.billingConfig,
            usage,
            estimatedChargeTotal: estimated?.totalAmount ?? '0.00',
            billingCurrency: t.billingConfig?.billingCurrency ?? t.defaultCurrency,
          };
        });
      });

      return reply.status(200).send({
        data: { periodStart, periodEnd, tenants: rows },
        meta: { requestId: request.id },
      });
    },
  );

  r.get(
    '/platform/tenants/:tenantId/usage',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform Billing'],
        summary: 'Get period usage metrics for a single tenant',
        security: [{ bearerAuth: [] }],
        params: z.object({ tenantId: z.string().uuid() }),
        querystring: z.object({
          from: z.string().optional(),
          to: z.string().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN', 'PLATFORM_SUPPORT']);
      const { periodStart, periodEnd } = defaultPeriodRange(request.query.from, request.query.to);

      const data = await withPlatformBypassDb(async (tx) => {
        const tenant = await tx.tenant.findUnique({
          where: { id: request.params.tenantId },
          include: { billingConfig: true },
        });
        if (!tenant) throw new NotFoundError('Tenant not found');
        const usage = await queryTenantPeriodUsage(tx, tenant.id, periodStart, periodEnd, tenant.billingConfig);
        return { tenantId: tenant.id, tenantName: tenant.name, billingConfig: tenant.billingConfig, usage };
      });

      return reply.status(200).send({ data, meta: { requestId: request.id } });
    },
  );

  r.put(
    '/platform/tenants/:tenantId/billing-config',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform Billing'],
        summary: 'Configure per-appointment and/or customer-invoice percentage charge rules for a tenant',
        security: [{ bearerAuth: [] }],
        params: z.object({ tenantId: z.string().uuid() }),
        body: z.object({
          perAppointmentEnabled: z.boolean().default(false),
          perAppointmentFee: z.string().regex(/^\d+(\.\d{1,2})?$/).default('0.00'),
          billableAppointmentStatuses: z
            .array(
              z.enum([
                'REQUESTED',
                'SLOT_PROPOSED',
                'CONFIRMED',
                'RESCHEDULE_REQUESTED',
                'COMPLETED',
                'CANCELLED',
                'NO_SHOW',
              ]),
            )
            .min(1)
            .default(['COMPLETED']),
          invoicePercentEnabled: z.boolean().default(false),
          invoicePercentageRate: z.string().regex(/^\d+(\.\d{1,2})?$/).default('0.00'),
          invoicePercentBasis: z.enum(['SUBTOTAL', 'GRAND_TOTAL']).default('SUBTOTAL'),
          billableInvoiceStatuses: z
            .array(z.enum(['ISSUED', 'PARTIALLY_PAID', 'PAID']))
            .min(1)
            .default(['ISSUED', 'PARTIALLY_PAID', 'PAID']),
          billingCurrency: z.string().length(3).default('INR'),
          taxRatePercent: z.string().regex(/^\d+(\.\d{1,2})?$/).default('0.00'),
          notes: z.string().max(500).nullable().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN']);

      const config = await upsertTenantBillingConfig({
        actorUserId: principal.userId,
        tenantId: request.params.tenantId,
        ...request.body,
        ipAddress: request.ip,
      });

      return reply.status(200).send({ data: config, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/platform/tenants/:tenantId/invoices/preview',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform Billing'],
        summary: 'Preview calculated platform invoice charges for a tenant over a date range',
        security: [{ bearerAuth: [] }],
        params: z.object({ tenantId: z.string().uuid() }),
        body: z.object({
          periodStart: z.string().datetime(),
          periodEnd: z.string().datetime(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN']);

      const periodStart = new Date(request.body.periodStart);
      const periodEnd = new Date(request.body.periodEnd);
      if (periodEnd <= periodStart) {
        throw new ValidationError('periodEnd must be after periodStart');
      }

      const preview = await withPlatformBypassDb(async (tx) => {
        const tenant = await tx.tenant.findUnique({
          where: { id: request.params.tenantId },
          include: { billingConfig: true },
        });
        if (!tenant) throw new NotFoundError('Tenant not found');
        if (!tenant.billingConfig || tenant.billingConfig.billingMode === 'NONE') {
          throw new ValidationError('Tenant has no active platform billing rule configured');
        }
        if (
          tenant.billingConfig.invoicePercentEnabled &&
          tenant.defaultCurrency !== tenant.billingConfig.billingCurrency
        ) {
          throw new ValidationError(
            `Invoice percentage billing requires tenant currency (${tenant.defaultCurrency}) to match billingCurrency (${tenant.billingConfig.billingCurrency})`,
          );
        }
        const usage = await queryTenantPeriodUsage(tx, tenant.id, periodStart, periodEnd, tenant.billingConfig);
        return computePlatformBillingPreview({
          usage,
          tenantCurrency: tenant.defaultCurrency,
          config: tenant.billingConfig,
        });
      });

      return reply.status(200).send({ data: preview, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/platform/invoices',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform Billing'],
        summary: 'List all platform-to-tenant invoices',
        security: [{ bearerAuth: [] }],
        querystring: z.object({ tenantId: z.string().uuid().optional() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN', 'PLATFORM_SUPPORT']);

      const invoices = await withPlatformBypassDb((tx) =>
        tx.platformTenantInvoice.findMany({
          where: request.query.tenantId ? { tenantId: request.query.tenantId } : undefined,
          orderBy: { createdAt: 'desc' },
          include: {
            tenant: { select: { id: true, name: true, slug: true } },
            payments: true,
          },
        }),
      );

      return reply.status(200).send({ data: invoices, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/platform/invoices',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform Billing'],
        summary: 'Generate a draft platform-to-tenant invoice from period usage',
        security: [{ bearerAuth: [] }],
        body: z.object({
          tenantId: z.string().uuid(),
          periodStart: z.string().datetime(),
          periodEnd: z.string().datetime(),
          dueAt: z.string().datetime().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN']);

      const invoice = await generatePlatformTenantInvoice({
        actorUserId: principal.userId,
        tenantId: request.body.tenantId,
        periodStart: new Date(request.body.periodStart),
        periodEnd: new Date(request.body.periodEnd),
        dueAt: request.body.dueAt ? new Date(request.body.dueAt) : undefined,
        ipAddress: request.ip,
      });

      return reply.status(201).send({ data: invoice, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/platform/invoices/:invoiceId/issue',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform Billing'],
        summary: 'Issue a draft platform invoice',
        security: [{ bearerAuth: [] }],
        params: z.object({ invoiceId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN']);
      const invoice = await issuePlatformInvoice({
        actorUserId: principal.userId,
        invoiceId: request.params.invoiceId,
        ipAddress: request.ip,
      });
      return reply.status(200).send({ data: invoice, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/platform/invoices/:invoiceId/void',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform Billing'],
        summary: 'Void an unpaid platform invoice',
        security: [{ bearerAuth: [] }],
        params: z.object({ invoiceId: z.string().uuid() }),
        body: z.object({ reason: z.string().min(3).max(300) }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN']);
      const invoice = await voidPlatformInvoice({
        actorUserId: principal.userId,
        invoiceId: request.params.invoiceId,
        reason: request.body.reason,
        ipAddress: request.ip,
      });
      return reply.status(200).send({ data: invoice, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/platform/invoices/:invoiceId/payments',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Platform Billing'],
        summary: 'Record payment for a platform-to-tenant invoice',
        security: [{ bearerAuth: [] }],
        headers: z.object({
          'idempotency-key': z
            .string()
            .trim()
            .min(1)
            .max(128)
            .describe('Required idempotency key; retries must reuse the original key'),
        }),
        params: z.object({ invoiceId: z.string().uuid() }),
        body: z.object({
          amount: z.string().regex(/^\d+(\.\d{1,2})?$/),
          method: z.string().min(2).max(50),
          reference: z.string().max(120).optional(),
          paidAt: z.string().datetime(),
          notes: z.string().max(300).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      assertPlatformRole(principal, ['PLATFORM_ADMIN']);
      const idempotencyKeyHeader = request.headers['idempotency-key'];
      const idempotencyKey =
        typeof idempotencyKeyHeader === 'string' && idempotencyKeyHeader.trim().length > 0
          ? idempotencyKeyHeader.trim()
          : undefined;

      const result = await recordPlatformInvoicePayment({
        actorUserId: principal.userId,
        invoiceId: request.params.invoiceId,
        ...request.body,
        paidAt: new Date(request.body.paidAt),
        idempotencyKey,
        ipAddress: request.ip,
      });

      return reply.status(result.idempotentReplay ? 200 : 201).send({
        data: result,
        meta: { requestId: request.id },
      });
    },
  );
}
