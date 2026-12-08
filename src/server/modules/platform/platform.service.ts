import { Decimal } from 'decimal.js';
import type {
  PlatformBillingMode,
  PlatformInvoicePercentBasis,
  PlatformTenantBillingConfig,
  Prisma,
  TenantStatus,
} from '@prisma/client';
import { ConflictError, NotFoundError, ValidationError } from '../../foundation/errors/app-error.js';
import { recordAudit } from '../../foundation/audit/audit.service.js';
import { hashPassword } from '../../foundation/security/password.js';
import { withPlatformBypassDb } from '../../foundation/tenancy/tenant-context.js';
import { addMoney, calculatePercent, multiplyMoney, roundMoney } from '../../shared-domain/money/money.js';

export interface TenantPeriodUsageMetrics {
  tenantId: string;
  periodStart: Date;
  periodEnd: Date;
  servicesTakenCount: number;
  appointmentsCount: number;
  billableAppointmentsCount: number;
  customerInvoicesCount: number;
  customerInvoicesBasisTotal: string;
}

export interface PlatformInvoiceLineItem {
  code: 'PER_APPOINTMENT_FEE' | 'INVOICE_PERCENTAGE_FEE';
  description: string;
  quantity: string;
  unitRate: string;
  amount: string;
}

/**
 * Pure deterministic calculation for Platform-to-Tenant billing based on
 * per-appointment flat fees and/or percentage of customer invoice totals.
 */
export function computePlatformBillingPreview(params: {
  usage: TenantPeriodUsageMetrics;
  tenantCurrency: string;
  config: Pick<
    PlatformTenantBillingConfig,
    | 'billingMode'
    | 'perAppointmentEnabled'
    | 'perAppointmentFee'
    | 'billableAppointmentStatuses'
    | 'invoicePercentEnabled'
    | 'invoicePercentageRate'
    | 'invoicePercentBasis'
    | 'billableInvoiceStatuses'
    | 'billingCurrency'
    | 'taxRatePercent'
  >;
}) {
  const { usage, config, tenantCurrency } = params;
  if (config.invoicePercentEnabled && tenantCurrency !== config.billingCurrency) {
    throw new ValidationError(
      `Invoice percentage billing requires tenant currency (${tenantCurrency}) to match billingCurrency (${config.billingCurrency})`,
    );
  }
  const lineItems: PlatformInvoiceLineItem[] = [];

  if (config.perAppointmentEnabled) {
    const fee = config.perAppointmentFee.toString();
    const amount = multiplyMoney(usage.billableAppointmentsCount, fee);
    lineItems.push({
      code: 'PER_APPOINTMENT_FEE',
      description: `Appointment usage fee (${usage.billableAppointmentsCount} billable appointments @ ${config.billingCurrency} ${roundMoney(fee)})`,
      quantity: String(usage.billableAppointmentsCount),
      unitRate: roundMoney(fee),
      amount,
    });
  }

  if (config.invoicePercentEnabled) {
    const pctRate = config.invoicePercentageRate.toString();
    const amount = calculatePercent(usage.customerInvoicesBasisTotal, pctRate);
    lineItems.push({
      code: 'INVOICE_PERCENTAGE_FEE',
      description: `Platform share (${pctRate}% of ${config.billingCurrency} ${roundMoney(usage.customerInvoicesBasisTotal)} across ${usage.customerInvoicesCount} customer invoices)`,
      quantity: roundMoney(usage.customerInvoicesBasisTotal),
      unitRate: `${pctRate}%`,
      amount,
    });
  }

  const subtotalAmount = addMoney(...lineItems.map((l) => l.amount));
  const taxAmount = calculatePercent(subtotalAmount, config.taxRatePercent.toString());
  const totalAmount = addMoney(subtotalAmount, taxAmount);

  return {
    currency: config.billingCurrency,
    usage,
    lineItems,
    subtotalAmount,
    taxRatePercent: config.taxRatePercent.toString(),
    taxAmount,
    totalAmount,
  };
}

/**
 * Queries aggregated operational usage for a tenant over [periodStart, periodEnd].
 * Safely returns zero metrics if Phase 1C/1E operational tables are not yet migrated.
 */
export async function queryTenantPeriodUsage(
  tx: Prisma.TransactionClient,
  tenantId: string,
  periodStart: Date,
  periodEnd: Date,
  config?: Pick<
    PlatformTenantBillingConfig,
    'billableAppointmentStatuses' | 'invoicePercentBasis' | 'billableInvoiceStatuses'
  > | null,
): Promise<TenantPeriodUsageMetrics> {
  const tableRows = await tx.$queryRaw<Array<{ table_name: string }>>`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name IN ('appointments', 'service_jobs', 'invoices')
  `;
  const existingTables = new Set(tableRows.map((r) => r.table_name));

  let servicesTakenCount = 0;
  let appointmentsCount = 0;
  let billableAppointmentsCount = 0;
  let customerInvoicesCount = 0;
  let customerInvoicesBasisTotal = '0.00';

  if (existingTables.has('service_jobs')) {
    const res = await tx.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT COUNT(*)::bigint AS cnt
      FROM service_jobs
      WHERE tenant_id = ${tenantId}::uuid
        AND status = 'COMPLETED'
        AND completed_at >= ${periodStart}
        AND completed_at < ${periodEnd}
    `;
    servicesTakenCount = Number(res[0]?.cnt ?? 0n);
  }

  if (existingTables.has('appointments')) {
    const billableStatuses = config?.billableAppointmentStatuses ?? ['COMPLETED'];
    const apptRes = await tx.$queryRaw<Array<{ total_cnt: bigint; billable_cnt: bigint }>>`
      SELECT
        COUNT(*)::bigint AS total_cnt,
        COUNT(*) FILTER (WHERE status::text = ANY(${billableStatuses}::text[]))::bigint AS billable_cnt
      FROM appointments
      WHERE tenant_id = ${tenantId}::uuid
        AND scheduled_start >= ${periodStart}
        AND scheduled_start < ${periodEnd}
    `;
    appointmentsCount = Number(apptRes[0]?.total_cnt ?? 0n);
    billableAppointmentsCount = Number(apptRes[0]?.billable_cnt ?? 0n);
  }

  if (existingTables.has('invoices')) {
    const invoiceStatuses = config?.billableInvoiceStatuses ?? ['ISSUED', 'PARTIALLY_PAID', 'PAID'];
    const useGrandTotal = config?.invoicePercentBasis === 'GRAND_TOTAL';
    const invRes = useGrandTotal
      ? await tx.$queryRaw<Array<{ cnt: bigint; total: string | null }>>`
          SELECT COUNT(*)::bigint AS cnt, COALESCE(SUM(total_amount), 0)::text AS total
          FROM invoices
          WHERE tenant_id = ${tenantId}::uuid
            AND status::text = ANY(${invoiceStatuses}::text[])
            AND issued_at >= ${periodStart}
            AND issued_at < ${periodEnd}
        `
      : await tx.$queryRaw<Array<{ cnt: bigint; total: string | null }>>`
          SELECT COUNT(*)::bigint AS cnt, COALESCE(SUM(subtotal_amount), 0)::text AS total
          FROM invoices
          WHERE tenant_id = ${tenantId}::uuid
            AND status::text = ANY(${invoiceStatuses}::text[])
            AND issued_at >= ${periodStart}
            AND issued_at < ${periodEnd}
        `;
    customerInvoicesCount = Number(invRes[0]?.cnt ?? 0n);
    customerInvoicesBasisTotal = roundMoney(invRes[0]?.total ?? '0');
  }

  return {
    tenantId,
    periodStart,
    periodEnd,
    servicesTakenCount,
    appointmentsCount,
    billableAppointmentsCount,
    customerInvoicesCount,
    customerInvoicesBasisTotal,
  };
}

export async function queryAllTenantsPeriodUsage(
  tx: Prisma.TransactionClient,
  tenants: Array<{
    id: string;
    billingConfig: Pick<
      PlatformTenantBillingConfig,
      'billableAppointmentStatuses' | 'invoicePercentBasis' | 'billableInvoiceStatuses'
    > | null;
  }>,
  periodStart: Date,
  periodEnd: Date,
): Promise<Map<string, TenantPeriodUsageMetrics>> {
  const result = new Map<string, TenantPeriodUsageMetrics>();
  for (const t of tenants) {
    result.set(t.id, {
      tenantId: t.id,
      periodStart,
      periodEnd,
      servicesTakenCount: 0,
      appointmentsCount: 0,
      billableAppointmentsCount: 0,
      customerInvoicesCount: 0,
      customerInvoicesBasisTotal: '0.00',
    });
  }
  if (tenants.length === 0) return result;

  const tableRows = await tx.$queryRaw<Array<{ table_name: string }>>`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name IN ('appointments', 'service_jobs', 'invoices')
  `;
  const existingTables = new Set(tableRows.map((r) => r.table_name));
  const tenantIds = tenants.map((t) => t.id);

  if (existingTables.has('service_jobs')) {
    const jobRows = await tx.$queryRaw<Array<{ tenant_id: string; cnt: bigint }>>`
      SELECT tenant_id::text, COUNT(*)::bigint AS cnt
      FROM service_jobs
      WHERE tenant_id = ANY(${tenantIds}::uuid[])
        AND status = 'COMPLETED'
        AND completed_at >= ${periodStart}
        AND completed_at < ${periodEnd}
      GROUP BY tenant_id
    `;
    for (const row of jobRows) {
      const m = result.get(row.tenant_id);
      if (m) m.servicesTakenCount = Number(row.cnt);
    }
  }

  if (existingTables.has('appointments')) {
    const totalRows = await tx.$queryRaw<Array<{ tenant_id: string; cnt: bigint }>>`
      SELECT tenant_id::text, COUNT(*)::bigint AS cnt
      FROM appointments
      WHERE tenant_id = ANY(${tenantIds}::uuid[])
        AND scheduled_start >= ${periodStart}
        AND scheduled_start < ${periodEnd}
      GROUP BY tenant_id
    `;
    for (const row of totalRows) {
      const m = result.get(row.tenant_id);
      if (m) m.appointmentsCount = Number(row.cnt);
    }

    const billableRows = await tx.$queryRaw<Array<{ tenant_id: string; status: string; cnt: bigint }>>`
      SELECT tenant_id::text, status::text, COUNT(*)::bigint AS cnt
      FROM appointments
      WHERE tenant_id = ANY(${tenantIds}::uuid[])
        AND scheduled_start >= ${periodStart}
        AND scheduled_start < ${periodEnd}
      GROUP BY tenant_id, status
    `;
    const apptByTenant = new Map<string, Array<{ status: string; cnt: number }>>();
    for (const row of billableRows) {
      const arr = apptByTenant.get(row.tenant_id) ?? [];
      arr.push({ status: row.status, cnt: Number(row.cnt) });
      apptByTenant.set(row.tenant_id, arr);
    }
    for (const t of tenants) {
      const allowed = new Set(t.billingConfig?.billableAppointmentStatuses ?? ['COMPLETED']);
      const rows = apptByTenant.get(t.id) ?? [];
      const m = result.get(t.id)!;
      m.billableAppointmentsCount = rows.reduce((acc, r) => (allowed.has(r.status) ? acc + r.cnt : acc), 0);
    }
  }

  if (existingTables.has('invoices')) {
    const invRows = await tx.$queryRaw<
      Array<{ tenant_id: string; status: string; cnt: bigint; subtotal_sum: string | null; total_sum: string | null }>
    >`
      SELECT
        tenant_id::text,
        status::text,
        COUNT(*)::bigint AS cnt,
        COALESCE(SUM(subtotal_amount), 0)::text AS subtotal_sum,
        COALESCE(SUM(total_amount), 0)::text AS total_sum
      FROM invoices
      WHERE tenant_id = ANY(${tenantIds}::uuid[])
        AND issued_at >= ${periodStart}
        AND issued_at < ${periodEnd}
      GROUP BY tenant_id, status
    `;
    const invByTenant = new Map<
      string,
      Array<{ status: string; cnt: number; subtotal: string; total: string }>
    >();
    for (const row of invRows) {
      const arr = invByTenant.get(row.tenant_id) ?? [];
      arr.push({
        status: row.status,
        cnt: Number(row.cnt),
        subtotal: row.subtotal_sum ?? '0',
        total: row.total_sum ?? '0',
      });
      invByTenant.set(row.tenant_id, arr);
    }
    for (const t of tenants) {
      const allowed = new Set(t.billingConfig?.billableInvoiceStatuses ?? ['ISSUED', 'PARTIALLY_PAID', 'PAID']);
      const useGrand = t.billingConfig?.invoicePercentBasis === 'GRAND_TOTAL';
      const rows = invByTenant.get(t.id) ?? [];
      const m = result.get(t.id)!;
      let cnt = 0;
      let basis = new Decimal(0);
      for (const r of rows) {
        if (allowed.has(r.status)) {
          cnt += r.cnt;
          basis = basis.plus(useGrand ? r.total : r.subtotal);
        }
      }
      m.customerInvoicesCount = cnt;
      m.customerInvoicesBasisTotal = roundMoney(basis);
    }
  }

  return result;
}

export async function listPlatformTenants() {
  return withPlatformBypassDb((tx) =>
    tx.tenant.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        settings: { select: { businessDisplayName: true, supportEmail: true, supportPhone: true } },
        billingConfig: true,
        whatsappIntegrations: {
          select: { id: true, phoneNumberId: true, displayPhoneNumber: true, integrationStatus: true },
        },
        _count: { select: { memberships: true, platformInvoices: true } },
      },
    }),
  );
}

export async function createPlatformTenant(params: {
  actorUserId: string;
  name: string;
  slug: string;
  countryCode: string;
  defaultCurrency: string;
  defaultTimezone: string;
  ownerEmail: string;
  ownerFullName: string;
  ownerPassword: string;
  ownerPhone?: string;
  ipAddress?: string;
}) {
  const normalizedSlug = params.slug.trim().toLowerCase();
  const normalizedEmail = params.ownerEmail.trim().toLowerCase();
  const passwordHash = await hashPassword(params.ownerPassword);

  return withPlatformBypassDb(async (tx) => {
    const existingSlug = await tx.tenant.findUnique({ where: { slug: normalizedSlug } });
    if (existingSlug) throw new ConflictError('Tenant slug already exists', 'SLUG_TAKEN');

    const ownerRole = await tx.role.findUnique({ where: { code: 'TENANT_OWNER' } });
    if (!ownerRole) throw new NotFoundError('TENANT_OWNER role not seeded');

    const tenant = await tx.tenant.create({
      data: {
        name: params.name,
        slug: normalizedSlug,
        status: 'ACTIVE',
        countryCode: params.countryCode,
        defaultCurrency: params.defaultCurrency,
        defaultTimezone: params.defaultTimezone,
      },
    });

    await tx.tenantSettings.create({
      data: {
        tenantId: tenant.id,
        businessDisplayName: params.name,
        supportEmail: normalizedEmail,
        supportPhone: params.ownerPhone ?? null,
      },
    });

    await tx.platformTenantBillingConfig.create({
      data: {
        tenantId: tenant.id,
        billingMode: 'NONE',
        billingCurrency: params.defaultCurrency,
        updatedByUserId: params.actorUserId,
      },
    });

    let ownerUser = await tx.user.findUnique({ where: { email: normalizedEmail } });
    if (ownerUser && !ownerUser.isActive) {
      throw new ConflictError('Owner account exists but is deactivated', 'OWNER_USER_INACTIVE');
    }
    const reusedOwner = Boolean(ownerUser);
    if (!ownerUser) {
      ownerUser = await tx.user.create({
        data: {
          email: normalizedEmail,
          fullName: params.ownerFullName,
          phone: params.ownerPhone ?? null,
          passwordHash,
          isActive: true,
        },
      });
    }

    await tx.tenantUser.create({
      data: {
        tenantId: tenant.id,
        userId: ownerUser.id,
        roleId: ownerRole.id,
        isActive: true,
      },
    });

    await recordAudit(
      {
        tenantId: tenant.id,
        actorUserId: params.actorUserId,
        action: 'PLATFORM_TENANT_CREATED',
        resourceType: 'tenant',
        resourceId: tenant.id,
        metadata: { slug: tenant.slug, ownerEmail: normalizedEmail, reusedOwner },
        ipAddress: params.ipAddress,
      },
      tx,
    );

    return {
      ...tenant,
      ownerAccountStatus: reusedOwner ? ('EXISTING_ACCOUNT_REUSED' as const) : ('CREATED' as const),
      ownerAccountMessage: reusedOwner
        ? 'Existing active user account reused as tenant owner; sign in with existing credentials.'
        : 'New tenant owner account created with the provided initial password.',
    };
  });
}

export async function updatePlatformTenantStatus(params: {
  actorUserId: string;
  tenantId: string;
  status: TenantStatus;
  ipAddress?: string;
}) {
  return withPlatformBypassDb(async (tx) => {
    const tenant = await tx.tenant.update({
      where: { id: params.tenantId },
      data: { status: params.status },
    });
    if (params.status === 'SUSPENDED' || params.status === 'DEACTIVATED') {
      await tx.userSession.updateMany({
        where: { activeTenantId: params.tenantId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: `TENANT_${params.status}` },
      });
    }
    await recordAudit(
      {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        action: 'PLATFORM_TENANT_STATUS_CHANGED',
        resourceType: 'tenant',
        resourceId: params.tenantId,
        metadata: { status: params.status },
        ipAddress: params.ipAddress,
      },
      tx,
    );
    return tenant;
  });
}

export async function upsertTenantBillingConfig(params: {
  actorUserId: string;
  tenantId: string;
  perAppointmentEnabled: boolean;
  perAppointmentFee: string;
  billableAppointmentStatuses: string[];
  invoicePercentEnabled: boolean;
  invoicePercentageRate: string;
  invoicePercentBasis: PlatformInvoicePercentBasis;
  billableInvoiceStatuses: string[];
  billingCurrency: string;
  taxRatePercent: string;
  notes?: string | null;
  ipAddress?: string;
}) {
  let billingMode: PlatformBillingMode = 'NONE';
  if (params.perAppointmentEnabled && params.invoicePercentEnabled) {
    billingMode = 'COMBINED';
  } else if (params.perAppointmentEnabled) {
    billingMode = 'PER_APPOINTMENT';
  } else if (params.invoicePercentEnabled) {
    billingMode = 'INVOICE_PERCENTAGE';
  }

  return withPlatformBypassDb(async (tx) => {
    const tenant = await tx.tenant.findUnique({ where: { id: params.tenantId } });
    if (!tenant) throw new NotFoundError('Tenant not found');
    if (params.invoicePercentEnabled && tenant.defaultCurrency !== params.billingCurrency) {
      throw new ValidationError(
        `Invoice percentage billing requires tenant currency (${tenant.defaultCurrency}) to match billingCurrency (${params.billingCurrency})`,
      );
    }

    const config = await tx.platformTenantBillingConfig.upsert({
      where: { tenantId: params.tenantId },
      update: {
        billingMode,
        perAppointmentEnabled: params.perAppointmentEnabled,
        perAppointmentFee: params.perAppointmentFee,
        billableAppointmentStatuses: params.billableAppointmentStatuses,
        invoicePercentEnabled: params.invoicePercentEnabled,
        invoicePercentageRate: params.invoicePercentageRate,
        invoicePercentBasis: params.invoicePercentBasis,
        billableInvoiceStatuses: params.billableInvoiceStatuses,
        billingCurrency: params.billingCurrency,
        taxRatePercent: params.taxRatePercent,
        notes: params.notes ?? null,
        updatedByUserId: params.actorUserId,
        version: { increment: 1 },
      },
      create: {
        tenantId: params.tenantId,
        billingMode,
        perAppointmentEnabled: params.perAppointmentEnabled,
        perAppointmentFee: params.perAppointmentFee,
        billableAppointmentStatuses: params.billableAppointmentStatuses,
        invoicePercentEnabled: params.invoicePercentEnabled,
        invoicePercentageRate: params.invoicePercentageRate,
        invoicePercentBasis: params.invoicePercentBasis,
        billableInvoiceStatuses: params.billableInvoiceStatuses,
        billingCurrency: params.billingCurrency,
        taxRatePercent: params.taxRatePercent,
        notes: params.notes ?? null,
        updatedByUserId: params.actorUserId,
      },
    });

    await recordAudit(
      {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        action: 'PLATFORM_BILLING_CONFIG_UPDATED',
        resourceType: 'platform_tenant_billing_config',
        resourceId: config.id,
        metadata: {
          billingMode,
          perAppointmentFee: params.perAppointmentFee,
          invoicePercentageRate: params.invoicePercentageRate,
        },
        ipAddress: params.ipAddress,
      },
      tx,
    );

    return config;
  });
}

export async function generatePlatformTenantInvoice(params: {
  actorUserId: string;
  tenantId: string;
  periodStart: Date;
  periodEnd: Date;
  dueAt?: Date;
  ipAddress?: string;
}) {
  if (params.periodEnd <= params.periodStart) {
    throw new ValidationError('periodEnd must be after periodStart');
  }
  if (params.periodEnd > new Date()) {
    throw new ValidationError('Cannot generate a platform invoice for an open or future billing period');
  }

  return withPlatformBypassDb(async (tx) => {
    const tenant = await tx.tenant.findUnique({
      where: { id: params.tenantId },
      include: { billingConfig: true },
    });
    await tx.$executeRaw`SELECT 1 FROM tenants WHERE id = ${params.tenantId}::uuid FOR UPDATE`;
    if (!tenant) throw new NotFoundError('Tenant not found');
    if (!tenant.billingConfig || tenant.billingConfig.billingMode === 'NONE') {
      throw new ValidationError('Tenant has no active platform billing rule configured');
    }
    if (tenant.billingConfig.invoicePercentEnabled && tenant.defaultCurrency !== tenant.billingConfig.billingCurrency) {
      throw new ValidationError(
        `Invoice percentage billing requires tenant currency (${tenant.defaultCurrency}) to match billingCurrency (${tenant.billingConfig.billingCurrency})`,
      );
    }

    const overlapping = await tx.platformTenantInvoice.findFirst({
      where: {
        tenantId: params.tenantId,
        status: { not: 'VOID' },
        periodStart: { lt: params.periodEnd },
        periodEnd: { gt: params.periodStart },
      },
    });
    if (overlapping) {
      throw new ConflictError(
        `A non-void platform invoice (${overlapping.invoiceNumber}) already overlaps this period`,
        'OVERLAPPING_BILLING_PERIOD',
      );
    }

    const usage = await queryTenantPeriodUsage(
      tx,
      params.tenantId,
      params.periodStart,
      params.periodEnd,
      tenant.billingConfig,
    );

    const preview = computePlatformBillingPreview({
      usage,
      tenantCurrency: tenant.defaultCurrency,
      config: tenant.billingConfig,
    });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('platform_invoice_number'))`;
    const count = await tx.platformTenantInvoice.count();
    const ym = `${params.periodEnd.getUTCFullYear()}${String(params.periodEnd.getUTCMonth() + 1).padStart(2, '0')}`;
    const invoiceNumber = `PLAT-${ym}-${String(count + 1).padStart(5, '0')}`;

    const invoice = await tx.platformTenantInvoice.create({
      data: {
        tenantId: params.tenantId,
        invoiceNumber,
        status: 'DRAFT',
        periodStart: params.periodStart,
        periodEnd: params.periodEnd,
        currency: preview.currency,
        servicesTakenCount: usage.servicesTakenCount,
        appointmentsCount: usage.appointmentsCount,
        billableAppointmentsCount: usage.billableAppointmentsCount,
        customerInvoicesCount: usage.customerInvoicesCount,
        customerInvoicesBasisTotal: usage.customerInvoicesBasisTotal,
        configSnapshotJson: tenant.billingConfig as unknown as Prisma.InputJsonValue,
        lineItemsJson: preview.lineItems as unknown as Prisma.InputJsonValue,
        subtotalAmount: preview.subtotalAmount,
        taxAmount: preview.taxAmount,
        totalAmount: preview.totalAmount,
        dueAt: params.dueAt ?? null,
        createdByUserId: params.actorUserId,
      },
    });

    await recordAudit(
      {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        action: 'PLATFORM_INVOICE_CREATED',
        resourceType: 'platform_tenant_invoice',
        resourceId: invoice.id,
        metadata: { invoiceNumber, totalAmount: preview.totalAmount },
        ipAddress: params.ipAddress,
      },
      tx,
    );

    return invoice;
  });
}

export async function issuePlatformInvoice(params: {
  actorUserId: string;
  invoiceId: string;
  ipAddress?: string;
}) {
  return withPlatformBypassDb(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM platform_tenant_invoices WHERE id = ${params.invoiceId}::uuid FOR UPDATE`;
    const invoice = await tx.platformTenantInvoice.findUnique({ where: { id: params.invoiceId } });
    if (!invoice) throw new NotFoundError('Platform invoice not found');
    if (invoice.status !== 'DRAFT') {
      throw new ConflictError(`Cannot issue invoice in status ${invoice.status}`, 'INVALID_STATE_TRANSITION');
    }

    const isZeroTotal = new Decimal(invoice.totalAmount.toString()).lte(0);
    const updated = await tx.platformTenantInvoice.update({
      where: { id: invoice.id },
      data: {
        status: isZeroTotal ? 'PAID' : 'ISSUED',
        issuedAt: new Date(),
      },
    });

    await recordAudit(
      {
        tenantId: invoice.tenantId,
        actorUserId: params.actorUserId,
        action: 'PLATFORM_INVOICE_ISSUED',
        resourceType: 'platform_tenant_invoice',
        resourceId: invoice.id,
        metadata: { invoiceNumber: invoice.invoiceNumber },
        ipAddress: params.ipAddress,
      },
      tx,
    );

    return updated;
  });
}

export async function voidPlatformInvoice(params: {
  actorUserId: string;
  invoiceId: string;
  reason: string;
  ipAddress?: string;
}) {
  return withPlatformBypassDb(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM platform_tenant_invoices WHERE id = ${params.invoiceId}::uuid FOR UPDATE`;
    const invoice = await tx.platformTenantInvoice.findUnique({ where: { id: params.invoiceId } });
    if (!invoice) throw new NotFoundError('Platform invoice not found');
    const hasRecordedPayments = new Decimal(invoice.paidAmount.toString()).gt(0);
    const isPaidNonZeroInvoice = invoice.status === 'PAID' && new Decimal(invoice.totalAmount.toString()).gt(0);
    if (invoice.status === 'VOID' || hasRecordedPayments || isPaidNonZeroInvoice) {
      throw new ConflictError('Cannot void an invoice that is already void or has recorded payments');
    }

    const updated = await tx.platformTenantInvoice.update({
      where: { id: invoice.id },
      data: { status: 'VOID', voidedAt: new Date(), voidReason: params.reason },
    });

    await recordAudit(
      {
        tenantId: invoice.tenantId,
        actorUserId: params.actorUserId,
        action: 'PLATFORM_INVOICE_VOIDED',
        resourceType: 'platform_tenant_invoice',
        resourceId: invoice.id,
        metadata: { reason: params.reason },
        ipAddress: params.ipAddress,
      },
      tx,
    );

    return updated;
  });
}

export async function recordPlatformInvoicePayment(params: {
  actorUserId: string;
  invoiceId: string;
  amount: string;
  method: string;
  reference?: string;
  paidAt: Date;
  notes?: string;
  idempotencyKey?: string;
  ipAddress?: string;
}) {
  const rawAmt = new Decimal(params.amount);
  if (!rawAmt.isFinite() || rawAmt.lte(0) || rawAmt.decimalPlaces() > 2) {
    throw new ValidationError('Payment amount must be greater than zero with at most 2 decimal places');
  }
  const paymentAmt = rawAmt.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  return withPlatformBypassDb(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM platform_tenant_invoices WHERE id = ${params.invoiceId}::uuid FOR UPDATE`;
    const invoice = await tx.platformTenantInvoice.findUnique({ where: { id: params.invoiceId } });
    if (!invoice) throw new NotFoundError('Platform invoice not found');

    const scopedKey = params.idempotencyKey ? `${invoice.tenantId}:${params.idempotencyKey}` : undefined;
    if (scopedKey) {
      const existingPayment = await tx.platformTenantInvoicePayment.findUnique({
        where: { idempotencyKey: scopedKey },
      });
      if (existingPayment) {
        if (
          existingPayment.platformInvoiceId !== invoice.id ||
          !new Decimal(existingPayment.amount.toString()).equals(paymentAmt) ||
          existingPayment.method !== params.method ||
          (existingPayment.reference ?? null) !== (params.reference ?? null) ||
          (existingPayment.notes ?? null) !== (params.notes ?? null) ||
          existingPayment.paidAt.getTime() !== params.paidAt.getTime()
        ) {
          throw new ConflictError(
            'Idempotency-Key was already used for a different platform payment request',
            'IDEMPOTENCY_KEY_MISMATCH',
          );
        }
        const inv = await tx.platformTenantInvoice.findUnique({
          where: { id: existingPayment.platformInvoiceId },
          include: { payments: true },
        });
        return { payment: existingPayment, invoice: inv, idempotentReplay: true };
      }
    }

    if (invoice.status !== 'ISSUED' && invoice.status !== 'PARTIALLY_PAID') {
      throw new ConflictError(`Cannot record payment for invoice in status ${invoice.status}`);
    }

    const total = new Decimal(invoice.totalAmount.toString());
    const currentPaid = new Decimal(invoice.paidAmount.toString());
    const outstanding = total.minus(currentPaid);
    if (paymentAmt.gt(outstanding)) {
      throw new ValidationError(`Payment exceeds outstanding balance (${roundMoney(outstanding)})`);
    }

    const payment = await tx.platformTenantInvoicePayment.create({
      data: {
        platformInvoiceId: invoice.id,
        tenantId: invoice.tenantId,
        amount: roundMoney(paymentAmt),
        method: params.method,
        reference: params.reference ?? null,
        paidAt: params.paidAt,
        notes: params.notes ?? null,
        recordedByUserId: params.actorUserId,
        idempotencyKey: scopedKey ?? null,
      },
    });

    const nextPaid = currentPaid.plus(paymentAmt);
    const nextStatus = nextPaid.gte(total) ? 'PAID' : 'PARTIALLY_PAID';

    const updatedInvoice = await tx.platformTenantInvoice.update({
      where: { id: invoice.id },
      data: {
        paidAmount: roundMoney(nextPaid),
        status: nextStatus,
      },
      include: { payments: true },
    });

    await recordAudit(
      {
        tenantId: invoice.tenantId,
        actorUserId: params.actorUserId,
        action: 'PLATFORM_INVOICE_PAYMENT_RECORDED',
        resourceType: 'platform_tenant_invoice',
        resourceId: invoice.id,
        metadata: { amount: roundMoney(paymentAmt), method: params.method, nextStatus },
        ipAddress: params.ipAddress,
      },
      tx,
    );

    return { payment, invoice: updatedInvoice, idempotentReplay: false };
  });
}
