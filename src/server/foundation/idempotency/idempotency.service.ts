import crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../database/prisma.js';
import { ConflictError } from '../errors/app-error.js';

const inFlightByKey = new Map<string, Promise<{ statusCode: number; body: unknown; replayed: boolean }>>();

export async function executeIdempotent<T>(params: {
  scopeKey: string;
  ttlSeconds?: number;
  handler: () => Promise<{ statusCode: number; body: T }>;
}): Promise<{ statusCode: number; body: T; replayed: boolean }> {
  const active = inFlightByKey.get(params.scopeKey);
  if (active) {
    const settled = await active;
    return { statusCode: settled.statusCode, body: settled.body as T, replayed: true };
  }

  const run = async (): Promise<{ statusCode: number; body: T; replayed: boolean }> => {
    const now = new Date();
    const existing = await prisma.idempotencyRecord.findUnique({
      where: { scopeKey: params.scopeKey },
    });

    if (existing && existing.expiresAt > now && existing.statusCode > 0) {
      return {
        statusCode: existing.statusCode,
        body: existing.responseJson as T,
        replayed: true,
      };
    }

    const claimId = crypto.randomUUID();
    const claimPayload = { __pending: true, claimId } as Prisma.InputJsonValue;
    const claimExpiry = new Date(Date.now() + 5 * 60_000);
    let claimed = false;
    try {
      if (existing && existing.expiresAt <= now) {
        const res = await prisma.idempotencyRecord.updateMany({
          where: { scopeKey: params.scopeKey, expiresAt: { lte: now } },
          data: { statusCode: 0, responseJson: claimPayload, expiresAt: claimExpiry },
        });
        claimed = res.count > 0;
      } else if (!existing) {
        await prisma.idempotencyRecord.create({
          data: {
            scopeKey: params.scopeKey,
            statusCode: 0,
            responseJson: claimPayload,
            expiresAt: claimExpiry,
          },
        });
        claimed = true;
      }
    } catch {
      claimed = false;
    }

    if (!claimed) {
      const winner = await prisma.idempotencyRecord.findUnique({ where: { scopeKey: params.scopeKey } });
      if (winner && winner.expiresAt > new Date() && winner.statusCode > 0) {
        return { statusCode: winner.statusCode, body: winner.responseJson as T, replayed: true };
      }
      throw new ConflictError('A request with this Idempotency-Key is already in progress', 'IDEMPOTENCY_IN_PROGRESS');
    }

    const claimDeadline = Date.now() + 15 * 60_000;
    const leaseRenewTimer = setInterval(() => {
      const nowMs = Date.now();
      if (nowMs >= claimDeadline) {
        clearInterval(leaseRenewTimer);
        return;
      }
      const nextExpiry = new Date(Math.min(nowMs + 5 * 60_000, claimDeadline));
      void prisma.idempotencyRecord
        .updateMany({
          where: { scopeKey: params.scopeKey, statusCode: 0, responseJson: { equals: claimPayload } },
          data: { expiresAt: nextExpiry },
        })
        .catch(() => undefined);
    }, 60_000);
    leaseRenewTimer.unref?.();

    let result: { statusCode: number; body: T };
    try {
      result = await params.handler();
    } catch (err) {
      await prisma.idempotencyRecord
        .deleteMany({
          where: { scopeKey: params.scopeKey, statusCode: 0, responseJson: { equals: claimPayload } },
        })
        .catch(() => undefined);
      throw err;
    } finally {
      clearInterval(leaseRenewTimer);
    }

    const expiresAt = new Date(Date.now() + (params.ttlSeconds ?? 86400) * 1000);
    const finalized = await prisma.idempotencyRecord.updateMany({
      where: { scopeKey: params.scopeKey, statusCode: 0, responseJson: { equals: claimPayload } },
      data: {
        statusCode: result.statusCode,
        responseJson: result.body as Prisma.InputJsonValue,
        expiresAt,
      },
    });
    if (finalized.count === 0) {
      const winner = await prisma.idempotencyRecord.findUnique({ where: { scopeKey: params.scopeKey } });
      if (winner && winner.statusCode > 0) {
        return { statusCode: winner.statusCode, body: winner.responseJson as T, replayed: true };
      }
      throw new ConflictError(
        'Idempotency claim expired before completion and was superseded by another worker',
        'IDEMPOTENCY_CLAIM_EXPIRED',
      );
    }

    return { ...result, replayed: false };
  };

  const promise = run();
  inFlightByKey.set(params.scopeKey, promise);
  try {
    return await promise;
  } finally {
    inFlightByKey.delete(params.scopeKey);
  }
}
