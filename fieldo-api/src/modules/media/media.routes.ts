import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { PlaceholderObjectStorageAdapter } from '../../foundation/file-storage/storage.port.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';

const ALLOWED_MIME_PREFIXES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const storage = new PlaceholderObjectStorageAdapter();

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

      const objectKey = storage.buildTenantObjectKey({
        tenantId: principal.tenantId,
        entityType: request.body.entityType,
        entityId: request.body.entityId,
        extension: request.body.extension,
      });

      const presign = await storage.createUploadUrl(objectKey, request.body.mimeType);

      const asset = await withTenantDb(principal.tenantId, (tx) =>
        tx.mediaAsset.create({
          data: {
            tenantId: principal.tenantId!,
            entityType: request.body.entityType,
            entityId: request.body.entityId,
            roomId: request.body.roomId ?? null,
            objectKey,
            mimeType: request.body.mimeType,
            caption: request.body.caption ?? null,
            clientRefId: request.body.clientRefId ?? null,
            capturedByUserId: principal.userId,
          },
        }),
      );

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

      const asset = await withTenantDb(principal.tenantId, (tx) =>
        tx.mediaAsset.findFirst({
          where: { id: request.params.mediaId, tenantId: principal.tenantId! },
        }),
      );
      if (!asset) throw new NotFoundError('Media asset not found');

      const download = await storage.createDownloadUrl(asset.objectKey);
      return reply.status(200).send({ data: { asset, download }, meta: { requestId: request.id } });
    },
  );
}
