import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Copy, Plus, Ruler, Send } from 'lucide-react';
import { apiRequest, apiRequestWithMeta, ApiError } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { StatusChip } from '@/design-system/components/StatusChip';

interface InspectionSummary {
  id: string;
  status: string;
  propertyType: string | null;
  customer: { fullName: string; phoneE164: string } | null;
  site: { label: string; city: string } | null;
  appointment: { appointmentNumber: string; scheduledStart: string };
  _count: { rooms: number; measurements: number; serviceSelections: number };
}

interface MeasurementRow {
  id: string;
  roomId: string | null;
  label: string | null;
  measurementType: string;
  inputLength: string | null;
  inputBreadth: string | null;
  inputHeight: string | null;
  inputCount: string | null;
  inputDirectValue: string | null;
  inputUnit: string;
  calculatedQuantity: string;
  calculatedUnit: string;
  canonicalQuantity: string;
  canonicalUnit: string;
}

interface InspectionDetail {
  id: string;
  status: string;
  propertyType: string | null;
  customer: { fullName: string; phoneE164: string } | null;
  site: { label: string; addressLine1: string; city: string } | null;
  rooms: Array<{
    id: string;
    name: string;
    measurements: MeasurementRow[];
  }>;
  measurements?: MeasurementRow[];
}

export function InspectionsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { hasPermission } = useAuth();
  const canApprove = hasPermission('inspections.approve');
  const qc = useQueryClient();

  const selectedId = searchParams.get('id');
  const [newRoomName, setNewRoomName] = useState('');
  const [activeRoomId, setActiveRoomId] = useState<string>('');
  const [mType, setMType] = useState<'AREA' | 'VOLUME' | 'PERIMETER' | 'COUNT' | 'DIRECT_AREA'>('AREA');
  const [inputUnit, setInputUnit] = useState('ft');
  const [length, setLength] = useState('');
  const [breadth, setBreadth] = useState('');
  const [height, setHeight] = useState('');
  const [count, setCount] = useState('');
  const [directValue, setDirectValue] = useState('');
  const [label, setLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const listQuery = useInfiniteQuery({
    queryKey: ['inspections'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      apiRequestWithMeta<InspectionSummary[]>(
        pageParam ? `/inspections?limit=50&cursor=${encodeURIComponent(pageParam)}` : '/inspections?limit=50',
      ),
    getNextPageParam: (lastPage) => (lastPage.meta?.hasMore ? lastPage.meta.nextCursor ?? undefined : undefined),
  });

  const inspectionRows = (listQuery.data?.pages ?? []).flatMap((p) => p.data);
  const activeInspectionId = selectedId ?? inspectionRows[0]?.id ?? null;

  const detailQuery = useQuery({
    queryKey: ['inspection', activeInspectionId],
    queryFn: () => apiRequest<InspectionDetail>(`/inspections/${activeInspectionId}`),
    enabled: Boolean(activeInspectionId),
  });

  useEffect(() => {
    setActiveRoomId('');
    setNewRoomName('');
    setLength('');
    setBreadth('');
    setHeight('');
    setCount('');
    setDirectValue('');
    setLabel('');
    setErrorMsg(null);
  }, [activeInspectionId]);

  const addRoomMut = useMutation({
    mutationFn: () =>
      apiRequest(`/inspections/${activeInspectionId}/rooms`, {
        method: 'POST',
        body: { name: newRoomName },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['inspections'] });
      void qc.invalidateQueries({ queryKey: ['inspection', activeInspectionId] });
      setNewRoomName('');
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Failed to add room'),
  });

  const dupRoomMut = useMutation({
    mutationFn: (roomId: string) =>
      apiRequest(`/inspections/${activeInspectionId}/rooms/${roomId}/duplicate`, {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['inspections'] });
      void qc.invalidateQueries({ queryKey: ['inspection', activeInspectionId] });
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to duplicate room'),
  });

  const saveMeasurementMut = useMutation({
    mutationFn: () => {
      const targetInspId = activeInspectionId;
      const rooms = detailQuery.data?.rooms ?? [];
      const validRoom = rooms.find((r) => r.id === activeRoomId) ?? rooms[0];
      const submittedDraft = { length, breadth, height, count, directValue, label };
      return apiRequest(`/inspections/${targetInspId}/measurements`, {
        method: 'POST',
        body: {
          roomId: validRoom?.id ?? undefined,
          label: submittedDraft.label || undefined,
          measurementType: mType,
          inputUnit,
          ...(mType === 'AREA' || mType === 'VOLUME' || mType === 'PERIMETER'
            ? { length: submittedDraft.length, breadth: submittedDraft.breadth }
            : {}),
          ...(mType === 'VOLUME' ? { height: submittedDraft.height } : {}),
          ...(mType === 'COUNT' ? { count: submittedDraft.count } : {}),
          ...(mType === 'DIRECT_AREA' ? { directValue: submittedDraft.directValue } : {}),
        },
      }).then((res) => ({ targetInspId, submittedDraft, res }));
    },
    onSuccess: ({ targetInspId, submittedDraft }) => {
      void qc.invalidateQueries({ queryKey: ['inspections'] });
      void qc.invalidateQueries({ queryKey: ['inspection', targetInspId] });
      if (targetInspId === activeInspectionId) {
        setLength((cur) => (cur === submittedDraft.length ? '' : cur));
        setBreadth((cur) => (cur === submittedDraft.breadth ? '' : cur));
        setHeight((cur) => (cur === submittedDraft.height ? '' : cur));
        setCount((cur) => (cur === submittedDraft.count ? '' : cur));
        setDirectValue((cur) => (cur === submittedDraft.directValue ? '' : cur));
        setLabel((cur) => (cur === submittedDraft.label ? '' : cur));
        setErrorMsg(null);
      }
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Invalid dimensions'),
  });

  const submitMut = useMutation({
    mutationFn: () => apiRequest(`/inspections/${activeInspectionId}/submit`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['inspections'] });
      void qc.invalidateQueries({ queryKey: ['inspection', activeInspectionId] });
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Cannot submit inspection'),
  });

  const approveMut = useMutation({
    mutationFn: () => apiRequest(`/inspections/${activeInspectionId}/approve`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['inspections'] });
      void qc.invalidateQueries({ queryKey: ['inspection', activeInspectionId] });
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to approve inspection'),
  });

  // Live instant display calculation while typing (backend recomputes authoritatively on save)
  const livePreview = (() => {
    const l = Number(length);
    const b = Number(breadth);
    const h = Number(height);
    if (mType === 'AREA' && l > 0 && b > 0) return `${(l * b).toFixed(2).replace(/\.00$/, '')} sq_${inputUnit === 'm' ? 'm' : 'ft'}`;
    if (mType === 'VOLUME' && l > 0 && b > 0 && h > 0) return `${(l * b * h).toFixed(2).replace(/\.00$/, '')} cu_${inputUnit}`;
    if (mType === 'PERIMETER' && l > 0 && b > 0) return `${(2 * (l + b)).toFixed(2).replace(/\.00$/, '')} ${inputUnit}`;
    if (mType === 'COUNT' && Number(count) > 0) return `${count} ${inputUnit}`;
    if (mType === 'DIRECT_AREA' && Number(directValue) > 0) return `${directValue} ${inputUnit}`;
    return '—';
  })();

  const detail = detailQuery.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
          Site Inspections &amp; Measurements
        </h1>
        <p className="text-sm text-[#6B7280]">
          Enter room dimensions — quantities and unit conversions calculate automatically without formula setup.
        </p>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-xs font-semibold text-[#DC2626]">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-2.5 lg:col-span-4">
          {listQuery.isError && !listQuery.data && (
            <div className="snap-card flex flex-col items-center gap-3 p-6 text-center">
              <p className="text-sm font-medium text-[#DC2626]">Failed to load inspections.</p>
              <button
                type="button"
                onClick={() => void listQuery.refetch()}
                className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
              >
                Retry
              </button>
            </div>
          )}
          {inspectionRows.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.id !== activeInspectionId) {
                  setActiveRoomId('');
                  setLength('');
                  setBreadth('');
                  setHeight('');
                  setCount('');
                  setDirectValue('');
                  setLabel('');
                  setErrorMsg(null);
                }
                setSearchParams({ id: item.id });
              }}
              className={`snap-card w-full p-4 text-left transition ${
                activeInspectionId === item.id
                  ? 'border-l-4 border-l-[#83502D] bg-[#FCF9F6]'
                  : 'hover:border-[#DEC6B1]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#83502D]">
                  {item.appointment.appointmentNumber}
                </span>
                <StatusChip
                  label={item.status}
                  tone={item.status === 'APPROVED' ? 'green' : item.status === 'SUBMITTED' ? 'blue' : 'orange'}
                />
              </div>
              <div className="mt-1 font-bold text-[#111827]">{item.site?.label ?? 'Site'}</div>
              <div className="text-xs text-[#6B7280]">
                {item.customer?.fullName} • {item._count.rooms} rooms • {item._count.measurements} measurements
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
              {listQuery.isFetchingNextPage ? 'Loading...' : 'Load More Inspections'}
            </button>
          )}
        </div>

        <div className="lg:col-span-8">
          {detail ? (
            <div className="snap-card space-y-6 p-6">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF0F4] pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-xl font-bold text-[#111827]">
                      {detail.site?.label ?? 'Inspection'}
                    </h2>
                    <StatusChip
                      label={detail.status}
                      tone={detail.status === 'APPROVED' ? 'green' : 'orange'}
                    />
                  </div>
                  <p className="mt-1 text-xs text-[#6B7280]">
                    {detail.customer?.fullName} • {detail.site?.addressLine1}, {detail.site?.city}
                  </p>
                </div>

                <div className="flex gap-2">
                  {detail.status === 'IN_PROGRESS' && (
                    <button
                      type="button"
                      onClick={() => submitMut.mutate()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#83502D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>Submit Inspection</span>
                    </button>
                  )}
                  {canApprove && detail.status === 'SUBMITTED' && (
                    <button
                      type="button"
                      onClick={() => approveMut.mutate()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#16A34A] px-3.5 py-2 text-xs font-semibold text-white"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Approve for Quotation</span>
                    </button>
                  )}
                </div>
              </div>

              {detail.status !== 'APPROVED' && detail.status !== 'SUBMITTED' && (
                <>
                  {/* Add Room */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (newRoomName.trim()) addRoomMut.mutate();
                    }}
                    className="flex gap-2"
                  >
                    <input
                      value={newRoomName}
                      onChange={(e) => setNewRoomName(e.target.value)}
                      placeholder="Add room (e.g. Master Bedroom, Kitchen, Balcony)"
                      className="flex-1 rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm outline-none focus:border-[#83502D]"
                    />
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#DEC6B1] bg-[#F5EBE1] px-4 py-2 text-xs font-semibold text-[#6D4123]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add Room</span>
                    </button>
                  </form>

                  {/* Built-in Measurement Calculator Form */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      saveMeasurementMut.mutate();
                    }}
                    className="rounded-2xl border border-[#E6D3C1] bg-[#FAF4EE] p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-xs font-bold text-[#6D4123]">
                        <Ruler className="h-4 w-4" />
                        <span>Capture Dimensions (Live Auto-Calculation)</span>
                      </div>
                      <div className="rounded-full bg-white px-3 py-1 text-xs font-bold text-[#111827] shadow-xs">
                        Result: {livePreview}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <select
                        aria-label="Room"
                        disabled={saveMeasurementMut.isPending}
                        value={activeRoomId || detail.rooms?.[0]?.id || ''}
                        onChange={(e) => setActiveRoomId(e.target.value)}
                        className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                      >
                        {detail.rooms.map((rm) => (
                          <option key={rm.id} value={rm.id}>
                            {rm.name}
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label="Measurement type"
                        disabled={saveMeasurementMut.isPending}
                        value={mType}
                        onChange={(e) => {
                          const next = e.target.value as typeof mType;
                          setMType(next);
                          if (next === 'COUNT') setInputUnit('unit');
                          else if (next === 'DIRECT_AREA') setInputUnit('sq_ft');
                          else setInputUnit('ft');
                        }}
                        className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                      >
                        <option value="AREA">Area (L × B)</option>
                        <option value="VOLUME">Volume (L × B × H)</option>
                        <option value="PERIMETER">Perimeter (2 × (L + B))</option>
                        <option value="COUNT">Count / Units</option>
                        <option value="DIRECT_AREA">Direct Area</option>
                      </select>

                      <select
                        aria-label="Input unit"
                        disabled={saveMeasurementMut.isPending}
                        value={inputUnit}
                        onChange={(e) => setInputUnit(e.target.value)}
                        className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                      >
                        {mType === 'COUNT' ? (
                          <>
                            <option value="unit">unit</option>
                            <option value="piece">piece</option>
                          </>
                        ) : mType === 'DIRECT_AREA' ? (
                          <>
                            <option value="sq_ft">sq ft</option>
                            <option value="sq_m">sq m</option>
                          </>
                        ) : (
                          <>
                            <option value="ft">ft</option>
                            <option value="m">m</option>
                          </>
                        )}
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      {(mType === 'AREA' || mType === 'VOLUME' || mType === 'PERIMETER') && (
                        <>
                          <input
                            required
                            type="number"
                            step="any"
                            min="0.01"
                            placeholder="Length"
                            value={length}
                            onChange={(e) => setLength(e.target.value)}
                            className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                          />
                          <input
                            required
                            type="number"
                            step="any"
                            min="0.01"
                            placeholder="Breadth"
                            value={breadth}
                            onChange={(e) => setBreadth(e.target.value)}
                            className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                          />
                        </>
                      )}
                      {mType === 'VOLUME' && (
                        <input
                          required
                          type="number"
                          step="any"
                          min="0.01"
                          placeholder="Height"
                          value={height}
                          onChange={(e) => setHeight(e.target.value)}
                          className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                        />
                      )}
                      {mType === 'COUNT' && (
                        <input
                          required
                          type="number"
                          step="any"
                          min="1"
                          placeholder="Count"
                          value={count}
                          onChange={(e) => setCount(e.target.value)}
                          className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                        />
                      )}
                      {mType === 'DIRECT_AREA' && (
                        <input
                          required
                          type="number"
                          step="any"
                          min="0.01"
                          placeholder="Area Value"
                          value={directValue}
                          onChange={(e) => setDirectValue(e.target.value)}
                          className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                        />
                      )}
                      <input
                        placeholder="Label (optional)"
                        value={label}
                        onChange={(e) => setLabel(e.target.value)}
                        className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
                      />
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={saveMeasurementMut.isPending || detail.rooms.length === 0}
                        className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123] disabled:opacity-50"
                      >
                        Save Measurement
                      </button>
                    </div>
                  </form>
                </>
              )}

              {/* Rooms & Captured Measurements */}
              <div className="space-y-3">
                {detail.rooms.map((rm) => (
                  <div key={rm.id} className="rounded-2xl border border-[#EEF0F4] p-4">
                    <div className="flex items-center justify-between">
                      <h3 className="font-bold text-[#111827]">{rm.name}</h3>
                      {detail.status !== 'APPROVED' && detail.status !== 'SUBMITTED' && (
                        <button
                          type="button"
                          onClick={() => dupRoomMut.mutate(rm.id)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#6B7280] hover:text-[#83502D]"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          <span>Duplicate</span>
                        </button>
                      )}
                    </div>
                    <div className="mt-2 space-y-1.5">
                      {rm.measurements.map((m) => (
                        <div
                          key={m.id}
                          className="flex flex-wrap items-center justify-between rounded-xl bg-[#F9FAFB] px-3 py-2 text-xs"
                        >
                          <div>
                            <span className="font-semibold text-[#111827]">
                              {m.label || m.measurementType}
                            </span>
                            {m.inputLength && m.inputBreadth && (
                              <span className="ml-2 text-[#6B7280]">
                                ({m.inputLength} {m.inputUnit} × {m.inputBreadth} {m.inputUnit}
                                {m.inputHeight ? ` × ${m.inputHeight} ${m.inputUnit}` : ''})
                              </span>
                            )}
                          </div>
                          <div className="font-bold text-[#83502D]">
                            {m.calculatedQuantity} {m.calculatedUnit}
                            <span className="ml-2 font-normal text-[#9CA3AF]">
                              ({m.canonicalQuantity} {m.canonicalUnit})
                            </span>
                          </div>
                        </div>
                      ))}
                      {rm.measurements.length === 0 && (
                        <div className="text-xs text-[#9CA3AF]">No measurements captured in this room yet.</div>
                      )}
                    </div>
                  </div>
                ))}
                {(() => {
                  const siteLevel = (detail.measurements ?? []).filter((m) => m.roomId === null);
                  if (siteLevel.length === 0) return null;
                  return (
                    <div className="rounded-2xl border border-[#EEF0F4] p-4">
                      <h3 className="font-bold text-[#111827]">Site-Level Measurements</h3>
                      <div className="mt-2 space-y-1.5">
                        {siteLevel.map((m) => (
                          <div
                            key={m.id}
                            className="flex flex-wrap items-center justify-between rounded-xl bg-[#F9FAFB] px-3 py-2 text-xs"
                          >
                            <span className="font-semibold text-[#111827]">
                              {m.label || m.measurementType}
                            </span>
                            <div className="font-bold text-[#83502D]">
                              {m.calculatedQuantity} {m.calculatedUnit}
                              <span className="ml-2 font-normal text-[#9CA3AF]">
                                ({m.canonicalQuantity} {m.canonicalUnit})
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          ) : detailQuery.isError && activeInspectionId ? (
            <div className="snap-card flex flex-col items-center gap-3 p-8 text-center">
              <p className="text-sm font-medium text-[#DC2626]">Failed to load inspection details.</p>
              <button
                type="button"
                onClick={() => void detailQuery.refetch()}
                className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="snap-card p-8 text-center text-sm text-[#6B7280]">
              Select an inspection or start a visit from Appointments.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
