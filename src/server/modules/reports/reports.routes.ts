import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { assertPermission, hasPermission } from '../../foundation/authorization/policy.js';
import { ForbiddenError } from '../../foundation/errors/app-error.js';
import { withTenantDb } from '../../foundation/tenancy/tenant-context.js';
import { roundMoney } from '../../shared-domain/money/money.js';

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return '';
  const headers = Object.keys(rows[0]!);
  const esc = (v: unknown) => {
    const raw = v === null || v === undefined ? '' : String(v);
    const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r')
      ? `"${safe.replaceAll('"', '""')}"`
      : safe;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}

function localMidnightToUtc(year: number, month: number, day: number, timeZone: string): Date {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const getWallUtcMs = (dt: Date) => {
    const parts = Object.fromEntries(fmt.formatToParts(dt).map((p) => [p.type, p.value]));
    return Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour === '24' ? '0' : parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
  };
  const targetDateMs = Date.UTC(year, month - 1, day, 0, 0, 0);
  let guess = new Date(targetDateMs);
  for (let i = 0; i < 2; i++) {
    const diffMs = targetDateMs - getWallUtcMs(guess);
    if (diffMs === 0) return guess;
    guess = new Date(guess.getTime() + diffMs);
  }
  if (getWallUtcMs(guess) < targetDateMs) {
    let lo = guess.getTime();
    let hi = lo + 4 * 3600_000;
    while (getWallUtcMs(new Date(hi)) < targetDateMs) {
      hi += 4 * 3600_000;
    }
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (getWallUtcMs(new Date(mid)) < targetDateMs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return new Date(lo);
  }
  return guess;
}

function getTenantDayBounds(now: Date, timeZone: string): { dayStart: Date; dayEnd: Date } {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
    const y = Number(parts.year);
    const m = Number(parts.month);
    const d = Number(parts.day);
    const dayStart = localMidnightToUtc(y, m, d, timeZone);
    const nextLocal = new Date(Date.UTC(y, m - 1, d + 1));
    const dayEnd = localMidnightToUtc(
      nextLocal.getUTCFullYear(),
      nextLocal.getUTCMonth() + 1,
      nextLocal.getUTCDate(),
      timeZone,
    );
    return { dayStart, dayEnd };
  } catch {
    const IST_OFFSET_MS = 330 * 60_000;
    const istNow = new Date(now.getTime() + IST_OFFSET_MS);
    const dayStart = new Date(
      Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 0, 0, 0) - IST_OFFSET_MS,
    );
    return { dayStart, dayEnd: new Date(dayStart.getTime() + 24 * 3600_000) };
  }
}

export async function registerReportRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/dashboard/summary',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Dashboard'],
        summary: 'Role-scoped operational dashboard summary (Admin vs Supervisor)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) {
        return reply.status(200).send({
          data: { scope: 'PLATFORM', todaySchedule: [] },
          meta: { requestId: request.id },
        });
      }

      const now = new Date();
      const isSupervisor = principal.tenantRoleCode === 'SUPERVISOR';
      const canReadAllAppointments = hasPermission(principal, 'appointments.read_all');
      const canSeeFinance = hasPermission(principal, 'invoices.read_all') || hasPermission(principal, 'reports.read');

      const data = await withTenantDb(principal.tenantId, async (tx) => {
        const tenantRow = await tx.tenant.findUnique({
          where: { id: principal.tenantId! },
          select: { defaultTimezone: true },
        });
        const { dayStart, dayEnd } = getTenantDayBounds(now, tenantRow?.defaultTimezone ?? 'Asia/Kolkata');
        if (isSupervisor) {
          const self = await tx.tenantUser.findUnique({
            where: { tenantId_userId: { tenantId: principal.tenantId!, userId: principal.userId } },
          });
          const myId = self?.id ?? '00000000-0000-0000-0000-000000000000';

          const [myVisitsToday, myJobsCompletedToday, myPendingDrafts, upcomingVisits] = await Promise.all([
            tx.appointment.count({
              where: {
                tenantId: principal.tenantId!,
                assignedSupervisorId: myId,
                status: { in: ['CONFIRMED', 'COMPLETED'] },
                scheduledStart: { gte: dayStart, lt: dayEnd },
              },
            }),
            tx.serviceJob.count({
              where: {
                tenantId: principal.tenantId!,
                assignedSupervisorId: myId,
                status: 'COMPLETED',
                completedAt: { gte: dayStart, lt: dayEnd },
              },
            }),
            tx.inspection.count({
              where: {
                tenantId: principal.tenantId!,
                inspectorTenantUserId: myId,
                status: 'IN_PROGRESS',
              },
            }),
            tx.appointment.findMany({
              where: {
                tenantId: principal.tenantId!,
                assignedSupervisorId: myId,
                status: 'CONFIRMED',
                scheduledStart: { gte: dayStart, lt: dayEnd },
              },
              orderBy: { scheduledStart: 'asc' },
              take: 5,
            }),
          ]);

          const siteIds = [...new Set(upcomingVisits.map((a) => a.siteId))];
          const sites = siteIds.length
            ? await tx.customerSite.findMany({
                where: { id: { in: siteIds }, tenantId: principal.tenantId! },
                select: { id: true, label: true, city: true },
              })
            : [];
          const siteMap = new Map(sites.map((s) => [s.id, s]));

          return {
            scope: 'SUPERVISOR' as const,
            todayAssignments: myVisitsToday,
            completedTasks: myJobsCompletedToday,
            pendingInspectionDrafts: myPendingDrafts,
            todaySchedule: upcomingVisits.map((a) => ({
              id: a.id,
              number: a.appointmentNumber,
              status: a.status,
              scheduledStart: a.scheduledStart,
              scheduledEnd: a.scheduledEnd,
              siteLabel: siteMap.get(a.siteId)?.label ?? 'Assigned Site',
              city: siteMap.get(a.siteId)?.city ?? '',
            })),
          };
        }

        const [
          openEnquiries,
          todaysVisits,
          pendingQuotations,
          approvedQuotesAwaitingBooking,
          inProgressJobs,
          pendingInvoices,
          upcomingVisits,
        ] = await Promise.all([
          tx.enquiry.count({
            where: { tenantId: principal.tenantId!, status: { in: ['NEW', 'IN_PROGRESS', 'AWAITING_CUSTOMER'] } },
          }),
          canReadAllAppointments
            ? tx.appointment.count({
                where: {
                  tenantId: principal.tenantId!,
                  status: { in: ['CONFIRMED', 'COMPLETED'] },
                  scheduledStart: { gte: dayStart, lt: dayEnd },
                },
              })
            : Promise.resolve(0),
          tx.quotation.count({
            where: { tenantId: principal.tenantId!, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'SENT'] } },
          }),
          tx.quotation.count({
            where: { tenantId: principal.tenantId!, status: 'CUSTOMER_APPROVED' },
          }),
          tx.serviceJob.count({
            where: { tenantId: principal.tenantId!, status: 'IN_PROGRESS' },
          }),
          canSeeFinance
            ? tx.invoice.aggregate({
                where: { tenantId: principal.tenantId!, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
                _count: { _all: true },
                _sum: { totalAmount: true, paidAmount: true },
              })
            : Promise.resolve(null),
          canReadAllAppointments
            ? tx.appointment.findMany({
                where: {
                  tenantId: principal.tenantId!,
                  status: { in: ['CONFIRMED', 'REQUESTED'] },
                  scheduledStart: { gte: dayStart, lt: dayEnd },
                },
                orderBy: { scheduledStart: 'asc' },
                take: 5,
              })
            : Promise.resolve([]),
        ]);

        const pendingBalance = pendingInvoices
          ? new Decimal(pendingInvoices._sum.totalAmount?.toString() ?? '0').minus(
              pendingInvoices._sum.paidAmount?.toString() ?? '0',
            )
          : new Decimal(0);

        const siteIds = [...new Set(upcomingVisits.map((a) => a.siteId))];
        const sites = siteIds.length
          ? await tx.customerSite.findMany({
              where: { id: { in: siteIds }, tenantId: principal.tenantId! },
              select: { id: true, label: true, city: true },
            })
          : [];
        const siteMap = new Map(sites.map((s) => [s.id, s]));

        return {
          scope: 'ADMIN' as const,
          openEnquiries,
          todaysVisits,
          pendingQuotations,
          approvedQuotesAwaitingBooking,
          inProgressJobs,
          pendingInvoiceCount: pendingInvoices ? pendingInvoices._count._all : 0,
          pendingPaymentsTotal: canSeeFinance ? roundMoney(pendingBalance) : null,
          todaySchedule: upcomingVisits.map((a) => ({
            id: a.id,
            number: a.appointmentNumber,
            status: a.status,
            scheduledStart: a.scheduledStart,
            scheduledEnd: a.scheduledEnd,
            siteLabel: siteMap.get(a.siteId)?.label ?? 'Site',
            city: siteMap.get(a.siteId)?.city ?? '',
          })),
        };
      });

      return reply.status(200).send({ data, meta: { requestId: request.id } });
    },
  );

  r.get(
    '/reports/:reportType',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Reports'],
        summary: 'Generate MVP summary reports with optional CSV export',
        security: [{ bearerAuth: [] }],
        params: z.object({
          reportType: z.enum(['enquiries', 'appointments', 'quotations', 'jobs', 'finance', 'workload']),
        }),
        querystring: z.object({
          format: z.enum(['json', 'csv']).default('json'),
        }),
        produces: ['application/json', 'text/csv'],
        response: {
          200: z.union([
            z.object({
              data: z.object({
                reportType: z.string(),
                rows: z.array(z.record(z.unknown())),
              }),
              meta: z.object({
                requestId: z.string(),
                truncated: z.boolean().optional(),
                limit: z.number().int().optional(),
                notice: z.string().optional(),
              }),
            }),
            z.string(),
          ]),
        },
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      if (!principal.tenantId) throw new ForbiddenError('Tenant context required');
      assertPermission(principal, 'reports.read');

      const { reportType } = request.params;
      let isTruncated = false;
      const rows = await withTenantDb(principal.tenantId, async (tx) => {
        if (reportType === 'enquiries') {
          const grouped = await tx.enquiry.groupBy({
            by: ['status'],
            where: { tenantId: principal.tenantId! },
            _count: { _all: true },
          });
          return grouped.map((g) => ({ status: g.status, count: g._count._all }));
        }
        if (reportType === 'appointments') {
          const grouped = await tx.appointment.groupBy({
            by: ['status'],
            where: { tenantId: principal.tenantId! },
            _count: { _all: true },
          });
          return grouped.map((g) => ({ status: g.status, count: g._count._all }));
        }
        if (reportType === 'quotations') {
          const grouped = await tx.quotation.groupBy({
            by: ['status'],
            where: { tenantId: principal.tenantId! },
            _count: { _all: true },
          });
          return grouped.map((g) => ({ status: g.status, count: g._count._all }));
        }
        if (reportType === 'jobs') {
          const grouped = await tx.serviceJob.groupBy({
            by: ['status'],
            where: { tenantId: principal.tenantId! },
            _count: { _all: true },
          });
          return grouped.map((g) => ({ status: g.status, count: g._count._all }));
        }
        if (reportType === 'finance') {
          if (request.query.format !== 'csv') {
            const rawInvs = await tx.invoice.findMany({
              where: { tenantId: principal.tenantId!, status: { not: 'VOID' } },
              select: { invoiceNumber: true, status: true, currency: true, totalAmount: true, paidAmount: true, issuedAt: true },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              take: 201,
            });
            isTruncated = rawInvs.length > 200;
            const invs = isTruncated ? rawInvs.slice(0, 200) : rawInvs;
            return invs.map((i) => ({
              invoiceNumber: i.invoiceNumber,
              status: i.status,
              currency: i.currency,
              totalAmount: i.totalAmount.toString(),
              paidAmount: i.paidAmount.toString(),
              outstanding: roundMoney(new Decimal(i.totalAmount.toString()).minus(i.paidAmount.toString())),
              issuedAt: i.issuedAt ? i.issuedAt.toISOString().slice(0, 10) : '',
            }));
          }

          const allRows: Array<Record<string, unknown>> = [];
          let cursorId: string | undefined;
          const batchSize = 500;
          while (true) {
            const batch = await tx.invoice.findMany({
              where: { tenantId: principal.tenantId!, status: { not: 'VOID' } },
              select: { id: true, invoiceNumber: true, status: true, currency: true, totalAmount: true, paidAmount: true, issuedAt: true },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              take: batchSize,
              ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
            });
            for (const i of batch) {
              allRows.push({
                invoiceNumber: i.invoiceNumber,
                status: i.status,
                currency: i.currency,
                totalAmount: i.totalAmount.toString(),
                paidAmount: i.paidAmount.toString(),
                outstanding: roundMoney(new Decimal(i.totalAmount.toString()).minus(i.paidAmount.toString())),
                issuedAt: i.issuedAt ? i.issuedAt.toISOString().slice(0, 10) : '',
              });
            }
            if (batch.length < batchSize) break;
            cursorId = batch[batch.length - 1]!.id;
          }
          return allRows;
        }
        // workload
        const staff = await tx.tenantUser.findMany({
          where: { tenantId: principal.tenantId!, isActive: true },
          include: { user: { select: { fullName: true } }, role: { select: { code: true } } },
        });
        const staffIds = staff.map((s) => s.id);
        const [apptGroups, jobGroups] = staffIds.length
          ? await Promise.all([
              tx.appointment.groupBy({
                by: ['assignedSupervisorId'],
                where: { tenantId: principal.tenantId!, assignedSupervisorId: { in: staffIds } },
                _count: { _all: true },
              }),
              tx.serviceJob.groupBy({
                by: ['assignedSupervisorId'],
                where: { tenantId: principal.tenantId!, assignedSupervisorId: { in: staffIds } },
                _count: { _all: true },
              }),
            ])
          : [[], []];

        const apptCountMap = new Map<string, number>();
        for (const g of apptGroups) {
          if (g.assignedSupervisorId) apptCountMap.set(g.assignedSupervisorId, g._count._all);
        }
        const jobCountMap = new Map<string, number>();
        for (const g of jobGroups) {
          if (g.assignedSupervisorId) jobCountMap.set(g.assignedSupervisorId, g._count._all);
        }

        return staff.map((s) => ({
          staffName: s.user.fullName,
          role: s.role.code,
          assignedAppointments: apptCountMap.get(s.id) ?? 0,
          assignedJobs: jobCountMap.get(s.id) ?? 0,
        }));
      });

      if (request.query.format === 'csv') {
        return reply
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header('Content-Disposition', `attachment; filename="fieldo-${reportType}-report.csv"`)
          .status(200)
          .send(toCsv(rows));
      }

      return reply.status(200).send({
        data: { reportType, rows },
        meta: {
          requestId: request.id,
          ...(isTruncated
            ? {
                truncated: true,
                limit: 200,
                notice: 'Showing the latest 200 non-void invoices. Export CSV for the complete report.',
              }
            : {}),
        },
      });
    },
  );
}
