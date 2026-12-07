import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, ExternalLink, IndianRupee, Send } from 'lucide-react';
import { apiRequest, ApiError, getAccessToken } from '@/api/client';
import { useAuth } from '@/app/auth-context';
import { StatusChip } from '@/design-system/components/StatusChip';

interface InvoiceRow {
  id: string;
  invoiceNumber: string;
  status: string;
  currency: string;
  subtotalAmount: string;
  taxAmount: string;
  totalAmount: string;
  paidAmount: string;
  issuedAt: string | null;
  customer: { fullName: string; phoneE164: string } | null;
  payments: Array<{
    id: string;
    amount: string;
    method: string;
    status: string;
    reference: string | null;
    paidAt: string;
  }>;
  receipts: Array<{ id: string; paymentId?: string; receiptNumber: string; amount: string; issuedAt: string }>;
}

const TONE: Record<string, 'orange' | 'green' | 'blue' | 'slate' | 'red'> = {
  DRAFT: 'slate',
  ISSUED: 'orange',
  PARTIALLY_PAID: 'blue',
  PAID: 'green',
  VOID: 'red',
};

export function FinancePage() {
  const { hasPermission } = useAuth();
  const canIssue = hasPermission('invoices.issue');
  const canVoid = hasPermission('invoices.void');
  const canRecordPay = hasPermission('payments.record');
  const qc = useQueryClient();

  const [payingInvoice, setPayingInvoice] = useState<InvoiceRow | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'UPI' | 'CASH' | 'BANK_TRANSFER' | 'CARD'>('UPI');
  const [payRef, setPayRef] = useState('');
  const [payIdempotencyKey, setPayIdempotencyKey] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const invoicesQuery = useQuery({
    queryKey: ['invoices'],
    queryFn: () => apiRequest<InvoiceRow[]>('/invoices'),
  });

  const issueMut = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ dispatchNotice: string }>(`/invoices/${id}/issue`, { method: 'POST' }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['invoices'] });
      setNotice(`Invoice issued. ${res.dispatchNotice}`);
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to issue invoice'),
  });

  const voidMut = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      apiRequest(`/invoices/${id}/void`, {
        method: 'POST',
        body: { reason },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['invoices'] });
      setNotice('Invoice voided.');
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof ApiError ? err.message : 'Unable to void invoice'),
  });

  const payMut = useMutation({
    mutationFn: () =>
      apiRequest(`/invoices/${payingInvoice!.id}/payments`, {
        method: 'POST',
        idempotencyKey: payIdempotencyKey || undefined,
        body: { amount: payAmount, method: payMethod, reference: payRef || undefined },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['invoices'] });
      setPayingInvoice(null);
      setPayAmount('');
      setPayRef('');
      setPayIdempotencyKey('');
      setNotice('Payment recorded and receipt issued.');
      setErrorMsg(null);
    },
    onError: (err) => {
      // Preserve idempotency key on unknown-outcome (network/5xx) failures; rotate on 4xx client rejections
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        setPayIdempotencyKey(crypto.randomUUID());
      }
      setErrorMsg(err instanceof ApiError ? err.message : 'Payment error');
    },
  });

  const openInvoiceDoc = async (id: string) => {
    const win = window.open('', '_blank');
    if (!win) {
      setErrorMsg('Popup blocked by browser. Please allow popups to preview or print the invoice.');
      return;
    }
    const base = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000/api/v1';
    const token = getAccessToken();
    try {
      const res = await fetch(`${base}/invoices/${id}/document`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('text/html')) {
        win.close();
        const errJson = await res.json().catch(() => null);
        setErrorMsg(errJson?.error?.message ?? `Failed to load invoice document (status ${res.status})`);
        return;
      }
      const html = await res.text();
      win.document.write(html);
      win.document.close();
    } catch {
      win.close();
      setErrorMsg('Unable to fetch invoice document.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
          Invoices, Payments &amp; Receipts
        </h1>
        <p className="text-sm text-[#6B7280]">
          Issue immutable customer invoices, record partial or full payments, and generate receipts.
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

      {payingInvoice && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            payMut.mutate();
          }}
          className="snap-card border-2 border-[#DEC6B1] p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="font-bold text-[#111827]">
              Record Payment — {payingInvoice.invoiceNumber}
            </div>
            <button
              type="button"
              onClick={() => setPayingInvoice(null)}
              className="text-xs font-semibold text-[#6B7280]"
            >
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              required
              placeholder="Amount"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
            <select
              value={payMethod}
              onChange={(e) => setPayMethod(e.target.value as typeof payMethod)}
              className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-sm"
            >
              <option value="UPI">UPI</option>
              <option value="CASH">Cash</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="CARD">Card</option>
            </select>
            <input
              placeholder="Transaction Reference (optional)"
              value={payRef}
              onChange={(e) => setPayRef(e.target.value)}
              className="rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={payMut.isPending}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white"
            >
              {payMut.isPending ? 'Recording...' : 'Record Payment & Issue Receipt'}
            </button>
          </div>
        </form>
      )}

      <div className="space-y-3">
        {(invoicesQuery.data ?? []).map((inv) => {
          const outstanding = (Number(inv.totalAmount) - Number(inv.paidAmount)).toFixed(2);
          return (
            <div key={inv.id} className="snap-card p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-[#83502D]">{inv.invoiceNumber}</span>
                    <StatusChip label={inv.status} tone={TONE[inv.status] ?? 'slate'} />
                  </div>
                  <div className="mt-1 font-bold text-[#111827]">{inv.customer?.fullName}</div>
                  <div className="text-xs text-[#6B7280]">
                    Total: {inv.currency} {inv.totalAmount} • Paid: {inv.currency} {inv.paidAmount} •{' '}
                    <span className="font-semibold text-[#111827]">
                      Balance: {inv.currency} {outstanding}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => openInvoiceDoc(inv.id)}
                    className="inline-flex items-center gap-1 rounded-xl border border-[#E5E7EB] px-3 py-1.5 text-xs font-semibold text-[#374151]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Print / PDF</span>
                  </button>
                  {canIssue && inv.status === 'DRAFT' && (
                    <button
                      type="button"
                      onClick={() => issueMut.mutate(inv.id)}
                      className="inline-flex items-center gap-1 rounded-xl bg-[#83502D] px-3.5 py-1.5 text-xs font-semibold text-white"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>Issue Invoice</span>
                    </button>
                  )}
                  {canRecordPay && (inv.status === 'ISSUED' || inv.status === 'PARTIALLY_PAID') && (
                    <button
                      type="button"
                      onClick={() => {
                        setPayingInvoice(inv);
                        setPayAmount(outstanding);
                        setPayRef('');
                        setPayIdempotencyKey(crypto.randomUUID());
                      }}
                      className="inline-flex items-center gap-1 rounded-xl bg-[#16A34A] px-3.5 py-1.5 text-xs font-semibold text-white"
                    >
                      <IndianRupee className="h-3.5 w-3.5" />
                      <span>Record Payment</span>
                    </button>
                  )}
                  {canVoid && inv.status !== 'VOID' && Number(inv.paidAmount) === 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const reason = window.prompt('Enter reason for voiding this invoice (min 3 chars):');
                        if (!reason || reason.trim().length < 3) return;
                        voidMut.mutate({ id: inv.id, reason: reason.trim() });
                      }}
                      disabled={voidMut.isPending}
                      className="inline-flex items-center gap-1 rounded-xl border border-[#FECACA] px-3 py-1.5 text-xs font-semibold text-[#DC2626] disabled:opacity-60"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      <span>Void</span>
                    </button>
                  )}
                </div>
              </div>

              {inv.receipts.length > 0 && (() => {
                const reversedPaymentIds = new Set(
                  inv.payments.filter((p) => p.status === 'REVERSED').map((p) => p.id),
                );
                return (
                  <div className="flex flex-wrap gap-2 border-t border-[#EEF0F4] pt-2.5 text-xs">
                    {inv.receipts.map((rc) => {
                      const isReversed = Boolean(rc.paymentId && reversedPaymentIds.has(rc.paymentId));
                      return (
                      <span
                        key={rc.id}
                        className={`rounded-full px-2.5 py-1 font-semibold ${
                          isReversed
                            ? 'bg-[#FEF2F2] text-[#DC2626] line-through'
                            : 'bg-[#E7F8EE] text-[#15803D]'
                        }`}
                      >
                        {rc.receiptNumber}: {inv.currency} {rc.amount}
                        {isReversed ? ' (Reversed)' : ''}
                      </span>
                    );
                  })}
                </div>
                );
              })()}
            </div>
          );
        })}
        {invoicesQuery.isError && !invoicesQuery.data && (
          <div className="snap-card flex flex-col items-center gap-3 p-8 text-center">
            <p className="text-sm font-medium text-[#DC2626]">Failed to load customer invoices.</p>
            <button
              type="button"
              onClick={() => void invoicesQuery.refetch()}
              className="rounded-xl bg-[#83502D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D4123]"
            >
              Retry
            </button>
          </div>
        )}
        {invoicesQuery.isSuccess && (invoicesQuery.data ?? []).length === 0 && (
          <div className="snap-card p-8 text-center text-sm text-[#6B7280]">
            No customer invoices generated yet. Complete a service job to generate an invoice.
          </div>
        )}
      </div>
    </div>
  );
}
