import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Calculator, FilePlus2, IndianRupee, Plus, Receipt } from 'lucide-react';
import { apiRequest, ApiError } from '@/api/client';
import { StatusChip } from '@/design-system/components/StatusChip';

interface TenantBillingConfig {
  id: string;
  billingMode: 'NONE' | 'PER_APPOINTMENT' | 'INVOICE_PERCENTAGE' | 'COMBINED';
  perAppointmentEnabled: boolean;
  perAppointmentFee: string;
  billableAppointmentStatuses?: string[];
  invoicePercentEnabled: boolean;
  invoicePercentageRate: string;
  invoicePercentBasis: 'SUBTOTAL' | 'GRAND_TOTAL';
  billableInvoiceStatuses?: string[];
  billingCurrency: string;
  taxRatePercent: string;
  notes: string | null;
}

interface PlatformUsageRow {
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  tenantStatus: string;
  billingConfig: TenantBillingConfig | null;
  usage: {
    servicesTakenCount: number;
    appointmentsCount: number;
    billableAppointmentsCount: number;
    customerInvoicesCount: number;
    customerInvoicesBasisTotal: string;
  };
  estimatedChargeTotal: string;
  billingCurrency: string;
}

interface PlatformInvoiceRow {
  id: string;
  tenantId: string;
  invoiceNumber: string;
  status: 'DRAFT' | 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';
  periodStart: string;
  periodEnd: string;
  currency: string;
  servicesTakenCount: number;
  appointmentsCount: number;
  billableAppointmentsCount: number;
  customerInvoicesCount: number;
  customerInvoicesBasisTotal: string;
  subtotalAmount: string;
  taxAmount: string;
  totalAmount: string;
  paidAmount: string;
  tenant: { id: string; name: string; slug: string };
}

export function PlatformAdminPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'usage' | 'tenants' | 'invoices'>('usage');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Create Tenant modal state
  const INITIAL_NEW_TENANT = {
    name: '',
    slug: '',
    ownerFullName: '',
    ownerEmail: '',
    ownerPassword: '',
    defaultCurrency: 'INR',
    defaultTimezone: 'Asia/Kolkata',
  };
  const [showNewTenant, setShowNewTenant] = useState(false);
  const [newTenant, setNewTenant] = useState(INITIAL_NEW_TENANT);
  const [pendingPayByInvoice, setPendingPayByInvoice] = useState<
    Record<string, { key: string; amount: string; method: string; paidAt: string }>
  >({});

  // Billing Config modal state
  const [editingBilling, setEditingBilling] = useState<PlatformUsageRow | null>(null);
  const [billingForm, setBillingForm] = useState({
    perAppointmentEnabled: false,
    perAppointmentFee: '0.00',
    billableAppointmentStatuses: ['COMPLETED'] as string[],
    invoicePercentEnabled: false,
    invoicePercentageRate: '0.00',
    invoicePercentBasis: 'SUBTOTAL' as 'SUBTOTAL' | 'GRAND_TOTAL',
    billableInvoiceStatuses: ['ISSUED', 'PARTIALLY_PAID', 'PAID'] as string[],
    billingCurrency: 'INR',
    taxRatePercent: '18.00',
    notes: '',
  });

  // Invoice generation date range
  const now = new Date();
  const firstOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    .toISOString()
    .slice(0, 10);
  const todayStr = now.toISOString().slice(0, 10);
  const [periodFrom, setPeriodFrom] = useState(firstOfMonth);
  const [periodTo, setPeriodTo] = useState(todayStr);

  const parsedFrom = periodFrom ? new Date(`${periodFrom}T00:00:00Z`) : null;
  const parsedTo = periodTo
    ? new Date(new Date(`${periodTo}T00:00:00Z`).getTime() + 24 * 3600_000)
    : null;
  const isPeriodValid = Boolean(
    parsedFrom &&
      parsedTo &&
      !Number.isNaN(parsedFrom.getTime()) &&
      !Number.isNaN(parsedTo.getTime()) &&
      parsedFrom < parsedTo,
  );
  const isPeriodClosed = Boolean(isPeriodValid && parsedTo && parsedTo <= new Date());

  const usageQuery = useQuery({
    queryKey: ['platform-usage', periodFrom, periodTo],
    queryFn: () =>
      apiRequest<{ tenants: PlatformUsageRow[] }>(
        `/platform/usage?from=${encodeURIComponent(parsedFrom!.toISOString())}&to=${encodeURIComponent(
          parsedTo!.toISOString(),
        )}`,
      ),
    enabled: isPeriodValid,
  });

  const tenantsQuery = useQuery({
    queryKey: ['platform-tenants'],
    queryFn: () =>
      apiRequest<
        Array<{
          id: string;
          name: string;
          slug: string;
          status: string;
          defaultCurrency: string;
          defaultTimezone: string;
        }>
      >('/platform/tenants'),
    enabled: tab === 'tenants',
  });

  const invoicesQuery = useQuery({
    queryKey: ['platform-invoices'],
    queryFn: () => apiRequest<PlatformInvoiceRow[]>('/platform/invoices'),
    enabled: tab === 'invoices',
  });

  const createTenantMut = useMutation({
    mutationFn: (body: typeof newTenant) =>
      apiRequest<{ ownerAccountStatus?: string; ownerAccountMessage?: string }>('/platform/tenants', {
        method: 'POST',
        body,
      }).then((res) => ({ res, submitted: body })),
    onSuccess: ({ res, submitted }) => {
      void qc.invalidateQueries({ queryKey: ['platform-usage'] });
      void qc.invalidateQueries({ queryKey: ['platform-tenants'] });
      if (JSON.stringify(newTenant) === JSON.stringify(submitted)) {
        setShowNewTenant(false);
        setNewTenant(INITIAL_NEW_TENANT);
      }
      setNotice(res?.ownerAccountMessage ?? 'Tenant onboarded successfully.');
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to create tenant'),
  });

  const saveBillingMut = useMutation({
    mutationFn: (params: { tenantId: string; body: typeof billingForm }) =>
      apiRequest(`/platform/tenants/${params.tenantId}/billing-config`, {
        method: 'PUT',
        body: params.body,
      }),
    onSuccess: (_res, vars) => {
      void qc.invalidateQueries({ queryKey: ['platform-usage'] });
      setEditingBilling((cur) => (cur?.tenantId === vars.tenantId ? null : cur));
      setNotice('Tenant billing rule updated.');
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to update billing rule'),
  });

  const generateInvoiceMut = useMutation({
    mutationFn: (tenantId: string) => {
      if (!isPeriodValid || !parsedFrom || !parsedTo) {
        return Promise.reject(new Error('Please select a valid date range (From <= To).'));
      }
      return apiRequest<{ id: string; invoiceNumber: string }>('/platform/invoices', {
        method: 'POST',
        body: {
          tenantId,
          periodStart: parsedFrom.toISOString(),
          periodEnd: parsedTo.toISOString(),
        },
      });
    },
    onSuccess: (inv) => {
      void qc.invalidateQueries({ queryKey: ['platform-invoices'] });
      setTab('invoices');
      setNotice(`Generated draft platform invoice ${inv.invoiceNumber}`);
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to generate invoice'),
  });

  const issueInvoiceMut = useMutation({
    mutationFn: (invoiceId: string) =>
      apiRequest(`/platform/invoices/${invoiceId}/issue`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['platform-invoices'] });
      setNotice('Platform invoice issued.');
      setErrorMsg(null);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        void qc.invalidateQueries({ queryKey: ['platform-invoices'] });
      }
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to issue platform invoice');
    },
  });

  const payInvoiceMut = useMutation({
    mutationFn: (params: { inv: PlatformInvoiceRow; key: string; amount: string; method: string; paidAt: string }) =>
      apiRequest(`/platform/invoices/${params.inv.id}/payments`, {
        method: 'POST',
        idempotencyKey: params.key,
        body: {
          amount: params.amount,
          method: params.method,
          paidAt: params.paidAt,
        },
      }),
    onSuccess: (_res, vars) => {
      setPendingPayByInvoice((prev) => {
        const next = { ...prev };
        delete next[vars.inv.id];
        return next;
      });
      void qc.invalidateQueries({ queryKey: ['platform-invoices'] });
      setNotice('Payment recorded for platform invoice.');
      setErrorMsg(null);
    },
    onError: (err, vars) => {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        setPendingPayByInvoice((prev) => {
          const next = { ...prev };
          delete next[vars.inv.id];
          return next;
        });
        if (err.status === 409) {
          void qc.invalidateQueries({ queryKey: ['platform-invoices'] });
        }
      }
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to record platform payment');
    },
  });

  const openBillingEditor = (row: PlatformUsageRow) => {
    setEditingBilling(row);
    const c = row.billingConfig;
    setBillingForm({
      perAppointmentEnabled: c?.perAppointmentEnabled ?? false,
      perAppointmentFee: c?.perAppointmentFee ?? '0.00',
      billableAppointmentStatuses: c?.billableAppointmentStatuses ?? ['COMPLETED'],
      invoicePercentEnabled: c?.invoicePercentEnabled ?? false,
      invoicePercentageRate: c?.invoicePercentageRate ?? '0.00',
      invoicePercentBasis: c?.invoicePercentBasis ?? 'SUBTOTAL',
      billableInvoiceStatuses: c?.billableInvoiceStatuses ?? ['ISSUED', 'PARTIALLY_PAID', 'PAID'],
      billingCurrency: c?.billingCurrency ?? row.billingCurrency ?? 'INR',
      taxRatePercent: c?.taxRatePercent ?? '18.00',
      notes: c?.notes ?? '',
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
            Platform Operator Console
          </h1>
          <p className="text-sm text-[#6B7280]">
            Track tenant usage (services taken, appointments, customer invoices) &amp; manage SaaS billing.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowNewTenant(true)}
          className="inline-flex items-center gap-2 rounded-xl bg-[#83502D] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#6D4123]"
        >
          <Plus className="h-4 w-4" />
          <span>Onboard Tenant</span>
        </button>
      </div>

      {notice && (
        <div className="rounded-xl border border-[#C9F0D8] bg-[#E7F8EE] px-4 py-2.5 text-xs font-semibold text-[#15803D]">
          {notice}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-xs font-semibold text-[#DC2626]">
          {errorMsg}
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EEF0F4] pb-3">
        <div className="flex gap-2">
          {[
            { id: 'usage', label: 'Usage & Charge Rules', icon: Calculator },
            { id: 'invoices', label: 'Platform Invoices', icon: Receipt },
            { id: 'tenants', label: 'Tenants Directory', icon: Building2 },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition ${
                tab === t.id
                  ? 'bg-[#83502D] text-white'
                  : 'border border-[#EEF0F4] bg-white text-[#4B5563] hover:border-[#DEC6B1]'
              }`}
            >
              <t.icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {tab === 'usage' && (
          <div className="flex items-center gap-2 text-xs">
            <input
              type="date"
              aria-label="Period start"
              value={periodFrom}
              onChange={(e) => setPeriodFrom(e.target.value)}
              className="rounded-xl border border-[#E5E7EB] bg-white px-2.5 py-1.5"
            />
            <span className="text-[#6B7280]">to</span>
            <input
              type="date"
              aria-label="Period end"
              value={periodTo}
              onChange={(e) => setPeriodTo(e.target.value)}
              className="rounded-xl border border-[#E5E7EB] bg-white px-2.5 py-1.5"
            />
          </div>
        )}
      </div>

      {/* Onboarding Modal */}
      {showNewTenant && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createTenantMut.mutate(newTenant);
          }}
          className="snap-card space-y-4 p-6"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[#111827]">Onboard New Service Provider</h2>
            <button
              type="button"
              onClick={() => {
                setShowNewTenant(false);
                setNewTenant(INITIAL_NEW_TENANT);
              }}
              className="text-xs font-semibold text-[#6B7280]"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <input
              required
              placeholder="Business Name (e.g. CleanPro Kochi)"
              value={newTenant.name}
              onChange={(e) => setNewTenant({ ...newTenant, name: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Slug (e.g. cleanpro-kochi)"
              value={newTenant.slug}
              onChange={(e) => setNewTenant({ ...newTenant, slug: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Owner Full Name"
              value={newTenant.ownerFullName}
              onChange={(e) => setNewTenant({ ...newTenant, ownerFullName: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              required
              type="email"
              placeholder="Owner Email"
              value={newTenant.ownerEmail}
              onChange={(e) => setNewTenant({ ...newTenant, ownerEmail: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              required
              type="password"
              minLength={8}
              placeholder="Initial Owner Password (min 8 chars)"
              value={newTenant.ownerPassword}
              onChange={(e) => setNewTenant({ ...newTenant, ownerPassword: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm sm:col-span-2"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={createTenantMut.isPending}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#6D4123]"
            >
              {createTenantMut.isPending ? 'Creating...' : 'Create Tenant'}
            </button>
          </div>
        </form>
      )}

      {/* Billing Rule Modal */}
      {editingBilling && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveBillingMut.mutate({ tenantId: editingBilling.tenantId, body: billingForm });
          }}
          className="snap-card space-y-4 border-2 border-[#DEC6B1] p-6"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-[#111827]">
                Billing Rule — {editingBilling.tenantName}
              </h2>
              <p className="text-xs text-[#6B7280]">
                Enable per-appointment flat fee, customer invoice percentage, or both.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEditingBilling(null)}
              className="text-xs font-semibold text-[#6B7280]"
            >
              Close
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-[#EEF0F4] p-4 space-y-3">
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={billingForm.perAppointmentEnabled}
                  onChange={(e) =>
                    setBillingForm({ ...billingForm, perAppointmentEnabled: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#83502D]"
                />
                <span>Charge Per Appointment</span>
              </label>
              <div>
                <label className="mb-1 block text-xs text-[#6B7280]">Fee per appointment</label>
                <input
                  value={billingForm.perAppointmentFee}
                  onChange={(e) =>
                    setBillingForm({ ...billingForm, perAppointmentFee: e.target.value })
                  }
                  className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="rounded-xl border border-[#EEF0F4] p-4 space-y-3">
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={billingForm.invoicePercentEnabled}
                  onChange={(e) =>
                    setBillingForm({ ...billingForm, invoicePercentEnabled: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#83502D]"
                />
                <span>Charge % of Customer Invoice Value</span>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs text-[#6B7280]">Percentage (%)</label>
                  <input
                    value={billingForm.invoicePercentageRate}
                    onChange={(e) =>
                      setBillingForm({ ...billingForm, invoicePercentageRate: e.target.value })
                    }
                    className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#6B7280]">Basis</label>
                  <select
                    value={billingForm.invoicePercentBasis}
                    onChange={(e) =>
                      setBillingForm({
                        ...billingForm,
                        invoicePercentBasis: e.target.value as 'SUBTOTAL' | 'GRAND_TOTAL',
                      })
                    }
                    className="w-full rounded-xl border border-[#E5E7EB] bg-white px-2.5 py-2 text-sm"
                  >
                    <option value="SUBTOTAL">Subtotal</option>
                    <option value="GRAND_TOTAL">Grand Total</option>
                  </select>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs text-[#6B7280]">Currency</label>
              <input
                value={billingForm.billingCurrency}
                onChange={(e) => setBillingForm({ ...billingForm, billingCurrency: e.target.value })}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#6B7280]">Tax Rate (%)</label>
              <input
                value={billingForm.taxRatePercent}
                onChange={(e) => setBillingForm({ ...billingForm, taxRatePercent: e.target.value })}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#6B7280]">Notes</label>
              <input
                value={billingForm.notes}
                onChange={(e) => setBillingForm({ ...billingForm, notes: e.target.value })}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saveBillingMut.isPending}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#6D4123]"
            >
              {saveBillingMut.isPending ? 'Saving...' : 'Save Billing Rule'}
            </button>
          </div>
        </form>
      )}

      {/* Usage & Charge Rules Table */}
      {tab === 'usage' && (
        <div className="space-y-3">
          {!isPeriodValid && (
            <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-xs font-semibold text-[#DC2626]">
              Select a valid billing period (start date must be on or before end date) to query usage or bill a period.
            </div>
          )}
          <div className="snap-card overflow-hidden">
          {usageQuery.isLoading ? (
            <div className="p-8 text-center text-sm text-[#6B7280]">Loading tenant usage...</div>
          ) : usageQuery.isError ? (
            <div className="flex flex-col items-center gap-3 p-8 text-center">
              <p className="text-sm font-medium text-[#DC2626]">Failed to load tenant usage.</p>
              <button
                type="button"
                onClick={() => void usageQuery.refetch()}
                className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
              >
                Retry
              </button>
            </div>
          ) : (usageQuery.data?.tenants ?? []).length === 0 ? (
            <div className="p-8 text-center text-sm text-[#6B7280]">No tenants found for this period.</div>
          ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#EEF0F4] bg-[#F9FAFB] text-xs font-semibold uppercase text-[#6B7280]">
                <tr>
                  <th className="px-5 py-3.5">Tenant</th>
                  <th className="px-5 py-3.5">Services Taken</th>
                  <th className="px-5 py-3.5">Appointments</th>
                  <th className="px-5 py-3.5">Customer Invoices</th>
                  <th className="px-5 py-3.5">Charge Rule</th>
                  <th className="px-5 py-3.5">Est. Fee</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {(usageQuery.data?.tenants ?? []).map((row) => (
                  <tr key={row.tenantId} className="hover:bg-[#FAFAFC]">
                    <td className="px-5 py-4">
                      <div className="font-semibold text-[#111827]">{row.tenantName}</div>
                      <div className="text-xs text-[#6B7280]">{row.tenantSlug}</div>
                    </td>
                    <td className="px-5 py-4 font-semibold">{row.usage.servicesTakenCount}</td>
                    <td className="px-5 py-4">
                      <span className="font-semibold">{row.usage.billableAppointmentsCount}</span>
                      <span className="text-xs text-[#6B7280]"> / {row.usage.appointmentsCount}</span>
                    </td>
                    <td className="px-5 py-4">
                      <div className="font-semibold">{row.usage.customerInvoicesCount}</div>
                      <div className="text-xs text-[#6B7280]">
                        {row.billingCurrency} {row.usage.customerInvoicesBasisTotal}
                      </div>
                    </td>
                    <td className="px-5 py-4">
                      <StatusChip
                        label={row.billingConfig?.billingMode ?? 'NONE'}
                        tone={row.billingConfig?.billingMode === 'NONE' ? 'slate' : 'orange'}
                      />
                    </td>
                    <td className="px-5 py-4 font-bold text-[#111827]">
                      {row.billingCurrency} {row.estimatedChargeTotal}
                    </td>
                    <td className="px-5 py-4 text-right space-x-2">
                      <button
                        type="button"
                        onClick={() => openBillingEditor(row)}
                        className="rounded-lg border border-[#E5E7EB] px-2.5 py-1 text-xs font-semibold text-[#374151] hover:border-[#DEC6B1] hover:text-[#6D4123]"
                      >
                        Set Rule
                      </button>
                      <button
                        type="button"
                        onClick={() => generateInvoiceMut.mutate(row.tenantId)}
                        disabled={
                          !isPeriodClosed ||
                          !row.billingConfig ||
                          row.billingConfig.billingMode === 'NONE' ||
                          generateInvoiceMut.isPending
                        }
                        title={!isPeriodClosed && isPeriodValid ? 'Billing is only allowed for closed periods' : undefined}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#F5EBE1] px-2.5 py-1 text-xs font-semibold text-[#6D4123] hover:bg-[#E6D3C1] disabled:opacity-40"
                      >
                        <FilePlus2 className="h-3.5 w-3.5" />
                        <span>Bill Period</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
        </div>
        </div>
      )}

      {/* Tenants Directory Table */}
      {tab === 'tenants' && (
        <div className="snap-card overflow-hidden">
          {tenantsQuery.isLoading ? (
            <div className="p-8 text-center text-sm text-[#6B7280]">Loading tenants...</div>
          ) : tenantsQuery.isError ? (
            <div className="flex flex-col items-center gap-3 p-8 text-center">
              <p className="text-sm font-medium text-[#DC2626]">Failed to load tenants directory.</p>
              <button
                type="button"
                onClick={() => void tenantsQuery.refetch()}
                className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
              >
                Retry
              </button>
            </div>
          ) : (tenantsQuery.data ?? []).length === 0 ? (
            <div className="p-8 text-center text-sm text-[#6B7280]">No tenants onboarded yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#EEF0F4] bg-[#F9FAFB] text-xs font-semibold uppercase text-[#6B7280]">
                  <tr>
                    <th className="px-5 py-3.5">Tenant</th>
                    <th className="px-5 py-3.5">Slug</th>
                    <th className="px-5 py-3.5">Currency</th>
                    <th className="px-5 py-3.5">Timezone</th>
                    <th className="px-5 py-3.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF0F4]">
                  {(tenantsQuery.data ?? []).map((t) => (
                    <tr key={t.id} className="hover:bg-[#FAFAFC]">
                      <td className="px-5 py-4 font-semibold text-[#111827]">{t.name}</td>
                      <td className="px-5 py-4 text-xs text-[#6B7280]">{t.slug}</td>
                      <td className="px-5 py-4 text-xs">{t.defaultCurrency}</td>
                      <td className="px-5 py-4 text-xs text-[#6B7280]">{t.defaultTimezone}</td>
                      <td className="px-5 py-4">
                        <StatusChip label={t.status} tone={t.status === 'ACTIVE' ? 'green' : 'slate'} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Platform Invoices Table */}
      {tab === 'invoices' && (
        <div className="snap-card overflow-hidden">
          {invoicesQuery.isLoading ? (
            <div className="p-8 text-center text-sm text-[#6B7280]">Loading platform invoices...</div>
          ) : invoicesQuery.isError ? (
            <div className="flex flex-col items-center gap-3 p-8 text-center">
              <p className="text-sm font-medium text-[#DC2626]">Failed to load platform invoices.</p>
              <button
                type="button"
                onClick={() => void invoicesQuery.refetch()}
                className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
              >
                Retry
              </button>
            </div>
          ) : (invoicesQuery.data ?? []).length === 0 ? (
            <div className="p-8 text-center text-sm text-[#6B7280]">No platform invoices generated yet.</div>
          ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#EEF0F4] bg-[#F9FAFB] text-xs font-semibold uppercase text-[#6B7280]">
                <tr>
                  <th className="px-5 py-3.5">Invoice #</th>
                  <th className="px-5 py-3.5">Tenant</th>
                  <th className="px-5 py-3.5">Period</th>
                  <th className="px-5 py-3.5">Total / Paid</th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {(invoicesQuery.data ?? []).map((inv) => (
                  <tr key={inv.id}>
                    <td className="px-5 py-4 font-semibold">{inv.invoiceNumber}</td>
                    <td className="px-5 py-4">{inv.tenant.name}</td>
                    <td className="px-5 py-4 text-xs text-[#6B7280]">
                      {inv.periodStart.slice(0, 10)} → {inv.periodEnd.slice(0, 10)} (excl.)
                    </td>
                    <td className="px-5 py-4">
                      <div className="font-bold">
                        {inv.currency} {inv.totalAmount}
                      </div>
                      <div className="text-xs text-[#6B7280]">
                        Paid: {inv.currency} {inv.paidAmount}
                      </div>
                    </td>
                    <td className="px-5 py-4">
                      <StatusChip
                        label={inv.status}
                        tone={inv.status === 'PAID' ? 'green' : inv.status === 'VOID' ? 'slate' : 'orange'}
                      />
                    </td>
                    <td className="px-5 py-4 text-right space-x-2">
                      {inv.status === 'DRAFT' && (
                        <button
                          type="button"
                          onClick={() => issueInvoiceMut.mutate(inv.id)}
                          className="rounded-lg bg-[#83502D] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#6D4123]"
                        >
                          Issue
                        </button>
                      )}
                      {(inv.status === 'ISSUED' || inv.status === 'PARTIALLY_PAID') && (
                        <button
                          type="button"
                          disabled={payInvoiceMut.isPending}
                          onClick={() => {
                            const existing = pendingPayByInvoice[inv.id];
                            let attempt = existing;
                            if (!attempt) {
                              const promptResult = window.prompt('Payment method (e.g. BANK_TRANSFER, UPI):', 'BANK_TRANSFER');
                              if (promptResult === null) return;
                              const method = promptResult.trim() || 'BANK_TRANSFER';
                              const remaining = (Number(inv.totalAmount) - Number(inv.paidAmount)).toFixed(2);
                              attempt = {
                                key: crypto.randomUUID(),
                                amount: remaining,
                                method,
                                paidAt: new Date().toISOString(),
                              };
                              setPendingPayByInvoice((prev) => ({ ...prev, [inv.id]: attempt! }));
                            }
                            payInvoiceMut.mutate({ inv, ...attempt });
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#E7F8EE] px-2.5 py-1 text-xs font-semibold text-[#15803D] disabled:opacity-60"
                        >
                          <IndianRupee className="h-3 w-3" />
                          <span>Mark Paid</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
        </div>
      )}
    </div>
  );
}
