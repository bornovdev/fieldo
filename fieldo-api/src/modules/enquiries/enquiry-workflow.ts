import type { EnquiryStatus } from '@prisma/client';
import { ConflictError } from '../../foundation/errors/app-error.js';

const ALLOWED_TRANSITIONS: Record<EnquiryStatus, EnquiryStatus[]> = {
  NEW: ['IN_PROGRESS', 'AWAITING_CUSTOMER', 'INSPECTION_REQUIRED', 'QUOTATION_IN_PROGRESS', 'CLOSED_LOST', 'CANCELLED'],
  IN_PROGRESS: ['AWAITING_CUSTOMER', 'INSPECTION_REQUIRED', 'QUOTATION_IN_PROGRESS', 'CONVERTED', 'CLOSED_LOST', 'CANCELLED'],
  AWAITING_CUSTOMER: ['IN_PROGRESS', 'INSPECTION_REQUIRED', 'QUOTATION_IN_PROGRESS', 'CLOSED_LOST', 'CANCELLED'],
  INSPECTION_REQUIRED: ['QUOTATION_IN_PROGRESS', 'CONVERTED', 'CLOSED_LOST', 'CANCELLED'],
  QUOTATION_IN_PROGRESS: ['CONVERTED', 'CLOSED_LOST', 'CANCELLED'],
  CONVERTED: [],
  CLOSED_LOST: [],
  CANCELLED: [],
};

export function assertEnquiryTransition(current: EnquiryStatus, target: EnquiryStatus): void {
  if (!ALLOWED_TRANSITIONS[current].includes(target)) {
    throw new ConflictError(
      `Cannot transition enquiry from ${current} to ${target}`,
      'INVALID_ENQUIRY_TRANSITION',
    );
  }
}
