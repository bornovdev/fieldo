import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { hasPermission } from '../../foundation/authorization/policy.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { PlaceholderObjectStorageAdapter } from '../../foundation/file-storage/storage.port.js';
import { withTenantDb, type RequestPrincipal } from '../../foundation/tenancy/tenant-context.js';

const ALLOWED_MIME_PREFIXES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const storage = new PlaceholderObjectStorageAdapter();

async function assertMediaParentAccess(
  tx: Prisma.TransactionClient,
  principal: RequestPrincipal,
  entityType: string,
  entityId: string,
  mode: 'read' | 'write',
): Promise<void> {
  const tenantId = principal.tenantId!;
  if (entityType === 'INSPECTION') {
    const insp = await tx.inspection.findFirst({ where: { id: entityId, tenantId } });
    if (!insp) throw new NotFoundError('Inspection not found');
    if (mode === 'read' && hasPermission(principal, 'inspections.read_all')) return;
    if (mode === 'write' && hasPermission(principal, 'inspections.approve')) return;
    if (hasPermission(principal, 'inspections.capture_assigned')) {
      const self = await tx.tenantUser.findUnique({ where: { tenantId_userId: { tenantId, userId: principal.userId } } });
      if (self && insp.inspectorTenantUserId === self.id) return;
    }
    throw new ForbiddenError('You can only access media for inspections assigned to you');
  }

  if (entityType === 'JOB') {
    const job = await tx.serviceJob.findFirst({ where: { id: entityId, tenantId } });
    if (!job) throw new NotFoundError('Service job not found');
    if (mode === 'read' && hasPermission(principal, 'jobs.read_all')) return;
    if (mode === 'write' && hasPermission(principal, 'jobs.manage')) return;
    if (hasPermission(principal, 'jobs.execute_assigned')) {
      const self = await tx.tenantUser.findUnique({ where: { tenantId_userId: { tenantId, userId: principal.userId } } });
      if (self && job.assignedSupervisorId === self.id) return;
    }
    throw new ForbiddenError('You can only access media for jobs assigned to you');
  }

  if (entityType === 'PAYMENT_PROOF') {
    const allowed =
      mode === 'read'
        ? hasPermission(principal, 'invoices.read_all') || hasPermission(principal, 'payments.record')
        : hasPermission(principal, 'payments.record');
    if (!allowed) {
      throw new ForbiddenError('Insufficient permission for payment proof media');
    }
    const pay = await tx.payment.findFirst({ where: { id: entityId, tenantId }, select: { id: true } });
    if (!pay) throw new NotFoundError('Payment not found');
    return;
  }
}

export async function registerMediaRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.post(
    '/media/presign-upload',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Media'],
        summary: 'Allocate a tenant-scoped object key and presigned upload URL',
        security: [{ bearerAuth: [] }],
        body: z.object({
          entityType: z.enum(['INSPECTION', 'JOB', 'PAYMENT_PROOF']),
          entityId: z.string().uuid(),
          roomId: z.string().uuid().optional(),
          mimeType: z.string().min(3).max(100),
          extension: z.string().min(2).max(10),
          caption: z.string().max(250).optional(),
          clientRefId: z.string().max(100).optional(),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      if (!ALLOWED_MIME_PREFIXES.includes(request.body.mimeType.toLowerCase())) {
        throw new ValidationError('Unsupported media mimeType');
      }

      const { objectKey, presign, asset } = await withTenantDb(principal.tenantId, async (tx) => {
        await assertMediaParentAccess(tx, principal, request.body.entityType, request.body.entityId, 'write');
        if (request.body.roomId) {
          if (request.body.entityType !== 'INSPECTION') {
            throw new ValidationError('roomId is only valid for INSPECTION media');
          }
          const rm = await tx.inspectionRoom.findFirst({
            where: {
              id: request.body.roomId,
              inspectionId: request.body.entityId,
              tenantId: principal.tenantId!,
            },
            select: { id: true },
          });
          if (!rm) throw new NotFoundError('Room not found in this inspection');
        }
        const key = storage.buildTenantObjectKey({
          tenantId: principal.tenantId!,
          entityType: request.body.entityType,
          entityId: request.body.entityId,
          extension: request.body.extension,
        });
        const upload = await storage.createUploadUrl(key, request.body.mimeType);
        const created = await tx.mediaAsset.create({
          data: {
            tenantId: principal.tenantId!,
            entityType: request.body.entityType,
            entityId: request.body.entityId,
            roomId: request.body.roomId ?? null,
            objectKey: key,
            mimeType: request.body.mimeType,
            caption: request.body.caption ?? null,
            clientRefId: request.body.clientRefId ?? null,
            capturedByUserId: principal.userId,
          },
        });
        return { objectKey: key, presign: upload, asset: created };
      });
      void objectKey;

      return reply.status(201).send({
        data: { mediaAsset: asset, upload: presign },
        meta: { requestId: request.id },
      });
    },
  );

  r.post(
    '/media/:mediaId/confirm',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Media'],
        summary: 'Confirm completed media upload',
        security: [{ bearerAuth: [] }],
        params: z.object({ mediaId: z.string().uuid() }),
        body: z.object({ sizeBytes: z.number().int().positive().max(25_000_000) }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      const updated = await withTenantDb(principal.tenantId, async (tx) => {
        const existing = await tx.mediaAsset.findFirst({
          where: { id: request.params.mediaId, tenantId: principal.tenantId! },
        });
        if (!existing) throw new NotFoundError('Media asset not found');
        await assertMediaParentAccess(tx, principal, existing.entityType, existing.entityId, 'write');

        const downloadCheck = await storage.createDownloadUrl(existing.objectKey);
        if (downloadCheck.mode === 'OBJECT_STORAGE_NOT_CONFIGURED') {
          throw new ConflictError(
            'Object storage is not configured; cannot confirm media upload',
            'OBJECT_STORAGE_NOT_CONFIGURED',
          );
        }

        return tx.mediaAsset.update({
          where: { id: existing.id },
          data: { uploadStatus: 'CONFIRMED', sizeBytes: request.body.sizeBytes },
        });
      });

      return reply.status(200).send({ data: updated, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/media/:mediaId/url',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Media'],
        summary: 'Get short-lived signed download URL for tenant-owned media asset',
        security: [{ bearerAuth: [] }],
        params: z.object({ mediaId: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');

      const asset = await withTenantDb(principal.tenantId, async (tx) => {
        const found = await tx.mediaAsset.findFirst({
          where: { id: request.params.mediaId, tenantId: principal.tenantId! },
        });
        if (!found) throw new NotFoundError('Media asset not found');
        await assertMediaParentAccess(tx, principal, found.entityType, found.entityId, 'read');
        return found;
      });

      const download = await storage.createDownloadUrl(asset.objectKey);
      return reply.status(200).send({ data: { asset, download }, meta: { requestId: request.id } });
    },
  );
}
