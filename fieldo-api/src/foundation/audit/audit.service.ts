import type { Prisma } from '@prisma/client';
import { prisma } from '../database/prisma.js';

export interface AuditEntryInput {
  tenantId: string | null;
  actorUserId: string | null;
  actorType?: 'USER' | 'SYSTEM' | 'WEBHOOK';
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  correlationId?: string | null;
}

export async function recordAudit(
  entry: AuditEntryInput,
  tx?: Prisma.TransactionClient,
): Promise<void> {
  const client = tx ?? prisma;
  await client.auditLog.create({
    data: {
      tenantId: entry.tenantId,
      actorUserId: entry.actorUserId,
      actorType: entry.actorType ?? 'USER',
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId ?? null,
      metadataJson: (entry.metadata ?? {}) as Prisma.InputJsonValue,
      ipAddress: entry.ipAddress ?? null,
      correlationId: entry.correlationId ?? null,
    },
  });
}
