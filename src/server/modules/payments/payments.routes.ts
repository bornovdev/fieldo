import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission, hasPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';
import { roundMoney } from '../../shared-domain/money/money.js';

export async function registerPaymentRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.post(
    '/invoices/:invoiceId/payments',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Payments'],
        summary: 'Record full or partial customer payment (idempotent) and issue receipt',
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
          amount: z.union([z.number(), z.string()]),
          method: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CARD', 'ONLINE_GATEWAY']),
          reference: z.string().max(120).optional(),
          notes: z.string().max(300).optional(),
          paidAt: z.string().datetime().optional(),
        }),
        response: {
          200: z.object({
            data: z.object({
              payment: z.record(z.unknown()),
              receipt: z.record(z.unknown()).nullable(),
              invoice: z.record(z.unknown()),
              replayed: z.boolean(),
            }),
            meta: z.object({ requestId: z.string() }),
          }),
          201: z.object({
            data: z.object({
              payment: z.record(z.unknown()),
              receipt: z.record(z.unknown()).nullable(),
              invoice: z.record(z.unknown()),
              replayed: z.boolean(),
            }),
            meta: z.object({ requestId: z.string() }),
          }),
        },
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      const hasExplicitPerm = hasPermission(principal, 'payments.record');
      const isSupervisor = principal.tenantRoleCode === 'SUPERVISOR';

      let rawAmt: Decimal;
      try {
        rawAmt = new Decimal(
          typeof request.body.amount === 'string' ? request.body.amount.trim() : request.body.amount,
        );
      } catch {
        throw new ValidationError('Invalid payment amount');
      }
      if (!rawAmt.isFinite() || rawAmt.lte(0) || rawAmt.gt('999999999999.99')) {
        throw new ValidationError('Payment amount must be greater than zero and within DECIMAL(14,2) bounds');
      }
      if (rawAmt.decimalPlaces() > 2) {
        throw new ValidationError('Payment amount cannot exceed 2 decimal places');
      }
      const amt = rawAmt.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

      const idempHeader = request.headers['idempotency-key'];
      const idempotencyKey = idempHeader.trim();

      const result = await withTenantDb(principal.tenantId, async (tx) => {
        if (!hasExplicitPerm) {
          if (!isSupervisor) throw new ForbiddenError('Missing payments.record permission');
          const settings = await tx.tenantSettings.findUnique({ where: { tenantId: principal.tenantId! } });
          if (!settings?.supervisorCanRecordPayment) {
            throw new ForbiddenError('Supervisor payment recording is disabled for this tenant');
          }
        }

        await tx.$executeRaw`SELECT 1 FROM invoices WHERE id = ${request.params.invoiceId}::uuid FOR UPDATE`;
        const inv = await tx.invoice.findFirst({
          where: { id: request.params.invoiceId, tenantId: principal.tenantId! },
          include: { job: true },
        });
        if (!inv) throw new NotFoundError('Invoice not found');

        if (!hasExplicitPerm && isSupervisor) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          if (!self || inv.job.assignedSupervisorId !== self.id) {
            throw new ForbiddenError('Supervisors can only record payments for assigned jobs');
          }
        }

        if (idempotencyKey) {
          const existingPay = await tx.payment.findUnique({
            where: {
              tenantId_idempotencyKey: {
                tenantId: principal.tenantId!,
                idempotencyKey,
              },
            },
            include: { receipt: true },
          });
          if (existingPay) {
            const reqPaidAt = request.body.paidAt ? new Date(request.body.paidAt).getTime() : null;
            if (
              existingPay.invoiceId !== inv.id ||
              !new Decimal(existingPay.amount.toString()).equals(amt) ||
              existingPay.method !== request.body.method ||
              (existingPay.reference ?? null) !== (request.body.reference ?? null) ||
              (existingPay.notes ?? null) !== (request.body.notes ?? null) ||
              (reqPaidAt !== null && existingPay.paidAt.getTime() !== reqPaidAt)
            ) {
              throw new ConflictError(
                'Idempotency-Key was already used for a different payment request',
                'IDEMPOTENCY_KEY_MISMATCH',
              );
            }
            return { payment: existingPay, receipt: existingPay.receipt, invoice: inv, replayed: true };
          }
        }

        if (inv.status !== 'ISSUED' && inv.status !== 'PARTIALLY_PAID') {
          throw new ConflictError(`Cannot record payment for invoice in status ${inv.status}`);
        }

        const total = new Decimal(inv.totalAmount.toString());
        const currentPaid = new Decimal(inv.paidAmount.toString());
        const outstanding = total.minus(currentPaid);
        if (amt.gt(outstanding)) {
          throw new ValidationError(`Payment exceeds outstanding balance (${roundMoney(outstanding)})`);
        }

        const payment = await tx.payment.create({
          data: {
            tenantId: principal.tenantId!,
            invoiceId: inv.id,
            amount: roundMoney(amt),
            method: request.body.method,
            status: 'SUCCESS',
            reference: request.body.reference ?? null,
            notes: request.body.notes ?? null,
            paidAt: request.body.paidAt ? new Date(request.body.paidAt) : new Date(),
            recordedByUserId: principal.userId,
            idempotencyKey: idempotencyKey ?? null,
          },
        });

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${principal.tenantId!}:receipt_number`}))`;
        const receiptCount = await tx.receipt.count({ where: { tenantId: principal.tenantId! } });
        const receiptNumber = `RCPT-${String(receiptCount + 1).padStart(4, '0')}`;
        const receipt = await tx.receipt.create({
          data: {
            tenantId: principal.tenantId!,
            receiptNumber,
            invoiceId: inv.id,
            paymentId: payment.id,
            amount: roundMoney(amt),
            currency: inv.currency,
          },
        });

        const nextPaid = currentPaid.plus(amt);
        const nextStatus = nextPaid.gte(total) ? 'PAID' : 'PARTIALLY_PAID';

        const updatedInvoice = await tx.invoice.update({
          where: { id: inv.id },
          data: { paidAmount: roundMoney(nextPaid), status: nextStatus },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'CUSTOMER_PAYMENT_RECORDED',
            resourceType: 'invoice',
            resourceId: inv.id,
            metadata: { amount: roundMoney(amt), receiptNumber, nextStatus },
          },
          tx,
        );

        return { payment, receipt, invoice: updatedInvoice, replayed: false };
      });

      return reply.status(result.replayed ? 200 : 201).send({
        data: result,
        meta: { requestId: request.id },
      });
    },
  );

  r.post(
    '/payments/:paymentId/reverse',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Payments'],
        summary: 'Reverse/refund a recorded payment (audited; Owner/authorized only)',
        security: [{ bearerAuth: [] }],
        params: z.object({ paymentId: z.string().uuid() }),
        body: z.object({ reason: z.string().min(3).max(300) }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'payments.reverse');

      const reversed = await withTenantDb(principal.tenantId, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM payments WHERE id = ${request.params.paymentId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const pay = await tx.payment.findFirst({
          where: { id: request.params.paymentId, tenantId: principal.tenantId! },
        });
        if (!pay) throw new NotFoundError('Payment not found');
        if (pay.status !== 'SUCCESS') throw new ConflictError('Only SUCCESS payments can be reversed');

        await tx.$executeRaw`SELECT 1 FROM invoices WHERE id = ${pay.invoiceId}::uuid FOR UPDATE`;
        const inv = await tx.invoice.findFirstOrThrow({
          where: { id: pay.invoiceId, tenantId: principal.tenantId! },
        });

        const updatedPay = await tx.payment.update({
          where: { id: pay.id },
          data: { status: 'REVERSED', reversedAt: new Date(), reversalReason: request.body.reason },
        });

        const nextPaid = Decimal.max(
          0,
          new Decimal(inv.paidAmount.toString()).minus(pay.amount.toString()),
        );
        const nextStatus = nextPaid.lte(0) ? 'ISSUED' : 'PARTIALLY_PAID';

        await tx.invoice.update({
          where: { id: inv.id },
          data: { paidAmount: roundMoney(nextPaid), status: nextStatus },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'CUSTOMER_PAYMENT_REVERSED',
            resourceType: 'payment',
            resourceId: pay.id,
            metadata: { reason: request.body.reason, amount: pay.amount.toString() },
          },
          tx,
        );

        return updatedPay;
      });

      return reply.status(200).send({ data: reversed, meta: { requestId: request.id } });
    },
  );
}
