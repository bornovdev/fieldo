import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Layers, Plus, Ruler, Tag } from 'lucide-react';
import { apiRequest, ApiError } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { StatusChip } from '@/design-system/components/StatusChip';

interface ServiceCategory {
  id: string;
  name: string;
  description: string | null;
}

interface ServiceItem {
  id: string;
  name: string;
  description: string | null;
  measurementType: string;
  inputUnit: string;
  billingUnit: string;
  pricingScope: string;
  defaultRate: string;
  taxRatePercent: string;
  currentPriceVersion: number;
  isActive: boolean;
  category: { id: string; name: string };
}

interface RoomTemplate {
  id: string;
  name: string;
  propertyType: string;
  roomsJson: Array<{ name: string; defaultMeasurementType: string; defaultUnit: string }>;
}

export function CataloguePage() {
  const { activeTenant, hasPermission } = useAuth();
  const canWrite = hasPermission('catalogue.write');
  const qc = useQueryClient();
  const currency = activeTenant?.currency ?? 'INR';

  const [tab, setTab] = useState<'services' | 'templates'>('services');
  const [showAdd, setShowAdd] = useState(false);
  const [rateEditService, setRateEditService] = useState<ServiceItem | null>(null);
  const [newRate, setNewRate] = useState('');
  const [rateReason, setRateReason] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [form, setForm] = useState({
    categoryId: '',
    name: '',
    description: '',
    measurementType: 'AREA',
    inputUnit: 'ft',
    billingUnit: 'sq_ft',
    pricingScope: 'PER_ROOM',
    defaultRate: '20.00',
    taxRatePercent: '18.00',
  });

  const categoriesQuery = useQuery({
    queryKey: ['service-categories', activeTenant?.id],
    queryFn: () => apiRequest<ServiceCategory[]>('/service-categories'),
  });

  const servicesQuery = useQuery({
    queryKey: ['services', activeTenant?.id],
    queryFn: () => apiRequest<ServiceItem[]>('/services'),
  });

  const templatesQuery = useQuery({
    queryKey: ['room-templates', activeTenant?.id],
    queryFn: () => apiRequest<RoomTemplate[]>('/room-templates'),
    enabled: tab === 'templates',
  });

  const resolvedCategoryId = form.categoryId || categoriesQuery.data?.[0]?.id || '';

  const createServiceMut = useMutation({
    mutationFn: () =>
      apiRequest('/services', {
        method: 'POST',
        body: {
          ...form,
          categoryId: resolvedCategoryId,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['services', activeTenant?.id] });
      setShowAdd(false);
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to create service'),
  });

  const updateRateMut = useMutation({
    mutationFn: (serviceId: string) =>
      apiRequest(`/services/${serviceId}`, {
        method: 'PATCH',
        body: { defaultRate: newRate, rateChangeReason: rateReason || 'Rate revision' },
      }),
    onSuccess: (_res, serviceId) => {
      void qc.invalidateQueries({ queryKey: ['services', activeTenant?.id] });
      setRateEditService((cur) => (cur?.id === serviceId ? null : cur));
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to update rate'),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
            Service Catalogue &amp; Pricing
          </h1>
          <p className="text-sm text-[#6B7280]">
            Configure services with built-in measurement types, units, versioned rates, and room templates.
          </p>
        </div>
        {canWrite && tab === 'services' && (
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#83502D] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#6D4123]"
          >
            <Plus className="h-4 w-4" />
            <span>New Service</span>
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-xs font-semibold text-[#DC2626]">
          {errorMsg}
        </div>
      )}

      <div className="flex gap-2 border-b border-[#EEF0F4] pb-3">
        <button
          type="button"
          onClick={() => setTab('services')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold ${
            tab === 'services' ? 'bg-[#83502D] text-white' : 'border border-[#EEF0F4] bg-white text-[#4B5563]'
          }`}
        >
          <Tag className="h-3.5 w-3.5" />
          <span>Services &amp; Rates</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('templates')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold ${
            tab === 'templates' ? 'bg-[#83502D] text-white' : 'border border-[#EEF0F4] bg-white text-[#4B5563]'
          }`}
        >
          <Layers className="h-3.5 w-3.5" />
          <span>Room Templates</span>
        </button>
      </div>

      {showAdd && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createServiceMut.mutate();
          }}
          className="snap-card space-y-4 p-6"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[#111827]">Create Configurable Service</h2>
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="text-xs font-semibold text-[#6B7280]"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <select
              value={form.categoryId || categoriesQuery.data?.[0]?.id || ''}
              onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
            >
              {(categoriesQuery.data ?? []).map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
            <input
              required
              placeholder="Service Name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm sm:col-span-2"
            />
            <select
              value={form.measurementType}
              onChange={(e) => {
                const nextType = e.target.value;
                const unitDefaults: Record<string, { inputUnit: string; billingUnit: string }> = {
                  AREA: { inputUnit: 'ft', billingUnit: 'sq_ft' },
                  VOLUME: { inputUnit: 'ft', billingUnit: 'cu_ft' },
                  PERIMETER: { inputUnit: 'ft', billingUnit: 'ft' },
                  COUNT: { inputUnit: 'unit', billingUnit: 'unit' },
                  DIRECT_AREA: { inputUnit: 'sq_ft', billingUnit: 'sq_ft' },
                  FIXED_QUANTITY: { inputUnit: 'unit', billingUnit: 'unit' },
                };
                const defaults = unitDefaults[nextType] ?? { inputUnit: form.inputUnit, billingUnit: form.billingUnit };
                setForm({ ...form, measurementType: nextType, ...defaults });
              }}
              className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
            >
              <option value="AREA">AREA (Length × Breadth)</option>
              <option value="VOLUME">VOLUME (L × B × H)</option>
              <option value="PERIMETER">PERIMETER (2 × (L + B))</option>
              <option value="COUNT">COUNT (Units / Pieces)</option>
              <option value="DIRECT_AREA">DIRECT_AREA</option>
              <option value="FIXED_QUANTITY">FIXED_QUANTITY</option>
            </select>
            <input
              required
              placeholder="Input Unit (e.g. ft, unit)"
              value={form.inputUnit}
              onChange={(e) => setForm({ ...form, inputUnit: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Billing Unit (e.g. sq_ft, unit)"
              value={form.billingUnit}
              onChange={(e) => setForm({ ...form, billingUnit: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Default Unit Rate"
              value={form.defaultRate}
              onChange={(e) => setForm({ ...form, defaultRate: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Tax %"
              value={form.taxRatePercent}
              onChange={(e) => setForm({ ...form, taxRatePercent: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <select
              value={form.pricingScope}
              onChange={(e) => setForm({ ...form, pricingScope: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
            >
              <option value="PER_ROOM">Per Room</option>
              <option value="PER_SITE">Per Site</option>
              <option value="PER_ITEM">Per Item</option>
            </select>
          </div>
          {categoriesQuery.isSuccess && (categoriesQuery.data ?? []).length === 0 && (
            <div className="rounded-xl border border-[#E6D3C1] bg-[#FAF4EE] px-3 py-2 text-xs text-[#6D4123]">
              No service categories exist yet. Create a service category before creating a service.
            </div>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={createServiceMut.isPending || !resolvedCategoryId}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#6D4123] disabled:opacity-50"
            >
              {createServiceMut.isPending ? 'Saving...' : 'Create Service'}
            </button>
          </div>
        </form>
      )}

      {rateEditService && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!rateEditService) return;
            updateRateMut.mutate(rateEditService.id);
          }}
          className="snap-card border-2 border-[#DEC6B1] p-5 space-y-3"
        >
          <div className="flex items-center justify-between">
            <div className="font-bold text-[#111827]">
              Publish New Rate Version — {rateEditService.name} (current v{rateEditService.currentPriceVersion})
            </div>
            <button
              type="button"
              onClick={() => setRateEditService(null)}
              className="text-xs font-semibold text-[#6B7280]"
            >
              Close
            </button>
          </div>
          <p className="text-xs text-[#6B7280]">
            Rate changes apply to new quotations only; existing quote snapshots stay immutable.
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              required
              value={newRate}
              onChange={(e) => setNewRate(e.target.value)}
              placeholder="New Unit Rate"
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              value={rateReason}
              onChange={(e) => setRateReason(e.target.value)}
              placeholder="Reason for rate change"
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm sm:col-span-2"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={updateRateMut.isPending}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
            >
              {updateRateMut.isPending
                ? 'Publishing...'
                : `Publish v${rateEditService.currentPriceVersion + 1}`}
            </button>
          </div>
        </form>
      )}

      {tab === 'services' ? (
        servicesQuery.isError && !servicesQuery.data ? (
          <div className="snap-card flex flex-col items-center gap-3 p-8 text-center">
            <p className="text-sm font-medium text-[#DC2626]">Failed to load services.</p>
            <button
              type="button"
              onClick={() => void servicesQuery.refetch()}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
            >
              Retry
            </button>
          </div>
        ) : (
        <div className="snap-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#EEF0F4] bg-[#F9FAFB] text-xs font-semibold uppercase text-[#6B7280]">
                <tr>
                  <th className="px-5 py-3.5">Service</th>
                  <th className="px-5 py-3.5">Measurement</th>
                  <th className="px-5 py-3.5">Default Rate</th>
                  <th className="px-5 py-3.5">Version</th>
                  {canWrite && <th className="px-5 py-3.5 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {(servicesQuery.data ?? []).map((svc) => (
                  <tr key={svc.id} className="hover:bg-[#FAFAFC]">
                    <td className="px-5 py-4">
                      <div className="font-semibold text-[#111827]">{svc.name}</div>
                      <div className="text-xs text-[#6B7280]">{svc.category.name}</div>
                    </td>
                    <td className="px-5 py-4">
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1D4ED8]">
                        <Ruler className="h-3.5 w-3.5" />
                        <span>{svc.measurementType}</span>
                      </div>
                      <div className="text-xs text-[#6B7280]">
                        {svc.inputUnit} → {svc.billingUnit}
                      </div>
                    </td>
                    <td className="px-5 py-4 font-bold text-[#111827]">
                      {currency} {svc.defaultRate} / {svc.billingUnit}
                      <div className="text-xs font-normal text-[#6B7280]">
                        +{svc.taxRatePercent}% tax
                      </div>
                    </td>
                    <td className="px-5 py-4">
                      <StatusChip label={`v${svc.currentPriceVersion}`} tone="orange" />
                    </td>
                    {canWrite && (
                      <td className="px-5 py-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setRateEditService(svc);
                            setNewRate(svc.defaultRate);
                            setRateReason('');
                          }}
                          className="rounded-lg border border-[#E5E7EB] px-2.5 py-1 text-xs font-semibold text-[#374151] hover:border-[#DEC6B1] hover:text-[#6D4123]"
                        >
                          Update Rate
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        )
      ) : templatesQuery.isError && !templatesQuery.data ? (
        <div className="snap-card flex flex-col items-center gap-3 p-8 text-center">
          <p className="text-sm font-medium text-[#DC2626]">Failed to load room templates.</p>
          <button
            type="button"
            onClick={() => void templatesQuery.refetch()}
            className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {(templatesQuery.data ?? []).map((tpl) => (
            <div key={tpl.id} className="snap-card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="font-bold text-[#111827]">{tpl.name}</div>
                <StatusChip label={tpl.propertyType} tone="blue" />
              </div>
              <div className="space-y-1.5">
                {tpl.roomsJson.map((rm, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between rounded-xl bg-[#F9FAFB] px-3 py-2 text-xs"
                  >
                    <span className="font-semibold text-[#374151]">{rm.name}</span>
                    <span className="text-[#6B7280]">
                      {rm.defaultMeasurementType} ({rm.defaultUnit})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
