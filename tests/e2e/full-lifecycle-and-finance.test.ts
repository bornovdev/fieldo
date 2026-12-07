import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/server/app/app.js';
import { prisma } from '../../src/server/foundation/database/prisma.js';

describe('Phase 1E End-to-End Execution, Partial Idempotent Payments, Receipts, Feedback & Platform Metering', () => {
  let app: FastifyInstance;
  let ownerToken: string;
  let supToken: string;
  let platformToken: string;
  let tenantId: string;
  let rameshStaffId: string;
  let cleanupCustomerId: string | null = null;
  let cleanupAppointmentId: string | null = null;
  let cleanupInspectionId: string | null = null;
  let cleanupQuotationId: string | null = null;
  let cleanupBookingId: string | null = null;
  let cleanupJobId: string | null = null;
  let cleanupInvoiceId: string | null = null;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    const ownerLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'arjun@sparklecare.local', password: 'Fieldo@2026', clientType: 'WEB' },
    });
    ownerToken = ownerLogin.json().data.accessToken as string;
    tenantId = ownerLogin.json().data.activeTenant.id as string;

    const supLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'ramesh@sparklecare.local', password: 'Fieldo@2026', clientType: 'MOBILE' },
    });
    supToken = supLogin.json().data.accessToken as string;

    const platLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'platform.admin@fieldo.local', password: 'Fieldo@2026', clientType: 'WEB' },
    });
    platformToken = platLogin.json().data.accessToken as string;

    const supUser = await prisma.user.findUniqueOrThrow({ where: { email: 'ramesh@sparklecare.local' } });
    const tu = await prisma.tenantUser.findUniqueOrThrow({
      where: { tenantId_userId: { tenantId, userId: supUser.id } },
    });
    rameshStaffId = tu.id;
  });

  afterAll(async () => {
    try {
      if (cleanupInvoiceId) {
        await prisma.receipt.deleteMany({ where: { invoiceId: cleanupInvoiceId } }).catch(() => undefined);
        await prisma.payment.deleteMany({ where: { invoiceId: cleanupInvoiceId } }).catch(() => undefined);
        await prisma.invoice.delete({ where: { id: cleanupInvoiceId } }).catch(() => undefined);
      }
      if (cleanupJobId) {
        await prisma.feedback.deleteMany({ where: { jobId: cleanupJobId } }).catch(() => undefined);
        await prisma.serviceJob.delete({ where: { id: cleanupJobId } }).catch(() => undefined);
      }
      if (cleanupBookingId) {
        await prisma.serviceBooking.delete({ where: { id: cleanupBookingId } }).catch(() => undefined);
      }
      if (cleanupQuotationId) {
        await prisma.quotation.delete({ where: { id: cleanupQuotationId } }).catch(() => undefined);
      }
      if (cleanupInspectionId) {
        await prisma.inspection.delete({ where: { id: cleanupInspectionId } }).catch(() => undefined);
      }
      if (cleanupAppointmentId) {
        await prisma.appointment.delete({ where: { id: cleanupAppointmentId } }).catch(() => undefined);
      }
      if (cleanupCustomerId) {
        await prisma.customer.delete({ where: { id: cleanupCustomerId } }).catch(() => undefined);
      }
    } finally {
      await app.close();
      await prisma.$disconnect();
    }
  });

  it(
    'executes complete lifecycle and verifies idempotent partial payments, supervisor boundaries & platform usage metering',
    { timeout: 90000 },
    async () => {
    // 1. Create Customer + Site
    const custRes = await app.inject({
      method: 'POST',
      url: '/api/v1/customers',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        fullName: 'E2E Test Customer',
        phone: `+91999${String(Date.now()).slice(-7)}`,
        site: {
          label: 'Happy Homes E2E',
          propertyType: '2 BHK',
          addressLine1: '101 MG Road',
          city: 'Vyttila, Kochi',
        },
      },
    });
    expect(custRes.statusCode).toBe(201);
    const customerId = custRes.json().data.id as string;
    const siteId = custRes.json().data.sites[0].id as string;
    cleanupCustomerId = customerId;

    const periodStart = new Date(Date.now() - 60_000).toISOString();
    const baseUsageRes = await app.inject({
      method: 'GET',
      url: `/api/v1/platform/usage?from=${encodeURIComponent(periodStart)}&to=${encodeURIComponent(
        new Date(Date.now() + 60 * 60_000).toISOString(),
      )}`,
      headers: { authorization: `Bearer ${platformToken}` },
    });
    expect(baseUsageRes.statusCode).toBe(200);
    const baseRow = (baseUsageRes.json().data.tenants as Array<{
      tenantId: string;
      usage: { servicesTakenCount: number; appointmentsCount: number; customerInvoicesCount: number };
    }>).find((t) => t.tenantId === tenantId);
    const baseServices = baseRow?.usage.servicesTakenCount ?? 0;
    const baseAppointments = baseRow?.usage.appointmentsCount ?? 0;
    const baseInvoices = baseRow?.usage.customerInvoicesCount ?? 0;

    // 2. Book inspection appointment
    const aptStart = new Date(Date.now() + 200 * 3600_000).toISOString();
    const aptEnd = new Date(Date.now() + 201 * 3600_000).toISOString();
    const aptRes = await app.inject({
      method: 'POST',
      url: '/api/v1/appointments',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        customerId,
        siteId,
        scheduledStart: aptStart,
        scheduledEnd: aptEnd,
        assignedSupervisorId: rameshStaffId,
        confirmImmediately: true,
      },
    });
    expect(aptRes.statusCode).toBe(201);
    cleanupAppointmentId = aptRes.json().data.id as string;

    // 3. Supervisor arrives & captures 10 x 10 = 100 sq_ft
    const arriveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/appointments/${cleanupAppointmentId}/arrive`,
      headers: { authorization: `Bearer ${supToken}` },
    });
    cleanupInspectionId = arriveRes.json().data.inspection.id as string;

    const rmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${cleanupInspectionId}/rooms`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: { name: 'Hall' },
    });
    const roomId = rmRes.json().data.id as string;

    const mRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${cleanupInspectionId}/measurements`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: { roomId, measurementType: 'AREA', inputUnit: 'ft', length: 10, breadth: 10 },
    });
    const measurementId = mRes.json().data.id as string;

    const areaSvc = await prisma.service.findFirstOrThrow({
      where: { tenantId, measurementType: 'AREA', defaultRate: '18.00', taxRatePercent: '18.00' },
    });
    await app.inject({
      method: 'PUT',
      url: `/api/v1/inspections/${cleanupInspectionId}/services`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: { selections: [{ roomId, serviceId: areaSvc.id, measurementId }] },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${cleanupInspectionId}/submit`,
      headers: { authorization: `Bearer ${supToken}` },
    });

    // 4. Generate & Send Quotation (100 * 18 = 1800 + 18% = 2124.00)
    const qtRes = await app.inject({
      method: 'POST',
      url: '/api/v1/quotations',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { inspectionId: cleanupInspectionId },
    });
    expect(qtRes.statusCode).toBe(201);
    cleanupQuotationId = qtRes.json().data.id as string;

    const sendRes = await app.inject({
      method: 'POST',
      url: `/api/v1/quotations/${cleanupQuotationId}/send`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const token = (sendRes.json().data.publicPath as string).replace('/q/', '');

    // 5. Attempting booking BEFORE customer approval must fail (409)
    const earlyBook = await app.inject({
      method: 'POST',
      url: '/api/v1/service-bookings',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { quotationId: cleanupQuotationId },
    });
    expect(earlyBook.statusCode).toBe(409);

    // 6. Customer approves quote
    const custDecision = await app.inject({
      method: 'POST',
      url: `/api/v1/public/quotes/${token}/decision`,
      payload: {
        decision: 'CUSTOMER_APPROVED',
        preferredServiceDate: new Date(Date.now() + 240 * 3600_000).toISOString(),
      },
    });
    expect(custDecision.statusCode).toBe(200);

    // 7. Create Booking & Confirm Date -> Job
    const bkgRes = await app.inject({
      method: 'POST',
      url: '/api/v1/service-bookings',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { quotationId: cleanupQuotationId },
    });
    expect(bkgRes.statusCode).toBe(201);
    cleanupBookingId = bkgRes.json().data.id as string;

    const jobStart = new Date(Date.now() + 240 * 3600_000).toISOString();
    const jobEnd = new Date(Date.now() + 243 * 3600_000).toISOString();
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/service-bookings/${cleanupBookingId}/confirm-date`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { scheduledStart: jobStart, scheduledEnd: jobEnd, assignedSupervisorId: rameshStaffId },
    });
    expect(confirmRes.statusCode).toBe(201);
    const job = confirmRes.json().data;
    cleanupJobId = job.id as string;

    // 8. Supervisor starts job, completes checklist & completes job
    const startJobRes = await app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${cleanupJobId}/start`,
      headers: { authorization: `Bearer ${supToken}` },
    });
    expect(startJobRes.statusCode).toBe(200);

    await app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${cleanupJobId}/checklist-results`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: {
        items: (job.checklistResults as Array<{ id: string }>).map((c) => ({
          id: c.id,
          isCompleted: true,
        })),
      },
    });

    const completeJobRes = await app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${cleanupJobId}/complete`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: { completionNotes: 'All rooms cleaned' },
    });
    expect(completeJobRes.statusCode).toBe(200);

    // 9. Generate & Issue Invoice
    const invCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/invoices',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { jobId: cleanupJobId },
    });
    expect(invCreate.statusCode).toBe(201);
    cleanupInvoiceId = invCreate.json().data.id as string;
    expect(invCreate.json().data.totalAmount).toBe('2124');

    const invIssue = await app.inject({
      method: 'POST',
      url: `/api/v1/invoices/${cleanupInvoiceId}/issue`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(invIssue.statusCode).toBe(200);

    // Supervisor cannot record payment when disabled (403)
    const supPay = await app.inject({
      method: 'POST',
      url: `/api/v1/invoices/${cleanupInvoiceId}/payments`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: { amount: '500.00', method: 'CASH' },
    });
    expect(supPay.statusCode).toBe(403);

    // 10. Idempotent partial payment #1 (1000.00) + replay check
    const idempKey = `e2e-pay-1-${Date.now()}`;
    const pay1 = await app.inject({
      method: 'POST',
      url: `/api/v1/invoices/${cleanupInvoiceId}/payments`,
      headers: { authorization: `Bearer ${ownerToken}`, 'idempotency-key': idempKey },
      payload: { amount: '1000.00', method: 'UPI', reference: 'UPI-123' },
    });
    expect(pay1.statusCode).toBe(201);
    expect(pay1.json().data.invoice.status).toBe('PARTIALLY_PAID');

    const invBeforeReplayRes = await app.inject({
      method: 'GET',
      url: '/api/v1/invoices',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(invBeforeReplayRes.statusCode).toBe(200);
    const invBeforeReplay = (
      invBeforeReplayRes.json().data as Array<{
        id: string;
        payments: Array<{ id: string }>;
        receipts: Array<{ id: string }>;
      }>
    ).find((inv) => inv.id === cleanupInvoiceId);
    expect(invBeforeReplay).toBeDefined();
    const paymentIdsBefore = invBeforeReplay!.payments.map((p) => p.id);
    const receiptIdsBefore = invBeforeReplay!.receipts.map((r) => r.id);
    expect(paymentIdsBefore).toHaveLength(1);
    expect(receiptIdsBefore).toHaveLength(1);

    const pay1Replay = await app.inject({
      method: 'POST',
      url: `/api/v1/invoices/${cleanupInvoiceId}/payments`,
      headers: { authorization: `Bearer ${ownerToken}`, 'idempotency-key': idempKey },
      payload: { amount: '1000.00', method: 'UPI', reference: 'UPI-123' },
    });
    expect(pay1Replay.statusCode).toBe(200);
    expect(pay1Replay.json().data.replayed).toBe(true);

    const invAfterReplayRes = await app.inject({
      method: 'GET',
      url: '/api/v1/invoices',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(invAfterReplayRes.statusCode).toBe(200);
    const invAfterReplay = (
      invAfterReplayRes.json().data as Array<{
        id: string;
        payments: Array<{ id: string }>;
        receipts: Array<{ id: string }>;
      }>
    ).find((inv) => inv.id === cleanupInvoiceId);
    expect(invAfterReplay).toBeDefined();
    expect(invAfterReplay!.payments).toHaveLength(paymentIdsBefore.length);
    expect(invAfterReplay!.receipts).toHaveLength(receiptIdsBefore.length);
    expect(invAfterReplay!.payments.map((p) => p.id)).toEqual(paymentIdsBefore);
    expect(invAfterReplay!.receipts.map((r) => r.id)).toEqual(receiptIdsBefore);

    // 11. Partial payment #2 (1124.00) -> PAID
    const pay2 = await app.inject({
      method: 'POST',
      url: `/api/v1/invoices/${cleanupInvoiceId}/payments`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { amount: '1124.00', method: 'BANK_TRANSFER' },
    });
    expect(pay2.statusCode).toBe(201);
    expect(pay2.json().data.invoice.status).toBe('PAID');
    expect(pay2.json().data.receipt.receiptNumber).toMatch(/^RCPT-/);

    // 12. Feedback request & public submission
    const fbReq = await app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${cleanupJobId}/feedback-request`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(fbReq.statusCode).toBe(200);
    const fbToken = (fbReq.json().data.publicPath as string).replace('/f/', '');

    const fbSubmit = await app.inject({
      method: 'POST',
      url: `/api/v1/public/feedback/${fbToken}`,
      payload: { rating: 5, comments: 'Spotless!' },
    });
    expect(fbSubmit.statusCode).toBe(200);
    expect(fbSubmit.json().data.status).toBe('RECEIVED');

    // 13. Platform Admin Usage Metering reflects real completed job & issued customer invoice!
    const platUsage = await app.inject({
      method: 'GET',
      url: `/api/v1/platform/usage?from=${encodeURIComponent(periodStart)}&to=${encodeURIComponent(
        new Date(Date.now() + 60 * 60_000).toISOString(),
      )}`,
      headers: { authorization: `Bearer ${platformToken}` },
    });
    expect(platUsage.statusCode).toBe(200);
    const tenantUsageRow = (platUsage.json().data.tenants as Array<{
      tenantId: string;
      usage: { servicesTakenCount: number; appointmentsCount: number; customerInvoicesCount: number };
    }>).find((t) => t.tenantId === tenantId);
    expect(tenantUsageRow?.usage.servicesTakenCount).toBe(baseServices + 1);
    expect(tenantUsageRow?.usage.appointmentsCount).toBe(baseAppointments + 1);
    expect(tenantUsageRow?.usage.customerInvoicesCount).toBe(baseInvoices + 1);
  },
  );
});
