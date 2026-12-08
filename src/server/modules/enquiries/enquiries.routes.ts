import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../foundation/errors/app-error.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';
import { PlaceholderWhatsAppGatewayAdapter } from '../whatsapp/whatsapp.placeholder.js';
import { assertEnquiryTransition } from './enquiry-workflow.js';

const whatsappGateway = new PlaceholderWhatsAppGatewayAdapter();

export async function registerEnquiryRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/enquiries',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Enquiries'],
        summary: 'List tenant enquiries with optional status/search filters',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          status: z
            .enum([
              'NEW',
              'IN_PROGRESS',
              'AWAITING_CUSTOMER',
              'INSPECTION_REQUIRED',
              'QUOTATION_IN_PROGRESS',
              'CONVERTED',
              'CLOSED_LOST',
              'CANCELLED',
            ])
            .optional(),
          q: z.string().optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'enquiries.read_all');

      const search = request.query.q?.trim();
      const enquiries = await withTenantDb(principal.tenantId, (tx) =>
        tx.enquiry.findMany({
          where: {
            tenantId: principal.tenantId!,
            ...(request.query.status ? { status: request.query.status } : {}),
            ...(search
              ? {
                  OR: [
                    { enquiryNumber: { contains: search, mode: 'insensitive' } },
                    { requestedServiceSummary: { contains: search, mode: 'insensitive' } },
                    { customer: { fullName: { contains: search, mode: 'insensitive' } } },
                    { customer: { phoneE164: { contains: search } } },
                  ],
                }
              : {}),
          },
          include: {
            customer: { select: { id: true, fullName: true, phoneE164: true } },
            site: { select: { id: true, label: true, propertyType: true, city: true } },
          },
          orderBy: { createdAt: 'desc' },
        }),
      );

      return reply.status(200).send({ data: enquiries, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/enquiries',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Enquiries'],
        summary: 'Create a new enquiry linked to a tenant customer',
        security: [{ bearerAuth: [] }],
        body: z.object({
          customerId: z.string().uuid(),
          siteId: z.string().uuid().optional(),
          source: z.enum(['WHATSAPP', 'PHONE', 'WEB', 'WALK_IN', 'REFERRAL', 'MANUAL']).default('MANUAL'),
          requestedServiceSummary: z.string().trim().min(2).max(500),
          propertyType: z.string().max(120).optional(),
          preferredDate: z.string().datetime().optional(),
          notes: z.string().max(1000).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'enquiries.write');

      const created = await withTenantDb(principal.tenantId, async (tx) => {
        const customer = await tx.customer.findFirst({
          where: { id: request.body.customerId, tenantId: principal.tenantId! },
        });
        if (!customer) throw new NotFoundError('Customer not found');

        if (request.body.siteId) {
          const site = await tx.customerSite.findFirst({
            where: {
              id: request.body.siteId,
              customerId: customer.id,
              tenantId: principal.tenantId!,
            },
          });
          if (!site) throw new NotFoundError('Site not found for this customer');
        }

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${principal.tenantId!}:conv:${customer.id}`}))`;
        let conversation = await tx.conversation.findFirst({
          where: { tenantId: principal.tenantId!, customerId: customer.id },
          orderBy: { createdAt: 'desc' },
        });
        if (!conversation) {
          conversation = await tx.conversation.create({
            data: {
              tenantId: principal.tenantId!,
              customerId: customer.id,
              channel: request.body.source === 'WHATSAPP' ? 'WHATSAPP' : 'MANUAL',
              status: 'OPEN',
            },
          });
        }

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${principal.tenantId!}:enquiry_number`}))`;
        const count = await tx.enquiry.count({ where: { tenantId: principal.tenantId! } });
        const enquiryNumber = `ENQ-${String(count + 1).padStart(4, '0')}`;

        const enquiry = await tx.enquiry.create({
          data: {
            tenantId: principal.tenantId!,
            enquiryNumber,
            customerId: customer.id,
            siteId: request.body.siteId ?? null,
            conversationId: conversation.id,
            source: request.body.source,
            status: 'NEW',
            requestedServiceSummary: request.body.requestedServiceSummary,
            propertyType: request.body.propertyType ?? null,
            preferredDate: request.body.preferredDate ? new Date(request.body.preferredDate) : null,
            notes: request.body.notes ?? null,
            createdByUserId: principal.userId,
          },
          include: {
            customer: { select: { id: true, fullName: true, phoneE164: true } },
            site: { select: { id: true, label: true, propertyType: true, city: true } },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'ENQUIRY_CREATED',
            resourceType: 'enquiry',
            resourceId: enquiry.id,
            metadata: { enquiryNumber, source: request.body.source },
            ipAddress: request.ip,
          },
          tx,
        );

        return enquiry;
      });

      return reply.status(201).send({ data: created, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/enquiries/:enquiryId',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Enquiries'],
        summary: 'Get enquiry details with conversation messages and AI extraction draft',
        security: [{ bearerAuth: [] }],
        params: z.object({ enquiryId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'enquiries.read_all');

      const enquiry = await withTenantDb(principal.tenantId, async (tx) => {
        const found = await tx.enquiry.findFirst({
          where: { id: request.params.enquiryId, tenantId: principal.tenantId! },
          include: {
            customer: { include: { sites: true } },
            site: true,
            conversation: {
              include: {
                messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50 },
              },
            },
          },
        });
        if (found?.conversation) {
          found.conversation.messages.reverse();
        }
        return found;
      });
      if (!enquiry) throw new NotFoundError('Enquiry not found');

      return reply.status(200).send({ data: enquiry, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/enquiries/:enquiryId/assign',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Enquiries'],
        summary: 'Assign enquiry owner',
        security: [{ bearerAuth: [] }],
        params: z.object({ enquiryId: z.string().uuid() }),
        body: z.object({ tenantUserId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'enquiries.write');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM enquiries WHERE id = ${request.params.enquiryId}::uuid FOR UPDATE`;
        const existing = await tx.enquiry.findFirst({
          where: { id: request.params.enquiryId, tenantId: principal.tenantId! },
        });
        if (!existing) throw new NotFoundError('Enquiry not found');
        if (['CLOSED_LOST', 'CANCELLED', 'CONVERTED'].includes(existing.status)) {
          throw new ConflictError(`Cannot assign enquiry in terminal status ${existing.status}`);
        }

        const staff = await tx.tenantUser.findFirst({
          where: { id: request.body.tenantUserId, tenantId: principal.tenantId!, isActive: true },
        });
        if (!staff) throw new NotFoundError('Staff member not found in tenant');

        const nextStatus = existing.status === 'NEW' ? 'IN_PROGRESS' : existing.status;
        const result = await tx.enquiry.update({
          where: { id: existing.id },
          data: {
            assignedToTenantUserId: staff.id,
            status: nextStatus,
            version: { increment: 1 },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'ENQUIRY_ASSIGNED',
            resourceType: 'enquiry',
            resourceId: existing.id,
            metadata: { assignedToTenantUserId: staff.id },
          },
          tx,
        );
        return result;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/enquiries/:enquiryId/request-info',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Enquiries'],
        summary: 'Request missing details from customer (queues WhatsApp placeholder message)',
        security: [{ bearerAuth: [] }],
        params: z.object({ enquiryId: z.string().uuid() }),
        body: z.object({ messageBody: z.string().trim().min(2).max(1000) }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'enquiries.write');

      const result = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM enquiries WHERE id = ${request.params.enquiryId}::uuid FOR UPDATE`;
        const existing = await tx.enquiry.findFirst({
          where: { id: request.params.enquiryId, tenantId: principal.tenantId! },
          include: { customer: true },
        });
        if (!existing) throw new NotFoundError('Enquiry not found');

        assertEnquiryTransition(existing.status, 'AWAITING_CUSTOMER');

        let conversationId = existing.conversationId;
        if (!conversationId) {
          const conv = await tx.conversation.create({
            data: {
              tenantId: principal.tenantId!,
              customerId: existing.customerId,
              channel: 'WHATSAPP',
            },
          });
          conversationId = conv.id;
        }

        const dispatch = await whatsappGateway.sendTextMessage({
          tenantId: principal.tenantId!,
          phoneNumberId: 'PENDING_EXTERNAL_SETUP',
          recipientPhoneE164: existing.customer.phoneE164,
          body: request.body.messageBody,
          correlationId: request.id,
        });

        const msg = await tx.message.create({
          data: {
            tenantId: principal.tenantId!,
            conversationId,
            direction: 'OUTBOUND',
            messageType: 'TEXT',
            body: request.body.messageBody,
            deliveryStatus: dispatch.status,
            createdByUserId: principal.userId,
          },
        });

        await tx.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: new Date() },
        });

        await tx.notificationOutbox.create({
          data: {
            tenantId: principal.tenantId!,
            channel: 'WHATSAPP',
            eventType: 'ENQUIRY_INFO_REQUESTED',
            payloadJson: {
              enquiryId: existing.id,
              messageId: msg.id,
              recipientPhoneE164: existing.customer.phoneE164,
            } as Prisma.InputJsonValue,
            status: 'PENDING_PROVIDER_INTEGRATION',
            correlationId: request.id,
          },
        });

        const updated = await tx.enquiry.update({
          where: { id: existing.id },
          data: { status: 'AWAITING_CUSTOMER', conversationId, version: { increment: 1 } },
        });

        return { enquiry: updated, message: msg, dispatchNotice: dispatch.notice };
      });

      return reply.status(200).send({ data: result, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/enquiries/:enquiryId/request-inspection',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Enquiries'],
        summary: 'Transition enquiry to INSPECTION_REQUIRED',
        security: [{ bearerAuth: [] }],
        params: z.object({ enquiryId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'enquiries.write');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM enquiries WHERE id = ${request.params.enquiryId}::uuid FOR UPDATE`;
        const existing = await tx.enquiry.findFirst({
          where: { id: request.params.enquiryId, tenantId: principal.tenantId! },
        });
        if (!existing) throw new NotFoundError('Enquiry not found');
        assertEnquiryTransition(existing.status, 'INSPECTION_REQUIRED');

        const result = await tx.enquiry.update({
          where: { id: existing.id },
          data: { status: 'INSPECTION_REQUIRED', version: { increment: 1 } },
        });
        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'ENQUIRY_INSPECTION_REQUESTED',
            resourceType: 'enquiry',
            resourceId: existing.id,
          },
          tx,
        );
        return result;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/enquiries/:enquiryId/close-lost',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Enquiries'],
        summary: 'Close enquiry as lost with reason',
        security: [{ bearerAuth: [] }],
        params: z.object({ enquiryId: z.string().uuid() }),
        body: z.object({ reason: z.string().trim().min(2).max(300) }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'enquiries.write');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM enquiries WHERE id = ${request.params.enquiryId}::uuid FOR UPDATE`;
        const existing = await tx.enquiry.findFirst({
          where: { id: request.params.enquiryId, tenantId: principal.tenantId! },
        });
        if (!existing) throw new NotFoundError('Enquiry not found');
        assertEnquiryTransition(existing.status, 'CLOSED_LOST');

        return tx.enquiry.update({
          where: { id: existing.id },
          data: {
            status: 'CLOSED_LOST',
            closedLostReason: request.body.reason,
            version: { increment: 1 },
          },
        });
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );
}
