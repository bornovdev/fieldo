import { ValidationError } from '../../foundation/errors/app-error.js';

/**
 * Normalizes phone input into E.164 format (e.g. +919847011223) scoped to tenant country defaults.
 */
export function normalizePhoneE164(raw: string, defaultCountryCode = 'IN'): string {
  const cleaned = raw.replace(/[\s\-().]/g, '');
  if (!cleaned) {
    throw new ValidationError('Phone number is required');
  }

  if (cleaned.startsWith('+')) {
    const digits = cleaned.slice(1);
    if (!/^\d{8,15}$/.test(digits)) {
      throw new ValidationError('Invalid E.164 phone number format');
    }
    return `+${digits}`;
  }

  if (cleaned.startsWith('00')) {
    const digits = cleaned.slice(2);
    if (!/^\d{8,15}$/.test(digits)) {
      throw new ValidationError('Invalid international phone number format');
    }
    return `+${digits}`;
  }

  const digitsOnly = cleaned.replace(/^0+/, '');
  if (defaultCountryCode === 'IN' && /^\d{10}$/.test(digitsOnly)) {
    return `+91${digitsOnly}`;
  }

  if (/^\d{8,15}$/.test(digitsOnly)) {
    return `+${digitsOnly}`;
  }

  throw new ValidationError('Phone number must be valid E.164 or 10-digit local number');
}
