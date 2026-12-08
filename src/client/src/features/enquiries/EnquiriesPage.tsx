import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, MessageCircle, Plus, Send, Sparkles, XCircle } from 'lucide-react';
import { apiRequest, ApiError } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { StatusChip } from '@/design-system/components/StatusChip';

interface EnquiryListItem {
  id: string;
  enquiryNumber: string;
  status: string;
  source: string;
  requestedServiceSummary: string;
  propertyType: string | null;
  createdAt: string;
  customer: { id: string; fullName: string; phoneE164: string };
  site: { id: string; label: string; propertyType: string; city: string } | null;
}

interface EnquiryDetail extends EnquiryListItem {
  notes: string | null;
  aiExtractionDraftJson: Record<string, unknown> | null;
  conversation: {
    id: string;
    messages: Array<{
      id: string;
      direction: 'INBOUND' | 'OUTBOUND';
      body: string;
      deliveryStatus: string;
      createdAt: string;
    }>;
  } | null;
}

interface CustomerOption {
  id: string;
  fullName: string;
  phoneE164: string;
  sites: Array<{ id: string; label: string; propertyType: string; city?: string }>;
}

const STATUS_TONE: Record<string, 'orange' | 'green' | 'blue' | 'purple' | 'slate' | 'red'> = {
  NEW: 'orange',
  IN_PROGRESS: 'blue',
  AWAITING_CUSTOMER: 'purple',
  INSPECTION_REQUIRED: 'orange',
  QUOTATION_IN_PROGRESS: 'blue',
  CONVERTED: 'green',
  CLOSED_LOST: 'slate',
  CANCELLED: 'red',
};

export function EnquiriesPage() {
  const { activeTenant, hasPermission } = useAuth();
  const canWrite = hasPermission('enquiries.write');
  const qc = useQueryClient();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [custSearch, setCustSearch] = useState('');
  const [selectedCustomerOpt, setSelectedCustomerOpt] = useState<CustomerOption | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [newEnq, setNewEnq] = useState({
    customerId: '',
    siteId: '',
    requestedServiceSummary: '',
    source: 'PHONE',
    notes: '',
  });

  const listQuery = useQuery({
    queryKey: ['enquiries', activeTenant?.id],
    queryFn: () => apiRequest<EnquiryListItem[]>('/enquiries'),
  });

  const activeEnquiryId = selectedId ?? listQuery.data?.[0]?.id ?? null;

  const detailQuery = useQuery({
    queryKey: ['enquiry', activeTenant?.id, activeEnquiryId],
    queryFn: () => apiRequest<EnquiryDetail>(`/enquiries/${activeEnquiryId}`),
    enabled: Boolean(activeEnquiryId),
  });

  const customersQuery = useQuery({
    queryKey: ['customers-for-enquiry', activeTenant?.id, custSearch],
    queryFn: () =>
      apiRequest<CustomerOption[]>(
        `/customers${custSearch.trim() ? `?q=${encodeURIComponent(custSearch.trim())}` : ''}`,
      ),
    enabled: showNew,
  });

  const availableCustomers = (() => {
    const list = customersQuery.data ?? [];
    if (selectedCustomerOpt && !list.some((c) => c.id === selectedCustomerOpt.id)) {
      return [selectedCustomerOpt, ...list];
    }
    return list;
  })();
  const activeNewCustomer =
    availableCustomers.find((c) => c.id === newEnq.customerId) ?? availableCustomers[0] ?? null;
  const activeNewSiteId = (activeNewCustomer?.sites ?? []).some((s) => s.id === newEnq.siteId)
    ? newEnq.siteId
    : '';

  const createMut = useMutation({
    mutationFn: () =>
      apiRequest<EnquiryListItem>('/enquiries', {
        method: 'POST',
        body: {
          customerId: activeNewCustomer?.id,
          siteId: activeNewSiteId || undefined,
          source: newEnq.source,
          requestedServiceSummary: newEnq.requestedServiceSummary,
          notes: newEnq.notes || undefined,
        },
      }),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ['enquiries', activeTenant?.id] });
      setSelectedId(created.id);
      setShowNew(false);
      setNewEnq({ customerId: '', siteId: '', requestedServiceSummary: '', source: 'PHONE', notes: '' });
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to create enquiry'),
  });

  const sendReplyMut = useMutation({
    mutationFn: ({ conversationId, body }: { conversationId: string; body: string }) =>
      apiRequest<{ dispatchNotice: string }>(`/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: { body },
      }),
    onSuccess: (res, vars) => {
      void qc.invalidateQueries({ queryKey: ['enquiry', activeTenant?.id, activeEnquiryId] });
      setReplyDrafts((prev) =>
        prev[vars.conversationId] === vars.body ? { ...prev, [vars.conversationId]: '' } : prev,
      );
      setNotice(res.dispatchNotice);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to queue reply'),
  });

  const requestInspectionMut = useMutation({
    mutationFn: () =>
      apiRequest(`/enquiries/${activeEnquiryId}/request-inspection`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['enquiries'] });
      void qc.invalidateQueries({ queryKey: ['enquiry', activeTenant?.id, activeEnquiryId] });
      setNotice('Enquiry transitioned to INSPECTION_REQUIRED.');
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to request inspection'),
  });

  const closeLostMut = useMutation({
    mutationFn: (reason: string) =>
      apiRequest(`/enquiries/${activeEnquiryId}/close-lost`, {
        method: 'POST',
        body: { reason },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['enquiries'] });
      void qc.invalidateQueries({ queryKey: ['enquiry', activeTenant?.id, activeEnquiryId] });
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to close enquiry as lost'),
  });

  const detail = detailQuery.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
            Enquiries &amp; Conversations
          </h1>
          <p className="text-sm text-[#6B7280]">
            Track incoming service requests, review AI-suggested extraction drafts, and trigger inspections.
          </p>
        </div>
        {canWrite && (
          <button
            type="button"
            onClick={() => setShowNew(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#83502D] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#6D4123]"
          >
            <Plus className="h-4 w-4" />
            <span>New Enquiry</span>
          </button>
        )}
      </div>

      {notice && (
        <div className="rounded-xl border border-[#E6D3C1] bg-[#FAF4EE] px-4 py-2.5 text-xs font-semibold text-[#57331B]">
          {notice}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-xs font-semibold text-[#DC2626]">
          {errorMsg}
        </div>
      )}

      {showNew && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMut.mutate();
          }}
          className="snap-card space-y-4 p-6"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[#111827]">Create Manual Enquiry</h2>
            <button
              type="button"
              onClick={() => setShowNew(false)}
              className="text-xs font-semibold text-[#6B7280]"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <input
                value={custSearch}
                onChange={(e) => setCustSearch(e.target.value)}
                placeholder="Search customer by name or phone..."
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-1.5 text-xs"
              />
              <select
                value={activeNewCustomer?.id ?? ''}
                onChange={(e) => {
                  const chosen = availableCustomers.find((c) => c.id === e.target.value) ?? null;
                  setSelectedCustomerOpt(chosen);
                  setNewEnq({ ...newEnq, customerId: e.target.value, siteId: '' });
                }}
                className="w-full rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
              >
                {availableCustomers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.fullName} ({c.phoneE164})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <select
                value={newEnq.siteId}
                onChange={(e) => setNewEnq({ ...newEnq, siteId: e.target.value })}
                className="w-full rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
              >
                <option value="">No specific site (optional)</option>
                {(activeNewCustomer?.sites ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label} ({s.city})
                  </option>
                ))}
              </select>
              <select
                value={newEnq.source}
                onChange={(e) => setNewEnq({ ...newEnq, source: e.target.value })}
                className="w-full rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
              >
              <option value="PHONE">Phone Call</option>
              <option value="WHATSAPP">WhatsApp</option>
              <option value="WALK_IN">Walk-In</option>
              <option value="REFERRAL">Referral</option>
              <option value="MANUAL">Manual</option>
            </select>
            </div>
            <input
              required
              placeholder="Requested Service Summary"
              value={newEnq.requestedServiceSummary}
              onChange={(e) =>
                setNewEnq({ ...newEnq, requestedServiceSummary: e.target.value })
              }
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm sm:col-span-2"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={createMut.isPending}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-sm font-semibold text-white"
            >
              {createMut.isPending ? 'Creating...' : 'Create Enquiry'}
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Queue */}
        <div className="space-y-2.5 lg:col-span-5">
          {listQuery.isError && !listQuery.data && (
            <div className="snap-card flex flex-col items-center gap-3 p-6 text-center">
              <p className="text-sm font-medium text-[#DC2626]">Failed to load enquiries queue.</p>
              <button
                type="button"
                onClick={() => void listQuery.refetch()}
                className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
              >
                Retry
              </button>
            </div>
          )}
          {(listQuery.data ?? []).map((item) => {
            const active = activeEnquiryId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSelectedId(item.id);
                }}
                className={`snap-card w-full p-4 text-left transition ${
                  active ? 'border-l-4 border-l-[#83502D] bg-[#FCF9F6]' : 'hover:border-[#DEC6B1]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#83502D]">{item.enquiryNumber}</span>
                  <StatusChip label={item.status} tone={STATUS_TONE[item.status] ?? 'slate'} />
                </div>
                <div className="mt-1.5 font-bold text-[#111827]">{item.customer.fullName}</div>
                <div className="mt-1 line-clamp-2 text-xs text-[#4B5563]">
                  {item.requestedServiceSummary}
                </div>
                <div className="mt-2 flex items-center justify-between text-[11px] text-[#9CA3AF]">
                  <span>{item.customer.phoneE164}</span>
                  <span>{item.source}</span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Right Detail & Thread */}
        <div className="lg:col-span-7">
          {detailQuery.isError && activeEnquiryId && !detail ? (
            <div className="snap-card flex flex-col items-center gap-3 p-8 text-center">
              <p className="text-sm font-medium text-[#DC2626]">Failed to load enquiry thread.</p>
              <button
                type="button"
                onClick={() => void detailQuery.refetch()}
                className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
              >
                Retry
              </button>
            </div>
          ) : detail ? (
            <div className="snap-card space-y-5 p-6">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF0F4] pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-[#83502D]">{detail.enquiryNumber}</span>
                    <StatusChip label={detail.status} tone={STATUS_TONE[detail.status] ?? 'slate'} />
                  </div>
                  <h2 className="mt-1 text-lg font-bold text-[#111827]">
                    {detail.customer.fullName} • {detail.customer.phoneE164}
                  </h2>
                  <p className="mt-1 text-sm text-[#4B5563]">{detail.requestedServiceSummary}</p>
                </div>

                {canWrite && (
                  <div className="flex gap-2">
                    {(detail.status === 'NEW' ||
                      detail.status === 'IN_PROGRESS' ||
                      detail.status === 'AWAITING_CUSTOMER') && (
                      <button
                        type="button"
                        onClick={() => requestInspectionMut.mutate()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#83502D] px-3 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
                      >
                        <CalendarPlus className="h-3.5 w-3.5" />
                        <span>Request Inspection</span>
                      </button>
                    )}
                    {(detail.status === 'NEW' ||
                      detail.status === 'IN_PROGRESS' ||
                      detail.status === 'AWAITING_CUSTOMER' ||
                      detail.status === 'INSPECTION_REQUIRED') && (
                      <button
                        type="button"
                        onClick={() => {
                          const reason = window.prompt('Enter reason for closing as lost (min 3 chars):');
                          if (!reason || reason.trim().length < 3) return;
                          closeLostMut.mutate(reason.trim());
                        }}
                        disabled={closeLostMut.isPending}
                        className="inline-flex items-center gap-1 rounded-xl border border-[#E5E7EB] px-3 py-2 text-xs font-semibold text-[#4B5563] disabled:opacity-60"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        <span>Close Lost</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {detail.aiExtractionDraftJson && (
                <div className="rounded-2xl border border-[#E4D9FF] bg-[#F8F6FF] p-4">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#6D28D9]">
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>AI Suggestion Draft (Human Confirmation Required)</span>
                  </div>
                  <pre className="mt-2 overflow-x-auto text-xs text-[#4B5563]">
                    {JSON.stringify(detail.aiExtractionDraftJson, null, 2)}
                  </pre>
                </div>
              )}

              <div className="space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-[#111827]">
                  <MessageCircle className="h-4 w-4 text-[#83502D]" />
                  <span>Conversation Timeline</span>
                </div>
                <div className="max-h-72 space-y-2.5 overflow-y-auto rounded-2xl border border-[#EEF0F4] bg-[#F9FAFB] p-4">
                  {(detail.conversation?.messages ?? []).map((msg) => (
                    <div
                      key={msg.id}
                      className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm ${
                        msg.direction === 'OUTBOUND'
                          ? 'ml-auto bg-[#F5EBE1] text-[#111827]'
                          : 'bg-white text-[#111827] border border-[#EEF0F4]'
                      }`}
                    >
                      <div>{msg.body}</div>
                      <div className="mt-1 text-[10px] font-medium text-[#6B7280]">
                        {msg.direction} • {msg.deliveryStatus}
                      </div>
                    </div>
                  ))}
                </div>

                {canWrite && detail.conversation && (() => {
                  const convId = detail.conversation.id;
                  const draft = replyDrafts[convId] ?? '';
                  return (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (draft.trim()) sendReplyMut.mutate({ conversationId: convId, body: draft });
                    }}
                    className="flex gap-2"
                  >
                    <input
                      value={draft}
                      onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [convId]: e.target.value }))}
                      placeholder="Queue reply (held as PENDING_PROVIDER_INTEGRATION until WA gateway connects)..."
                      className="flex-1 rounded-xl border border-[#E5E7EB] px-3.5 py-2 text-sm outline-none focus:border-[#83502D]"
                    />
                    <button
                      type="submit"
                      disabled={sendReplyMut.isPending}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#83502D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#6D4123]"
                    >
                      <Send className="h-4 w-4" />
                      <span>Queue</span>
                    </button>
                  </form>
                  );
                })()}
              </div>
            </div>
          ) : (
            <div className="snap-card p-8 text-center text-sm text-[#6B7280]">
              Select an enquiry to view conversation and workflow actions.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
