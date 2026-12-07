import { ValidationError } from '../../foundation/errors/app-error.js';

/**
 * Normalizes phone input into E.164 format (e.g. +919847011223) scoped to tenant country defaults.
 */
function assertValidUsIfApplicable(e164: string): string {
  if (e164.startsWith('+1') && !/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(e164)) {
    throw new ValidationError('Invalid US phone number: area code and central office code must start with 2-9');
  }
  return e164;
}

export function normalizePhoneE164(raw: string, defaultCountryCode = 'IN'): string {
  const cleaned = raw.replace(/[\s\-().]/g, '');
  if (!cleaned) {
    throw new ValidationError('Phone number is required');
  }

  if (cleaned.startsWith('+')) {
    const digits = cleaned.slice(1);
    if (!/^[1-9]\d{7,14}$/.test(digits)) {
      throw new ValidationError('Invalid E.164 phone number format');
    }
    return assertValidUsIfApplicable(`+${digits}`);
  }

  if (cleaned.startsWith('00')) {
    const digits = cleaned.slice(2);
    if (!/^[1-9]\d{7,14}$/.test(digits)) {
      throw new ValidationError('Invalid international phone number format');
    }
    return assertValidUsIfApplicable(`+${digits}`);
  }

  const digitsOnly = cleaned.replace(/^0+/, '');
  if (defaultCountryCode === 'IN' && /^\d{10}$/.test(digitsOnly)) {
    return `+91${digitsOnly}`;
  }
  if (defaultCountryCode === 'US' && /^\d{10}$/.test(digitsOnly)) {
    return assertValidUsIfApplicable(`+1${digitsOnly}`);
  }

  if (/^[1-9]\d{7,14}$/.test(digitsOnly)) {
    return assertValidUsIfApplicable(`+${digitsOnly}`);
  }

  throw new ValidationError('Phone number must be valid E.164 or 10-digit local number');
}
