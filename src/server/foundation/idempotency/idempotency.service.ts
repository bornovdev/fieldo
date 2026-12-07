import type { Prisma } from '@prisma/client';
import { prisma } from '../database/prisma.js';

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
    const existing = await prisma.idempotencyRecord.findUnique({
      where: { scopeKey: params.scopeKey },
    });

    if (existing && existing.expiresAt > new Date()) {
      return {
        statusCode: existing.statusCode,
        body: existing.responseJson as T,
        replayed: true,
      };
    }

    const result = await params.handler();
    const expiresAt = new Date(Date.now() + (params.ttlSeconds ?? 86400) * 1000);

    try {
      await prisma.idempotencyRecord.upsert({
        where: { scopeKey: params.scopeKey },
        update: {
          statusCode: result.statusCode,
          responseJson: result.body as Prisma.InputJsonValue,
          expiresAt,
        },
        create: {
          scopeKey: params.scopeKey,
          statusCode: result.statusCode,
          responseJson: result.body as Prisma.InputJsonValue,
          expiresAt,
        },
      });
    } catch {
      const winner = await prisma.idempotencyRecord.findUnique({
        where: { scopeKey: params.scopeKey },
      });
      if (winner && winner.expiresAt > new Date()) {
        return {
          statusCode: winner.statusCode,
          body: winner.responseJson as T,
          replayed: true,
        };
      }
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
