import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Clock, MapPin, Play, Plus, RefreshCw, UserCheck, XCircle } from 'lucide-react';
import { apiRequest, apiRequestWithMeta, ApiError } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { StatusChip } from '@/design-system/components/StatusChip';

interface AppointmentRow {
  id: string;
  appointmentNumber: string;
  status: string;
  scheduledStart: string;
  scheduledEnd: string;
  notes: string | null;
  customer: { id: string; fullName: string; phoneE164: string } | null;
  site: { id: string; label: string; propertyType: string; city: string; accessNotes: string | null } | null;
  assignedSupervisor: { id: string; fullName: string; phone: string | null } | null;
  inspection: { id: string; status: string } | null;
}

interface AvailabilitySlot {
  start: string;
  end: string;
  available: boolean;
  recommendedSupervisorId: string | null;
  eligibleSupervisors: Array<{ tenantUserId: string; fullName: string; dayWorkload: number }>;
}

interface CustomerOption {
  id: string;
  fullName: string;
  sites: Array<{ id: string; label: string; propertyType: string }>;
}

const STATUS_TONE: Record<string, 'orange' | 'green' | 'blue' | 'purple' | 'slate' | 'red'> = {
  REQUESTED: 'purple',
  SLOT_PROPOSED: 'blue',
  CONFIRMED: 'orange',
  RESCHEDULE_REQUESTED: 'blue',
  COMPLETED: 'green',
  CANCELLED: 'slate',
  NO_SHOW: 'red',
};

export function AppointmentsPage() {
  const { activeTenant, hasPermission } = useAuth();
  const canManage = hasPermission('appointments.manage');
  const navigate = useNavigate();
  const qc = useQueryClient();

  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const [viewMode, setViewMode] = useState<'list' | 'lanes'>('list');
  const [showBook, setShowBook] = useState(false);
  const [slotDate, setSlotDate] = useState(today);
  const [selectedSlotStart, setSelectedSlotStart] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [supervisorId, setSupervisorId] = useState('');
  const [notes, setNotes] = useState('');
  const [rescheduleTarget, setRescheduleTarget] = useState<AppointmentRow | null>(null);
  const [rescheduleStart, setRescheduleStart] = useState('');
  const [rescheduleEnd, setRescheduleEnd] = useState('');
  const [rescheduleReason, setRescheduleReason] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const apptsQuery = useInfiniteQuery({
    queryKey: ['appointments'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiRequestWithMeta<AppointmentRow[]>(
        pageParam ? `/appointments?limit=50&cursor=${encodeURIComponent(pageParam)}` : '/appointments?limit=50',
      ),
    getNextPageParam: (lastPage) => (lastPage.meta?.hasMore ? lastPage.meta.nextCursor ?? undefined : undefined),
  });

  const availQuery = useQuery({
    queryKey: ['availability', slotDate],
    queryFn: () => apiRequest<{ slots: AvailabilitySlot[] }>(`/appointments/availability?date=${slotDate}`),
    enabled: showBook && canManage,
  });

  const selectedSlot =
    (availQuery.data?.slots ?? []).find((s) => s.start === selectedSlotStart) ?? null;

  const customersQuery = useQuery({
    queryKey: ['customers-for-appts'],
    queryFn: () => apiRequest<CustomerOption[]>('/customers'),
    enabled: showBook && canManage,
  });

  const selectedSupervisorEligible =
    !supervisorId ||
    Boolean(selectedSlot?.eligibleSupervisors.some((s) => s.tenantUserId === supervisorId));

  const activeCustomer =
    (customersQuery.data ?? []).find((c) => c.id === customerId) ?? customersQuery.data?.[0] ?? null;
  const activeSiteId = (activeCustomer?.sites ?? []).some((s) => s.id === siteId)
    ? siteId
    : activeCustomer?.sites?.[0]?.id || '';

  const createMut = useMutation({
    mutationFn: () => {
      if (!selectedSlot) throw new Error('Select a time slot first');
      return apiRequest('/appointments', {
        method: 'POST',
        body: {
          customerId: activeCustomer!.id,
          siteId: activeSiteId,
          scheduledStart: selectedSlot.start,
          scheduledEnd: selectedSlot.end,
          assignedSupervisorId: supervisorId || undefined,
          autoAssign: !supervisorId,
          confirmImmediately: true,
          notes: notes || undefined,
        },
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['appointments'] });
      void qc.invalidateQueries({ queryKey: ['availability'] });
      setShowBook(false);
      setSelectedSlotStart(null);
      setSupervisorId('');
      setNotes('');
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to book appointment'),
  });

  const arriveMut = useMutation({
    mutationFn: (appointmentId: string) =>
      apiRequest<{ inspection: { id: string } }>(`/appointments/${appointmentId}/arrive`, {
        method: 'POST',
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['appointments'] });
      navigate(`/inspections?id=${res.inspection.id}`);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Could not open inspection'),
  });

  const dispatchTz = activeTenant?.timezone || 'Asia/Kolkata';

  const toLocalInput = (iso: string) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: dispatchTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(iso));
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
    const hour = get('hour') === '24' ? '00' : get('hour');
    return `${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}`;
  };

  const fromLocalInput = (wallTime: string) => {
    const parseWall = (wt: string) => {
      const [datePart, timePart] = wt.split('T');
      const [y, m, d] = (datePart ?? '').split('-').map(Number);
      const [hh, mm] = (timePart ?? '').split(':').map(Number);
      return Date.UTC(y!, (m ?? 1) - 1, d!, hh ?? 0, mm ?? 0, 0);
    };
    const targetWallMs = parseWall(wallTime);
    let candidate = targetWallMs;
    for (let i = 0; i < 2; i += 1) {
      const observedWallMs = parseWall(toLocalInput(new Date(candidate).toISOString()));
      const diff = targetWallMs - observedWallMs;
      if (diff === 0) break;
      candidate += diff;
    }
    return new Date(candidate).toISOString();
  };

  const rescheduleMut = useMutation({
    mutationFn: () => {
      const target = rescheduleTarget!;
      const startIso =
        rescheduleStart === toLocalInput(target.scheduledStart)
          ? target.scheduledStart
          : fromLocalInput(rescheduleStart);
      const endIso =
        rescheduleEnd === toLocalInput(target.scheduledEnd)
          ? target.scheduledEnd
          : fromLocalInput(rescheduleEnd);
      return apiRequest(`/appointments/${target.id}/reschedule`, {
        method: 'POST',
        body: {
          scheduledStart: startIso,
          scheduledEnd: endIso,
          reason: rescheduleReason,
        },
      }).then((res) => ({ target, res }));
    },
    onSuccess: ({ target }) => {
      void qc.invalidateQueries({ queryKey: ['appointments'] });
      void qc.invalidateQueries({ queryKey: ['availability'] });
      setRescheduleTarget((cur) => (cur === target ? null : cur));
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Reschedule conflict'),
  });

  const cancelMut = useMutation({
    mutationFn: (appointmentId: string) =>
      apiRequest(`/appointments/${appointmentId}/cancel`, {
        method: 'POST',
        body: { reason: 'Cancelled via portal' },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['appointments'] });
      void qc.invalidateQueries({ queryKey: ['availability'] });
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to cancel appointment'),
  });

  const appointments = (apptsQuery.data?.pages ?? []).flatMap((p) => p.data);

  // Group by supervisor ID for Lane View (preserving fullName as label)
  const supervisorLanes = Array.from(
    appointments
      .reduce((map, apt) => {
        const key = apt.assignedSupervisor?.id ?? '__unassigned__';
        const label = apt.assignedSupervisor?.fullName ?? 'Unassigned';
        const entry = map.get(key) ?? { label, items: [] as AppointmentRow[] };
        entry.items.push(apt);
        map.set(key, entry);
        return map;
      }, new Map<string, { label: string; items: AppointmentRow[] }>())
      .entries(),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
            Appointments &amp; Dispatch
          </h1>
          <p className="text-sm text-[#6B7280]">
            Conflict-checked site visits with automatic supervisor workload balancing.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl border border-[#EEF0F4] bg-white p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`rounded-lg px-3 py-1.5 ${
                viewMode === 'list' ? 'bg-[#F5EBE1] text-[#6D4123]' : 'text-[#6B7280]'
              }`}
            >
              List
            </button>
            <button
              type="button"
              onClick={() => setViewMode('lanes')}
              className={`rounded-lg px-3 py-1.5 ${
                viewMode === 'lanes' ? 'bg-[#F5EBE1] text-[#6D4123]' : 'text-[#6B7280]'
              }`}
            >
              Supervisor Lanes
            </button>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={() => setShowBook(true)}
              className="inline-flex items-center gap-2 rounded-xl bg-[#83502D] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#6D4123]"
            >
              <Plus className="h-4 w-4" />
              <span>Book Visit</span>
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-xs font-semibold text-[#DC2626]">
          {errorMsg}
        </div>
      )}

      {showBook && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMut.mutate();
          }}
          className="snap-card space-y-4 p-6"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[#111827]">Book Site Inspection Visit</h2>
            <button
              type="button"
              onClick={() => setShowBook(false)}
              className="text-xs font-semibold text-[#6B7280]"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#4B5563]">Customer</label>
              <select
                value={activeCustomer?.id ?? ''}
                onChange={(e) => {
                  setCustomerId(e.target.value);
                  setSiteId('');
                }}
                className="w-full rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
              >
                {(customersQuery.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.fullName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#4B5563]">Site</label>
              <select
                value={activeSiteId}
                onChange={(e) => setSiteId(e.target.value)}
                className="w-full rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
              >
                {(activeCustomer?.sites ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label} ({s.propertyType})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#4B5563]">Visit Date</label>
              <input
                type="date"
                value={slotDate}
                onChange={(e) => {
                  setSlotDate(e.target.value);
                  setSelectedSlotStart(null);
                  setSupervisorId('');
                }}
                className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="mb-2 block text-xs font-semibold text-[#4B5563]">
              Available Slots (Checked Against Supervisor Schedules &amp; Buffer)
            </label>
            {customersQuery.isError && (
              <div className="mb-2 flex items-center justify-between rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
                <span>Failed to load customers for booking.</span>
                <button type="button" onClick={() => void customersQuery.refetch()} className="font-semibold underline">
                  Retry
                </button>
              </div>
            )}
            {availQuery.isError ? (
              <div className="flex items-center justify-between rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
                <span>Failed to load available slots for {slotDate}.</span>
                <button type="button" onClick={() => void availQuery.refetch()} className="font-semibold underline">
                  Retry
                </button>
              </div>
            ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {(availQuery.data?.slots ?? []).map((slot) => {
                const isSelected = selectedSlot?.start === slot.start;
                const timeLabel = new Date(slot.start).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                  ...(activeTenant?.timezone ? { timeZone: activeTenant.timezone } : {}),
                });
                return (
                  <button
                    key={slot.start}
                    type="button"
                    disabled={!slot.available}
                    onClick={() => {
                      setSelectedSlotStart(slot.start);
                      setSupervisorId('');
                    }}
                    className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                      isSelected
                        ? 'border-[#83502D] bg-[#F5EBE1] text-[#6D4123]'
                        : slot.available
                          ? 'border-[#E5E7EB] bg-white text-[#111827] hover:border-[#DEC6B1]'
                          : 'cursor-not-allowed border-[#F1F5F9] bg-[#F8FAFC] text-[#CBD5E1]'
                    }`}
                  >
                    <div>{timeLabel}</div>
                    <div className="text-[10px] font-normal">
                      {slot.available ? `${slot.eligibleSupervisors.length} free` : 'Full'}
                    </div>
                  </button>
                );
              })}
            </div>
            )}
          </div>

          {selectedSlot && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#4B5563]">
                  Assigned Supervisor (Auto-ranked by workload)
                </label>
                <select
                  value={supervisorId}
                  onChange={(e) => setSupervisorId(e.target.value)}
                  className="w-full rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                >
                  <option value="">Auto-assign (best available)</option>
                  {selectedSlot.eligibleSupervisors.map((sup) => (
                    <option key={sup.tenantUserId} value={sup.tenantUserId}>
                      {sup.fullName} ({sup.dayWorkload} visits today)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#4B5563]">Visit Notes</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional instructions"
                  className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={
                !selectedSlot ||
                !selectedSlot.available ||
                !selectedSupervisorEligible ||
                !activeSiteId ||
                createMut.isPending
              }
              className="rounded-xl bg-[#83502D] px-5 py-2 text-sm font-semibold text-white hover:bg-[#6D4123] disabled:opacity-50"
            >
              {createMut.isPending ? 'Confirming...' : 'Confirm & Lock Appointment'}
            </button>
          </div>
        </form>
      )}

      {rescheduleTarget && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            rescheduleMut.mutate();
          }}
          className="snap-card border-2 border-[#DEC6B1] p-5 space-y-3"
        >
          <div className="flex items-center justify-between">
            <div className="font-bold text-[#111827]">
              Reschedule {rescheduleTarget.appointmentNumber}
            </div>
            <button
              type="button"
              onClick={() => setRescheduleTarget(null)}
              className="text-xs font-semibold text-[#6B7280]"
            >
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="datetime-local"
              required
              value={rescheduleStart}
              onChange={(e) => setRescheduleStart(e.target.value)}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              type="datetime-local"
              required
              value={rescheduleEnd}
              onChange={(e) => setRescheduleEnd(e.target.value)}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Reason for reschedule"
              value={rescheduleReason}
              onChange={(e) => setRescheduleReason(e.target.value)}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
            >
              Save Reschedule
            </button>
          </div>
        </form>
      )}

      {apptsQuery.isError && !apptsQuery.data ? (
        <div className="snap-card flex flex-col items-center gap-3 p-8 text-center">
          <p className="text-sm font-medium text-[#DC2626]">Failed to load appointments.</p>
          <button
            type="button"
            onClick={() => void apptsQuery.refetch()}
            className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
          >
            Retry
          </button>
        </div>
      ) : viewMode === 'lanes' ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {supervisorLanes.map(([laneKey, lane]) => (
            <div key={laneKey} className="snap-card p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-[#EEF0F4] pb-3">
                <div className="flex items-center gap-2 font-bold text-[#111827]">
                  <UserCheck className="h-4 w-4 text-[#83502D]" />
                  <span>{lane.label}</span>
                </div>
                <StatusChip label={`${lane.items.length} visits`} tone="orange" />
              </div>
              <div className="space-y-2.5">
                {lane.items.map((apt) => (
                  <div
                    key={apt.id}
                    className="rounded-2xl border border-[#EEF0F4] border-l-4 border-l-[#83502D] bg-[#FAFAFC] p-3.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[#83502D]">{apt.appointmentNumber}</span>
                      <StatusChip label={apt.status} tone={STATUS_TONE[apt.status] ?? 'slate'} />
                    </div>
                    <div className="mt-1 font-semibold text-[#111827]">
                      {apt.site?.label ?? apt.customer?.fullName}
                    </div>
                    <div className="mt-1 text-xs text-[#6B7280]">
                      {new Date(apt.scheduledStart).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          {appointments.map((apt) => (
            <div
              key={apt.id}
              className="snap-card border-l-4 border-l-[#83502D] p-4 flex flex-col justify-between gap-4 sm:flex-row sm:items-center"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-[#83502D]">{apt.appointmentNumber}</span>
                  <StatusChip label={apt.status} tone={STATUS_TONE[apt.status] ?? 'slate'} />
                  {apt.assignedSupervisor && (
                    <StatusChip label={`Supervisor: ${apt.assignedSupervisor.fullName}`} tone="blue" />
                  )}
                </div>
                <div className="text-base font-bold text-[#111827]">
                  {apt.site?.label ?? 'Site'} — {apt.customer?.fullName}
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs text-[#6B7280]">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 text-[#83502D]" />
                    {new Date(apt.scheduledStart).toLocaleString()} →{' '}
                    {new Date(apt.scheduledEnd).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  {apt.site && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="h-3.5 w-3.5" />
                      {apt.site.city}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(apt.inspection || (apt.status !== 'CANCELLED' && apt.status !== 'NO_SHOW' && apt.status !== 'COMPLETED')) && (
                  <button
                    type="button"
                    onClick={() =>
                      apt.inspection
                        ? navigate(`/inspections?id=${apt.inspection.id}`)
                        : arriveMut.mutate(apt.id)
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#83502D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{apt.inspection ? 'Open Inspection' : 'Start Visit'}</span>
                  </button>
                )}
                {canManage && apt.status === 'CONFIRMED' && (
                  <button
                    type="button"
                    disabled={rescheduleMut.isPending}
                    onClick={() => {
                      setRescheduleTarget(apt);
                      setRescheduleStart(toLocalInput(apt.scheduledStart));
                      setRescheduleEnd(toLocalInput(apt.scheduledEnd));
                      setRescheduleReason('');
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-[#E5E7EB] px-3 py-2 text-xs font-semibold text-[#374151] disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Reschedule</span>
                  </button>
                )}
                {canManage && (apt.status === 'CONFIRMED' || apt.status === 'REQUESTED') && (
                  <button
                    type="button"
                    onClick={() => cancelMut.mutate(apt.id)}
                    className="inline-flex items-center gap-1 rounded-xl border border-[#E5E7EB] px-3 py-2 text-xs font-semibold text-[#6B7280]"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    <span>Cancel</span>
                  </button>
                )}
              </div>
            </div>
          ))}
          {apptsQuery.isSuccess && appointments.length === 0 && (
            <div className="snap-card p-8 text-center text-sm text-[#6B7280]">
              <CalendarDays className="mx-auto mb-2 h-6 w-6 text-[#9CA3AF]" />
              No appointments scheduled yet.
            </div>
          )}
        </div>
      )}
      {apptsQuery.hasNextPage && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            disabled={apptsQuery.isFetchingNextPage}
            onClick={() => void apptsQuery.fetchNextPage()}
            className="rounded-xl border border-[#DEC6B1] bg-[#FAF4EE] px-4 py-2 text-xs font-semibold text-[#6D4123] hover:bg-[#F5EBE1] disabled:opacity-50"
          >
            {apptsQuery.isFetchingNextPage ? 'Loading more...' : 'Load More Appointments'}
          </button>
        </div>
      )}
    </div>
  );
}
