import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma } from '@prisma/client';
import { prisma } from '../database/prisma.js';
import { ForbiddenError } from '../errors/app-error.js';

export interface RequestPrincipal {
  userId: string;
  sessionId: string;
  email: string;
  fullName: string;
  platformRole: 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT' | null;
  tenantId: string | null;
  tenantRoleCode: string | null;
  permissions: Set<string>;
}

const principalStorage = new AsyncLocalStorage<RequestPrincipal>();

export function runWithPrincipal<T>(principal: RequestPrincipal, fn: () => T): T {
  return principalStorage.run(principal, fn);
}

export function getCurrentPrincipal(): RequestPrincipal | undefined {
  return principalStorage.getStore();
}

export function requireTenantContext(): { tenantId: string; principal: RequestPrincipal } {
  const principal = principalStorage.getStore();
  if (!principal || !principal.tenantId) {
    throw new ForbiddenError('Tenant context is required for this operation', 'TENANT_CONTEXT_REQUIRED');
  }
  return { tenantId: principal.tenantId, principal };
}

/**
 * Executes a database unit-of-work with PostgreSQL Row-Level Security (RLS)
 * scoped strictly to the given tenantId for the duration of the transaction.
 */
export async function withTenantDb<T>(
  tenantId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE fieldo_tenant_user`);
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'false', true), set_config('app.current_tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });
}

/**
 * Executes a database unit-of-work with RLS bypass enabled ONLY for explicitly
 * authorized platform-level or pre-auth lookup operations.
 */
export async function withPlatformBypassDb<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'true', true)`;
    return fn(tx);
  });
}
