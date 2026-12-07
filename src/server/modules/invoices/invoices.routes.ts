import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { Decimal } from 'decimal.js';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { renderQuotationHtml } from '../../foundation/document-engine/quotation-html.renderer.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';
import { roundMoney } from '../../shared-domain/money/money.js';
import { PlaceholderWhatsAppGatewayAdapter } from '../whatsapp/whatsapp.placeholder.js';

const whatsappGateway = new PlaceholderWhatsAppGatewayAdapter();

export async function registerInvoiceRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/invoices',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Invoices'],
        summary: 'List tenant customer invoices',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'invoices.read_all');

      const invoices = await withTenantDb(principal.tenantId, async (tx) => {
        const rows = await tx.invoice.findMany({
          where: { tenantId: principal.tenantId! },
          include: {
            lines: { orderBy: { sortOrder: 'asc' } },
            payments: { orderBy: { paidAt: 'desc' } },
            receipts: true,
          },
          orderBy: { createdAt: 'desc' },
        });
        const custIds = [...new Set(rows.map((i) => i.customerId))];
        const customers = custIds.length
          ? await tx.customer.findMany({
              where: { id: { in: custIds }, tenantId: principal.tenantId! },
              select: { id: true, fullName: true, phoneE164: true },
            })
          : [];
        const custMap = new Map(customers.map((c) => [c.id, c]));
        return rows.map((inv) => ({ ...inv, customer: custMap.get(inv.customerId) ?? null }));
      });

      return reply.status(200).send({ data: invoices, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/invoices',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Invoices'],
        summary: 'Generate draft customer invoice from a completed job (approved quote + approved add-ons)',
        security: [{ bearerAuth: [] }],
        body: z.object({
          jobId: z.string().uuid(),
          notes: z.string().max(500).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'invoices.issue');

      const invoice = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM service_jobs WHERE id = ${request.body.jobId}::uuid FOR UPDATE`;
        const job = await tx.serviceJob.findFirst({
          where: { id: request.body.jobId, tenantId: principal.tenantId! },
          include: { addOns: true },
        });
        if (!job) throw new NotFoundError('Service job not found');
        if (job.status !== 'COMPLETED') {
          throw new ConflictError('Invoice can only be generated after job completion');
        }

        const existingNonVoid = await tx.invoice.findFirst({
          where: { tenantId: principal.tenantId!, jobId: job.id, status: { not: 'VOID' } },
        });
        if (existingNonVoid) {
          throw new ConflictError(`Invoice ${existingNonVoid.invoiceNumber} already exists for this job`);
        }

        const quoteVersion = await tx.quotationVersion.findFirstOrThrow({
          where: { id: job.quotationVersionId, tenantId: principal.tenantId! },
          include: { lines: { orderBy: { sortOrder: 'asc' } } },
        });

        const settings = await tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } });
        const prefix = settings?.invoicePrefix ?? 'INV';
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${principal.tenantId!}:invoice_number`}))`;
        const count = await tx.invoice.count({ where: { tenantId: principal.tenantId! } });
        const invoiceNumber = `${prefix}-${String(count + 1).padStart(4, '0')}`;

        const linesToCreate: Array<{
          tenantId: string;
          sortOrder: number;
          sourceType: string;
          description: string;
          roomName: string | null;
          quantity: string;
          unit: string;
          unitRate: string;
          subtotalAmount: string;
          taxRatePercent: string;
          taxAmount: string;
          totalAmount: string;
        }> = [];

        let subtotal = new Decimal(quoteVersion.subtotalAmount.toString());
        const discount = new Decimal(quoteVersion.discountAmount.toString());
        let tax = new Decimal(quoteVersion.taxAmount.toString());
        let total = new Decimal(quoteVersion.totalAmount.toString());
        let sortIdx = 1;

        for (const ql of quoteVersion.lines) {
          linesToCreate.push({
            tenantId: principal.tenantId!,
            sortOrder: sortIdx++,
            sourceType: 'QUOTATION',
            description: ql.serviceName,
            roomName: ql.roomName,
            quantity: ql.quantity.toString(),
            unit: ql.unit,
            unitRate: ql.unitRate.toString(),
            subtotalAmount: ql.lineSubtotalAmount.toString(),
            taxRatePercent: ql.taxRatePercent.toString(),
            taxAmount: ql.taxAmount.toString(),
            totalAmount: ql.lineTotalAmount.toString(),
          });
        }

        for (const addOn of job.addOns) {
          subtotal = subtotal.plus(addOn.subtotalAmount.toString());
          tax = tax.plus(addOn.taxAmount.toString());
          total = total.plus(addOn.totalAmount.toString());
          linesToCreate.push({
            tenantId: principal.tenantId!,
            sortOrder: sortIdx++,
            sourceType: 'ADD_ON',
            description: addOn.description,
            roomName: null,
            quantity: addOn.quantity.toString(),
            unit: addOn.unit,
            unitRate: addOn.unitRate.toString(),
            subtotalAmount: addOn.subtotalAmount.toString(),
            taxRatePercent: addOn.taxRatePercent.toString(),
            taxAmount: addOn.taxAmount.toString(),
            totalAmount: addOn.totalAmount.toString(),
          });
        }

        if (total.gt('999999999999.99')) {
          throw new ValidationError('Invoice total exceeds DECIMAL(14,2) bounds');
        }

        const created = await tx.invoice.create({
          data: {
            tenantId: principal.tenantId!,
            invoiceNumber,
            jobId: job.id,
            customerId: job.customerId,
            siteId: job.siteId,
            status: 'DRAFT',
            currency: job.currency,
            subtotalAmount: roundMoney(subtotal),
            discountAmount: roundMoney(discount),
            taxAmount: roundMoney(tax),
            totalAmount: roundMoney(total),
            notes: request.body.notes ?? null,
            createdByUserId: principal.userId,
            lines: { create: linesToCreate },
          },
          include: { lines: true },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'INVOICE_CREATED',
            resourceType: 'invoice',
            resourceId: created.id,
            metadata: { invoiceNumber, totalAmount: roundMoney(total) },
          },
          tx,
        );

        return created;
      });

      return reply.status(201).send({ data: invoice, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/invoices/:invoiceId/issue',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Invoices'],
        summary: 'Issue draft customer invoice (locks snapshot and queues WhatsApp delivery)',
        security: [{ bearerAuth: [] }],
        params: z.object({ invoiceId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'invoices.issue');

      const result = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM invoices WHERE id = ${request.params.invoiceId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const inv = await tx.invoice.findFirst({
          where: { id: request.params.invoiceId, tenantId: principal.tenantId! },
        });
        if (!inv) throw new NotFoundError('Invoice not found');
        if (inv.status !== 'DRAFT') {
          throw new ConflictError(`Cannot issue invoice in status ${inv.status}`);
        }

        const customer = await tx.customer.findFirstOrThrow({
          where: { id: inv.customerId, tenantId: principal.tenantId! },
        });

        const isZeroTotal = new Decimal(inv.totalAmount.toString()).lte(0);
        const issued = await tx.invoice.update({
          where: { id: inv.id },
          data: { status: isZeroTotal ? 'PAID' : 'ISSUED', issuedAt: new Date() },
        });

        const dispatch = await whatsappGateway.sendDocumentMessage({
          tenantId: principal.tenantId!,
          phoneNumberId: 'PENDING_EXTERNAL_SETUP',
          recipientPhoneE164: customer.phoneE164,
          documentUrl: '',
          filename: `${inv.invoiceNumber}.pdf`,
          caption: `Invoice ${inv.invoiceNumber} (${inv.currency} ${inv.totalAmount})`,
          correlationId: request.id,
        });

        await tx.notificationOutbox.create({
          data: {
            tenantId: principal.tenantId!,
            channel: 'WHATSAPP',
            eventType: 'INVOICE_ISSUED',
            payloadJson: {
              invoiceId: inv.id,
              invoiceNumber: inv.invoiceNumber,
            } as Prisma.InputJsonValue,
            status: 'PENDING_PROVIDER_INTEGRATION',
            correlationId: request.id,
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'INVOICE_ISSUED',
            resourceType: 'invoice',
            resourceId: inv.id,
            metadata: { invoiceNumber: inv.invoiceNumber },
          },
          tx,
        );

        return { invoice: issued, dispatchNotice: dispatch.notice };
      });

      return reply.status(200).send({ data: result, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/invoices/:invoiceId/void',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Invoices'],
        summary: 'Void an unpaid invoice (audited; Owner/authorized only)',
        security: [{ bearerAuth: [] }],
        params: z.object({ invoiceId: z.string().uuid() }),
        body: z.object({ reason: z.string().min(3).max(300) }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'invoices.void');

      const voided = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM invoices WHERE id = ${request.params.invoiceId}::uuid FOR UPDATE`;
        const inv = await tx.invoice.findFirst({
          where: { id: request.params.invoiceId, tenantId: principal.tenantId! },
        });
        if (!inv) throw new NotFoundError('Invoice not found');
        if (inv.status === 'VOID' || new Decimal(inv.paidAmount.toString()).gt(0)) {
          throw new ConflictError('Cannot void an invoice that is already void or has active payments');
        }

        const updated = await tx.invoice.update({
          where: { id: inv.id },
          data: { status: 'VOID', voidedAt: new Date(), voidReason: request.body.reason },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'INVOICE_VOIDED',
            resourceType: 'invoice',
            resourceId: inv.id,
            metadata: { reason: request.body.reason },
          },
          tx,
        );
        return updated;
      });

      return reply.status(200).send({ data: voided, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/invoices/:invoiceId/document',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Invoices'],
        summary: 'Render printable HTML customer invoice document',
        security: [{ bearerAuth: [] }],
        params: z.object({ invoiceId: z.string().uuid() }),
        produces: ['text/html'],
        response: {
          200: z.string().describe('Printable HTML customer invoice document'),
        },
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'invoices.read_all');

      const html = await withTenantDb(principal.tenantId, async (tx) => {
        const inv = await tx.invoice.findFirst({
          where: { id: request.params.invoiceId, tenantId: principal.tenantId! },
          include: { lines: { orderBy: { sortOrder: 'asc' } } },
        });
        if (!inv) throw new NotFoundError('Invoice not found');

        const [settings, customer, site] = await Promise.all([
          tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } }),
          tx.customer.findFirstOrThrow({ where: { id: inv.customerId, tenantId: principal.tenantId! } }),
          tx.customerSite.findFirstOrThrow({ where: { id: inv.siteId, tenantId: principal.tenantId! } }),
        ]);

        return renderQuotationHtml({
          businessName: settings?.businessDisplayName ?? 'Fieldo Service Provider',
          businessAddress: settings?.address,
          businessPhone: settings?.supportPhone,
          businessEmail: settings?.supportEmail,
          taxIdLabel: settings?.taxIdLabel,
          taxIdValue: settings?.taxIdValue,
          quotationNumber: `INVOICE ${inv.invoiceNumber}`,
          versionNumber: 1,
          status: inv.status,
          currency: inv.currency,
          customerName: customer.fullName,
          customerPhone: customer.phoneE164,
          siteLabel: site.label,
          siteAddress: `${site.addressLine1}, ${site.city}`,
          issuedAt: (inv.issuedAt ?? inv.createdAt).toISOString().slice(0, 10),
          termsAndConditions: `Paid: ${inv.currency} ${inv.paidAmount} | Status: ${inv.status}`,
          subtotalAmount: inv.subtotalAmount.toString(),
          discountPercent: '0.00',
          discountAmount: inv.discountAmount.toString(),
          taxAmount: inv.taxAmount.toString(),
          totalAmount: inv.totalAmount.toString(),
          lines: inv.lines.map((l) => ({
            roomName: l.roomName,
            serviceName: l.description,
            quantity: l.quantity.toString(),
            unit: l.unit,
            unitRate: l.unitRate.toString(),
            taxRatePercent: l.taxRatePercent.toString(),
            lineTotalAmount: l.totalAmount.toString(),
          })),
        });
      });

      return reply.header('Content-Type', 'text/html; charset=utf-8').status(200).send(html);
    },
  );
}
