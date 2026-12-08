function escapeHtml(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export interface QuotationDocumentModel {
  businessName: string;
  businessAddress?: string | null;
  businessPhone?: string | null;
  businessEmail?: string | null;
  taxIdLabel?: string | null;
  taxIdValue?: string | null;
  quotationNumber: string;
  versionNumber: number;
  status: string;
  currency: string;
  customerName: string;
  customerPhone: string;
  siteLabel: string;
  siteAddress: string;
  issuedAt?: string | null;
  validUntil?: string | null;
  inspectionSummary?: string | null;
  termsAndConditions?: string | null;
  subtotalAmount: string;
  discountPercent: string;
  discountAmount: string;
  taxAmount: string;
  totalAmount: string;
  lines: Array<{
    roomName?: string | null;
    serviceName: string;
    customerSpecification?: string | null;
    quantity: string;
    unit: string;
    unitRate: string;
    lineDiscountAmount?: string;
    taxRatePercent: string;
    lineTotalAmount: string;
  }>;
}

export function renderQuotationHtml(doc: QuotationDocumentModel): string {
  const rows = doc.lines
    .map(
      (l) => `
      <tr>
        <td>
          <strong>${escapeHtml(l.serviceName)}</strong>
          ${l.roomName ? `<div class="muted">Area/Room: ${escapeHtml(l.roomName)}</div>` : ''}
          ${l.customerSpecification ? `<div class="muted">${escapeHtml(l.customerSpecification)}</div>` : ''}
        </td>
        <td class="num">${escapeHtml(l.quantity)} ${escapeHtml(l.unit)}</td>
        <td class="num">
          ${escapeHtml(doc.currency)} ${escapeHtml(l.unitRate)}
          ${l.lineDiscountAmount && Number(l.lineDiscountAmount) > 0 ? `<div class="muted">Line discount: -${escapeHtml(doc.currency)} ${escapeHtml(l.lineDiscountAmount)}</div>` : ''}
        </td>
        <td class="num">${escapeHtml(l.taxRatePercent)}%</td>
        <td class="num"><strong>${escapeHtml(doc.currency)} ${escapeHtml(l.lineTotalAmount)}</strong></td>
      </tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Quotation ${escapeHtml(doc.quotationNumber)} v${doc.versionNumber}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; margin: 0; padding: 32px; background: #F7F8FA; }
    .sheet { max-width: 820px; margin: 0 auto; background: #fff; border: 1px solid #EEF0F4; border-radius: 16px; padding: 36px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #F5EBE1; padding-bottom: 20px; }
    .brand { font-size: 22px; font-weight: 800; color: #111827; }
    .badge { display: inline-block; background: #F5EBE1; color: #6D4123; font-weight: 700; font-size: 12px; padding: 4px 10px; border-radius: 999px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin: 24px 0; font-size: 13px; }
    .muted { color: #6B7280; font-size: 12px; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 13px; }
    th { text-align: left; background: #F9FAFB; color: #6B7280; font-size: 11px; text-transform: uppercase; padding: 10px 12px; border-bottom: 1px solid #EEF0F4; }
    td { padding: 12px; border-bottom: 1px solid #EEF0F4; vertical-align: top; }
    .num { text-align: right; white-space: nowrap; }
    .totals { margin-top: 24px; margin-left: auto; width: 320px; font-size: 13px; }
    .totals-row { display: flex; justify-content: space-between; padding: 6px 0; }
    .grand { border-top: 2px solid #111827; margin-top: 8px; padding-top: 10px; font-size: 16px; font-weight: 800; color: #83502D; }
    .terms { margin-top: 28px; padding: 16px; background: #F9FAFB; border-radius: 12px; font-size: 12px; color: #4B5563; white-space: pre-line; }
    @media print { body { background: #fff; padding: 0; } .sheet { border: none; } }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div>
        <div class="brand">${escapeHtml(doc.businessName)}</div>
        <div class="muted">${escapeHtml(doc.businessAddress)}</div>
        <div class="muted">${escapeHtml(doc.businessPhone)} ${doc.businessEmail ? `• ${escapeHtml(doc.businessEmail)}` : ''}</div>
        ${doc.taxIdValue ? `<div class="muted">${escapeHtml(doc.taxIdLabel)}: ${escapeHtml(doc.taxIdValue)}</div>` : ''}
      </div>
      <div style="text-align:right">
        <div class="badge">${doc.status === 'DRAFT' ? 'QUOTATION DRAFT' : 'QUOTATION'} • v${doc.versionNumber}</div>
        <div style="font-size:18px;font-weight:800;margin-top:6px;">${escapeHtml(doc.quotationNumber)}</div>
        ${doc.issuedAt ? `<div class="muted">Issued: ${escapeHtml(doc.issuedAt)}</div>` : ''}
        ${doc.validUntil ? `<div class="muted">Valid Until: ${escapeHtml(doc.validUntil)}</div>` : ''}
      </div>
    </div>

    <div class="grid">
      <div>
        <div style="font-weight:700;margin-bottom:4px;">Prepared For</div>
        <div>${escapeHtml(doc.customerName)}</div>
        <div class="muted">${escapeHtml(doc.customerPhone)}</div>
      </div>
      <div>
        <div style="font-weight:700;margin-bottom:4px;">Service Property</div>
        <div>${escapeHtml(doc.siteLabel)}</div>
        <div class="muted">${escapeHtml(doc.siteAddress)}</div>
      </div>
    </div>

    ${doc.inspectionSummary ? `<div class="terms" style="margin-top:0;margin-bottom:16px;"><strong>Inspection Summary:</strong> ${escapeHtml(doc.inspectionSummary)}</div>` : ''}

    <table>
      <thead>
        <tr>
          <th>Service Description</th>
          <th class="num">Qty</th>
          <th class="num">Unit Rate</th>
          <th class="num">Tax</th>
          <th class="num">Line Total</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>

    <div class="totals">
      <div class="totals-row"><span>Subtotal</span><span>${escapeHtml(doc.currency)} ${escapeHtml(doc.subtotalAmount)}</span></div>
      ${Number(doc.discountAmount) > 0 ? `<div class="totals-row"><span>Discount (${escapeHtml(doc.discountPercent)}%)</span><span>-${escapeHtml(doc.currency)} ${escapeHtml(doc.discountAmount)}</span></div>` : ''}
      <div class="totals-row"><span>Tax</span><span>${escapeHtml(doc.currency)} ${escapeHtml(doc.taxAmount)}</span></div>
      <div class="totals-row grand"><span>Grand Total</span><span>${escapeHtml(doc.currency)} ${escapeHtml(doc.totalAmount)}</span></div>
    </div>

    ${doc.termsAndConditions ? `<div class="terms"><strong>Terms &amp; Conditions</strong><br/>${escapeHtml(doc.termsAndConditions)}</div>` : ''}
  </div>
</body>
</html>`;
}
