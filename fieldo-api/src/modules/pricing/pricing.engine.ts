import { Decimal } from 'decimal.js';
import { roundMoney } from '../../shared-domain/money/money.js';
import { ForbiddenError, ValidationError } from '../../foundation/errors/app-error.js';

export interface PricingLineInput {
  sortOrder: number;
  roomId?: string | null;
  roomName?: string | null;
  serviceId?: string | null;
  serviceName: string;
  customerSpecification?: string | null;
  measurementId?: string | null;
  quantity: string | number;
  unit: string;
  catalogUnitRate: string | number;
  unitRate: string | number;
  rateOverrideReason?: string | null;
  lineDiscountAmount?: string | number;
  taxRatePercent: string | number;
}

export interface ComputedPricingLine extends PricingLineInput {
  quantity: string;
  catalogUnitRate: string;
  unitRate: string;
  rateOverridden: boolean;
  lineDiscountAmount: string;
  lineSubtotalAmount: string;
  taxRatePercent: string;
  taxAmount: string;
  lineTotalAmount: string;
}

export interface ComputedQuotationTotals {
  lines: ComputedPricingLine[];
  subtotalAmount: string;
  discountPercent: string;
  discountAmount: string;
  taxAmount: string;
  totalAmount: string;
  requiresInternalApproval: boolean;
}

export function calculateQuotationTotals(params: {
  lines: PricingLineInput[];
  documentDiscountPercent?: string | number;
  isSupervisor: boolean;
  canApproveExceptions: boolean;
  supervisorCanEditRates: boolean;
  supervisorMaxDiscountPct: string | number;
}): ComputedQuotationTotals {
  if (params.lines.length === 0) {
    throw new ValidationError('Quotation must include at least one line item');
  }

  const docDiscPct = new Decimal(params.documentDiscountPercent ?? 0);
  if (docDiscPct.lt(0) || docDiscPct.gt(100)) {
    throw new ValidationError('Discount percent must be between 0 and 100');
  }

  const maxSupDisc = new Decimal(params.supervisorMaxDiscountPct);
  let requiresInternalApproval = false;

  if (params.isSupervisor && docDiscPct.gt(maxSupDisc) && !params.canApproveExceptions) {
    requiresInternalApproval = true;
  }

  const preTaxLines: Array<{
    input: PricingLineInput;
    qty: Decimal;
    catRate: Decimal;
    rate: Decimal;
    rateOverridden: boolean;
    lineDisc: Decimal;
    lineSubAfterLineDisc: Decimal;
  }> = [];

  let grossSubtotalAfterLineDisc = new Decimal(0);

  for (const raw of params.lines) {
    const qty = new Decimal(raw.quantity);
    const catRate = new Decimal(raw.catalogUnitRate);
    const rate = new Decimal(raw.unitRate);
    const lineDisc = new Decimal(raw.lineDiscountAmount ?? 0);

    if (qty.lte(0) || rate.lt(0) || lineDisc.lt(0)) {
      throw new ValidationError(`Invalid quantity, rate, or discount on line "${raw.serviceName}"`);
    }

    const rateOverridden = !rate.equals(catRate);
    if (rateOverridden) {
      if (params.isSupervisor && !params.supervisorCanEditRates) {
        throw new ForbiddenError('Supervisors are not permitted to override service rates');
      }
      if (!raw.rateOverrideReason || !raw.rateOverrideReason.trim()) {
        throw new ValidationError(`Rate override on "${raw.serviceName}" requires a reason`);
      }
      if (params.isSupervisor && !params.canApproveExceptions) {
        requiresInternalApproval = true;
      }
    }

    const rawLineSub = qty.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (lineDisc.gt(rawLineSub)) {
      throw new ValidationError(`Line discount exceeds line subtotal on "${raw.serviceName}"`);
    }
    const lineSub = rawLineSub.minus(lineDisc);
    grossSubtotalAfterLineDisc = grossSubtotalAfterLineDisc.plus(lineSub);

    preTaxLines.push({
      input: raw,
      qty,
      catRate,
      rate,
      rateOverridden,
      lineDisc,
      lineSubAfterLineDisc: lineSub,
    });
  }

  const docDiscAmount = grossSubtotalAfterLineDisc
    .times(docDiscPct)
    .dividedBy(100)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  let totalTax = new Decimal(0);
  let totalNet = new Decimal(0);

  const computedLines: ComputedPricingLine[] = preTaxLines.map((item) => {
    const shareOfDocDisc = grossSubtotalAfterLineDisc.gt(0)
      ? docDiscAmount
          .times(item.lineSubAfterLineDisc)
          .dividedBy(grossSubtotalAfterLineDisc)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    const taxable = Decimal.max(0, item.lineSubAfterLineDisc.minus(shareOfDocDisc));
    const taxRate = new Decimal(item.input.taxRatePercent);
    const lineTax = taxable.times(taxRate).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const lineTotal = taxable.plus(lineTax);

    totalTax = totalTax.plus(lineTax);
    totalNet = totalNet.plus(taxable);

    return {
      ...item.input,
      quantity: item.qty.toDecimalPlaces(4).toString(),
      catalogUnitRate: roundMoney(item.catRate),
      unitRate: roundMoney(item.rate),
      rateOverridden: item.rateOverridden,
      lineDiscountAmount: roundMoney(item.lineDisc),
      lineSubtotalAmount: roundMoney(item.lineSubAfterLineDisc),
      taxRatePercent: taxRate.toFixed(2),
      taxAmount: roundMoney(lineTax),
      lineTotalAmount: roundMoney(lineTotal),
    };
  });

  const grandTotal = totalNet.plus(totalTax);

  return {
    lines: computedLines,
    subtotalAmount: roundMoney(grossSubtotalAfterLineDisc),
    discountPercent: docDiscPct.toFixed(2),
    discountAmount: roundMoney(docDiscAmount),
    taxAmount: roundMoney(totalTax),
    totalAmount: roundMoney(grandTotal),
    requiresInternalApproval,
  };
}
