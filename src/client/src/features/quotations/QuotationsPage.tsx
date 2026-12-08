import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, ExternalLink, FilePlus2, GitBranch, Send, ShieldAlert } from 'lucide-react';
import { API_BASE_URL, apiRequest, apiRequestWithMeta, ApiError, getAccessToken } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { StatusChip } from '@/design-system/components/StatusChip';

interface QuotationVersionLine {
  id: string;
  roomId?: string | null;
  roomName: string | null;
  serviceId?: string | null;
  serviceName: string;
  customerSpecification?: string | null;
  measurementId?: string | null;
  quantity: string;
  unit: string;
  catalogUnitRate: string;
  unitRate: string;
  rateOverridden: boolean;
  rateOverrideReason: string | null;
  lineDiscountAmount?: string;
  taxRatePercent: string;
  taxAmount: string;
  lineTotalAmount: string;
}

interface QuotationVersion {
  id: string;
  versionNumber: number;
  status: string;
  isLocked: boolean;
  subtotalAmount: string;
  discountPercent: string;
  discountAmount: string;
  taxAmount: string;
  totalAmount: string;
  requiresInternalApproval: boolean;
  validUntil?: string | null;
  termsAndConditions?: string | null;
  sentAt: string | null;
  updatedAt?: string;
  lines: QuotationVersionLine[];
}

interface QuotationListRow {
  id: string;
  quotationNumber: string;
  status: string;
  currentVersionNumber: number;
  currency: string;
  customer: { fullName: string; phoneE164: string } | null;
  site: { label: string; city: string } | null;
  versions: Array<{ versionNumber: number; totalAmount: string; isLocked: boolean }>;
}

interface QuotationDetail extends QuotationListRow {
  versions: QuotationVersion[];
  decisions: Array<{
    id: string;
    decision: string;
    channel: string;
    comments: string | null;
    preferredServiceDate: string | null;
    decidedAt: string;
  }>;
}

interface InspectionOption {
  id: string;
  status: string;
  customer: { fullName: string } | null;
  site: { label: string } | null;
  appointment: { appointmentNumber: string };
}

const STATUS_TONE: Record<string, 'orange' | 'green' | 'blue' | 'purple' | 'slate' | 'red'> = {
  DRAFT: 'slate',
  PENDING_APPROVAL: 'purple',
  APPROVED_INTERNALLY: 'blue',
  SENT: 'orange',
  CUSTOMER_APPROVED: 'green',
  CUSTOMER_REJECTED: 'red',
  REVISION_REQUESTED: 'purple',
};

export function QuotationsPage() {
  const { activeTenant, hasPermission } = useAuth();
  const canWrite = hasPermission('quotations.write');
  const canReadAll = hasPermission('quotations.read_all');
  const canApproveException = hasPermission('quotations.approve_exception');
  const qc = useQueryClient();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [inspectionId, setInspectionId] = useState('');
  const [discountPercent, setDiscountPercent] = useState('0');
  const [shareLinks, setShareLinks] = useState<Record<string, { versionNumber: number; publicPath: string }>>({});
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [draftValidDays, setDraftValidDays] = useState('15');
  const [draftDiscount, setDraftDiscount] = useState('');

  const listQuery = useInfiniteQuery({
    queryKey: ['quotations', activeTenant?.id],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiRequestWithMeta<QuotationListRow[]>(
        pageParam ? `/quotations?limit=50&cursor=${encodeURIComponent(pageParam)}` : '/quotations?limit=50',
      ),
    getNextPageParam: (lastPage) => (lastPage.meta?.hasMore ? lastPage.meta.nextCursor ?? undefined : undefined),
  });

  const quotationRows = (listQuery.data?.pages ?? []).flatMap((p) => p.data);
  const activeId = selectedId ?? quotationRows[0]?.id ?? null;

  const detailQuery = useQuery({
    queryKey: ['quotation', activeTenant?.id, activeId],
    queryFn: () => apiRequest<QuotationDetail>(`/quotations/${activeId}`),
    enabled: Boolean(activeId),
  });

  const inspectionsQuery = useQuery({
    queryKey: ['inspections-for-quote', activeTenant?.id],
    queryFn: () => apiRequest<InspectionOption[]>('/inspections'),
    enabled: showCreate,
  });

  const selectedInspectionId = inspectionId || inspectionsQuery.data?.[0]?.id || '';

  const createMut = useMutation({
    mutationFn: () =>
      apiRequest<QuotationDetail>('/quotations', {
        method: 'POST',
        body: {
          inspectionId: inspectionId || inspectionsQuery.data?.[0]?.id,
          ...(discountPercent.trim() ? { discountPercent: discountPercent.trim() } : {}),
        },
      }),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ['quotations'] });
      setSelectedId(created.id);
      setShowCreate(false);
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to generate quotation'),
  });

  const approveInternalMut = useMutation({
    mutationFn: (precondition: { expectedVersion: number; expectedUpdatedAt?: string }) =>
      apiRequest(`/quotations/${activeId}/approve-internal`, {
        method: 'POST',
        body: precondition,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['quotations'] });
      void qc.invalidateQueries({ queryKey: ['quotation', activeTenant?.id, activeId] });
      setNotice('Internal exception approved.');
      setErrorMsg(null);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        void qc.invalidateQueries({ queryKey: ['quotation', activeTenant?.id, activeId] });
      }
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to approve internal exception');
    },
  });

  const sendMut = useMutation({
    mutationFn: (params: { quotationId: string; expectedVersion: number; expectedUpdatedAt?: string }) =>
      apiRequest<{ quotationId: string; versionNumber: number; publicPath: string; dispatchNotice: string }>(
        `/quotations/${params.quotationId}/send`,
        {
          method: 'POST',
          body: {
            expectedVersion: params.expectedVersion,
            expectedUpdatedAt: params.expectedUpdatedAt,
          },
        },
      ),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['quotations'] });
      void qc.invalidateQueries({ queryKey: ['quotation', activeTenant?.id, res.quotationId] });
      setShareLinks((prev) => ({
        ...prev,
        [res.quotationId]: { versionNumber: res.versionNumber, publicPath: res.publicPath },
      }));
      setNotice(`Quotation locked & queued. ${res.dispatchNotice}`);
      setErrorMsg(null);
    },
    onError: (err, vars) => {
      if (err instanceof ApiError && err.status === 409) {
        void qc.invalidateQueries({ queryKey: ['quotation', activeTenant?.id, vars.quotationId] });
      }
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to send quotation');
    },
  });

  const reissueLinkMut = useMutation({
    mutationFn: (quotationId: string) =>
      apiRequest<{ quotationId: string; versionNumber: number; publicPath: string }>(
        `/quotations/${quotationId}/reissue-link`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      setShareLinks((prev) => ({
        ...prev,
        [res.quotationId]: { versionNumber: res.versionNumber, publicPath: res.publicPath },
      }));
      setNotice('Customer approval link reissued.');
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to reissue customer link'),
  });

  const reviseMut = useMutation({
    mutationFn: () => apiRequest(`/quotations/${activeId}/revisions`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['quotations'] });
      void qc.invalidateQueries({ queryKey: ['quotation', activeTenant?.id, activeId] });
      setNotice('New editable draft version created.');
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to create revision'),
  });

  const updateDraftMut = useMutation({
    mutationFn: (payload: { validDays: number; discountPercent: string; version: QuotationVersion }) =>
      apiRequest(`/quotations/${activeId}/draft`, {
        method: 'PATCH',
        body: {
          validDays: payload.validDays,
          discountPercent: payload.discountPercent,
          lines: payload.version.lines.map((l) => ({
            roomId: l.roomId ?? null,
            roomName: l.roomName,
            serviceId: l.serviceId ?? null,
            serviceName: l.serviceName,
            customerSpecification: l.customerSpecification ?? null,
            measurementId: l.measurementId ?? null,
            quantity: l.quantity,
            unit: l.unit,
            unitRate: l.unitRate,
            rateOverrideReason: l.rateOverrideReason,
            lineDiscountAmount: l.lineDiscountAmount ?? '0',
            taxRatePercent: l.taxRatePercent,
          })),
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['quotations'] });
      void qc.invalidateQueries({ queryKey: ['quotation', activeTenant?.id, activeId] });
      setNotice('Draft validity and discount updated.');
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to update draft'),
  });

  const openPrintableDocument = async () => {
    if (!activeId) return;
    const win = window.open('', '_blank');
    if (!win) {
      setErrorMsg('Popup blocked by browser. Please allow popups to preview the quotation PDF.');
      return;
    }
    const base = API_BASE_URL;
    const token = getAccessToken();
    try {
      const res = await fetch(`${base}/quotations/${activeId}/document`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        win.close();
        const errJson = await res.json().catch(() => null);
        setErrorMsg(errJson?.error?.message ?? `Failed to load quotation document (status ${res.status})`);
        return;
      }
      const html = await res.text();
      win.document.write(html);
      win.document.close();
    } catch {
      win.close();
      setErrorMsg('Unable to fetch quotation document.');
    }
  };

  const detail = detailQuery.data;
  const activeVersion =
    detail?.versions?.find((v) => v.versionNumber === detail.currentVersionNumber) ?? detail?.versions?.[0] ?? null;

  useEffect(() => {
    setDraftValidDays('15');
    setDraftDiscount(activeVersion?.discountPercent ?? '');
  }, [detail?.id, activeVersion?.id, activeVersion?.discountPercent]);
  const shareTarget =
    detail && shareLinks[detail.id]
      ? { quotationId: detail.id, ...shareLinks[detail.id]! }
      : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
            Quotations &amp; Approvals
          </h1>
          <p className="text-sm text-[#6B7280]">
            Deterministic backend pricing from site measurements with immutable sent versions.
          </p>
        </div>
        {canWrite && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#83502D] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#6D4123]"
          >
            <FilePlus2 className="h-4 w-4" />
            <span>Generate Quotation</span>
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

      {showCreate && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMut.mutate();
          }}
          className="snap-card space-y-4 p-6"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[#111827]">Generate from Site Inspection</h2>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="text-xs font-semibold text-[#6B7280]"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <select
              value={inspectionId || inspectionsQuery.data?.[0]?.id || ''}
              onChange={(e) => setInspectionId(e.target.value)}
              className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm sm:col-span-2"
            >
              {(inspectionsQuery.data ?? []).map((insp) => (
                <option key={insp.id} value={insp.id}>
                  {insp.appointment.appointmentNumber} — {insp.customer?.fullName} ({insp.site?.label}) [{insp.status}]
                </option>
              ))}
            </select>
            <input
              type="number"
              min="0"
              max="100"
              step="0.01"
              placeholder="Discount %"
              value={discountPercent}
              onChange={(e) => setDiscountPercent(e.target.value)}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
          </div>
          {inspectionsQuery.isSuccess && (inspectionsQuery.data ?? []).length === 0 && (
            <div className="rounded-xl border border-[#E6D3C1] bg-[#FAF4EE] px-3 py-2 text-xs text-[#6D4123]">
              No inspections available yet. Complete a site inspection before generating a quotation.
            </div>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={inspectionsQuery.isLoading || !selectedInspectionId || createMut.isPending}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {createMut.isPending ? 'Calculating...' : 'Create Draft Quotation'}
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-2.5 lg:col-span-4">
          {quotationRows.map((q) => (
            <button
              key={q.id}
              type="button"
              onClick={() => {
                setSelectedId(q.id);
              }}
              className={`snap-card w-full p-4 text-left transition ${
                activeId === q.id ? 'border-l-4 border-l-[#83502D] bg-[#FCF9F6]' : 'hover:border-[#DEC6B1]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#83502D]">
                  {q.quotationNumber} • v{q.currentVersionNumber}
                </span>
                <StatusChip label={q.status} tone={STATUS_TONE[q.status] ?? 'slate'} />
              </div>
              <div className="mt-1 font-bold text-[#111827]">{q.customer?.fullName}</div>
              <div className="mt-1 flex items-center justify-between text-xs text-[#6B7280]">
                <span>{q.site?.label}</span>
                <span className="font-bold text-[#111827]">
                  {q.currency} {q.versions[0]?.totalAmount ?? '0.00'}
                </span>
              </div>
            </button>
          ))}
          {listQuery.hasNextPage && (
            <button
              type="button"
              disabled={listQuery.isFetchingNextPage}
              onClick={() => void listQuery.fetchNextPage()}
              className="w-full rounded-xl border border-[#DEC6B1] bg-[#FAF4EE] px-4 py-2 text-xs font-semibold text-[#6D4123] hover:bg-[#F5EBE1] disabled:opacity-50"
            >
              {listQuery.isFetchingNextPage ? 'Loading...' : 'Load More Quotations'}
            </button>
          )}
        </div>

        <div className="lg:col-span-8">
          {detail && activeVersion ? (
            <div className="snap-card space-y-5 p-6">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF0F4] pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-xl font-bold text-[#111827]">
                      {detail.quotationNumber} (v{activeVersion.versionNumber})
                    </h2>
                    <StatusChip label={detail.status} tone={STATUS_TONE[detail.status] ?? 'slate'} />
                    {activeVersion.isLocked && <StatusChip label="Immutable" tone="blue" />}
                  </div>
                  <div className="mt-1 text-xs text-[#6B7280]">
                    {detail.customer?.fullName} • {detail.site?.label}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {canReadAll && (
                    <button
                      type="button"
                      onClick={openPrintableDocument}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E7EB] px-3 py-2 text-xs font-semibold text-[#374151] hover:border-[#DEC6B1]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Preview / Print PDF</span>
                    </button>
                  )}
                  {canApproveException && activeVersion.requiresInternalApproval && (
                    <button
                      type="button"
                      onClick={() =>
                        approveInternalMut.mutate({
                          expectedVersion: activeVersion.versionNumber,
                          expectedUpdatedAt: activeVersion.updatedAt,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#7C3AED] px-3 py-2 text-xs font-semibold text-white"
                    >
                      <ShieldAlert className="h-3.5 w-3.5" />
                      <span>Approve Exception</span>
                    </button>
                  )}
                  {canWrite && !activeVersion.isLocked && activeVersion.lines.length > 0 && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const days = Math.max(1, Math.min(365, Number(draftValidDays) || 15));
                        const disc = draftDiscount.trim() || activeVersion.discountPercent;
                        updateDraftMut.mutate({ validDays: days, discountPercent: disc, version: activeVersion });
                      }}
                      className="flex flex-wrap items-center gap-2 rounded-xl border border-[#EEF0F4] bg-[#F9FAFB] px-3 py-1.5 text-xs"
                    >
                      <label className="flex items-center gap-1 text-[#4B5563]">
                        <span>Valid (days)</span>
                        <input
                          type="number"
                          min={1}
                          max={365}
                          value={draftValidDays}
                          onChange={(e) => setDraftValidDays(e.target.value)}
                          className="w-16 rounded-lg border border-[#E5E7EB] bg-white px-2 py-1 text-xs"
                        />
                      </label>
                      <label className="flex items-center gap-1 text-[#4B5563]">
                        <span>Discount %</span>
                        <input
                          type="text"
                          placeholder={activeVersion.discountPercent}
                          value={draftDiscount}
                          onChange={(e) => setDraftDiscount(e.target.value)}
                          className="w-16 rounded-lg border border-[#E5E7EB] bg-white px-2 py-1 text-xs"
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={updateDraftMut.isPending}
                        className="rounded-lg bg-[#1F2937] px-2.5 py-1 font-semibold text-white disabled:opacity-60"
                      >
                        {updateDraftMut.isPending ? 'Saving...' : 'Update Draft'}
                      </button>
                    </form>
                  )}
                  {canWrite && !activeVersion.isLocked && (
                    <button
                      type="button"
                      onClick={() =>
                        sendMut.mutate({
                          quotationId: detail.id,
                          expectedVersion: activeVersion.versionNumber,
                          expectedUpdatedAt: activeVersion.updatedAt,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#83502D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>Lock &amp; Send Quote</span>
                    </button>
                  )}
                  {canWrite &&
                    activeVersion.isLocked &&
                    activeVersion.status === 'SENT' &&
                    (!shareTarget || shareTarget.versionNumber !== activeVersion.versionNumber) && (
                    <button
                      type="button"
                      disabled={reissueLinkMut.isPending}
                      onClick={() => reissueLinkMut.mutate(detail.id)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#DEC6B1] bg-[#FAF4EE] px-3 py-2 text-xs font-semibold text-[#6D4123] disabled:opacity-60"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>{reissueLinkMut.isPending ? 'Reissuing...' : 'Re-issue Customer Link'}</span>
                    </button>
                  )}
                  {canWrite && activeVersion.isLocked && (
                    <button
                      type="button"
                      onClick={() => reviseMut.mutate()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#DEC6B1] bg-[#F5EBE1] px-3 py-2 text-xs font-semibold text-[#6D4123]"
                    >
                      <GitBranch className="h-3.5 w-3.5" />
                      <span>Create Revision v{activeVersion.versionNumber + 1}</span>
                    </button>
                  )}
                </div>
              </div>

              {shareTarget &&
                shareTarget.quotationId === detail.id &&
                shareTarget.versionNumber === activeVersion.versionNumber && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#C9F0D8] bg-[#E7F8EE] p-4 text-xs">
                    <div>
                      <div className="font-bold text-[#15803D]">
                        Secure Customer Approval Link Ready
                      </div>
                      <div className="mt-0.5 font-mono text-[#166534]">
                        {window.location.origin}
                        {shareTarget.publicPath}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(`${window.location.origin}${shareTarget.publicPath}`);
                            setCopied(true);
                            setTimeout(() => setCopied(false), 2000);
                          } catch {
                            setErrorMsg('Unable to copy automatically. Please copy the link manually.');
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-xl bg-white px-3 py-1.5 font-semibold text-[#15803D]"
                      >
                        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        <span>{copied ? 'Copied' : 'Copy Link'}</span>
                      </button>
                      <a
                        href={shareTarget.publicPath}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-xl bg-[#16A34A] px-3 py-1.5 font-semibold text-white"
                      >
                        Open
                      </a>
                    </div>
                  </div>
                )}

              {/* Line Items */}
              <div className="overflow-x-auto rounded-2xl border border-[#EEF0F4]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F9FAFB] font-semibold uppercase text-[#6B7280]">
                    <tr>
                      <th className="px-4 py-3">Service / Room</th>
                      <th className="px-4 py-3 text-right">Qty</th>
                      <th className="px-4 py-3 text-right">Rate</th>
                      <th className="px-4 py-3 text-right">Tax</th>
                      <th className="px-4 py-3 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF0F4]">
                    {activeVersion.lines.map((line) => (
                      <tr key={line.id}>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[#111827]">{line.serviceName}</div>
                          {line.roomName && <div className="text-[#6B7280]">{line.roomName}</div>}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {line.quantity} {line.unit}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {detail.currency} {line.unitRate}
                        </td>
                        <td className="px-4 py-3 text-right">{line.taxRatePercent}%</td>
                        <td className="px-4 py-3 text-right font-bold">
                          {detail.currency} {line.lineTotalAmount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="ml-auto max-w-xs space-y-1.5 text-sm">
                <div className="flex justify-between text-[#6B7280]">
                  <span>Subtotal</span>
                  <span>
                    {detail.currency} {activeVersion.subtotalAmount}
                  </span>
                </div>
                {Number(activeVersion.discountAmount) > 0 && (
                  <div className="flex justify-between text-[#6B7280]">
                    <span>Discount ({activeVersion.discountPercent}%)</span>
                    <span>
                      -{detail.currency} {activeVersion.discountAmount}
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-[#6B7280]">
                  <span>Tax</span>
                  <span>
                    {detail.currency} {activeVersion.taxAmount}
                  </span>
                </div>
                <div className="flex justify-between border-t border-[#EEF0F4] pt-2 text-base font-bold text-[#83502D]">
                  <span>Grand Total</span>
                  <span>
                    {detail.currency} {activeVersion.totalAmount}
                  </span>
                </div>
              </div>

              {detail.decisions.length > 0 && (
                <div className="border-t border-[#EEF0F4] pt-4">
                  <h3 className="mb-2 text-xs font-bold uppercase text-[#6B7280]">
                    Customer Decision History
                  </h3>
                  <div className="space-y-2">
                    {detail.decisions.map((d) => (
                      <div key={d.id} className="rounded-xl bg-[#F9FAFB] p-3 text-xs">
                        <div className="flex items-center justify-between">
                          <StatusChip label={d.decision} tone={STATUS_TONE[d.decision] ?? 'slate'} />
                          <span className="text-[#9CA3AF]">
                            {new Date(d.decidedAt).toLocaleString()}
                          </span>
                        </div>
                        {d.preferredServiceDate && (
                          <div className="mt-1 font-semibold text-[#111827]">
                            Proposed Service Date: {d.preferredServiceDate.slice(0, 10)}
                          </div>
                        )}
                        {d.comments && <div className="mt-1 text-[#4B5563]">{d.comments}</div>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="snap-card p-8 text-center text-sm text-[#6B7280]">
              Select or generate a quotation.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
