import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { ConflictError, NotFoundError } from '../../foundation/errors/app-error.js';
import { hashOpaqueToken } from '../../foundation/security/tokens.js';
import { withPlatformBypassDb } from '../../foundation/tenancy/tenant-context.js';

export async function registerPublicQuoteRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/public/quotes/:token',
    {
      schema: {
        tags: ['Public Customer Portal'],
        summary: 'View issued quotation version using secure unguessable customer token (no login)',
        params: z.object({ token: z.string().min(20) }),
      },
    },
    async (request, reply) => {
      const tokenHash = hashOpaqueToken(request.params.token);

      const data = await withPlatformBypassDb(async (tx) => {
        const version = await tx.quotationVersion.findUnique({
          where: { publicAccessTokenHash: tokenHash },
          include: {
            quotation: true,
            lines: { orderBy: { sortOrder: 'asc' } },
            decisions: { orderBy: { decidedAt: 'desc' }, take: 1 },
          },
        });
        if (!version) throw new NotFoundError('Quotation link is invalid');

        const isSuperseded = version.versionNumber < version.quotation.currentVersionNumber;
        const isExpired =
          version.publicTokenExpiresAt !== null && version.publicTokenExpiresAt <= new Date();

        const [settings, customer, site] = await Promise.all([
          tx.tenantSettings.findUnique({ where: { tenantId: version.tenantId } }),
          tx.customer.findUnique({
            where: { id: version.quotation.customerId },
            select: { fullName: true, phoneE164: true },
          }),
          tx.customerSite.findUnique({
            where: { id: version.quotation.siteId },
            select: { label: true, propertyType: true, addressLine1: true, city: true },
          }),
        ]);

        return {
          quotationNumber: version.quotation.quotationNumber,
          versionNumber: version.versionNumber,
          currency: version.quotation.currency,
          status: version.status,
          isSuperseded,
          isExpired,
          validUntil: version.validUntil,
          subtotalAmount: version.subtotalAmount,
          discountPercent: version.discountPercent,
          discountAmount: version.discountAmount,
          taxAmount: version.taxAmount,
          totalAmount: version.totalAmount,
          termsAndConditions: version.termsAndConditions,
          inspectionSummaryText: version.inspectionSummaryText,
          business: {
            displayName: settings?.businessDisplayName ?? 'Service Provider',
            supportPhone: settings?.supportPhone,
            supportEmail: settings?.supportEmail,
            address: settings?.address,
          },
          customer,
          site,
          lines: version.lines.map((l) => ({
            roomName: l.roomName,
            serviceName: l.serviceName,
            customerSpecification: l.customerSpecification,
            quantity: l.quantity,
            unit: l.unit,
            unitRate: l.unitRate,
            taxRatePercent: l.taxRatePercent,
            lineTotalAmount: l.lineTotalAmount,
          })),
          latestDecision: version.decisions[0] ?? null,
        };
      });

      return reply.status(200).send({ data, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/public/quotes/:token/decision',
    {
      schema: {
        tags: ['Public Customer Portal'],
        summary: 'Record customer approval, rejection, or revision request against exact quotation version',
        params: z.object({ token: z.string().min(20) }),
        body: z.object({
          decision: z.enum(['CUSTOMER_APPROVED', 'CUSTOMER_REJECTED', 'REVISION_REQUESTED']),
          comments: z.string().max(1000).optional(),
          preferredServiceDate: z.string().datetime().optional(),
        }),
      },
    },
    async (request, reply) => {
      const tokenHash = hashOpaqueToken(request.params.token);

      const recorded = await withPlatformBypassDb(async (tx) => {
        const initialVersion = await tx.quotationVersion.findUnique({
          where: { publicAccessTokenHash: tokenHash },
          select: { id: true, quotationId: true },
        });
        if (!initialVersion) throw new NotFoundError('Quotation link is invalid');

        await tx.$executeRaw`SELECT 1 FROM quotations WHERE id = ${initialVersion.quotationId}::uuid FOR UPDATE`;

        const version = await tx.quotationVersion.findUnique({
          where: { id: initialVersion.id },
          include: {
            quotation: true,
            decisions: { orderBy: { decidedAt: 'desc' }, take: 1 },
          },
        });
        if (!version || version.publicAccessTokenHash !== tokenHash) {
          throw new NotFoundError('Quotation link is invalid');
        }

        if (version.versionNumber < version.quotation.currentVersionNumber) {
          throw new ConflictError(
            'This quotation link refers to a superseded version; please review the latest version sent to you.',
            'SUPERSEDED_QUOTATION_VERSION',
          );
        }

        if (version.publicTokenExpiresAt && version.publicTokenExpiresAt <= new Date()) {
          throw new ConflictError('This quotation has expired', 'QUOTATION_EXPIRED');
        }

        if (version.quotation.status === 'CANCELLED') {
          throw new ConflictError('This quotation was cancelled', 'QUOTATION_CANCELLED');
        }

        if (version.status === 'CUSTOMER_APPROVED' || version.status === 'CUSTOMER_REJECTED') {
          if (version.status === request.body.decision && version.decisions[0]) {
            return version.decisions[0];
          }
          throw new ConflictError(
            `Quotation version already finalized with decision ${version.status}`,
            'QUOTATION_ALREADY_DECIDED',
          );
        }

        const customer = await tx.customer.findUnique({
          where: { id: version.quotation.customerId },
          select: { fullName: true },
        });

        const decisionRecord = await tx.quotationDecision.create({
          data: {
            tenantId: version.tenantId,
            quotationId: version.quotationId,
            quotationVersionId: version.id,
            decision: request.body.decision,
            channel: 'PUBLIC_WEB_LINK',
            decidedByLabel: customer?.fullName ?? 'Customer',
            comments: request.body.comments ?? null,
            preferredServiceDate: request.body.preferredServiceDate
              ? new Date(request.body.preferredServiceDate)
              : null,
            metadataJson: {
              userAgent: request.headers['user-agent'] ?? null,
            },
          },
        });

        await tx.quotationVersion.update({
          where: { id: version.id },
          data: { status: request.body.decision },
        });

        await tx.quotation.update({
          where: { id: version.quotationId },
          data: { status: request.body.decision },
        });

        await recordAudit(
          {
            tenantId: version.tenantId,
            actorUserId: null,
            actorType: 'USER',
            action: `QUOTATION_${request.body.decision}`,
            resourceType: 'quotation',
            resourceId: version.quotationId,
            metadata: {
              quotationVersionId: version.id,
              versionNumber: version.versionNumber,
              preferredServiceDate: request.body.preferredServiceDate ?? null,
            },
            ipAddress: request.ip,
          },
          tx,
        );

        return decisionRecord;
      });

      return reply.status(200).send({
        data: {
          decision: recorded,
          note:
            recorded.decision === 'CUSTOMER_APPROVED'
              ? 'Quotation approved. Service date confirmation will follow separately after availability check.'
              : 'Your feedback has been recorded.',
        },
        meta: { requestId: request.id },
      });
    },
  );
}
