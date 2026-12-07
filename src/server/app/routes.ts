import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../foundation/database/prisma.js';
import { registerIdentityRoutes } from '../modules/identity/identity.routes.js';
import { registerOrganizationRoutes } from '../modules/organizations/organizations.routes.js';
import { registerPlatformRoutes } from '../modules/platform/platform.routes.js';
import { registerStaffRoutes } from '../modules/staff/staff.routes.js';
import { registerWhatsAppRoutes } from '../modules/whatsapp/whatsapp.routes.js';
import { registerCustomerRoutes } from '../modules/customers/customers.routes.js';
import { registerServiceCatalogueRoutes } from '../modules/service-catalogue/service-catalogue.routes.js';
import { registerEnquiryRoutes } from '../modules/enquiries/enquiries.routes.js';
import { registerConversationRoutes } from '../modules/conversations/conversations.routes.js';
import { registerAppointmentRoutes } from '../modules/appointments/appointments.routes.js';
import { registerInspectionRoutes } from '../modules/inspections/inspections.routes.js';
import { registerMediaRoutes } from '../modules/media/media.routes.js';
import { registerQuotationRoutes } from '../modules/quotations/quotations.routes.js';
import { registerPublicQuoteRoutes } from '../modules/quotations/public-quotes.routes.js';
import { registerServiceJobRoutes } from '../modules/service-jobs/service-jobs.routes.js';
import { registerInvoiceRoutes } from '../modules/invoices/invoices.routes.js';
import { registerPaymentRoutes } from '../modules/payments/payments.routes.js';
import { registerPublicFeedbackRoutes } from '../modules/feedback/public-feedback.routes.js';
import { registerReportRoutes } from '../modules/reports/reports.routes.js';

export async function registerAllRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health/live', { config: { rateLimit: false } }, async (_req, reply) => {
    return reply.status(200).send({ status: 'ok', service: 'fieldo-api' });
  });

  app.get(
    '/health/ready',
    {
      config: { rateLimit: false },
      schema: {
        tags: ['Health'],
        summary: 'Readiness probe verifying database connectivity',
        response: {
          200: z.object({
            status: z.literal('ready'),
            db: z.literal('connected'),
          }),
        },
      },
    },
    async (_req, reply) => {
      await prisma.$queryRaw`SELECT 1`;
      return reply.status(200).send({ status: 'ready', db: 'connected' });
    },
  );

  app.register(
    async (api) => {
      api.get('/meta/measurement-types', async (_req, reply) => {
        return reply.status(200).send({
          data: {
            measurementTypes: [
              { code: 'AREA', inputs: ['length', 'breadth'], formula: 'L * B', exampleUnits: ['sq_ft', 'sq_m'] },
              { code: 'VOLUME', inputs: ['length', 'breadth', 'height'], formula: 'L * B * H', exampleUnits: ['cu_ft', 'cu_m'] },
              { code: 'PERIMETER', inputs: ['length', 'breadth'], formula: '2 * (L + B)', exampleUnits: ['ft', 'm'] },
              { code: 'COUNT', inputs: ['count'], formula: 'count', exampleUnits: ['unit', 'piece'] },
              { code: 'DIRECT_AREA', inputs: ['directValue'], formula: 'directValue', exampleUnits: ['sq_ft', 'sq_m'] },
              { code: 'FIXED_QUANTITY', inputs: ['directValue'], formula: 'quantity', exampleUnits: ['unit'] },
            ],
            conversions: ['ft<->m', 'sq_ft<->sq_m', 'cu_ft<->cu_m', 'inch<->ft'],
          },
        });
      });

      await api.register(registerIdentityRoutes);
      await api.register(registerOrganizationRoutes);
      await api.register(registerStaffRoutes);
      await api.register(registerWhatsAppRoutes);
      await api.register(registerPlatformRoutes);
      await api.register(registerCustomerRoutes);
      await api.register(registerServiceCatalogueRoutes);
      await api.register(registerEnquiryRoutes);
      await api.register(registerConversationRoutes);
      await api.register(registerAppointmentRoutes);
      await api.register(registerInspectionRoutes);
      await api.register(registerMediaRoutes);
      await api.register(registerQuotationRoutes);
      await api.register(registerPublicQuoteRoutes);
      await api.register(registerServiceJobRoutes);
      await api.register(registerInvoiceRoutes);
      await api.register(registerPaymentRoutes);
      await api.register(registerPublicFeedbackRoutes);
      await api.register(registerReportRoutes);
    },
    { prefix: '/api/v1' },
  );
}
