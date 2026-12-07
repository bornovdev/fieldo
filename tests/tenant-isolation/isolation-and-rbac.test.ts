import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/server/app/app.js';
import { prisma } from '../../src/server/foundation/database/prisma.js';
import { withTenantDb } from '../../src/server/foundation/tenancy/tenant-context.js';

describe('Phase 1A Auth, RBAC & Tenant Isolation', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    try {
      await app.close();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('enforces RBAC: Owner accesses /staff and /audit-logs while Supervisor is blocked (403)', async () => {
    const ownerLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'arjun@sparklecare.local', password: 'Fieldo@2026', clientType: 'WEB' },
    });
    expect(ownerLogin.statusCode).toBe(200);
    const ownerToken = ownerLogin.json().data.accessToken as string;

    const ownerStaffRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(ownerStaffRes.statusCode).toBe(200);
    expect(ownerStaffRes.json().data.length).toBeGreaterThanOrEqual(2);

    const ownerAuditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(ownerAuditRes.statusCode).toBe(200);

    const supLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'ramesh@sparklecare.local', password: 'Fieldo@2026', clientType: 'MOBILE' },
    });
    expect(supLogin.statusCode).toBe(200);
    const supData = supLogin.json().data;
    expect(supData.activeTenant.roleCode).toBe('SUPERVISOR');

    const supStaffRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff',
      headers: { authorization: `Bearer ${supData.accessToken}` },
    });
    expect(supStaffRes.statusCode).toBe(403);

    const supAuditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs',
      headers: { authorization: `Bearer ${supData.accessToken}` },
    });
    expect(supAuditRes.statusCode).toBe(403);

    const supPlatformRes = await app.inject({
      method: 'GET',
      url: '/api/v1/platform/tenants',
      headers: { authorization: `Bearer ${supData.accessToken}` },
    });
    expect(supPlatformRes.statusCode).toBe(403);
  });

  it('rotates mobile refresh token and revokes family on token reuse', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'ramesh@sparklecare.local', password: 'Fieldo@2026', clientType: 'MOBILE' },
    });
    expect(loginRes.statusCode).toBe(200);
    const refresh1 = loginRes.json().data.refreshToken as string;

    const refreshRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: refresh1 },
    });
    expect(refreshRes.statusCode).toBe(200);
    const refresh2 = refreshRes.json().data.refreshToken as string;
    const rotatedAccess = refreshRes.json().data.accessToken as string;
    expect(refresh2).toBeTruthy();
    expect(refresh2).not.toBe(refresh1);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${rotatedAccess}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().data.user.email).toBe('ramesh@sparklecare.local');

    // Reusing refresh1 must fail and revoke refresh2's family
    const reuseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: refresh1 },
    });
    expect(reuseRes.statusCode).toBe(401);
    expect(reuseRes.json().error.code).toBe('REFRESH_TOKEN_REUSED');

    const afterRevokeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: refresh2 },
    });
    expect(afterRevokeRes.statusCode).toBe(401);
  });

  it('enforces PostgreSQL RLS isolation between tenants', async () => {
    const tenantA = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'sparkle-care-kochi' } });
    const fakeTenantBId = '00000000-0000-0000-0000-000000000999';

    const rowsAsA = await withTenantDb(tenantA.id, (tx) => tx.tenantSettings.findMany());
    expect(rowsAsA.length).toBe(1);
    expect(rowsAsA[0]?.tenantId).toBe(tenantA.id);

    const rowsAsB = await withTenantDb(fakeTenantBId, (tx) => tx.tenantSettings.findMany());
    expect(rowsAsB.length).toBe(0);

    let otherTenant = await prisma.tenant.findFirst({
      where: { id: { not: tenantA.id }, settings: { isNot: null } },
    });
    let createdOtherTenantId: string | null = null;
    if (!otherTenant) {
      otherTenant = await prisma.tenant.create({
        data: {
          name: 'RLS Second Tenant',
          slug: `rls-second-${Date.now()}`,
          status: 'ACTIVE',
          settings: {
            create: {
              businessDisplayName: 'RLS Second Tenant',
            },
          },
        },
      });
      createdOtherTenantId = otherTenant.id;
    }

    try {
      const rowsAsOther = await withTenantDb(otherTenant.id, (tx) => tx.tenantSettings.findMany());
      expect(rowsAsOther.length).toBeGreaterThanOrEqual(1);
      expect(rowsAsOther.every((r) => r.tenantId === otherTenant!.id)).toBe(true);
      expect(rowsAsOther.some((r) => r.tenantId === tenantA.id)).toBe(false);
    } finally {
      if (createdOtherTenantId) {
        await prisma.tenant.delete({ where: { id: createdOtherTenantId } }).catch(() => undefined);
      }
    }
  });

  it('allows PLATFORM_ADMIN to inspect tenant usage and billing rules', async () => {
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'platform.admin@fieldo.local', password: 'Fieldo@2026', clientType: 'WEB' },
    });
    expect(adminLogin.statusCode).toBe(200);
    const token = adminLogin.json().data.accessToken as string;

    const usageRes = await app.inject({
      method: 'GET',
      url: '/api/v1/platform/usage',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(usageRes.statusCode).toBe(200);
    const tenants = usageRes.json().data.tenants as Array<{ tenantSlug: string }>;
    expect(tenants.some((t) => t.tenantSlug === 'sparkle-care-kochi')).toBe(true);
  });
});
