import type { Prisma } from '@prisma/client';
import { ConflictError, NotFoundError } from '../../foundation/errors/app-error.js';

export async function assertEligibleSupervisor(
  tx: Prisma.TransactionClient,
  tenantId: string,
  supervisorId: string,
) {
  const sup = await tx.tenantUser.findFirst({
    where: {
      id: supervisorId,
      tenantId,
      isActive: true,
      role: { code: 'SUPERVISOR' },
      user: { isActive: true },
    },
  });
  if (!sup) {
    throw new NotFoundError('Active supervisor not found in tenant');
  }
  return sup;
}

/**
 * Acquires a transaction-scoped advisory lock on a supervisor's UUID so concurrent
 * requests cannot double-book the same supervisor.
 */
export function eligibleSupervisorWhere(tenantId: string): Prisma.TenantUserWhereInput {
  return {
    tenantId,
    isActive: true,
    role: { code: 'SUPERVISOR' },
    user: { isActive: true },
  };
}

export async function lockSupervisorSchedule(
  tx: Prisma.TransactionClient,
  supervisorTenantUserId: string,
): Promise<void> {
  const canonicalId = supervisorTenantUserId.trim().toLowerCase();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${canonicalId}))`;
}

export async function tryLockSupervisorSchedule(
  tx: Prisma.TransactionClient,
  supervisorTenantUserId: string,
): Promise<boolean> {
  const canonicalId = supervisorTenantUserId.trim().toLowerCase();
  const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext(${canonicalId})) AS locked`;
  return Boolean(rows[0]?.locked);
}

/**
 * Checks whether a supervisor has overlapping non-cancelled appointments (including buffer)
 * or approved unavailability blocks in [start, end].
 */
export async function findSupervisorConflicts(params: {
  tx: Prisma.TransactionClient;
  tenantId: string;
  supervisorTenantUserId: string;
  start: Date;
  end: Date;
  bufferMinutes: number;
  excludeAppointmentId?: string;
}) {
  const { tx, tenantId, supervisorTenantUserId, start, end, bufferMinutes, excludeAppointmentId } = params;
  const bufferedStart = new Date(start.getTime() - bufferMinutes * 60_000);
  const bufferedEnd = new Date(end.getTime() + bufferMinutes * 60_000);

  const [overlappingAppointments, overlappingJobs, unavailability] = await Promise.all([
    tx.appointment.findMany({
      where: {
        tenantId,
        assignedSupervisorId: supervisorTenantUserId,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
        scheduledStart: { lt: bufferedEnd },
        scheduledEnd: { gt: bufferedStart },
      },
      select: {
        id: true,
        appointmentNumber: true,
        scheduledStart: true,
        scheduledEnd: true,
        status: true,
      },
    }),
    tx.serviceJob.findMany({
      where: {
        tenantId,
        assignedSupervisorId: supervisorTenantUserId,
        status: { notIn: ['CANCELLED', 'COMPLETED'] },
        scheduledStart: { lt: bufferedEnd },
        scheduledEnd: { gt: bufferedStart },
      },
      select: {
        id: true,
        jobNumber: true,
        scheduledStart: true,
        scheduledEnd: true,
        status: true,
      },
    }),
    tx.staffUnavailability.findMany({
      where: {
        tenantId,
        tenantUserId: supervisorTenantUserId,
        startsAt: { lt: end },
        endsAt: { gt: start },
      },
      select: { id: true, startsAt: true, endsAt: true, reason: true },
    }),
  ]);

  return {
    hasConflict: overlappingAppointments.length > 0 || overlappingJobs.length > 0 || unavailability.length > 0,
    overlappingAppointments,
    overlappingJobs,
    unavailability,
  };
}

/**
 * Computes deterministic auto-assignment ranking among active supervisors with zero conflicts.
 * Ranked by fewer active assignments in the target day, tie-broken deterministically by ID.
 */
export async function pickAutoAssignedSupervisor(params: {
  tx: Prisma.TransactionClient;
  tenantId: string;
  start: Date;
  end: Date;
  bufferMinutes: number;
  excludeAppointmentId?: string;
}): Promise<{
  selectedSupervisorId: string | null;
  candidates: Array<{ tenantUserId: string; fullName: string; dayWorkload: number }>;
}> {
  const { tx, tenantId, start, end, bufferMinutes, excludeAppointmentId } = params;

  const supervisors = await tx.tenantUser.findMany({
    where: eligibleSupervisorWhere(tenantId),
    include: { user: { select: { fullName: true } } },
    orderBy: { id: 'asc' },
  });

  const IST_OFFSET_MS = 330 * 60_000;
  const istShifted = new Date(start.getTime() + IST_OFFSET_MS);
  const dayStart = new Date(
    Date.UTC(istShifted.getUTCFullYear(), istShifted.getUTCMonth(), istShifted.getUTCDate(), 0, 0, 0) - IST_OFFSET_MS,
  );
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);

  if (supervisors.length === 0) {
    return { selectedSupervisorId: null, candidates: [] };
  }

  const supIds = supervisors.map((s) => s.id);
  const bufferedStart = new Date(start.getTime() - bufferMinutes * 60_000);
  const bufferedEnd = new Date(end.getTime() + bufferMinutes * 60_000);

  const [overlappingAppts, overlappingJobs, unavailBlocks, workloadGroups] = await Promise.all([
    tx.appointment.findMany({
      where: {
        tenantId,
        assignedSupervisorId: { in: supIds },
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
        scheduledStart: { lt: bufferedEnd },
        scheduledEnd: { gt: bufferedStart },
      },
      select: { assignedSupervisorId: true },
    }),
    tx.serviceJob.findMany({
      where: {
        tenantId,
        assignedSupervisorId: { in: supIds },
        status: { notIn: ['CANCELLED', 'COMPLETED'] },
        scheduledStart: { lt: bufferedEnd },
        scheduledEnd: { gt: bufferedStart },
      },
      select: { assignedSupervisorId: true },
    }),
    tx.staffUnavailability.findMany({
      where: {
        tenantId,
        tenantUserId: { in: supIds },
        startsAt: { lt: end },
        endsAt: { gt: start },
      },
      select: { tenantUserId: true },
    }),
    tx.appointment.groupBy({
      by: ['assignedSupervisorId'],
      where: {
        tenantId,
        assignedSupervisorId: { in: supIds },
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        scheduledStart: { gte: dayStart, lt: dayEnd },
      },
      _count: { _all: true },
    }),
  ]);

  const busyIds = new Set<string>();
  for (const a of overlappingAppts) {
    if (a.assignedSupervisorId) busyIds.add(a.assignedSupervisorId);
  }
  for (const j of overlappingJobs) {
    if (j.assignedSupervisorId) busyIds.add(j.assignedSupervisorId);
  }
  for (const u of unavailBlocks) {
    busyIds.add(u.tenantUserId);
  }
  const workloadMap = new Map<string, number>();
  for (const g of workloadGroups) {
    if (g.assignedSupervisorId) workloadMap.set(g.assignedSupervisorId, g._count._all);
  }

  const eligible = supervisors
    .filter((sup) => !busyIds.has(sup.id))
    .map((sup) => ({
      tenantUserId: sup.id,
      fullName: sup.user.fullName,
      dayWorkload: workloadMap.get(sup.id) ?? 0,
    }));

  eligible.sort((a, b) => a.dayWorkload - b.dayWorkload || a.tenantUserId.localeCompare(b.tenantUserId));

  return {
    selectedSupervisorId: eligible[0]?.tenantUserId ?? null,
    candidates: eligible,
  };
}

export async function assertOrOverrideSupervisorAvailability(params: {
  tx: Prisma.TransactionClient;
  tenantId: string;
  supervisorTenantUserId: string;
  start: Date;
  end: Date;
  bufferMinutes: number;
  allowConflictOverride?: boolean;
  overrideReason?: string;
  excludeAppointmentId?: string;
  tryLockOnly?: boolean;
}): Promise<{ overridden: boolean }> {
  if (params.tryLockOnly) {
    const locked = await tryLockSupervisorSchedule(params.tx, params.supervisorTenantUserId);
    if (!locked) {
      throw new ConflictError(
        'Supervisor schedule is concurrently being booked',
        'SUPERVISOR_SCHEDULE_CONFLICT',
      );
    }
  } else {
    await lockSupervisorSchedule(params.tx, params.supervisorTenantUserId);
  }
  const conflicts = await findSupervisorConflicts(params);

  if (conflicts.hasConflict) {
    if (params.allowConflictOverride && params.overrideReason?.trim()) {
      return { overridden: true };
    }
    throw new ConflictError(
      'Supervisor has an overlapping appointment or unavailability block in this time slot',
      'SUPERVISOR_SCHEDULE_CONFLICT',
      conflicts,
    );
  }

  return { overridden: false };
}
