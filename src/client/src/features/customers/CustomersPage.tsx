import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building, MapPin, Phone, Plus, Search } from 'lucide-react';
import { apiRequest, ApiError } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { StatusChip } from '@/design-system/components/StatusChip';

interface CustomerSite {
  id: string;
  label: string;
  propertyType: string;
  addressLine1: string;
  city: string;
  accessNotes: string | null;
}

interface CustomerRow {
  id: string;
  fullName: string;
  phoneE164: string;
  email: string | null;
  notes: string | null;
  sites: CustomerSite[];
  _count: { enquiries: number; sites: number };
}

export function CustomersPage() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('customers.write');
  const qc = useQueryClient();

  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showAddCustomer, setShowAddCustomer] = useState(false);
  const [showAddSite, setShowAddSite] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [newCustomer, setNewCustomer] = useState({
    fullName: '',
    phone: '',
    email: '',
    notes: '',
    siteLabel: 'Home',
    propertyType: '3 BHK Apartment',
    addressLine1: '',
    city: 'Kochi',
    accessNotes: '',
  });

  const [siteDraftOwnerId, setSiteDraftOwnerId] = useState<string | null>(null);
  const [newSite, setNewSite] = useState({
    label: '',
    propertyType: '3 BHK Apartment',
    addressLine1: '',
    city: 'Kochi',
    accessNotes: '',
  });

  const customersQuery = useQuery({
    queryKey: ['customers', search],
    queryFn: () =>
      apiRequest<CustomerRow[]>(
        `/customers${search.trim() ? `?q=${encodeURIComponent(search.trim())}` : ''}`,
      ),
  });

  const selectedCustomer =
    (customersQuery.data ?? []).find((c) => c.id === selectedId) ??
    (customersQuery.data ?? [])[0] ??
    null;

  const createCustomerMut = useMutation({
    mutationFn: () =>
      apiRequest<CustomerRow>('/customers', {
        method: 'POST',
        body: {
          fullName: newCustomer.fullName,
          phone: newCustomer.phone,
          email: newCustomer.email || null,
          notes: newCustomer.notes || null,
          ...(newCustomer.addressLine1.trim()
            ? {
                site: {
                  label: newCustomer.siteLabel || 'Primary Site',
                  propertyType: newCustomer.propertyType,
                  addressLine1: newCustomer.addressLine1,
                  city: newCustomer.city,
                  accessNotes: newCustomer.accessNotes || null,
                },
              }
            : {}),
        },
      }),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ['customers'] });
      setSearch('');
      setSelectedId(created.id);
      setShowAddCustomer(false);
      setErrorMsg(null);
      setNewCustomer({
        fullName: '',
        phone: '',
        email: '',
        notes: '',
        siteLabel: 'Home',
        propertyType: '3 BHK Apartment',
        addressLine1: '',
        city: 'Kochi',
        accessNotes: '',
      });
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to create customer'),
  });

  const addSiteMut = useMutation({
    mutationFn: ({ targetCustomerId, siteData }: { targetCustomerId: string; siteData: typeof newSite }) =>
      apiRequest(`/customers/${targetCustomerId}/sites`, {
        method: 'POST',
        body: siteData,
      }),
    onSuccess: (_res, vars) => {
      void qc.invalidateQueries({ queryKey: ['customers'] });
      setErrorMsg(null);
      const stillSameDraft =
        siteDraftOwnerId === vars.targetCustomerId &&
        newSite.label === vars.siteData.label &&
        newSite.propertyType === vars.siteData.propertyType &&
        newSite.addressLine1 === vars.siteData.addressLine1 &&
        newSite.city === vars.siteData.city &&
        newSite.accessNotes === vars.siteData.accessNotes;
      if (stillSameDraft) {
        setShowAddSite(false);
        setSiteDraftOwnerId(null);
        setNewSite({
          label: '',
          propertyType: '3 BHK Apartment',
          addressLine1: '',
          city: 'Kochi',
          accessNotes: '',
        });
      }
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to add site'),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">Customers &amp; Sites</h1>
          <p className="text-sm text-[#6B7280]">
            Tenant-scoped customer directory identified by normalized E.164 phone numbers.
          </p>
        </div>
        {canWrite && (
          <button
            type="button"
            onClick={() => setShowAddCustomer(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#83502D] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#6D4123]"
          >
            <Plus className="h-4 w-4" />
            <span>Add Customer</span>
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-xs font-semibold text-[#DC2626]">
          {errorMsg}
        </div>
      )}

      {showAddCustomer && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createCustomerMut.mutate();
          }}
          className="snap-card space-y-4 p-6"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[#111827]">New Customer &amp; Site</h2>
            <button
              type="button"
              onClick={() => setShowAddCustomer(false)}
              className="text-xs font-semibold text-[#6B7280]"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <input
              required
              placeholder="Full Name"
              value={newCustomer.fullName}
              onChange={(e) => setNewCustomer({ ...newCustomer, fullName: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Phone (+9198... or 10-digit)"
              value={newCustomer.phone}
              onChange={(e) => setNewCustomer({ ...newCustomer, phone: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              type="email"
              placeholder="Email (optional)"
              value={newCustomer.email}
              onChange={(e) => setNewCustomer({ ...newCustomer, email: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              placeholder="Site Label (e.g. Greenwood Villa)"
              value={newCustomer.siteLabel}
              onChange={(e) => setNewCustomer({ ...newCustomer, siteLabel: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              placeholder="Property Type (e.g. 3 BHK Apartment)"
              value={newCustomer.propertyType}
              onChange={(e) => setNewCustomer({ ...newCustomer, propertyType: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              placeholder="City"
              value={newCustomer.city}
              onChange={(e) => setNewCustomer({ ...newCustomer, city: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              placeholder="Site Address Line 1 (optional)"
              value={newCustomer.addressLine1}
              onChange={(e) => setNewCustomer({ ...newCustomer, addressLine1: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm sm:col-span-2"
            />
            <input
              placeholder="Access Notes (parking/gate)"
              value={newCustomer.accessNotes}
              onChange={(e) => setNewCustomer({ ...newCustomer, accessNotes: e.target.value })}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={createCustomerMut.isPending}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#6D4123]"
            >
              {createCustomerMut.isPending ? 'Saving...' : 'Save Customer'}
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left List */}
        <div className="space-y-3 lg:col-span-5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-[#9CA3AF]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, phone, or email..."
              className="w-full rounded-2xl border border-[#EEF0F4] bg-white py-2.5 pr-4 pl-10 text-sm outline-none focus:border-[#83502D]"
            />
          </div>

          <div className="space-y-2.5">
            {(customersQuery.data ?? []).map((cust) => {
              const active = selectedCustomer?.id === cust.id;
              return (
                <button
                  key={cust.id}
                  type="button"
                  onClick={() => {
                    if (selectedCustomer?.id !== cust.id) {
                      setShowAddSite(false);
                      setNewSite({
                        label: '',
                        propertyType: '3 BHK Apartment',
                        addressLine1: '',
                        city: 'Kochi',
                        accessNotes: '',
                      });
                    }
                    setSelectedId(cust.id);
                  }}
                  className={`snap-card w-full p-4 text-left transition ${
                    active ? 'border-l-4 border-l-[#83502D] bg-[#FCF9F6]' : 'hover:border-[#DEC6B1]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-[#111827]">{cust.fullName}</div>
                      <div className="mt-1 flex items-center gap-1.5 text-xs text-[#6B7280]">
                        <Phone className="h-3.5 w-3.5 text-[#83502D]" />
                        <span>{cust.phoneE164}</span>
                      </div>
                    </div>
                    <StatusChip label={`${cust._count.sites} sites`} tone="orange" />
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Detail */}
        <div className="lg:col-span-7">
          {selectedCustomer ? (
            <div className="snap-card space-y-5 p-6">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF0F4] pb-4">
                <div>
                  <h2 className="text-xl font-bold text-[#111827]">{selectedCustomer.fullName}</h2>
                  <div className="mt-1 text-sm text-[#6B7280]">
                    {selectedCustomer.phoneE164}
                    {selectedCustomer.email ? ` • ${selectedCustomer.email}` : ''}
                  </div>
                  {selectedCustomer.notes && (
                    <p className="mt-2 text-xs text-[#4B5563]">{selectedCustomer.notes}</p>
                  )}
                </div>
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => {
                      if (showAddSite && siteDraftOwnerId === selectedCustomer.id) {
                        setShowAddSite(false);
                        setSiteDraftOwnerId(null);
                      } else {
                        setSiteDraftOwnerId(selectedCustomer.id);
                        setShowAddSite(true);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#DEC6B1] bg-[#F5EBE1] px-3 py-1.5 text-xs font-semibold text-[#6D4123]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Site</span>
                  </button>
                )}
              </div>

              {showAddSite && siteDraftOwnerId === selectedCustomer.id && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    addSiteMut.mutate({ targetCustomerId: siteDraftOwnerId, siteData: { ...newSite } });
                  }}
                  className="rounded-2xl border border-[#E6D3C1] bg-[#FAF4EE] p-4 space-y-3"
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <input
                      required
                      placeholder="Site Label (e.g. Sunrise Villas)"
                      value={newSite.label}
                      onChange={(e) => setNewSite({ ...newSite, label: e.target.value })}
                      className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                    />
                    <input
                      required
                      placeholder="Property Type"
                      value={newSite.propertyType}
                      onChange={(e) => setNewSite({ ...newSite, propertyType: e.target.value })}
                      className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                    />
                    <input
                      required
                      placeholder="Address Line 1"
                      value={newSite.addressLine1}
                      onChange={(e) => setNewSite({ ...newSite, addressLine1: e.target.value })}
                      className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm sm:col-span-2"
                    />
                    <input
                      required
                      placeholder="City"
                      value={newSite.city}
                      onChange={(e) => setNewSite({ ...newSite, city: e.target.value })}
                      className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                    />
                    <input
                      placeholder="Access Notes"
                      value={newSite.accessNotes}
                      onChange={(e) => setNewSite({ ...newSite, accessNotes: e.target.value })}
                      className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAddSite(false)}
                      className="text-xs font-semibold text-[#6B7280] px-3 py-1.5"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={addSiteMut.isPending}
                      className="rounded-xl bg-[#83502D] px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                    >
                      {addSiteMut.isPending ? 'Saving...' : 'Save Site'}
                    </button>
                  </div>
                </form>
              )}

              <div>
                <h3 className="mb-3 text-sm font-bold text-[#111827]">
                  Properties / Sites ({selectedCustomer.sites.length})
                </h3>
                <div className="space-y-3">
                  {selectedCustomer.sites.map((site) => (
                    <div
                      key={site.id}
                      className="rounded-2xl border border-[#EEF0F4] bg-[#F9FAFB] p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Building className="h-4 w-4 text-[#83502D]" />
                          <span className="font-semibold text-[#111827]">{site.label}</span>
                        </div>
                        <StatusChip label={site.propertyType} tone="blue" />
                      </div>
                      <div className="mt-1.5 flex items-center gap-1.5 text-xs text-[#4B5563]">
                        <MapPin className="h-3.5 w-3.5 text-[#9CA3AF]" />
                        <span>
                          {site.addressLine1}, {site.city}
                        </span>
                      </div>
                      {site.accessNotes && (
                        <div className="mt-1.5 text-xs text-[#6B7280]">
                          Access: {site.accessNotes}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : customersQuery.isError && !customersQuery.data ? (
            <div className="snap-card flex flex-col items-center gap-3 p-8 text-center">
              <p className="text-sm font-medium text-[#DC2626]">Failed to load customers.</p>
              <button
                type="button"
                onClick={() => void customersQuery.refetch()}
                className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="snap-card p-8 text-center text-sm text-[#6B7280]">
              Select a customer to view sites and history.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
