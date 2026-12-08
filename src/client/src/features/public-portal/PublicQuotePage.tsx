import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, RotateCcw, XCircle } from 'lucide-react';
import { apiRequest, ApiError } from '@/api/client';
import { FieldoLogo } from '@/design-system/components/FieldoLogo';
import { StatusChip } from '@/design-system/components/StatusChip';

interface PublicQuoteData {
  quotationNumber: string;
  versionNumber: number;
  currency: string;
  status: string;
  isSuperseded: boolean;
  isExpired: boolean;
  validUntil: string | null;
  subtotalAmount: string;
  discountPercent: string;
  discountAmount: string;
  taxAmount: string;
  totalAmount: string;
  termsAndConditions: string | null;
  business: {
    displayName: string;
    supportPhone: string | null;
    address: string | null;
  };
  customer: { fullName: string; phoneE164: string } | null;
  site: { label: string; propertyType: string; addressLine1: string; city: string } | null;
  lines: Array<{
    roomName: string | null;
    serviceName: string;
    customerSpecification: string | null;
    quantity: string;
    unit: string;
    unitRate: string;
    taxRatePercent: string;
    lineTotalAmount: string;
  }>;
  latestDecision: { decision: string; decidedAt: string; preferredServiceDate: string | null } | null;
}

export function PublicQuotePage() {
  const { token } = useParams<{ token: string }>();
  const qc = useQueryClient();

  const [preferredDate, setPreferredDate] = useState('');
  const [comments, setComments] = useState('');
  const [resultNote, setResultNote] = useState<string | null>(null);
  const [terminalTokens, setTerminalTokens] = useState<Record<string, boolean>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setPreferredDate('');
    setComments('');
    setResultNote(null);
    setErrorMsg(null);
  }, [token]);

  const quoteQuery = useQuery({
    queryKey: ['public-quote', token],
    queryFn: () => apiRequest<PublicQuoteData>(`/public/quotes/${token}`, { skipAuthRetry: true }),
    enabled: Boolean(token),
  });

  const decisionMut = useMutation({
    mutationFn: (decision: 'CUSTOMER_APPROVED' | 'CUSTOMER_REJECTED' | 'REVISION_REQUESTED') => {
      const targetToken = token;
      return apiRequest<{ note: string }>(`/public/quotes/${targetToken}/decision`, {
        method: 'POST',
        skipAuthRetry: true,
        body: {
          decision,
          comments: comments || undefined,
          preferredServiceDate: preferredDate ? new Date(preferredDate).toISOString() : undefined,
        },
      }).then((res) => ({ targetToken, decision, res }));
    },
    onSuccess: ({ targetToken, decision, res }) => {
      if (targetToken && (decision === 'CUSTOMER_APPROVED' || decision === 'CUSTOMER_REJECTED')) {
        setTerminalTokens((prev) => ({ ...prev, [targetToken]: true }));
      }
      void qc.invalidateQueries({ queryKey: ['public-quote', targetToken] });
      if (targetToken === token) {
        setResultNote(res.note);
        setErrorMsg(null);
      }
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to submit response'),
  });

  if (quoteQuery.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F8FA] text-sm text-[#6B7280]">
        Loading quotation...
      </div>
    );
  }

  if (quoteQuery.isError || !quoteQuery.data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F8FA] px-4">
        <div className="snap-card max-w-md p-8 text-center">
          <FieldoLogo />
          <h1 className="mt-4 text-lg font-bold text-[#111827]">Quotation Link Unavailable</h1>
          <p className="mt-1 text-sm text-[#6B7280]">
            This link may be invalid or expired. Please contact your service provider.
          </p>
        </div>
      </div>
    );
  }

  const q = quoteQuery.data;
  const disabled =
    q.isSuperseded || q.isExpired || q.status === 'CANCELLED' || Boolean(token && terminalTokens[token]);

  return (
    <div className="min-h-screen bg-[#F7F8FA] px-4 py-8">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xl font-extrabold text-[#111827]">{q.business.displayName}</div>
            {q.business.address && <div className="text-xs text-[#6B7280]">{q.business.address}</div>}
          </div>
          <StatusChip label={`${q.quotationNumber} • v${q.versionNumber}`} tone="orange" />
        </div>

        {q.isSuperseded && (
          <div className="rounded-2xl border border-[#FECACA] bg-[#FEF2F2] p-4 text-sm font-semibold text-[#DC2626]">
            A newer version of this quotation is being prepared or has been issued. Please contact your service provider for the latest link.
          </div>
        )}

        {q.isExpired && !q.isSuperseded && (
          <div className="rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] p-4 text-sm font-semibold text-[#B45309]">
            This quotation has expired. Please ask your service provider for a new link.
          </div>
        )}

        {resultNote && (
          <div className="rounded-2xl border border-[#C9F0D8] bg-[#E7F8EE] p-4 text-sm font-semibold text-[#15803D]">
            {resultNote}
          </div>
        )}

        {errorMsg && (
          <div className="rounded-2xl border border-[#FECACA] bg-[#FEF2F2] p-4 text-sm font-semibold text-[#DC2626]">
            {errorMsg}
          </div>
        )}

        <div className="snap-card p-6 space-y-5">
          <div className="grid grid-cols-1 gap-4 border-b border-[#EEF0F4] pb-4 sm:grid-cols-2 text-sm">
            <div>
              <div className="text-xs font-semibold uppercase text-[#9CA3AF]">Prepared For</div>
              <div className="mt-1 font-bold text-[#111827]">{q.customer?.fullName}</div>
              <div className="text-xs text-[#6B7280]">{q.customer?.phoneE164}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase text-[#9CA3AF]">Service Property</div>
              <div className="mt-1 font-bold text-[#111827]">{q.site?.label}</div>
              <div className="text-xs text-[#6B7280]">
                {q.site?.addressLine1}, {q.site?.city}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#EEF0F4] text-xs uppercase text-[#6B7280]">
                <tr>
                  <th className="py-2">Service</th>
                  <th className="py-2 text-right">Qty</th>
                  <th className="py-2 text-right">Rate</th>
                  <th className="py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {q.lines.map((line, i) => (
                  <tr key={i}>
                    <td className="py-3 pr-3">
                      <div className="font-semibold text-[#111827]">{line.serviceName}</div>
                      {line.roomName && <div className="text-xs text-[#6B7280]">{line.roomName}</div>}
                      {line.customerSpecification && (
                        <div className="mt-0.5 text-xs text-[#4B5563]">{line.customerSpecification}</div>
                      )}
                    </td>
                    <td className="py-3 text-right text-xs">
                      {line.quantity} {line.unit}
                    </td>
                    <td className="py-3 text-right text-xs">
                      {q.currency} {line.unitRate}
                    </td>
                    <td className="py-3 text-right font-bold">
                      {q.currency} {line.lineTotalAmount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="ml-auto max-w-xs space-y-1 text-sm">
            <div className="flex justify-between text-[#6B7280]">
              <span>Subtotal</span>
              <span>
                {q.currency} {q.subtotalAmount}
              </span>
            </div>
            {Number(q.discountAmount) > 0 && (
              <div className="flex justify-between text-[#6B7280]">
                <span>Discount ({q.discountPercent}%)</span>
                <span>
                  -{q.currency} {q.discountAmount}
                </span>
              </div>
            )}
            <div className="flex justify-between text-[#6B7280]">
              <span>Tax</span>
              <span>
                {q.currency} {q.taxAmount}
              </span>
            </div>
            <div className="flex justify-between border-t border-[#EEF0F4] pt-2 text-lg font-extrabold text-[#83502D]">
              <span>Grand Total</span>
              <span>
                {q.currency} {q.totalAmount}
              </span>
            </div>
          </div>

          {q.termsAndConditions && (
            <div className="rounded-xl bg-[#F9FAFB] p-4 text-xs text-[#4B5563]">
              <div className="mb-1 font-semibold text-[#111827]">Terms &amp; Conditions</div>
              <p className="whitespace-pre-line">{q.termsAndConditions}</p>
            </div>
          )}

          {(q.status === 'CUSTOMER_APPROVED' || q.status === 'CUSTOMER_REJECTED') && (
            <div className="rounded-xl border border-[#E6D3C1] bg-[#FAF4EE] p-4 text-sm font-semibold text-[#57331B]">
              Decision recorded: {q.status.replace('_', ' ')}
            </div>
          )}

          {!disabled && q.status !== 'CUSTOMER_APPROVED' && q.status !== 'CUSTOMER_REJECTED' && (
            <div className="border-t border-[#EEF0F4] pt-5 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="quote-preferred-date" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                    Preferred Service Date (Optional — confirmed separately)
                  </label>
                  <input
                    id="quote-preferred-date"
                    type="date"
                    value={preferredDate}
                    onChange={(e) => setPreferredDate(e.target.value)}
                    className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="quote-comments" className="mb-1 block text-xs font-semibold text-[#4B5563]">
                    Comments / Notes
                  </label>
                  <input
                    id="quote-comments"
                    maxLength={1000}
                    value={comments}
                    onChange={(e) => setComments(e.target.value)}
                    placeholder="Any timing or scope notes..."
                    className="w-full rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={decisionMut.isPending}
                  onClick={() => decisionMut.mutate('CUSTOMER_APPROVED')}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#83502D] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#6D4123]"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Approve Quotation</span>
                </button>
                <button
                  type="button"
                  disabled={decisionMut.isPending}
                  onClick={() => decisionMut.mutate('REVISION_REQUESTED')}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#E5E7EB] bg-white px-4 py-2.5 text-sm font-semibold text-[#374151]"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Request Changes</span>
                </button>
                <button
                  type="button"
                  disabled={decisionMut.isPending}
                  onClick={() => decisionMut.mutate('CUSTOMER_REJECTED')}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-sm font-semibold text-[#DC2626]"
                >
                  <XCircle className="h-4 w-4" />
                  <span>Decline</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
