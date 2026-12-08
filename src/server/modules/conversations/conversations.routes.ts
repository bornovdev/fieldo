import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission } from '../../foundation/authorization/policy.js';
import { ForbiddenError, NotFoundError } from '../../foundation/errors/app-error.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';
import { PlaceholderWhatsAppGatewayAdapter } from '../whatsapp/whatsapp.placeholder.js';

const whatsappGateway = new PlaceholderWhatsAppGatewayAdapter();

export async function registerConversationRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/conversations',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Conversations'],
        summary: 'List tenant-scoped customer conversations with cursor pagination',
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
      assertPermission(principal, 'enquiries.read_all');

      const { limit, cursor } = request.query;

      const rows = await withTenantDb(principal.tenantId, (tx) =>
        tx.conversation.findMany({
          where: { tenantId: principal.tenantId! },
          include: {
            customer: { select: { id: true, fullName: true, phoneE164: true } },
            messages: {
              select: {
                id: true,
                direction: true,
                body: true,
                deliveryStatus: true,
                createdAt: true,
              },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              take: 1,
            },
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        }),
      );

      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore ? items[items.length - 1]?.id ?? null : null;

      return reply.status(200).send({
        data: items,
        meta: { requestId: request.id, nextCursor, hasMore },
      });
    },
  );

  r.get(
    '/conversations/:conversationId/messages',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Conversations'],
        summary: 'List bounded recent messages in a tenant-scoped conversation with cursor pagination',
        security: [{ bearerAuth: [] }],
        params: z.object({ conversationId: z.string().uuid() }),
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(50),
          cursor: z.string().uuid().optional(),
        }),
        response: {
          200: z.object({
            data: z.object({
              items: z.array(
                z.object({
                  id: z.string().uuid(),
                  conversationId: z.string().uuid(),
                  direction: z.string(),
                  body: z.string(),
                  createdAt: z.date(),
                }).passthrough(),
              ),
              nextCursor: z.string().uuid().nullable(),
              hasMore: z.boolean(),
            }),
            meta: z.object({ requestId: z.string() }),
          }),
        },
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'enquiries.read_all');

      const { limit, cursor } = request.query;
      const page = await withTenantDb(principal.tenantId, async (tx) => {
        const conv = await tx.conversation.findFirst({
          where: { id: request.params.conversationId, tenantId: principal.tenantId! },
        });
        if (!conv) throw new NotFoundError('Conversation not found');

        const rows = await tx.message.findMany({
          where: { conversationId: conv.id, tenantId: principal.tenantId! },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });

        const hasMore = rows.length > limit;
        const slice = hasMore ? rows.slice(0, limit) : rows;
        const nextCursor = hasMore ? slice[slice.length - 1]?.id ?? null : null;
        return {
          items: slice.reverse(),
          nextCursor,
          hasMore,
        };
      });

      return reply.status(200).send({ data: page, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/conversations/:conversationId/messages',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Conversations'],
        summary: 'Queue an outbound reply via WhatsAppGatewayPort (placeholder until external WA app is wired)',
        security: [{ bearerAuth: [] }],
        params: z.object({ conversationId: z.string().uuid() }),
        body: z.object({
          body: z
            .string()
            .min(1)
            .max(2000)
            .refine((v) => v.trim().length > 0, 'Message body cannot be empty'),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'enquiries.write');

      const result = await withTenantDb(principal.tenantId, async (tx) => {
        const conv = await tx.conversation.findFirst({
          where: { id: request.params.conversationId, tenantId: principal.tenantId! },
          include: { customer: true },
        });
        if (!conv) throw new NotFoundError('Conversation not found');

        const dispatch = await whatsappGateway.sendTextMessage({
          tenantId: principal.tenantId!,
          phoneNumberId: 'PENDING_EXTERNAL_SETUP',
          recipientPhoneE164: conv.customer.phoneE164,
          body: request.body.body,
          correlationId: request.id,
        });

        const msg = await tx.message.create({
          data: {
            tenantId: principal.tenantId!,
            conversationId: conv.id,
            direction: 'OUTBOUND',
            messageType: 'TEXT',
            body: request.body.body,
            deliveryStatus: dispatch.status,
            createdByUserId: principal.userId,
          },
        });

        await tx.conversation.update({
          where: { id: conv.id },
          data: { lastMessageAt: new Date() },
        });

        await tx.notificationOutbox.create({
          data: {
            tenantId: principal.tenantId!,
            channel: 'WHATSAPP',
            eventType: 'CONVERSATION_OUTBOUND_TEXT',
            payloadJson: {
              conversationId: conv.id,
              messageId: msg.id,
              recipientPhoneE164: conv.customer.phoneE164,
            } as Prisma.InputJsonValue,
            status: 'PENDING_PROVIDER_INTEGRATION',
            correlationId: request.id,
          },
        });

        return { message: msg, dispatchNotice: dispatch.notice };
      });

      return reply.status(201).send({ data: result, meta: { requestId: request.id } });
    },
  );
}
