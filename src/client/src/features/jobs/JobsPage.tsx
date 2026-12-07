import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck2, CheckSquare, Pause, Play, Plus, Receipt, Star } from 'lucide-react';
import { apiRequest, ApiError } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { StatusChip } from '@/design-system/components/StatusChip';

interface BookingRow {
  id: string;
  quotationId: string;
  bookingNumber: string;
  status: string;
  proposedDate: string | null;
  customer: { fullName: string; phoneE164: string } | null;
  site: { label: string; city: string } | null;
  job: { id: string; jobNumber: string; status: string } | null;
}

interface JobRow {
  id: string;
  jobNumber: string;
  status: string;
  scheduledStart: string;
  scheduledEnd: string;
  currency: string;
  customer: { fullName: string; phoneE164: string } | null;
  site: { label: string; addressLine1: string; city: string } | null;
  checklistResults: Array<{
    id: string;
    label: string;
    isRequired: boolean;
    requiresPhoto?: boolean;
    isCompleted: boolean;
  }>;
  addOns: Array<{ id: string; description: string; totalAmount: string }>;
  invoices: Array<{ id: string; invoiceNumber: string; status: string; totalAmount: string }>;
  feedback: { status: string; rating: number | null; comments: string | null } | null;
}

interface ApprovedQuoteOption {
  id: string;
  quotationNumber: string;
  status: string;
  customer: { fullName: string } | null;
}

const TONE: Record<string, 'orange' | 'green' | 'blue' | 'purple' | 'slate'> = {
  AWAITING_DATE: 'purple',
  DATE_PROPOSED: 'blue',
  SCHEDULED: 'orange',
  ASSIGNED: 'orange',
  IN_PROGRESS: 'blue',
  ON_HOLD: 'slate',
  COMPLETED: 'green',
};

export function JobsPage() {
  const { activeTenant, hasPermission } = useAuth();
  const canManage = hasPermission('jobs.manage');
  const canInvoice = hasPermission('invoices.issue');
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [tab, setTab] = useState<'jobs' | 'bookings'>('jobs');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [confirmBooking, setConfirmBooking] = useState<BookingRow | null>(null);
  const [jobStart, setJobStart] = useState('');
  const [jobEnd, setJobEnd] = useState('');
  const [showAddOn, setShowAddOn] = useState(false);
  const [addOn, setAddOn] = useState({ description: '', quantity: '1', unit: 'unit', unitRate: '500.00' });
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const handleJobPhotoUpload = async (jobId: string, file: File) => {
    setErrorMsg(null);
    setUploadingPhoto(true);
    try {
      const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
      const presigned = await apiRequest<{
        mediaAsset: { id: string };
        upload: { mode: string; uploadUrl: string | null };
      }>('/media/presign-upload', {
        method: 'POST',
        body: {
          entityType: 'JOB',
          entityId: jobId,
          mimeType: file.type || 'image/jpeg',
          extension: ext.slice(0, 10),
          caption: file.name.slice(0, 250),
        },
      });
      if (presigned.upload.mode === 'OBJECT_STORAGE_NOT_CONFIGURED' || !presigned.upload.uploadUrl) {
        setErrorMsg('Object storage is not configured; cannot upload job photo.');
        return;
      }
      const putRes = await fetch(presigned.upload.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type || 'image/jpeg' },
        body: file,
      });
      if (!putRes.ok) {
        setErrorMsg(`Photo upload failed (status ${putRes.status}).`);
        return;
      }
      await apiRequest(`/media/${presigned.mediaAsset.id}/confirm`, {
        method: 'POST',
        body: { sizeBytes: file.size || 1 },
      });
      setNotice(`Job photo "${file.name}" uploaded and confirmed.`);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to upload job photo');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const jobsQuery = useQuery({
    queryKey: ['jobs', activeTenant?.id],
    queryFn: () => apiRequest<JobRow[]>('/jobs'),
  });

  const bookingsQuery = useQuery({
    queryKey: ['service-bookings', activeTenant?.id],
    queryFn: () => apiRequest<BookingRow[]>('/service-bookings'),
    enabled: canManage && tab === 'bookings',
  });

  const quotesQuery = useQuery({
    queryKey: ['approved-quotes-for-booking', activeTenant?.id],
    queryFn: () => apiRequest<ApprovedQuoteOption[]>('/quotations'),
    enabled: canManage && tab === 'bookings',
  });

  const bookedQuoteIds = new Set((bookingsQuery.data ?? []).map((b) => b.quotationId));
  const approvedQuotesWithoutBooking = (quotesQuery.data ?? []).filter(
    (q) => q.status === 'CUSTOMER_APPROVED' && !bookedQuoteIds.has(q.id),
  );

  const activeJob =
    (jobsQuery.data ?? []).find((j) => j.id === selectedJobId) ?? jobsQuery.data?.[0] ?? null;

  const createBookingMut = useMutation({
    mutationFn: (quotationId: string) =>
      apiRequest('/service-bookings', { method: 'POST', body: { quotationId } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['service-bookings'] });
      setNotice('Booking created. Confirm date to schedule job.');
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to create booking'),
  });

  const confirmDateMut = useMutation({
    mutationFn: () =>
      apiRequest(`/service-bookings/${confirmBooking!.id}/confirm-date`, {
        method: 'POST',
        body: {
          scheduledStart: new Date(jobStart).toISOString(),
          scheduledEnd: new Date(jobEnd).toISOString(),
          autoAssign: true,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['service-bookings'] });
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      setConfirmBooking(null);
      setTab('jobs');
      setNotice('Service date confirmed & job scheduled.');
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Conflict confirming service date'),
  });

  const jobActionMut = useMutation({
    mutationFn: ({ id, action, body }: { id: string; action: string; body?: unknown }) =>
      apiRequest(`/jobs/${id}/${action}`, { method: 'POST', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Job action failed'),
  });

  const addOnMut = useMutation({
    mutationFn: ({ jobId, data }: { jobId: string; data: typeof addOn }) =>
      apiRequest(`/jobs/${jobId}/add-ons`, {
        method: 'POST',
        body: data,
      }),
    onSuccess: (_res, vars) => {
      void qc.invalidateQueries({ queryKey: ['jobs', activeTenant?.id] });
      const stillSameDraft =
        activeJob?.id === vars.jobId &&
        addOn.description === vars.data.description &&
        addOn.quantity === vars.data.quantity &&
        addOn.unit === vars.data.unit &&
        addOn.unitRate === vars.data.unitRate;
      if (stillSameDraft) {
        setShowAddOn(false);
        setAddOn({ description: '', quantity: '1', unit: 'unit', unitRate: '500.00' });
      }
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to save add-on'),
  });

  const createInvoiceMut = useMutation({
    mutationFn: (jobId: string) =>
      apiRequest('/invoices', { method: 'POST', body: { jobId } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['jobs', activeTenant?.id] });
      navigate('/finance');
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to generate invoice'),
  });

  const requestFeedbackMut = useMutation({
    mutationFn: (jobId: string) =>
      apiRequest<{ publicPath: string; dispatchNotice: string }>(`/jobs/${jobId}/feedback-request`, {
        method: 'POST',
      }),
    onMutate: () => {
      setErrorMsg(null);
    },
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['jobs', activeTenant?.id] });
      setNotice(`Feedback link ready: ${window.location.origin}${res.publicPath} (${res.dispatchNotice})`);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to request feedback'),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
          Service Bookings &amp; Job Execution
        </h1>
        <p className="text-sm text-[#6B7280]">
          Confirm service dates for approved quotes, execute checklists, record add-ons &amp; complete jobs.
        </p>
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

      <div className="flex gap-2 border-b border-[#EEF0F4] pb-3">
        <button
          type="button"
          onClick={() => setTab('jobs')}
          className={`rounded-xl px-4 py-2 text-xs font-semibold ${
            tab === 'jobs' ? 'bg-[#83502D] text-white' : 'border border-[#EEF0F4] bg-white text-[#4B5563]'
          }`}
        >
          Service Jobs
        </button>
        {canManage && (
          <button
            type="button"
            onClick={() => setTab('bookings')}
            className={`rounded-xl px-4 py-2 text-xs font-semibold ${
              tab === 'bookings' ? 'bg-[#83502D] text-white' : 'border border-[#EEF0F4] bg-white text-[#4B5563]'
            }`}
          >
            Bookings &amp; Date Queue
          </button>
        )}
      </div>

      {tab === 'bookings' && (
        <div className="space-y-4">
          {quotesQuery.isError && !quotesQuery.data && (
            <div className="snap-card flex items-center justify-between border-[#FECACA] bg-[#FEF2F2] p-4 text-xs text-[#DC2626]">
              <span>Failed to load approved quotations awaiting booking.</span>
              <button
                type="button"
                onClick={() => void quotesQuery.refetch()}
                className="font-semibold underline"
              >
                Retry
              </button>
            </div>
          )}
          {approvedQuotesWithoutBooking.length > 0 && (
            <div className="snap-card-warm p-5 space-y-3">
              <div className="text-sm font-bold text-[#111827]">
                Approved Quotations Awaiting Booking
              </div>
              <div className="flex flex-wrap gap-2">
                {approvedQuotesWithoutBooking.map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => createBookingMut.mutate(q.id)}
                    className="inline-flex items-center gap-2 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-[#6D4123] shadow-xs hover:bg-[#F5EBE1]"
                  >
                    <CalendarCheck2 className="h-3.5 w-3.5" />
                    <span>
                      Create Booking: {q.quotationNumber} ({q.customer?.fullName})
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {confirmBooking && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                confirmDateMut.mutate();
              }}
              className="snap-card border-2 border-[#DEC6B1] p-5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="font-bold text-[#111827]">
                  Confirm Service Date — {confirmBooking.bookingNumber}
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmBooking(null)}
                  className="text-xs text-[#6B7280]"
                >
                  Close
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  type="datetime-local"
                  required
                  value={jobStart}
                  onChange={(e) => setJobStart(e.target.value)}
                  className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
                />
                <input
                  type="datetime-local"
                  required
                  value={jobEnd}
                  onChange={(e) => setJobEnd(e.target.value)}
                  className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={confirmDateMut.isPending}
                  className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
                >
                  {confirmDateMut.isPending ? 'Scheduling...' : 'Confirm & Schedule Job'}
                </button>
              </div>
            </form>
          )}

          <div className="space-y-2.5">
            {(bookingsQuery.data ?? []).map((b) => (
              <div
                key={b.id}
                className="snap-card flex flex-wrap items-center justify-between gap-3 p-4"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-[#83502D]">{b.bookingNumber}</span>
                    <StatusChip label={b.status} tone={TONE[b.status] ?? 'slate'} />
                  </div>
                  <div className="mt-1 font-bold text-[#111827]">
                    {b.customer?.fullName} — {b.site?.label}
                  </div>
                  {b.proposedDate && (
                    <div className="text-xs text-[#6B7280]">
                      Customer preferred date: {b.proposedDate.slice(0, 10)}
                    </div>
                  )}
                </div>
                {!b.job && (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmBooking(b);
                      if (b.proposedDate) {
                        const dt = new Date(b.proposedDate);
                        const pad = (n: number) => String(n).padStart(2, '0');
                        setJobStart(
                          `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`,
                        );
                      } else {
                        setJobStart('');
                      }
                      setJobEnd('');
                    }}
                    className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
                  >
                    Confirm Service Date
                  </button>
                )}
              </div>
            ))}
            {bookingsQuery.isError && !bookingsQuery.data && (
              <div className="snap-card flex flex-col items-center gap-3 p-6 text-center">
                <p className="text-sm font-medium text-[#DC2626]">Failed to load service bookings.</p>
                <button
                  type="button"
                  onClick={() => void bookingsQuery.refetch()}
                  className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'jobs' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-2.5 lg:col-span-4">
            {(jobsQuery.data ?? []).map((j) => (
              <button
                key={j.id}
                type="button"
                onClick={() => {
                  if (j.id !== activeJob?.id) {
                    setShowAddOn(false);
                    setAddOn({ description: '', quantity: '1', unit: 'unit', unitRate: '500.00' });
                  }
                  setSelectedJobId(j.id);
                }}
                className={`snap-card w-full p-4 text-left transition ${
                  activeJob?.id === j.id
                    ? 'border-l-4 border-l-[#83502D] bg-[#FCF9F6]'
                    : 'hover:border-[#DEC6B1]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#83502D]">{j.jobNumber}</span>
                  <StatusChip label={j.status} tone={TONE[j.status] ?? 'slate'} />
                </div>
                <div className="mt-1 font-bold text-[#111827]">{j.site?.label ?? j.customer?.fullName}</div>
                <div className="mt-1 text-xs text-[#6B7280]">
                  {new Date(j.scheduledStart).toLocaleString()}
                </div>
              </button>
            ))}
            {jobsQuery.isError && !jobsQuery.data && (
              <div className="snap-card flex flex-col items-center gap-3 p-6 text-center">
                <p className="text-sm font-medium text-[#DC2626]">Failed to load service jobs.</p>
                <button
                  type="button"
                  onClick={() => void jobsQuery.refetch()}
                  className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
                >
                  Retry
                </button>
              </div>
            )}
            {jobsQuery.isSuccess && (jobsQuery.data ?? []).length === 0 && (
              <div className="snap-card p-6 text-center text-sm text-[#6B7280]">
                No service jobs scheduled yet.
              </div>
            )}
          </div>

          <div className="lg:col-span-8">
            {activeJob ? (
              <div className="snap-card space-y-5 p-6">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF0F4] pb-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-xl font-bold text-[#111827]">{activeJob.jobNumber}</h2>
                      <StatusChip label={activeJob.status} tone={TONE[activeJob.status] ?? 'slate'} />
                    </div>
                    <div className="mt-1 text-xs text-[#6B7280]">
                      {activeJob.customer?.fullName} • {activeJob.site?.addressLine1}, {activeJob.site?.city}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {(activeJob.status === 'SCHEDULED' || activeJob.status === 'ASSIGNED' || activeJob.status === 'ON_HOLD') && (
                      <button
                        type="button"
                        onClick={() => jobActionMut.mutate({ id: activeJob.id, action: 'start' })}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#83502D] px-3.5 py-2 text-xs font-semibold text-white"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>{activeJob.status === 'ON_HOLD' ? 'Resume Job' : 'Start Job'}</span>
                      </button>
                    )}
                    {activeJob.status === 'IN_PROGRESS' && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            jobActionMut.mutate({
                              id: activeJob.id,
                              action: 'pause',
                              body: { reason: 'Paused by field team' },
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E7EB] px-3 py-2 text-xs font-semibold text-[#4B5563]"
                        >
                          <Pause className="h-3.5 w-3.5" />
                          <span>Pause</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => jobActionMut.mutate({ id: activeJob.id, action: 'complete', body: {} })}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#16A34A] px-3.5 py-2 text-xs font-semibold text-white"
                        >
                          <CheckSquare className="h-3.5 w-3.5" />
                          <span>Complete Job</span>
                        </button>
                      </>
                    )}
                    {activeJob.status === 'COMPLETED' &&
                      canInvoice &&
                      activeJob.invoices.every((inv) => inv.status === 'VOID') && (
                        <button
                          type="button"
                          onClick={() => createInvoiceMut.mutate(activeJob.id)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#83502D] px-3.5 py-2 text-xs font-semibold text-white"
                        >
                          <Receipt className="h-3.5 w-3.5" />
                          <span>Generate Invoice</span>
                        </button>
                      )}
                    {activeJob.status === 'COMPLETED' && canManage && (
                      <button
                        type="button"
                        disabled={requestFeedbackMut.isPending}
                        onClick={() => requestFeedbackMut.mutate(activeJob.id)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#DEC6B1] bg-[#F5EBE1] px-3 py-2 text-xs font-semibold text-[#6D4123] disabled:opacity-60"
                      >
                        <Star className="h-3.5 w-3.5" />
                        <span>{requestFeedbackMut.isPending ? 'Sending...' : 'Request Feedback'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Checklist */}
                <div>
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#111827]">Service Checklist</h3>
                    {activeJob.status !== 'COMPLETED' && (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#DEC6B1] bg-[#FAF4EE] px-3 py-1.5 text-xs font-semibold text-[#6D4123]">
                        <span>{uploadingPhoto ? 'Uploading...' : 'Upload Job Photo'}</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          disabled={uploadingPhoto}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (file) void handleJobPhotoUpload(activeJob.id, file);
                          }}
                          className="sr-only"
                        />
                      </label>
                    )}
                  </div>
                  <div className="space-y-2">
                    {activeJob.checklistResults.map((item) => (
                      <label
                        key={item.id}
                        className="flex items-center justify-between rounded-xl border border-[#EEF0F4] bg-[#F9FAFB] px-3.5 py-2.5 text-sm"
                      >
                        <span className="flex items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={item.isCompleted}
                            disabled={activeJob.status === 'COMPLETED'}
                            onChange={(e) =>
                              jobActionMut.mutate({
                                id: activeJob.id,
                                action: 'checklist-results',
                                body: { items: [{ id: item.id, isCompleted: e.target.checked }] },
                              })
                            }
                            className="h-4 w-4 accent-[#83502D]"
                          />
                          <span className={item.isCompleted ? 'line-through text-[#9CA3AF]' : 'text-[#111827]'}>
                            {item.label}
                          </span>
                        </span>
                        <span className="flex items-center gap-1.5">
                          {item.requiresPhoto && <StatusChip label="Photo required" tone="blue" />}
                          {item.isRequired && <StatusChip label="Required" tone="orange" />}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                {/* Authorized Add-Ons */}
                <div className="border-t border-[#EEF0F4] pt-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-[#111827]">Authorized Add-On Work</h3>
                    {canManage && activeJob.status !== 'COMPLETED' && (
                      <button
                        type="button"
                        onClick={() => setShowAddOn(!showAddOn)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#83502D]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add Approved Item</span>
                      </button>
                    )}
                  </div>

                  {showAddOn && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        addOnMut.mutate({ jobId: activeJob.id, data: addOn });
                      }}
                      className="grid grid-cols-1 gap-2 rounded-xl bg-[#FAF4EE] p-3 sm:grid-cols-4"
                    >
                      <input
                        required
                        placeholder="Description"
                        value={addOn.description}
                        onChange={(e) => setAddOn({ ...addOn, description: e.target.value })}
                        className="rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1.5 text-xs sm:col-span-2"
                      />
                      <input
                        required
                        placeholder="Rate"
                        value={addOn.unitRate}
                        onChange={(e) => setAddOn({ ...addOn, unitRate: e.target.value })}
                        className="rounded-lg border border-[#E5E7EB] bg-white px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={addOnMut.isPending}
                        className="rounded-lg bg-[#83502D] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                      >
                        {addOnMut.isPending ? 'Saving...' : 'Save Add-On'}
                      </button>
                    </form>
                  )}

                  {activeJob.addOns.map((a) => (
                    <div
                      key={a.id}
                      className="flex items-center justify-between rounded-xl bg-[#F9FAFB] px-3 py-2 text-xs"
                    >
                      <span className="font-semibold text-[#111827]">{a.description}</span>
                      <span className="font-bold">
                        {activeJob.currency} {a.totalAmount}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
