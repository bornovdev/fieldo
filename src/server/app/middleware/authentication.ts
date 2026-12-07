import type { FastifyReply, FastifyRequest } from 'fastify';
import { UnauthorizedError, ForbiddenError } from '../../foundation/errors/app-error.js';
import { verifyAccessToken } from '../../foundation/security/tokens.js';
import {
  withPlatformBypassDb,
  type RequestPrincipal,
} from '../../foundation/tenancy/tenant-context.js';

declare module 'fastify' {
  interface FastifyRequest {
    principal?: RequestPrincipal;
  }
}

export async function authenticateRequest(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const authHeader = request.headers.authorization;
  if (!authHeader || !/^Bearer\s+/i.test(authHeader)) {
    throw new UnauthorizedError('Missing or invalid Authorization header', 'MISSING_TOKEN');
  }

  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  let claims;
  try {
    claims = await verifyAccessToken(token);
  } catch {
    throw new UnauthorizedError('Access token is invalid or expired', 'INVALID_TOKEN');
  }

  const principal = await withPlatformBypassDb(async (tx) => {
    const session = await tx.userSession.findUnique({
      where: { id: claims.sid },
      include: {
        user: {
          include: {
            memberships: {
              where: { isActive: true },
              include: {
                tenant: true,
                role: {
                  include: {
                    rolePermissions: {
                      include: { permission: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!session || session.revokedAt !== null || session.expiresAt <= new Date()) {
      throw new UnauthorizedError('Session expired or revoked', 'SESSION_REVOKED');
    }

    if (!session.user.isActive) {
      throw new UnauthorizedError('User account is deactivated', 'USER_DEACTIVATED');
    }

    const activeTenantId = claims.tid ?? session.activeTenantId;
    let tenantRoleCode: string | null = null;
    const permissions = new Set<string>();

    if (activeTenantId) {
      const membership = session.user.memberships.find((m) => m.tenantId === activeTenantId);
      if (!membership) {
        // Check active support grant for platform support
        if (session.user.platformRole) {
          const grant = await tx.platformSupportGrant.findFirst({
            where: {
              tenantId: activeTenantId,
              grantedToUserId: session.user.id,
              revokedAt: null,
              expiresAt: { gt: new Date() },
            },
          });
          if (!grant && session.user.platformRole !== 'PLATFORM_ADMIN') {
            throw new ForbiddenError('No active membership or support grant for tenant', 'TENANT_ACCESS_DENIED');
          }
          if (session.user.platformRole !== 'PLATFORM_ADMIN') {
            const targetTenant = await tx.tenant.findUnique({
              where: { id: activeTenantId },
              select: { status: true },
            });
            if (!targetTenant || targetTenant.status !== 'ACTIVE') {
              throw new ForbiddenError('Tenant account is not active', 'TENANT_INACTIVE');
            }
          }
        } else {
          throw new ForbiddenError('User does not belong to active tenant', 'TENANT_ACCESS_DENIED');
        }
      } else {
        if (membership.tenant.status !== 'ACTIVE') {
          throw new ForbiddenError('Tenant account is not active', 'TENANT_INACTIVE');
        }
        tenantRoleCode = membership.role.code;
        for (const rp of membership.role.rolePermissions) {
          permissions.add(rp.permission.code);
        }
        for (const extra of membership.extraPermissions) {
          permissions.add(extra);
        }
        for (const revoked of membership.revokedPermissions) {
          permissions.delete(revoked);
        }
      }
    }

    return {
      userId: session.user.id,
      sessionId: session.id,
      email: session.user.email,
      fullName: session.user.fullName,
      platformRole: session.user.platformRole,
      tenantId: activeTenantId,
      tenantRoleCode,
      permissions,
    } satisfies RequestPrincipal;
  });

  request.principal = principal;
}

export function requirePrincipal(request: FastifyRequest): RequestPrincipal {
  if (!request.principal) {
    throw new UnauthorizedError('Authentication required');
  }
  return request.principal;
}
