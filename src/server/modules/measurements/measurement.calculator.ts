import { Decimal } from 'decimal.js';
import { ValidationError } from '../../foundation/errors/app-error.js';
import {
  computeBuiltInMeasurement,
  convertArea,
  convertLinear,
  convertVolume,
  type MeasurementType,
} from '../../shared-domain/units/units.js';

export interface MeasurementInputPayload {
  measurementType: MeasurementType;
  inputUnit: string;
  length?: number | string;
  breadth?: number | string;
  height?: number | string;
  count?: number | string;
  directValue?: number | string;
}

export interface ComputedMeasurementOutput {
  calculatedQuantity: string;
  calculatedUnit: string;
  canonicalQuantity: string;
  canonicalUnit: string;
}

export function calculateMeasurementRecord(input: MeasurementInputPayload): ComputedMeasurementOutput {
  try {
    if (input.measurementType === 'AREA') {
      if (input.inputUnit === 'ft') {
        const rawArea = new Decimal(input.length ?? 0).times(new Decimal(input.breadth ?? 0));
        const qty = computeBuiltInMeasurement({
          type: 'AREA',
          length: input.length,
          breadth: input.breadth,
        });
        return {
          calculatedQuantity: qty,
          calculatedUnit: 'sq_ft',
          canonicalQuantity: convertArea(rawArea.toString(), 'sq_ft', 'sq_m'),
          canonicalUnit: 'sq_m',
        };
      }
      if (input.inputUnit === 'm') {
        const qty = computeBuiltInMeasurement({
          type: 'AREA',
          length: input.length,
          breadth: input.breadth,
        });
        return {
          calculatedQuantity: qty,
          calculatedUnit: 'sq_m',
          canonicalQuantity: qty,
          canonicalUnit: 'sq_m',
        };
      }
      if (input.inputUnit === 'inch') {
        // Validate positive inputs via computeBuiltInMeasurement, then compute from raw unrounded dimensions
        computeBuiltInMeasurement({ type: 'AREA', length: input.length, breadth: input.breadth });
        const rawSqIn = new Decimal(input.length!).times(new Decimal(input.breadth!));
        const rawSqFt = rawSqIn.dividedBy(144);
        return {
          calculatedQuantity: rawSqFt.toDecimalPlaces(4).toString(),
          calculatedUnit: 'sq_ft',
          canonicalQuantity: convertArea(rawSqFt.toString(), 'sq_ft', 'sq_m'),
          canonicalUnit: 'sq_m',
        };
      }
      throw new ValidationError(`Unsupported inputUnit "${input.inputUnit}" for AREA measurement`);
    }

    if (input.measurementType === 'VOLUME') {
      if (input.inputUnit === 'ft') {
        const qty = computeBuiltInMeasurement({
          type: 'VOLUME',
          length: input.length,
          breadth: input.breadth,
          height: input.height,
        });
        const rawVol = new Decimal(input.length!).times(new Decimal(input.breadth!)).times(new Decimal(input.height!));
        return {
          calculatedQuantity: qty,
          calculatedUnit: 'cu_ft',
          canonicalQuantity: convertVolume(rawVol.toString(), 'cu_ft', 'cu_m'),
          canonicalUnit: 'cu_m',
        };
      }
      if (input.inputUnit === 'm') {
        const qty = computeBuiltInMeasurement({
          type: 'VOLUME',
          length: input.length,
          breadth: input.breadth,
          height: input.height,
        });
        return {
          calculatedQuantity: qty,
          calculatedUnit: 'cu_m',
          canonicalQuantity: qty,
          canonicalUnit: 'cu_m',
        };
      }
      throw new ValidationError(`Unsupported inputUnit "${input.inputUnit}" for VOLUME measurement`);
    }

    if (input.measurementType === 'PERIMETER') {
      if (input.inputUnit === 'ft' || input.inputUnit === 'm' || input.inputUnit === 'inch') {
        const qty = computeBuiltInMeasurement({
          type: 'PERIMETER',
          length: input.length,
          breadth: input.breadth,
        });
        const rawPerim = new Decimal(input.length!).plus(new Decimal(input.breadth!)).times(2);
        return {
          calculatedQuantity: qty,
          calculatedUnit: input.inputUnit,
          canonicalQuantity: convertLinear(rawPerim.toString(), input.inputUnit, 'm'),
          canonicalUnit: 'm',
        };
      }
      throw new ValidationError(`Unsupported inputUnit "${input.inputUnit}" for PERIMETER measurement`);
    }

    if (input.measurementType === 'DIRECT_AREA') {
      if (input.inputUnit === 'sq_ft') {
        const qty = computeBuiltInMeasurement({ type: 'DIRECT_AREA', directValue: input.directValue });
        const rawVal = new Decimal(input.directValue!);
        return {
          calculatedQuantity: qty,
          calculatedUnit: 'sq_ft',
          canonicalQuantity: convertArea(rawVal.toString(), 'sq_ft', 'sq_m'),
          canonicalUnit: 'sq_m',
        };
      }
      if (input.inputUnit === 'sq_m') {
        const qty = computeBuiltInMeasurement({ type: 'DIRECT_AREA', directValue: input.directValue });
        return {
          calculatedQuantity: qty,
          calculatedUnit: 'sq_m',
          canonicalQuantity: qty,
          canonicalUnit: 'sq_m',
        };
      }
      throw new ValidationError(`Unsupported inputUnit "${input.inputUnit}" for DIRECT_AREA`);
    }

    if (input.measurementType === 'COUNT') {
      const unit = input.inputUnit || 'unit';
      if (unit !== 'unit' && unit !== 'piece') {
        throw new ValidationError(`Unsupported inputUnit "${input.inputUnit}" for COUNT measurement`);
      }
      const qty = computeBuiltInMeasurement({ type: 'COUNT', count: input.count });
      return {
        calculatedQuantity: qty,
        calculatedUnit: unit,
        canonicalQuantity: qty,
        canonicalUnit: unit,
      };
    }

    const qty = computeBuiltInMeasurement({
      type: 'FIXED_QUANTITY',
      directValue: input.directValue ?? 1,
    });
    const unit = input.inputUnit || 'unit';
    return {
      calculatedQuantity: qty,
      calculatedUnit: unit,
      canonicalQuantity: qty,
      canonicalUnit: unit,
    };
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError(err instanceof Error ? err.message : 'Invalid measurement inputs');
  }
}
