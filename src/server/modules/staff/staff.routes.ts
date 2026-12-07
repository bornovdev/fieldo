import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission } from '../../foundation/authorization/policy.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../foundation/errors/app-error.js';
import { hashPassword } from '../../foundation/security/password.js';
import { withPlatformBypassDb, withTenantDb } from '../../foundation/tenancy/tenant-context.js';

export async function registerStaffRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/roles',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Staff'],
        summary: 'List available tenant roles',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      requirePrincipal(request);
      const roles = await withPlatformBypassDb((tx) =>
        tx.role.findMany({
          orderBy: { code: 'asc' },
          select: { id: true, code: true, name: true, description: true },
        }),
      );
      return reply.status(200).send({ data: roles, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/staff',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Staff'],
        summary: 'List staff members in current tenant (Admin/Owner only)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'staff.read');

      const staff = await withTenantDb(principal.tenantId, (tx) =>
        tx.tenantUser.findMany({
          where: { tenantId: principal.tenantId! },
          include: {
            user: { select: { id: true, email: true, fullName: true, phone: true, isActive: true } },
            role: { select: { id: true, code: true, name: true } },
          },
          orderBy: { createdAt: 'asc' },
        }),
      );

      return reply.status(200).send({ data: staff, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/staff',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Staff'],
        summary: 'Add staff member to current tenant',
        security: [{ bearerAuth: [] }],
        body: z.object({
          email: z.string().email(),
          fullName: z.string().min(2).max(120),
          phone: z.string().max(32).optional(),
          password: z.string().min(8),
          roleCode: z.enum(['TENANT_OWNER', 'OPERATIONS_ADMIN', 'SUPERVISOR']),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'staff.manage');

      if (request.body.roleCode === 'TENANT_OWNER' && principal.tenantRoleCode !== 'TENANT_OWNER') {
        throw new ForbiddenError('Only a TENANT_OWNER can create another TENANT_OWNER');
      }

      const email = request.body.email.trim().toLowerCase();
      const passwordHash = await hashPassword(request.body.password);

      const created = await withPlatformBypassDb(async (tx) => {
        const role = await tx.role.findUnique({ where: { code: request.body.roleCode } });
        if (!role) throw new NotFoundError('Role not found');

        const existingUser = await tx.user.findUnique({ where: { email } });
        if (existingUser) {
          throw new ConflictError(
            'A user with this email already exists; direct staff creation cannot attach existing accounts without an invitation',
          );
        }

        const user = await tx.user.create({
          data: {
            email,
            fullName: request.body.fullName,
            phone: request.body.phone ?? null,
            passwordHash,
            isActive: true,
          },
        });

        const existingMembership = await tx.tenantUser.findUnique({
          where: { tenantId_userId: { tenantId: principal.tenantId!, userId: user.id } },
        });
        if (existingMembership) {
          throw new ConflictError('User is already a member of this tenant');
        }

        const membership = await tx.tenantUser.create({
          data: {
            tenantId: principal.tenantId!,
            userId: user.id,
            roleId: role.id,
            isActive: true,
          },
          include: {
            user: { select: { id: true, email: true, fullName: true, phone: true, isActive: true } },
            role: { select: { id: true, code: true, name: true } },
          },
        });

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'STAFF_ADDED',
            resourceType: 'tenant_user',
            resourceId: membership.id,
            metadata: { roleCode: role.code, email },
            ipAddress: request.ip,
            correlationId: request.id,
          },
          tx,
        );

        return membership;
      });

      return reply.status(201).send({ data: created, meta: { requestId: request.id } });
    },
  );

  r.patch(
    '/staff/:staffId',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Staff'],
        summary: 'Update staff role, active status, or working hours',
        security: [{ bearerAuth: [] }],
        params: z.object({ staffId: z.string().uuid() }),
        body: z.object({
          roleCode: z.enum(['TENANT_OWNER', 'OPERATIONS_ADMIN', 'SUPERVISOR']).optional(),
          isActive: z.boolean().optional(),
          workingHoursJson: z.record(z.unknown()).optional(),
          skillsJson: z.array(z.string()).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'staff.manage');

      const updated = await withPlatformBypassDb(async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM tenant_users WHERE id = ${request.params.staffId}::uuid AND tenant_id = ${principal.tenantId!}::uuid FOR UPDATE`;
        const existing = await tx.tenantUser.findFirst({
          where: { id: request.params.staffId, tenantId: principal.tenantId! },
          include: { role: true },
        });
        if (!existing) throw new NotFoundError('Staff member not found');

        if (
          (existing.role.code === 'TENANT_OWNER' || request.body.roleCode === 'TENANT_OWNER') &&
          principal.tenantRoleCode !== 'TENANT_OWNER'
        ) {
          throw new ForbiddenError('Only a TENANT_OWNER can modify or assign the TENANT_OWNER role');
        }

        const demotingOwner =
          existing.role.code === 'TENANT_OWNER' &&
          request.body.roleCode !== undefined &&
          request.body.roleCode !== 'TENANT_OWNER';
        const deactivatingOwner = existing.role.code === 'TENANT_OWNER' && request.body.isActive === false;
        if ((demotingOwner || deactivatingOwner) && existing.isActive) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${principal.tenantId!}:tenant_owners`}))`;
          const activeOwnerCount = await tx.tenantUser.count({
            where: {
              tenantId: principal.tenantId!,
              isActive: true,
              role: { code: 'TENANT_OWNER' },
            },
          });
          if (activeOwnerCount <= 1) {
            throw new ConflictError('Cannot deactivate or demote the last active TENANT_OWNER');
          }
        }

        let newRoleId: string | undefined;
        if (request.body.roleCode) {
          const role = await tx.role.findUnique({ where: { code: request.body.roleCode } });
          if (!role) throw new NotFoundError('Role not found');
          newRoleId = role.id;
        }

        const result = await tx.tenantUser.update({
          where: { id: existing.id },
          data: {
            ...(newRoleId !== undefined ? { roleId: newRoleId } : {}),
            ...(request.body.isActive !== undefined ? { isActive: request.body.isActive } : {}),
            ...(request.body.workingHoursJson
              ? { workingHoursJson: request.body.workingHoursJson as Prisma.InputJsonValue }
              : {}),
            ...(request.body.skillsJson
              ? { skillsJson: request.body.skillsJson as Prisma.InputJsonValue }
              : {}),
          },
          include: {
            user: { select: { id: true, email: true, fullName: true, phone: true, isActive: true } },
            role: { select: { id: true, code: true, name: true } },
          },
        });

        if (request.body.isActive === false) {
          await tx.userSession.updateMany({
            where: { userId: existing.userId, activeTenantId: principal.tenantId!, revokedAt: null },
            data: { revokedAt: new Date(), revokedReason: 'STAFF_DEACTIVATED' },
          });
        }

        await recordAudit(
          {
            tenantId: principal.tenantId,
            actorUserId: principal.userId,
            action: 'STAFF_UPDATED',
            resourceType: 'tenant_user',
            resourceId: existing.id,
            metadata: { fields: Object.keys(request.body) },
            ipAddress: request.ip,
            correlationId: request.id,
          },
          tx,
        );

        return result;
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );
}
