import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ConflictError, NotFoundError } from '../../foundation/errors/app-error.js';
import { hashOpaqueToken } from '../../foundation/security/tokens.js';
import { withPlatformBypassDb } from '../../foundation/tenancy/tenant-context.js';

export async function registerPublicFeedbackRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/public/feedback/:token',
    {
      schema: {
        tags: ['Public Customer Portal'],
        summary: 'Load feedback prompt via secure token',
        params: z.object({ token: z.string().min(20) }),
      },
    },
    async (request, reply) => {
      const tokenHash = hashOpaqueToken(request.params.token);
      const data = await withPlatformBypassDb(async (tx) => {
        const fb = await tx.feedback.findUnique({
          where: { publicAccessTokenHash: tokenHash },
          include: {
            job: { select: { jobNumber: true, completedAt: true } },
          },
        });
        if (!fb) throw new NotFoundError('Feedback link is invalid');
        if (fb.expiresAt && fb.expiresAt <= new Date()) {
          throw new ConflictError('Feedback link expired');
        }
        const settings = await tx.tenantSettings.findUnique({
          where: { tenantId: fb.tenantId },
          select: { businessDisplayName: true },
        });
        return {
          status: fb.status,
          rating: fb.rating,
          comments: fb.comments,
          jobNumber: fb.job.jobNumber,
          businessName: settings?.businessDisplayName ?? 'Service Provider',
        };
      });
      return reply.status(200).send({ data, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/public/feedback/:token',
    {
      schema: {
        tags: ['Public Customer Portal'],
        summary: 'Submit customer rating and comments',
        params: z.object({ token: z.string().min(20) }),
        body: z.object({
          rating: z.number().int().min(1).max(5),
          comments: z.string().max(1000).optional(),
        }),
      },
    },
    async (request, reply) => {
      const tokenHash = hashOpaqueToken(request.params.token);
      const saved = await withPlatformBypassDb(async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM feedback WHERE public_access_token_hash = ${tokenHash} FOR UPDATE`;
        const now = new Date();
        const fb = await tx.feedback.findUnique({
          where: { publicAccessTokenHash: tokenHash },
          include: { job: { select: { jobNumber: true } } },
        });
        if (!fb) throw new NotFoundError('Feedback link is invalid');
        if (fb.status === 'RECEIVED') throw new ConflictError('Feedback already submitted');
        if (fb.expiresAt && fb.expiresAt <= now) throw new ConflictError('Feedback link expired');

        const updatedCount = await tx.feedback.updateMany({
          where: {
            id: fb.id,
            status: 'REQUESTED',
            publicAccessTokenHash: tokenHash,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          data: {
            status: 'RECEIVED',
            rating: request.body.rating,
            comments: request.body.comments ?? null,
            submittedAt: now,
          },
        });
        if (updatedCount.count === 0) {
          throw new ConflictError('Feedback link is no longer valid or already submitted');
        }

        const settings = await tx.tenantSettings.findUnique({
          where: { tenantId: fb.tenantId },
          select: { businessDisplayName: true },
        });

        return {
          status: 'RECEIVED' as const,
          rating: request.body.rating,
          comments: request.body.comments ?? null,
          jobNumber: fb.job.jobNumber,
          businessName: settings?.businessDisplayName ?? 'Service Provider',
        };
      });

      return reply.status(200).send({ data: saved, meta: { requestId: request.id } });
    },
  );
}
