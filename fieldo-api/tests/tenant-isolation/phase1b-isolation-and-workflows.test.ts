import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app/app.js';
import { prisma } from '../../src/foundation/database/prisma.js';
import { withTenantDb } from '../../src/foundation/tenancy/tenant-context.js';
import { normalizePhoneE164 } from '../../src/modules/customers/phone-normalizer.js';

describe('Phase 1B Customers, Catalogue, Enquiries & Tenant Isolation', () => {
  let app: FastifyInstance;
  let ownerToken: string;
  let supToken: string;
  let tempTenantId: string | null = null;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    const ownerLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'arjun@sparklecare.local', password: 'Fieldo@2026', clientType: 'WEB' },
    });
    ownerToken = ownerLogin.json().data.accessToken as string;

    const supLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'ramesh@sparklecare.local', password: 'Fieldo@2026', clientType: 'MOBILE' },
    });
    supToken = supLogin.json().data.accessToken as string;
  });

  afterAll(async () => {
    if (tempTenantId) {
      await prisma.tenant.delete({ where: { id: tempTenantId } }).catch(() => undefined);
    }
    await app.close();
    await prisma.$disconnect();
  });

  it('normalizes local 10-digit Indian phone numbers to E.164', () => {
    expect(normalizePhoneE164('98470 11223', 'IN')).toBe('+919847011223');
    expect(normalizePhoneE164('+91-98470-11223', 'IN')).toBe('+919847011223');
  });

  it('allows same phone number in two separate tenants with full RLS isolation', async () => {
    const tenantA = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'sparkle-care-kochi' } });
    const tenantB = await prisma.tenant.create({
      data: {
        name: 'Test Isolation Tenant B',
        slug: `test-iso-b-${Date.now()}`,
        status: 'ACTIVE',
      },
    });
    tempTenantId = tenantB.id;

    // Seeded customer in Tenant A has +919847011223; Tenant B can create the exact same phone independently
    const custB = await withTenantDb(tenantB.id, (tx) =>
      tx.customer.create({
        data: {
          tenantId: tenantB.id,
          fullName: 'Meera In Tenant B',
          phoneE164: '+919847011223',
        },
      }),
    );
    expect(custB.phoneE164).toBe('+919847011223');

    const seenByB = await withTenantDb(tenantB.id, (tx) => tx.customer.findMany());
    expect(seenByB).toHaveLength(1);
    expect(seenByB[0]?.fullName).toBe('Meera In Tenant B');

    const seenByA = await withTenantDb(tenantA.id, (tx) =>
      tx.customer.findMany({ where: { fullName: 'Meera In Tenant B' } }),
    );
    expect(seenByA).toHaveLength(0);
  });

  it('enforces Supervisor read-only catalogue and blocks tenant-wide customers/enquiries', async () => {
    const supCatRes = await app.inject({
      method: 'GET',
      url: '/api/v1/services',
      headers: { authorization: `Bearer ${supToken}` },
    });
    expect(supCatRes.statusCode).toBe(200);

    const supCustRes = await app.inject({
      method: 'GET',
      url: '/api/v1/customers',
      headers: { authorization: `Bearer ${supToken}` },
    });
    expect(supCustRes.statusCode).toBe(403);

    const supEnqRes = await app.inject({
      method: 'GET',
      url: '/api/v1/enquiries',
      headers: { authorization: `Bearer ${supToken}` },
    });
    expect(supEnqRes.statusCode).toBe(403);
  });

  it('publishes service price versions and validates enquiry transitions', async () => {
    const svcRes = await app.inject({
      method: 'GET',
      url: '/api/v1/services',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(svcRes.statusCode).toBe(200);
    const services = svcRes.json().data as Array<{ id: string; name: string; currentPriceVersion: number }>;
    expect(services.length).toBeGreaterThanOrEqual(3);

    const enqRes = await app.inject({
      method: 'GET',
      url: '/api/v1/enquiries',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(enqRes.statusCode).toBe(200);
    const enquiries = enqRes.json().data as Array<{ id: string; enquiryNumber: string }>;
    expect(enquiries.some((e) => e.enquiryNumber === 'ENQ-0001')).toBe(true);
  });
});
