import type { Prisma } from '@prisma/client';
import { prisma } from '../database/prisma.js';

export async function executeIdempotent<T>(params: {
  scopeKey: string;
  ttlSeconds?: number;
  handler: () => Promise<{ statusCode: number; body: T }>;
}): Promise<{ statusCode: number; body: T; replayed: boolean }> {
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

  return { ...result, replayed: false };
}
