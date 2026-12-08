import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/server/app/app.js';
import { prisma } from '../../src/server/foundation/database/prisma.js';

describe('Phase 1D Pricing Engine, Immutable Quotations & Version-Locked Approvals', () => {
  let app: FastifyInstance | undefined;
  let ownerToken: string;
  let supToken: string;
  let tenantId: string;
  let inspectionId: string;
  let tempAppointmentId: string;
  const createdQuotationIds: string[] = [];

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

    const cust = await prisma.customer.findFirstOrThrow({ where: { tenantId } });
    const site = await prisma.customerSite.findFirstOrThrow({ where: { tenantId, customerId: cust.id } });
    const areaSvc = await prisma.service.findFirstOrThrow({ where: { tenantId, measurementType: 'AREA' } });

    // Create self-contained appointment + inspection + 12 ft x 10 ft = 120 sq_ft measurement
    const start = new Date(Date.now() + 140 * 3600_000).toISOString();
    const end = new Date(Date.now() + 141 * 3600_000).toISOString();
    const aptRes = await app.inject({
      method: 'POST',
      url: '/api/v1/appointments',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        customerId: cust.id,
        siteId: site.id,
        scheduledStart: start,
        scheduledEnd: end,
        autoAssign: false,
        confirmImmediately: false,
      },
    });
    tempAppointmentId = aptRes.json().data.id as string;

    const inspRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inspections',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { appointmentId: tempAppointmentId },
    });
    inspectionId = inspRes.json().data.id as string;

    const roomRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${inspectionId}/rooms`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: 'Test Living Room' },
    });
    const roomId = roomRes.json().data.id as string;

    const measRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${inspectionId}/measurements`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        roomId,
        measurementType: 'AREA',
        inputUnit: 'ft',
        length: 12,
        breadth: 10,
      },
    });
    const measurementId = measRes.json().data.id as string;

    const putSvcRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/inspections/${inspectionId}/services`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        selections: [{ roomId, serviceId: areaSvc.id, measurementId }],
      },
    });
    expect(putSvcRes.statusCode).toBe(200);
  });

  afterAll(async () => {
    try {
      for (const id of createdQuotationIds) {
        await prisma.quotation.delete({ where: { id } }).catch(() => undefined);
      }
      if (inspectionId) {
        await prisma.inspection.delete({ where: { id: inspectionId } }).catch(() => undefined);
      }
      if (tempAppointmentId) {
        await prisma.appointment.delete({ where: { id: tempAppointmentId } }).catch(() => undefined);
      }
      if (app) {
        await app.close();
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('creates quote from inspection, locks v1 on send, rejects superseded v1 approval after v2 send', async () => {
    // 1. Create quotation from 120 sq_ft inspection (120 * 18 = 2160.00 + 18% = 2548.80)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/quotations',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { inspectionId, discountPercent: '0' },
    });
    expect(createRes.statusCode).toBe(201);
    const quote = createRes.json().data;
    createdQuotationIds.push(quote.id);
    expect(quote.versions[0].subtotalAmount).toBe('2160');
    expect(quote.versions[0].taxAmount).toBe('388.8');
    expect(quote.versions[0].totalAmount).toBe('2548.8');

    // 2. Send v1 -> locks v1 and yields /q/:token1
    const sendV1 = await app.inject({
      method: 'POST',
      url: `/api/v1/quotations/${quote.id}/send`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(sendV1.statusCode).toBe(200);
    const token1 = (sendV1.json().data.publicPath as string).replace('/q/', '');

    // 3. Editing locked v1 must fail (409)
    const editLocked = await app.inject({
      method: 'PATCH',
      url: `/api/v1/quotations/${quote.id}/draft`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        lines: [{ serviceName: 'Tamper Attempt', quantity: 1, unit: 'unit', unitRate: 100 }],
      },
    });
    expect(editLocked.statusCode).toBe(409);

    // 4. Create v2 revision and send v2 -> yields /q/:token2
    const revRes = await app.inject({
      method: 'POST',
      url: `/api/v1/quotations/${quote.id}/revisions`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(revRes.statusCode).toBe(201);
    expect(revRes.json().data.versionNumber).toBe(2);
    const v2VersionId = revRes.json().data.id as string;

    const sendV2 = await app.inject({
      method: 'POST',
      url: `/api/v1/quotations/${quote.id}/send`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(sendV2.statusCode).toBe(200);
    const token2 = (sendV2.json().data.publicPath as string).replace('/q/', '');

    // 5. Approving superseded v1 must be rejected (409)
    const approveOld = await app.inject({
      method: 'POST',
      url: `/api/v1/public/quotes/${token1}/decision`,
      payload: { decision: 'CUSTOMER_APPROVED' },
    });
    expect(approveOld.statusCode).toBe(409);
    expect(approveOld.json().error.code).toBe('SUPERSEDED_QUOTATION_VERSION');

    // 6. Approving current v2 succeeds with preferred service date
    const expectedPreferredDate = new Date(Date.now() + 5 * 24 * 3600_000).toISOString();
    const approveV2 = await app.inject({
      method: 'POST',
      url: `/api/v1/public/quotes/${token2}/decision`,
      payload: {
        decision: 'CUSTOMER_APPROVED',
        preferredServiceDate: expectedPreferredDate,
        comments: 'Morning preferred',
      },
    });
    expect(approveV2.statusCode).toBe(200);
    expect(approveV2.json().data.decision.decision).toBe('CUSTOMER_APPROVED');

    const readBack = await app.inject({
      method: 'GET',
      url: `/api/v1/quotations/${quote.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(readBack.statusCode).toBe(200);
    const savedDecision = readBack.json().data.decisions?.[0];
    expect(savedDecision?.decision).toBe('CUSTOMER_APPROVED');
    expect(savedDecision?.quotationVersionId).toBe(v2VersionId);
    expect(savedDecision?.comments).toBe('Morning preferred');
    expect(savedDecision?.preferredServiceDate).toBe(expectedPreferredDate);
  });

  it('blocks supervisor from creating/sending quotes without quotations.write permission', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/quotations',
      headers: { authorization: `Bearer ${supToken}` },
      payload: { inspectionId },
    });
    expect(res.statusCode).toBe(403);

    const ownerDraft = await app.inject({
      method: 'POST',
      url: '/api/v1/quotations',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { inspectionId },
    });
    expect(ownerDraft.statusCode).toBe(201);
    const draftId = ownerDraft.json().data.id as string;
    createdQuotationIds.push(draftId);

    const supSendRes = await app.inject({
      method: 'POST',
      url: `/api/v1/quotations/${draftId}/send`,
      headers: { authorization: `Bearer ${supToken}` },
    });
    expect(supSendRes.statusCode).toBe(403);

    const afterGet = await app.inject({
      method: 'GET',
      url: `/api/v1/quotations/${draftId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(afterGet.statusCode).toBe(200);
    expect(afterGet.json().data.status).toBe('DRAFT');
  });
});
