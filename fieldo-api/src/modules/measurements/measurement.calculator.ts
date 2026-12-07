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
        const qty = computeBuiltInMeasurement({
          type: 'AREA',
          length: input.length,
          breadth: input.breadth,
        });
        return {
          calculatedQuantity: qty,
          calculatedUnit: 'sq_ft',
          canonicalQuantity: convertArea(qty, 'sq_ft', 'sq_m'),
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
        const lenFt = convertLinear(input.length ?? 0, 'inch', 'ft');
        const brFt = convertLinear(input.breadth ?? 0, 'inch', 'ft');
        const qty = computeBuiltInMeasurement({ type: 'AREA', length: lenFt, breadth: brFt });
        return {
          calculatedQuantity: qty,
          calculatedUnit: 'sq_ft',
          canonicalQuantity: convertArea(qty, 'sq_ft', 'sq_m'),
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
        return {
          calculatedQuantity: qty,
          calculatedUnit: 'cu_ft',
          canonicalQuantity: convertVolume(qty, 'cu_ft', 'cu_m'),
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
        return {
          calculatedQuantity: qty,
          calculatedUnit: input.inputUnit,
          canonicalQuantity: convertLinear(qty, input.inputUnit, 'm'),
          canonicalUnit: 'm',
        };
      }
      throw new ValidationError(`Unsupported inputUnit "${input.inputUnit}" for PERIMETER measurement`);
    }

    if (input.measurementType === 'DIRECT_AREA') {
      if (input.inputUnit === 'sq_ft') {
        const qty = computeBuiltInMeasurement({ type: 'DIRECT_AREA', directValue: input.directValue });
        return {
          calculatedQuantity: qty,
          calculatedUnit: 'sq_ft',
          canonicalQuantity: convertArea(qty, 'sq_ft', 'sq_m'),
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
      const qty = computeBuiltInMeasurement({ type: 'COUNT', count: input.count });
      const unit = input.inputUnit || 'unit';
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
