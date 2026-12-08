import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, MessageCircleWarning } from 'lucide-react';
import { apiRequest, ApiError } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { StatusChip } from '@/design-system/components/StatusChip';

interface TenantProfileResponse {
  id: string;
  name: string;
  slug: string;
  defaultCurrency: string;
  defaultTimezone: string;
  settings: {
    businessDisplayName: string;
    supportPhone: string | null;
    supportEmail: string | null;
    address: string | null;
    taxIdLabel: string;
    taxIdValue: string | null;
    defaultTaxRatePercent: string;
    slotDurationMinutes: number;
    bufferMinutes: number;
    supervisorCanEditRates: boolean;
    supervisorMaxDiscountPct: string;
    supervisorCanRecordPayment: boolean;
    quotationValidityDays: number;
  } | null;
}

interface WhatsAppStatusResponse {
  gatewayMode: 'placeholder' | 'external';
  externalGatewayConfigured: boolean;
  integrations: Array<{
    id: string;
    phoneNumberId: string;
    displayPhoneNumber: string | null;
    integrationStatus: string;
  }>;
}

interface PlatformBill {
  id: string;
  invoiceNumber: string;
  status: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  appointmentsCount: number;
  servicesTakenCount: number;
  customerInvoicesCount: number;
  totalAmount: string;
  paidAmount: string;
}

interface AuditLogItem {
  id: string;
  action: string;
  resourceType: string;
  createdAt: string;
  metadataJson: Record<string, unknown>;
}

export function SettingsPage() {
  const { activeTenant, hasPermission } = useAuth();
  const canWrite = hasPermission('tenant.settings.write');
  const canSeeAudit = hasPermission('audit.read');
  const canSeePlatformBills = hasPermission('tenant.platform_billing.read');
  const qc = useQueryClient();

  const [tab, setTab] = useState<'general' | 'whatsapp' | 'billing' | 'audit'>('general');
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isFormDirty, setIsFormDirty] = useState(false);

  useEffect(() => {
    setIsFormDirty(false);
    setSavedNotice(null);
    setErrorMsg(null);
  }, [activeTenant?.id]);

  const profileQuery = useQuery({
    queryKey: ['tenant-profile', activeTenant?.id],
    queryFn: () => apiRequest<TenantProfileResponse>('/tenant/profile'),
  });

  const waQuery = useQuery({
    queryKey: ['tenant-whatsapp', activeTenant?.id],
    queryFn: () => apiRequest<WhatsAppStatusResponse>('/tenant/whatsapp-integration'),
    enabled: tab === 'whatsapp',
  });

  const billsQuery = useQuery({
    queryKey: ['tenant-platform-bills', activeTenant?.id],
    queryFn: () => apiRequest<PlatformBill[]>('/tenant/platform-invoices'),
    enabled: tab === 'billing' && canSeePlatformBills,
  });

  const auditQuery = useQuery({
    queryKey: ['tenant-audit', activeTenant?.id],
    queryFn: () => apiRequest<AuditLogItem[]>('/audit-logs?limit=30'),
    enabled: tab === 'audit' && canSeeAudit,
  });

  const [form, setForm] = useState({
    businessDisplayName: '',
    supportPhone: '',
    supportEmail: '',
    address: '',
    taxIdValue: '',
    defaultTaxRatePercent: '18.00',
    slotDurationMinutes: 60,
    bufferMinutes: 30,
    supervisorCanEditRates: false,
    supervisorMaxDiscountPct: '0.00',
    supervisorCanRecordPayment: false,
  });

  const [baselineSettings, setBaselineSettings] = useState<TenantProfileResponse['settings'] | null>(null);

  useEffect(() => {
    setIsFormDirty(false);
    setBaselineSettings(null);
  }, [activeTenant?.id]);

  useEffect(() => {
    const s = profileQuery.data?.settings;
    if (s && !isFormDirty) {
      setBaselineSettings(s);
      setForm({
        businessDisplayName: s.businessDisplayName,
        supportPhone: s.supportPhone ?? '',
        supportEmail: s.supportEmail ?? '',
        address: s.address ?? '',
        taxIdValue: s.taxIdValue ?? '',
        defaultTaxRatePercent: s.defaultTaxRatePercent,
        slotDurationMinutes: s.slotDurationMinutes,
        bufferMinutes: s.bufferMinutes,
        supervisorCanEditRates: s.supervisorCanEditRates,
        supervisorMaxDiscountPct: s.supervisorMaxDiscountPct,
        supervisorCanRecordPayment: s.supervisorCanRecordPayment,
      });
    }
  }, [profileQuery.data, isFormDirty]);

  const updateMutation = useMutation({
    mutationFn: (vars: { tenantId: string | undefined; body: Record<string, unknown> }) =>
      apiRequest<TenantProfileResponse['settings']>('/tenant/settings', { method: 'PATCH', body: vars.body }),
    onSuccess: (updatedSettings, vars) => {
      qc.setQueryData<TenantProfileResponse>(['tenant-profile', vars.tenantId], (prev) =>
        prev ? { ...prev, settings: updatedSettings } : prev,
      );
      void qc.invalidateQueries({ queryKey: ['tenant-profile', vars.tenantId] });
      if (vars.tenantId === activeTenant?.id) {
        setIsFormDirty(false);
        setSavedNotice('Settings saved');
        setErrorMsg(null);
        setTimeout(() => setSavedNotice(null), 3000);
      }
    },
    onError: (err, vars) => {
      if (vars.tenantId === activeTenant?.id) {
        setErrorMsg(err instanceof ApiError ? err.message : 'Failed to save settings');
      }
    },
  });

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileQuery.isSuccess || updateMutation.isPending) return;
    const prev = baselineSettings;
    const payload: Record<string, unknown> = {};
    if (!prev || form.businessDisplayName !== prev.businessDisplayName) {
      payload.businessDisplayName = form.businessDisplayName;
    }
    if (!prev || (form.supportPhone || null) !== prev.supportPhone) {
      payload.supportPhone = form.supportPhone || null;
    }
    if (!prev || (form.supportEmail || null) !== prev.supportEmail) {
      payload.supportEmail = form.supportEmail || null;
    }
    if (!prev || (form.address || null) !== prev.address) {
      payload.address = form.address || null;
    }
    if (!prev || (form.taxIdValue || null) !== prev.taxIdValue) {
      payload.taxIdValue = form.taxIdValue || null;
    }
    if (!prev || form.defaultTaxRatePercent !== prev.defaultTaxRatePercent) {
      payload.defaultTaxRatePercent = form.defaultTaxRatePercent;
    }
    if (!prev || Number(form.slotDurationMinutes) !== prev.slotDurationMinutes) {
      payload.slotDurationMinutes = Number(form.slotDurationMinutes);
    }
    if (!prev || Number(form.bufferMinutes) !== prev.bufferMinutes) {
      payload.bufferMinutes = Number(form.bufferMinutes);
    }
    if (!prev || form.supervisorCanEditRates !== prev.supervisorCanEditRates) {
      payload.supervisorCanEditRates = form.supervisorCanEditRates;
    }
    if (!prev || form.supervisorMaxDiscountPct !== prev.supervisorMaxDiscountPct) {
      payload.supervisorMaxDiscountPct = form.supervisorMaxDiscountPct;
    }
    if (!prev || form.supervisorCanRecordPayment !== prev.supervisorCanRecordPayment) {
      payload.supervisorCanRecordPayment = form.supervisorCanRecordPayment;
    }
    if (Object.keys(payload).length === 0) return;
    updateMutation.mutate({ tenantId: activeTenant?.id, body: payload });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#111827]">Business Settings</h1>
        <p className="text-sm text-[#6B7280]">
          Configure business profile, tax &amp; slot rules, supervisor limits, and WhatsApp integration.
        </p>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[#EEF0F4] pb-3">
        {[
          { id: 'general', label: 'Profile & Operations', show: true },
          { id: 'whatsapp', label: 'WhatsApp Gateway', show: true },
          { id: 'billing', label: 'Platform Bills', show: canSeePlatformBills },
          { id: 'audit', label: 'Audit Logs', show: canSeeAudit },
        ]
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
                tab === t.id
                  ? 'bg-[#83502D] text-white'
                  : 'bg-white text-[#4B5563] border border-[#EEF0F4] hover:border-[#DEC6B1]'
              }`}
            >
              {t.label}
            </button>
          ))}
      </div>

      {tab === 'general' && (
        profileQuery.isError && !profileQuery.data ? (
          <div className="snap-card flex flex-col items-center gap-3 p-8 text-center">
            <p className="text-sm font-medium text-[#DC2626]">Failed to load business settings.</p>
            <button
              type="button"
              onClick={() => void profileQuery.refetch()}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
            >
              Retry
            </button>
          </div>
        ) : (
        <form
          onSubmit={handleSave}
          onChange={() => setIsFormDirty(true)}
          className="snap-card space-y-5 p-6"
        >
          <fieldset
            disabled={!canWrite || !profileQuery.isSuccess || updateMutation.isPending}
            className="space-y-5"
          >
          {savedNotice && (
            <div className="flex items-center gap-2 rounded-xl border border-[#C9F0D8] bg-[#E7F8EE] px-3.5 py-2 text-xs font-semibold text-[#15803D]">
              <Check className="h-4 w-4" />
              <span>{savedNotice}</span>
            </div>
          )}
          {errorMsg && (
            <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2 text-xs font-semibold text-[#DC2626]">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="settings-business-name" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Business Display Name
              </label>
              <input
                id="settings-business-name"
                disabled={!canWrite}
                value={form.businessDisplayName}
                onChange={(e) => {
                  setIsFormDirty(true);
                  setForm({ ...form, businessDisplayName: e.target.value });
                }}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D] disabled:bg-[#F9FAFB]"
              />
            </div>
            <div>
              <label htmlFor="settings-support-email" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Support Email
              </label>
              <input
                id="settings-support-email"
                disabled={!canWrite}
                value={form.supportEmail}
                onChange={(e) => {
                  setIsFormDirty(true);
                  setForm({ ...form, supportEmail: e.target.value });
                }}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D] disabled:bg-[#F9FAFB]"
              />
            </div>
            <div>
              <label htmlFor="settings-support-phone" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Support Phone
              </label>
              <input
                id="settings-support-phone"
                disabled={!canWrite}
                value={form.supportPhone}
                onChange={(e) => {
                  setIsFormDirty(true);
                  setForm({ ...form, supportPhone: e.target.value });
                }}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D] disabled:bg-[#F9FAFB]"
              />
            </div>
            <div>
              <label htmlFor="settings-tax-rate" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Default Tax Rate (%)
              </label>
              <input
                id="settings-tax-rate"
                disabled={!canWrite}
                value={form.defaultTaxRatePercent}
                onChange={(e) => {
                  setIsFormDirty(true);
                  setForm({ ...form, defaultTaxRatePercent: e.target.value });
                }}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D] disabled:bg-[#F9FAFB]"
              />
            </div>
            <div>
              <label htmlFor="settings-slot-duration" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Slot Duration (minutes)
              </label>
              <input
                id="settings-slot-duration"
                type="number"
                disabled={!canWrite}
                value={form.slotDurationMinutes}
                onChange={(e) => {
                  setIsFormDirty(true);
                  setForm({ ...form, slotDurationMinutes: Number(e.target.value) });
                }}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D] disabled:bg-[#F9FAFB]"
              />
            </div>
            <div>
              <label htmlFor="settings-buffer-minutes" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Buffer Between Visits (minutes)
              </label>
              <input
                id="settings-buffer-minutes"
                type="number"
                disabled={!canWrite}
                value={form.bufferMinutes}
                onChange={(e) => {
                  setIsFormDirty(true);
                  setForm({ ...form, bufferMinutes: Number(e.target.value) });
                }}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D] disabled:bg-[#F9FAFB]"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="settings-address" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                Address
              </label>
              <input
                id="settings-address"
                disabled={!canWrite}
                value={form.address}
                onChange={(e) => {
                  setIsFormDirty(true);
                  setForm({ ...form, address: e.target.value });
                }}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D] disabled:bg-[#F9FAFB]"
              />
            </div>
          </div>

          <div className="border-t border-[#EEF0F4] pt-4">
            <h3 className="mb-3 text-sm font-bold text-[#111827]">Supervisor Permissions</h3>
            <div className="space-y-2.5 text-sm">
              <label className="flex items-center gap-2.5">
                <input
                  type="checkbox"
                  disabled={!canWrite}
                  checked={form.supervisorCanEditRates}
                  onChange={(e) => setForm({ ...form, supervisorCanEditRates: e.target.checked })}
                  className="h-4 w-4 accent-[#83502D]"
                />
                <span>Allow supervisors to edit unit rates (with mandatory reason)</span>
              </label>
              <label className="flex items-center gap-2.5">
                <input
                  type="checkbox"
                  disabled={!canWrite}
                  checked={form.supervisorCanRecordPayment}
                  onChange={(e) =>
                    setForm({ ...form, supervisorCanRecordPayment: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#83502D]"
                />
                <span>Allow supervisors to record customer payments</span>
              </label>
            </div>
          </div>

          {canWrite && (
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={!profileQuery.isSuccess || updateMutation.isPending}
                className="rounded-xl bg-[#83502D] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#6D4123] disabled:opacity-60"
              >
                {updateMutation.isPending ? 'Saving...' : 'Save Settings'}
              </button>
            </div>
          )}
          </fieldset>
        </form>
        )
      )}

      {tab === 'whatsapp' && (
        waQuery.isLoading ? (
          <div className="snap-card p-6 text-sm text-[#6B7280]">Loading WhatsApp status...</div>
        ) : waQuery.isError && !waQuery.data ? (
          <div className="snap-card p-6 text-sm text-[#DC2626]">Failed to load WhatsApp integration status.</div>
        ) : (
        <div className="snap-card space-y-4 p-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#F5EBE1] text-[#83502D]">
                <MessageCircleWarning className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#111827]">
                  External WhatsApp API Integration
                </h2>
                <p className="text-xs text-[#6B7280]">
                  Configured via your separate WhatsApp API service (`TODO-WA-1` / `TODO-WA-2`).
                </p>
              </div>
            </div>
            <StatusChip
              label={
                waQuery.data?.externalGatewayConfigured ? 'External Connected' : 'Placeholder Mode'
              }
              tone={waQuery.data?.externalGatewayConfigured ? 'green' : 'orange'}
            />
          </div>

          <div className="rounded-xl border border-[#E6D3C1] bg-[#FAF4EE] p-4 text-xs text-[#57331B]">
            Outbound WhatsApp messages and PDF deliveries are queued safely via the{' '}
            <code>WhatsAppGatewayPort</code> boundary and marked{' '}
            <code>PENDING_PROVIDER_INTEGRATION</code> until your external WhatsApp API endpoints
            are connected.
          </div>

          {(waQuery.data?.integrations ?? []).length > 0 && (
            <div className="divide-y divide-[#EEF0F4] rounded-xl border border-[#EEF0F4]">
              {waQuery.data!.integrations.map((i) => (
                <div key={i.id} className="flex items-center justify-between p-4 text-sm">
                  <div>
                    <div className="font-semibold text-[#111827]">
                      {i.displayPhoneNumber ?? i.phoneNumberId}
                    </div>
                    <div className="text-xs text-[#6B7280]">Phone Number ID: {i.phoneNumberId}</div>
                  </div>
                  <StatusChip label={i.integrationStatus} tone="blue" />
                </div>
              ))}
            </div>
          )}
        </div>
        )
      )}

      {tab === 'billing' && canSeePlatformBills && (
        <div className="snap-card overflow-hidden">
          <div className="border-b border-[#EEF0F4] px-5 py-4">
            <h2 className="text-base font-bold text-[#111827]">Platform SaaS Invoices</h2>
            <p className="text-xs text-[#6B7280]">
              Read-only record of Fieldo platform invoices issued to your organization.
            </p>
          </div>
          {billsQuery.isLoading ? (
            <div className="p-6 text-sm text-[#6B7280]">Loading platform invoices...</div>
          ) : billsQuery.isError && !billsQuery.data ? (
            <div className="p-6 text-sm text-[#DC2626]">Failed to load platform invoices.</div>
          ) : (billsQuery.data ?? []).length === 0 ? (
            <div className="p-6 text-sm text-[#6B7280]">No platform invoices issued yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#F9FAFB] text-xs font-semibold uppercase text-[#6B7280]">
                  <tr>
                    <th className="px-5 py-3">Invoice #</th>
                    <th className="px-5 py-3">Period</th>
                    <th className="px-5 py-3">Usage (Appts / Inv)</th>
                    <th className="px-5 py-3">Total</th>
                    <th className="px-5 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF0F4]">
                  {(billsQuery.data ?? []).map((inv) => (
                    <tr key={inv.id}>
                      <td className="px-5 py-3.5 font-semibold text-[#111827]">{inv.invoiceNumber}</td>
                      <td className="px-5 py-3.5 text-xs text-[#6B7280]">
                        {inv.periodStart.slice(0, 10)} → {inv.periodEnd.slice(0, 10)}
                      </td>
                      <td className="px-5 py-3.5 text-xs text-[#4B5563]">
                        {inv.appointmentsCount} appts • {inv.customerInvoicesCount} cust invoices
                      </td>
                      <td className="px-5 py-3.5 font-semibold">
                        {inv.currency} {inv.totalAmount}
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusChip
                          label={inv.status}
                          tone={inv.status === 'PAID' ? 'green' : inv.status === 'VOID' ? 'slate' : 'orange'}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'audit' && (
        <div className="snap-card overflow-hidden">
          <div className="border-b border-[#EEF0F4] px-5 py-4">
            <h2 className="text-base font-bold text-[#111827]">Recent Audit Events</h2>
          </div>
          {auditQuery.isLoading ? (
            <div className="p-6 text-sm text-[#6B7280]">Loading audit logs...</div>
          ) : auditQuery.isError && !auditQuery.data ? (
            <div className="p-6 text-sm text-[#DC2626]">Failed to load audit logs.</div>
          ) : (
          <div className="divide-y divide-[#EEF0F4]">
            {(auditQuery.data ?? []).map((log) => (
              <div key={log.id} className="flex items-center justify-between px-5 py-3 text-xs">
                <div>
                  <span className="font-semibold text-[#111827]">{log.action}</span>
                  <span className="ml-2 text-[#6B7280]">({log.resourceType})</span>
                </div>
                <span className="text-[#9CA3AF]">{new Date(log.createdAt).toLocaleString()}</span>
              </div>
            ))}
          </div>
          )}
        </div>
      )}
    </div>
  );
}
