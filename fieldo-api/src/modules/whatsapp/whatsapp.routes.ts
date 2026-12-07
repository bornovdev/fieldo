import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission } from '../../foundation/authorization/policy.js';
import { ForbiddenError } from '../../foundation/errors/app-error.js';
import { getEnv } from '../../foundation/config/env.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';

export async function registerWhatsAppRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const env = getEnv();

  r.get(
    '/tenant/whatsapp-integration',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['WhatsApp'],
        summary: 'View tenant WhatsApp integration status and external gateway mode',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'tenant.settings.read');

      const integrations = await withTenantDb(principal.tenantId, (tx) =>
        tx.tenantWhatsappIntegration.findMany({
          where: { tenantId: principal.tenantId! },
          select: {
            id: true,
            provider: true,
            wabaId: true,
            phoneNumberId: true,
            displayPhoneNumber: true,
            businessName: true,
            webhookStatus: true,
            integrationStatus: true,
            verifiedAt: true,
            updatedAt: true,
          },
        }),
      );

      return reply.status(200).send({
        data: {
          gatewayMode: env.WHATSAPP_GATEWAY_MODE,
          externalGatewayConfigured: env.WHATSAPP_GATEWAY_MODE === 'external',
          integrations,
        },
        meta: { requestId: request.id },
      });
    },
  );

  // TODO-WA-2: Replace placeholder 501 response when wiring external WhatsApp API app webhook relay.
  r.post(
    '/webhooks/whatsapp',
    {
      schema: {
        tags: ['WhatsApp'],
        summary: '[TODO Placeholder] Inbound WhatsApp webhook relay endpoint',
      },
    },
    async (request, reply) => {
      return reply.status(501).send({
        error: {
          code: 'WHATSAPP_GATEWAY_NOT_CONNECTED',
          message: 'External WhatsApp API relay integration is pending setup (TODO-WA-2).',
          details: null,
          retryable: false,
          requestId: request.id,
        },
      });
    },
  );
}
