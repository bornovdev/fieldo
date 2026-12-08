import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { computeBuiltInMeasurement, convertArea, convertLinear, convertVolume } from '../../src/server/shared-domain/units/units.js';
import { addMoney, calculatePercent, multiplyMoney, roundMoney } from '../../src/server/shared-domain/money/money.js';
import { calculateQuotationTotals } from '../../src/server/modules/pricing/pricing.engine.js';
import { computePlatformBillingPreview } from '../../src/server/modules/platform/platform.service.js';

describe('Built-in Measurement Engine & Unit Conversions', () => {
  it('computes 12 ft x 10 ft = 120 sq ft automatically', () => {
    expect(computeBuiltInMeasurement({ type: 'AREA', length: 12, breadth: 10 })).toBe('120');
  });

  it('computes VOLUME, PERIMETER, COUNT, DIRECT_AREA and FIXED_QUANTITY', () => {
    expect(computeBuiltInMeasurement({ type: 'VOLUME', length: 10, breadth: 12, height: 9 })).toBe('1080');
    expect(computeBuiltInMeasurement({ type: 'PERIMETER', length: 12, breadth: 10 })).toBe('44');
    expect(computeBuiltInMeasurement({ type: 'COUNT', count: 6 })).toBe('6');
    expect(computeBuiltInMeasurement({ type: 'DIRECT_AREA', directValue: '155.5' })).toBe('155.5');
    expect(computeBuiltInMeasurement({ type: 'FIXED_QUANTITY', directValue: 1 })).toBe('1');
  });

  it('rejects zero or negative dimensions', () => {
    expect(() => computeBuiltInMeasurement({ type: 'AREA', length: 0, breadth: 10 })).toThrow();
    expect(() => computeBuiltInMeasurement({ type: 'AREA', length: -5, breadth: 10 })).toThrow();
  });

  it('converts supported linear, area and volume units accurately', () => {
    expect(convertLinear(10, 'ft', 'm')).toBe('3.048');
    expect(convertLinear(24, 'inch', 'ft')).toBe('2');
    expect(convertArea(100, 'sq_ft', 'sq_m')).toBe('9.2903');
    expect(convertVolume(100, 'cu_ft', 'cu_m')).toBe('2.8317');
  });
});

describe('Decimal-Safe Money & Platform Billing Calculations', () => {
  it('avoids floating point rounding errors', () => {
    expect(addMoney('0.1', '0.2')).toBe('0.30');
    expect(multiplyMoney('19.99', '3')).toBe('59.97');
    expect(calculatePercent('24500.00', '2.50')).toBe('612.50');
    expect(roundMoney('100.005')).toBe('100.01');
  });

  it('allocates document discount across 0.01 lines via Hamilton method without over-discounting', () => {
    const totals = calculateQuotationTotals({
      lines: [
        { sortOrder: 1, serviceName: 'Line 1', quantity: '1', unit: 'unit', catalogUnitRate: '0.01', unitRate: '0.01', taxRatePercent: '0' },
        { sortOrder: 2, serviceName: 'Line 2', quantity: '1', unit: 'unit', catalogUnitRate: '0.01', unitRate: '0.01', taxRatePercent: '0' },
        { sortOrder: 3, serviceName: 'Line 3', quantity: '1', unit: 'unit', catalogUnitRate: '0.01', unitRate: '0.01', taxRatePercent: '100' },
      ],
      documentDiscountPercent: '50',
      isSupervisor: false,
      canApproveExceptions: true,
      supervisorCanEditRates: false,
      supervisorMaxDiscountPct: '0',
    });
    expect(totals.discountAmount).toBe('0.02');
    expect(totals.taxAmount).toBe('0.01');
    expect(totals.totalAmount).toBe('0.02');
  });

  it('computes COMBINED per-appointment + invoice percentage platform invoice preview', () => {
    const preview = computePlatformBillingPreview({
      tenantCurrency: 'INR',
      usage: {
        tenantId: '00000000-0000-0000-0000-000000000001',
        periodStart: new Date('2026-12-01T00:00:00Z'),
        periodEnd: new Date('2026-12-31T23:59:59Z'),
        servicesTakenCount: 18,
        appointmentsCount: 22,
        billableAppointmentsCount: 20,
        customerInvoicesCount: 15,
        customerInvoicesBasisTotal: '100000.00',
      },
      config: {
        billingMode: 'COMBINED',
        perAppointmentEnabled: true,
        perAppointmentFee: new Prisma.Decimal('50.00'),
        billableAppointmentStatuses: ['COMPLETED'],
        invoicePercentEnabled: true,
        invoicePercentageRate: new Prisma.Decimal('2.50'),
        invoicePercentBasis: 'SUBTOTAL',
        billableInvoiceStatuses: ['ISSUED', 'PARTIALLY_PAID', 'PAID'],
        billingCurrency: 'INR',
        taxRatePercent: new Prisma.Decimal('18.00'),
      },
    });

    // 20 * 50 = 1000.00; 2.5% of 100000 = 2500.00; subtotal = 3500.00; 18% GST = 630.00; total = 4130.00
    expect(preview.lineItems).toHaveLength(2);
    const appointmentLine = preview.lineItems.find((line) => line.code === 'PER_APPOINTMENT_FEE');
    const invoicePercentLine = preview.lineItems.find((line) => line.code === 'INVOICE_PERCENTAGE_FEE');
    expect(appointmentLine?.amount).toBe('1000.00');
    expect(invoicePercentLine?.amount).toBe('2500.00');
    expect(preview.subtotalAmount).toBe('3500.00');
    expect(preview.taxAmount).toBe('630.00');
    expect(preview.totalAmount).toBe('4130.00');
  });
});
