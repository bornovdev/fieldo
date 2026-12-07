import { Decimal } from 'decimal.js';

export type MeasurementType =
  | 'AREA'
  | 'VOLUME'
  | 'PERIMETER'
  | 'COUNT'
  | 'DIRECT_AREA'
  | 'FIXED_QUANTITY';

export type LinearUnit = 'ft' | 'm' | 'inch';
export type AreaUnit = 'sq_ft' | 'sq_m';
export type VolumeUnit = 'cu_ft' | 'cu_m';
export type CountUnit = 'unit' | 'piece';
export type SupportedUnit = LinearUnit | AreaUnit | VolumeUnit | CountUnit;

const TO_METERS: Record<LinearUnit, Decimal> = {
  m: new Decimal('1'),
  ft: new Decimal('0.3048'),
  inch: new Decimal('0.0254'),
};

const TO_SQ_METERS: Record<AreaUnit, Decimal> = {
  sq_m: new Decimal('1'),
  sq_ft: new Decimal('0.09290304'),
};

const TO_CU_METERS: Record<VolumeUnit, Decimal> = {
  cu_m: new Decimal('1'),
  cu_ft: new Decimal('0.028316846592'),
};

export function convertLinear(value: string | number, from: LinearUnit, to: LinearUnit): string {
  const v = new Decimal(value);
  if (!v.isFinite() || v.isNegative()) throw new Error('Dimension must be finite and non-negative');
  if (from === to) return v.toDecimalPlaces(4).toString();
  const meters = v.times(TO_METERS[from]);
  return meters.dividedBy(TO_METERS[to]).toDecimalPlaces(4).toString();
}

export function convertArea(value: string | number, from: AreaUnit, to: AreaUnit): string {
  const v = new Decimal(value);
  if (!v.isFinite() || v.isNegative()) throw new Error('Area must be finite and non-negative');
  if (from === to) return v.toDecimalPlaces(4).toString();
  const sqm = v.times(TO_SQ_METERS[from]);
  return sqm.dividedBy(TO_SQ_METERS[to]).toDecimalPlaces(4).toString();
}

export function convertVolume(value: string | number, from: VolumeUnit, to: VolumeUnit): string {
  const v = new Decimal(value);
  if (!v.isFinite() || v.isNegative()) throw new Error('Volume must be finite and non-negative');
  if (from === to) return v.toDecimalPlaces(4).toString();
  const cum = v.times(TO_CU_METERS[from]);
  return cum.dividedBy(TO_CU_METERS[to]).toDecimalPlaces(4).toString();
}

export function computeBuiltInMeasurement(params: {
  type: MeasurementType;
  length?: string | number;
  breadth?: string | number;
  height?: string | number;
  count?: string | number;
  directValue?: string | number;
}): string {
  const pos = (v: string | number | undefined, label: string): Decimal => {
    if (v === undefined || v === null || v === '') {
      throw new Error(`Missing ${label}`);
    }
    const d = new Decimal(v);
    if (!d.isFinite() || d.lte(0)) {
      throw new Error(`${label} must be greater than zero`);
    }
    return d;
  };

  switch (params.type) {
    case 'AREA':
      return pos(params.length, 'length').times(pos(params.breadth, 'breadth')).toDecimalPlaces(4).toString();
    case 'VOLUME':
      return pos(params.length, 'length')
        .times(pos(params.breadth, 'breadth'))
        .times(pos(params.height, 'height'))
        .toDecimalPlaces(4)
        .toString();
    case 'PERIMETER':
      return pos(params.length, 'length')
        .plus(pos(params.breadth, 'breadth'))
        .times(2)
        .toDecimalPlaces(4)
        .toString();
    case 'COUNT':
      return pos(params.count, 'count').toDecimalPlaces(4).toString();
    case 'DIRECT_AREA':
      return pos(params.directValue, 'directValue').toDecimalPlaces(4).toString();
    case 'FIXED_QUANTITY':
      return pos(params.directValue ?? 1, 'quantity').toDecimalPlaces(4).toString();
  }
}
