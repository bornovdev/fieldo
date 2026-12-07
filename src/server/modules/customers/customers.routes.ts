import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../foundation/errors/app-error.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';
import { normalizePhoneE164 } from './phone-normalizer.js';

export async function registerCustomerRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/customers',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Customers'],
        summary: 'Search and list tenant-scoped customers',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          q: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
          cursor: z.string().uuid().optional().describe('Customer ID cursor from meta.nextCursor to fetch the next page'),
        }),
        response: {
          200: z.object({
            data: z.array(
              z.object({
                id: z.string().uuid(),
                tenantId: z.string().uuid(),
                fullName: z.string(),
                phoneE164: z.string(),
                email: z.string().nullable(),
                notes: z.string().nullable(),
                createdAt: z.date(),
                updatedAt: z.date(),
                sites: z.array(z.record(z.unknown())),
                _count: z.object({ enquiries: z.number().int(), sites: z.number().int() }),
              }),
            ),
            meta: z.object({
              requestId: z.string(),
              nextCursor: z.string().uuid().nullable(),
              hasMore: z.boolean(),
            }),
          }),
        },
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'customers.read_all');

      const search = request.query.q?.trim();
      const { limit, cursor } = request.query;
      const rows = await withTenantDb(principal.tenantId, async (tx) => {
        let normalizedSearchPhone: string | null = null;
        if (search) {
          try {
            const tenant = await tx.tenant.findUnique({
              where: { id: principal.tenantId! },
              select: { countryCode: true },
            });
            normalizedSearchPhone = normalizePhoneE164(search, tenant?.countryCode ?? 'IN');
          } catch {
            normalizedSearchPhone = null;
          }
        }
        return tx.customer.findMany({
          where: {
            tenantId: principal.tenantId!,
            ...(search
              ? {
                  OR: [
                    { fullName: { contains: search, mode: 'insensitive' } },
                    { phoneE164: { contains: search } },
                    ...(normalizedSearchPhone ? [{ phoneE164: normalizedSearchPhone }] : []),
                    { email: { contains: search, mode: 'insensitive' } },
                  ],
                }
              : {}),
          },
          include: {
            sites: { orderBy: { createdAt: 'asc' } },
            _count: { select: { enquiries: true, sites: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
      });

      const hasMore = rows.length > limit;
      const customers = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore ? customers[customers.length - 1]?.id ?? null : null;

      return reply.status(200).send({
        data: customers,
        meta: { requestId: request.id, nextCursor, hasMore },
      });
    },
  );

  r.post(
    '/customers',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Customers'],
        summary: 'Create a tenant-scoped customer (optional initial site)',
        security: [{ bearerAuth: [] }],
        body: z.object({
          fullName: z.string().trim().min(2).max(160),
          phone: z.string().min(6).max(32),
          email: z.string().email().nullable().optional(),
          notes: z.string().max(1000).nullable().optional(),
          site: z
            .object({
              label: z.string().trim().min(1).max(100),
              propertyType: z.string().trim().min(1).max(100),
              addressLine1: z.string().trim().min(2).max(250),
              addressLine2: z.string().max(250).nullable().optional(),
              city: z.string().trim().min(1).max(100),
              postalCode: z.string().max(20).nullable().optional(),
              accessNotes: z.string().max(500).nullable().optional(),
            })
            .optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'customers.write');

      const created = await withTenantDb(principal.tenantId, async (tx) => {
        const tenant = await tx.tenant.findUnique({ where: { id: principal.tenantId! } });
        const phoneE164 = normalizePhoneE164(request.body.phone, tenant?.countryCode ?? 'IN');

        const existing = await tx.customer.findUnique({
          where: { tenantId_phoneE164: { tenantId: principal.tenantId!, phoneE164 } },
        });
        if (existing) {
          throw new ConflictError(`Customer with phone ${phoneE164} already exists`, 'DUPLICATE_CUSTOMER_PHONE');
        }

        const customer = await tx.customer.create({
          data: {
            tenantId: principal.tenantId!,
            fullName: request.body.fullName.trim(),
            phoneE164,
            email: request.body.email ?? null,
            notes: request.body.notes ?? null,
            createdByUserId: principal.userId,
            ...(request.body.site
              ? {
                  sites: {
                    create: {
                      tenantId: principal.tenantId!,
                      label: request.body.site.label,
                      propertyType: request.body.site.propertyType,
                      addressLine1: request.body.site.addressLine1,
                      addressLine2: request.body.site.addressLine2 ?? null,
                      city: request.body.site.city,
                      postalCode: request.body.site.postalCode ?? null,
                      accessNotes: request.body.site.accessNotes ?? null,
                    },
                  },
                }
              : {}),
          },
          include: { sites: true },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'CUSTOMER_CREATED',
            resourceType: 'customer',
            resourceId: customer.id,
            metadata: { phoneE164 },
            ipAddress: request.ip,
            correlationId: request.id,
          },
          tx,
        );

        return customer;
      });

      return reply.status(201).send({ data: created, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/customers/:customerId',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Customers'],
        summary: 'Get customer 360 details, sites and enquiries',
        security: [{ bearerAuth: [] }],
        params: z.object({ customerId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'customers.read_all');

      const customer = await withTenantDb(principal.tenantId, (tx) =>
        tx.customer.findFirst({
          where: { id: request.params.customerId, tenantId: principal.tenantId! },
          include: {
            sites: { orderBy: { createdAt: 'desc' } },
            enquiries: { orderBy: { createdAt: 'desc' } },
            conversations: { orderBy: { updatedAt: 'desc' } },
          },
        }),
      );
      if (!customer) throw new NotFoundError('Customer not found');

      return reply.status(200).send({ data: customer, meta: { requestId: request.id } });
    },
  );

  r.patch(
    '/customers/:customerId',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Customers'],
        summary: 'Update customer contact details or notes',
        security: [{ bearerAuth: [] }],
        params: z.object({ customerId: z.string().uuid() }),
        body: z.object({
          fullName: z.string().trim().min(2).max(160).optional(),
          phone: z.string().min(6).max(32).optional(),
          email: z.string().email().nullable().optional(),
          notes: z.string().max(1000).nullable().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'customers.write');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        const existing = await tx.customer.findFirst({
          where: { id: request.params.customerId, tenantId: principal.tenantId! },
        });
        if (!existing) throw new NotFoundError('Customer not found');

        let newPhoneE164: string | undefined;
        if (request.body.phone) {
          const tenant = await tx.tenant.findUnique({ where: { id: principal.tenantId! } });
          newPhoneE164 = normalizePhoneE164(request.body.phone, tenant?.countryCode ?? 'IN');
          if (newPhoneE164 !== existing.phoneE164) {
            const clash = await tx.customer.findUnique({
              where: { tenantId_phoneE164: { tenantId: principal.tenantId!, phoneE164: newPhoneE164 } },
            });
            if (clash) throw new ConflictError(`Phone ${newPhoneE164} already belongs to another customer`);
          }
        }

        const result = await tx.customer.update({
          where: { id: existing.id },
          data: {
            ...(request.body.fullName !== undefined ? { fullName: request.body.fullName.trim() } : {}),
            ...(newPhoneE164 !== undefined ? { phoneE164: newPhoneE164 } : {}),
            ...(request.body.email !== undefined ? { email: request.body.email } : {}),
            ...(request.body.notes !== undefined ? { notes: request.body.notes } : {}),
          },
          include: { sites: true },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'CUSTOMER_UPDATED',
            resourceType: 'customer',
            resourceId: existing.id,
            metadata: { fields: Object.keys(request.body) },
            ipAddress: request.ip,
          },
          tx,
        );
        return result;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/customers/:customerId/sites',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Sites'],
        summary: 'Add a property/site to a customer',
        security: [{ bearerAuth: [] }],
        params: z.object({ customerId: z.string().uuid() }),
        body: z.object({
          label: z.string().trim().min(1).max(100),
          propertyType: z.string().trim().min(1).max(100),
          addressLine1: z.string().trim().min(2).max(250),
          addressLine2: z.string().max(250).nullable().optional(),
          city: z.string().trim().min(1).max(100),
          postalCode: z.string().max(20).nullable().optional(),
          accessNotes: z.string().max(500).nullable().optional(),
          contactName: z.string().max(120).nullable().optional(),
          contactPhone: z.string().max(32).nullable().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'customers.write');

      const site = await withTenantDb(principal.tenantId, async (tx) => {
        const cust = await tx.customer.findFirst({
          where: { id: request.params.customerId, tenantId: principal.tenantId! },
        });
        if (!cust) throw new NotFoundError('Customer not found');

        const created = await tx.customerSite.create({
          data: {
            tenantId: principal.tenantId!,
            customerId: cust.id,
            ...request.body,
          },
        });
        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'CUSTOMER_SITE_CREATED',
            resourceType: 'customer_site',
            resourceId: created.id,
            metadata: { customerId: cust.id, label: created.label },
            ipAddress: request.ip,
          },
          tx,
        );
        return created;
      });

      return reply.status(201).send({ data: site, meta: { requestId: request.id } });
    },
  );

  r.patch(
    '/sites/:siteId',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Sites'],
        summary: 'Update a customer site',
        security: [{ bearerAuth: [] }],
        params: z.object({ siteId: z.string().uuid() }),
        body: z.object({
          label: z.string().trim().min(1).max(100).optional(),
          propertyType: z.string().trim().min(1).max(100).optional(),
          addressLine1: z.string().trim().min(2).max(250).optional(),
          addressLine2: z.string().max(250).nullable().optional(),
          city: z.string().trim().min(1).max(100).optional(),
          postalCode: z.string().max(20).nullable().optional(),
          accessNotes: z.string().max(500).nullable().optional(),
          contactName: z.string().max(120).nullable().optional(),
          contactPhone: z.string().max(32).nullable().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'customers.write');

      const site = await withTenantDb(principal.tenantId, async (tx) => {
        const existing = await tx.customerSite.findFirst({
          where: { id: request.params.siteId, tenantId: principal.tenantId! },
        });
        if (!existing) throw new NotFoundError('Site not found');
        return tx.customerSite.update({
          where: { id: existing.id },
          data: request.body,
        });
      });

      return reply.status(200).send({ data: site, meta: { requestId: request.id } });
    },
  );
}
