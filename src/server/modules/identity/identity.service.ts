import crypto from 'node:crypto';
import type { ClientType, DevicePlatform } from '@prisma/client';
import { getEnv } from '../../foundation/config/env.js';
import { ForbiddenError, UnauthorizedError, ValidationError } from '../../foundation/errors/app-error.js';
import { verifyPassword, hashPassword } from '../../foundation/security/password.js';
import {
  generateOpaqueToken,
  hashOpaqueToken,
  signAccessToken,
} from '../../foundation/security/tokens.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { withPlatformBypassDb, type RequestPrincipal } from '../../foundation/tenancy/tenant-context.js';
import { logger } from '../../foundation/observability/logger.js';

export interface LoginInput {
  email: string;
  password: string;
  tenantSlug?: string;
  clientType: ClientType;
  deviceId?: string;
  deviceName?: string;
  ipAddress?: string;
  userAgent?: string;
}

export async function loginUser(input: LoginInput) {
  const env = getEnv();
  const normalizedEmail = input.email.trim().toLowerCase();

  return withPlatformBypassDb(async (tx) => {
    const pre = await tx.user.findUnique({ where: { email: normalizedEmail }, select: { id: true } });
    if (pre) {
      await tx.$executeRaw`SELECT 1 FROM users WHERE id = ${pre.id}::uuid FOR UPDATE`;
    }
    const user = await tx.user.findUnique({
      where: { email: normalizedEmail },
      include: {
        memberships: {
          where: { isActive: true },
          include: {
            tenant: true,
            role: {
              include: {
                rolePermissions: { include: { permission: true } },
              },
            },
          },
        },
      },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const valid = await verifyPassword(user.passwordHash, input.password);
    if (!valid) {
      await recordAudit({
        tenantId: null,
        actorUserId: user.id,
        action: 'AUTH_LOGIN_FAILED',
        resourceType: 'user',
        resourceId: user.id,
        ipAddress: input.ipAddress,
      });
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const activeMemberships = user.memberships.filter((m) => m.tenant.status === 'ACTIVE');

    let selectedMembership = activeMemberships[0] ?? null;
    if (input.tenantSlug) {
      const matched = activeMemberships.find((m) => m.tenant.slug === input.tenantSlug);
      if (!matched) {
        throw new ForbiddenError('No active membership for requested tenant', 'TENANT_ACCESS_DENIED');
      }
      selectedMembership = matched;
    }

    if (!selectedMembership && !user.platformRole) {
      throw new ForbiddenError('Account has no active tenant access', 'NO_ACTIVE_TENANT');
    }

    const refreshToken = generateOpaqueToken(40);
    const refreshTokenHash = hashOpaqueToken(refreshToken);
    const tokenFamilyId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_SECONDS * 1000);

    const session = await tx.userSession.create({
      data: {
        userId: user.id,
        activeTenantId: selectedMembership?.tenantId ?? null,
        clientType: input.clientType,
        deviceId: input.deviceId ?? null,
        deviceName: input.deviceName ?? null,
        refreshTokenHash,
        tokenFamilyId,
        expiresAt,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
      },
    });

    await tx.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const accessToken = await signAccessToken({
      sub: user.id,
      sid: session.id,
      tid: selectedMembership?.tenantId ?? null,
      role: selectedMembership?.role.code ?? null,
      platformRole: user.platformRole,
    });

    await recordAudit(
      {
        tenantId: selectedMembership?.tenantId ?? null,
        actorUserId: user.id,
        action: 'AUTH_LOGIN_SUCCESS',
        resourceType: 'user_session',
        resourceId: session.id,
        metadata: { clientType: input.clientType },
        ipAddress: input.ipAddress,
      },
      tx,
    );

    const resolvedPermissions = new Set<string>();
    if (selectedMembership) {
      for (const rp of selectedMembership.role.rolePermissions) {
        resolvedPermissions.add(rp.permission.code);
      }
      for (const extra of selectedMembership.extraPermissions) resolvedPermissions.add(extra);
      for (const revoked of selectedMembership.revokedPermissions) resolvedPermissions.delete(revoked);
    }

    return {
      accessToken,
      refreshToken,
      expiresInSeconds: env.JWT_ACCESS_TTL_SECONDS,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        platformRole: user.platformRole,
      },
      activeTenant: selectedMembership
        ? {
            id: selectedMembership.tenant.id,
            name: selectedMembership.tenant.name,
            slug: selectedMembership.tenant.slug,
            currency: selectedMembership.tenant.defaultCurrency,
            timezone: selectedMembership.tenant.defaultTimezone,
            roleCode: selectedMembership.role.code,
            roleName: selectedMembership.role.name,
          }
        : null,
      memberships: activeMemberships.map((m) => ({
        tenantId: m.tenant.id,
        tenantName: m.tenant.name,
        tenantSlug: m.tenant.slug,
        roleCode: m.role.code,
      })),
      permissions: Array.from(resolvedPermissions),
    };
  });
}

export async function refreshSession(refreshToken: string, ipAddress?: string) {
  const env = getEnv();
  const incomingHash = hashOpaqueToken(refreshToken);

  const outcome = await withPlatformBypassDb(async (tx) => {
    const session = await tx.userSession.findFirst({
      where: { refreshTokenHash: incomingHash },
      include: {
        user: {
          include: {
            memberships: {
              where: { isActive: true },
              include: { tenant: true, role: true },
            },
          },
        },
      },
    });

    if (!session) {
      throw new UnauthorizedError('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    // Reuse detection: if session already revoked, return tokenFamilyId so we commit revocation outside rollback
    if (session.revokedAt !== null) {
      return { reusedTokenFamilyId: session.tokenFamilyId as string | null };
    }

    if (session.expiresAt <= new Date() || !session.user.isActive) {
      throw new UnauthorizedError('Refresh token expired', 'REFRESH_TOKEN_EXPIRED');
    }

    if (session.tokenFamilyId) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${session.tokenFamilyId}))`;
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`user_auth:${session.userId}`}))`;

    const freshSession = await tx.userSession.findUnique({ where: { id: session.id } });
    if (!freshSession || freshSession.revokedAt !== null) {
      return { reusedTokenFamilyId: session.tokenFamilyId as string | null };
    }
    if (freshSession.expiresAt <= new Date()) {
      throw new UnauthorizedError('Refresh token expired', 'REFRESH_TOKEN_EXPIRED');
    }

    const activeMembership = session.activeTenantId
      ? session.user.memberships.find(
          (m) => m.tenantId === session.activeTenantId && m.tenant.status === 'ACTIVE',
        ) ?? null
      : null;

    const nextRefreshToken = generateOpaqueToken(40);
    const nextRefreshHash = hashOpaqueToken(nextRefreshToken);
    const nextExpiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_SECONDS * 1000);

    // Rotate atomically: revoke current row only if still unrevoked and unexpired
    const rotatedRow = await tx.userSession.updateMany({
      where: { id: session.id, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { revokedAt: new Date(), revokedReason: 'ROTATED' },
    });
    if (rotatedRow.count === 0) {
      const postCheck = await tx.userSession.findUnique({
        where: { id: session.id },
        select: { revokedAt: true, expiresAt: true },
      });
      if (postCheck && postCheck.revokedAt === null && postCheck.expiresAt <= new Date()) {
        throw new UnauthorizedError('Refresh token expired', 'REFRESH_TOKEN_EXPIRED');
      }
      return { reusedTokenFamilyId: session.tokenFamilyId as string | null };
    }

    const newSession = await tx.userSession.create({
      data: {
        userId: session.userId,
        activeTenantId: activeMembership?.tenantId ?? null,
        clientType: session.clientType,
        deviceId: session.deviceId,
        deviceName: session.deviceName,
        refreshTokenHash: nextRefreshHash,
        tokenFamilyId: session.tokenFamilyId,
        expiresAt: nextExpiresAt,
        ipAddress: ipAddress ?? session.ipAddress,
        userAgent: session.userAgent,
      },
    });

    const accessToken = await signAccessToken({
      sub: session.userId,
      sid: newSession.id,
      tid: activeMembership?.tenantId ?? null,
      role: activeMembership?.role.code ?? null,
      platformRole: session.user.platformRole,
    });

    return {
      reusedTokenFamilyId: null as string | null,
      accessToken,
      refreshToken: nextRefreshToken,
      expiresInSeconds: env.JWT_ACCESS_TTL_SECONDS,
    };
  });

  if (outcome.reusedTokenFamilyId) {
    await withPlatformBypassDb(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${outcome.reusedTokenFamilyId!}))`;
      await tx.userSession.updateMany({
        where: { tokenFamilyId: outcome.reusedTokenFamilyId!, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'REFRESH_TOKEN_REUSE_DETECTED' },
      });
    });
    throw new UnauthorizedError('Session revoked due to token reuse', 'REFRESH_TOKEN_REUSED');
  }

  return {
    accessToken: outcome.accessToken!,
    refreshToken: outcome.refreshToken!,
    expiresInSeconds: outcome.expiresInSeconds!,
  };
}

export async function logoutSession(principal: {
  sessionId: string;
  userId: string;
  tenantId: string | null;
}) {
  await withPlatformBypassDb(async (tx) => {
    const current = await tx.userSession.findUnique({
      where: { id: principal.sessionId },
      select: { id: true, tokenFamilyId: true },
    });
    if (current?.tokenFamilyId) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${current.tokenFamilyId}))`;
      await tx.userSession.updateMany({
        where: { tokenFamilyId: current.tokenFamilyId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'USER_LOGOUT' },
      });
    } else {
      await tx.userSession.updateMany({
        where: { id: principal.sessionId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'USER_LOGOUT' },
      });
    }
    await recordAudit(
      {
        tenantId: principal.tenantId,
        actorUserId: principal.userId,
        action: 'AUTH_LOGOUT',
        resourceType: 'user_session',
        resourceId: principal.sessionId,
      },
      tx,
    );
  });
}

export async function logoutByRefreshToken(refreshToken: string): Promise<boolean> {
  const tokenHash = hashOpaqueToken(refreshToken);
  return withPlatformBypassDb(async (tx) => {
    const session = await tx.userSession.findFirst({
      where: { refreshTokenHash: tokenHash },
      select: { id: true, userId: true, activeTenantId: true, tokenFamilyId: true },
    });
    if (!session) return false;

    if (session.tokenFamilyId) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${session.tokenFamilyId}))`;
      await tx.userSession.updateMany({
        where: { tokenFamilyId: session.tokenFamilyId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'USER_LOGOUT' },
      });
    } else {
      await tx.userSession.updateMany({
        where: { id: session.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'USER_LOGOUT' },
      });
    }

    await recordAudit(
      {
        tenantId: session.activeTenantId,
        actorUserId: session.userId,
        action: 'AUTH_LOGOUT',
        resourceType: 'user_session',
        resourceId: session.id,
      },
      tx,
    );
    return true;
  });
}

export async function requestPasswordReset(email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  await withPlatformBypassDb(async (tx) => {
    const user = await tx.user.findUnique({ where: { email: normalizedEmail } });
    if (!user || !user.isActive) return;

    const rawToken = generateOpaqueToken(32);
    const tokenHash = hashOpaqueToken(rawToken);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    const resetPath = `/reset-password?token=${encodeURIComponent(rawToken)}`;

    await tx.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt,
      },
    });

    const membership = await tx.tenantUser.findFirst({
      where: { userId: user.id, isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { tenantId: true },
    });
    if (membership && user.phone) {
      await tx.notificationOutbox.create({
        data: {
          tenantId: membership.tenantId,
          channel: 'WHATSAPP',
          eventType: 'PASSWORD_RESET_REQUESTED',
          payloadJson: {
            recipientPhoneE164: user.phone,
            resetPath,
            expiresAt: expiresAt.toISOString(),
          },
          status: 'PENDING_PROVIDER_INTEGRATION',
        },
      });
    }

    await recordAudit(
      {
        tenantId: null,
        actorUserId: user.id,
        action: 'AUTH_PASSWORD_RESET_REQUESTED',
        resourceType: 'user',
        resourceId: user.id,
      },
      tx,
    );
  });
}

export async function completePasswordReset(token: string, newPassword: string) {
  if (newPassword.length < 8) {
    throw new ValidationError('Password must be at least 8 characters');
  }
  const tokenHash = hashOpaqueToken(token);
  const precheck = await withPlatformBypassDb((tx) =>
    tx.passwordResetToken.findUnique({
      where: { tokenHash },
      select: { id: true, usedAt: true, expiresAt: true },
    }),
  );
  if (!precheck || precheck.usedAt !== null || precheck.expiresAt <= new Date()) {
    throw new ValidationError('Invalid or expired password reset token');
  }
  const newHash = await hashPassword(newPassword);

  await withPlatformBypassDb(async (tx) => {
    const resetRecord = await tx.passwordResetToken.findUnique({ where: { tokenHash } });
    if (!resetRecord || resetRecord.usedAt !== null || resetRecord.expiresAt <= new Date()) {
      throw new ValidationError('Invalid or expired password reset token');
    }

    await tx.$executeRaw`SELECT 1 FROM users WHERE id = ${resetRecord.userId}::uuid FOR UPDATE`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`user_auth:${resetRecord.userId}`}))`;

    const claimed = await tx.passwordResetToken.updateMany({
      where: { id: resetRecord.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (claimed.count === 0) {
      throw new ValidationError('Invalid or expired password reset token');
    }

    await tx.user.update({
      where: { id: resetRecord.userId },
      data: { passwordHash: newHash },
    });

    // Revoke all sessions on password reset (§17.1)
    await tx.userSession.updateMany({
      where: { userId: resetRecord.userId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'PASSWORD_RESET' },
    });

    await recordAudit(
      {
        tenantId: null,
        actorUserId: resetRecord.userId,
        action: 'AUTH_PASSWORD_RESET_COMPLETED',
        resourceType: 'user',
        resourceId: resetRecord.userId,
      },
      tx,
    );
  });
}

export async function getMeProfile(principal: RequestPrincipal) {
  const outcome = await withPlatformBypassDb(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: principal.userId },
      include: {
        memberships: {
          where: { isActive: true },
          include: { tenant: true, role: true },
        },
      },
    });
    if (!user) throw new UnauthorizedError('User not found');

    const activeMembership = principal.tenantId
      ? user.memberships.find((m) => m.tenantId === principal.tenantId)
      : null;

    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        platformRole: user.platformRole,
      },
      activeTenant: activeMembership
        ? {
            id: activeMembership.tenant.id,
            name: activeMembership.tenant.name,
            slug: activeMembership.tenant.slug,
            currency: activeMembership.tenant.defaultCurrency,
            timezone: activeMembership.tenant.defaultTimezone,
            roleCode: activeMembership.role.code,
            roleName: activeMembership.role.name,
          }
        : null,
      memberships: user.memberships
        .filter((m) => m.tenant.status === 'ACTIVE')
        .map((m) => ({
          tenantId: m.tenant.id,
          tenantName: m.tenant.name,
          tenantSlug: m.tenant.slug,
          roleCode: m.role.code,
        })),
      permissions: Array.from(principal.permissions),
    };
  });

  return outcome;
}

export async function registerDevicePushToken(
  principal: RequestPrincipal,
  platform: DevicePlatform,
  token: string,
) {
  await withPlatformBypassDb(async (tx) => {
    await tx.devicePushToken.deleteMany({
      where: { token, userId: { not: principal.userId } },
    });
    await tx.devicePushToken.upsert({
      where: { userId_token: { userId: principal.userId, token } },
      update: { tenantId: principal.tenantId, platform },
      create: {
        userId: principal.userId,
        tenantId: principal.tenantId,
        platform,
        token,
      },
    });
  });
}
