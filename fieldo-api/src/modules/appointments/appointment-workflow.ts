import type { AppointmentStatus } from '@prisma/client';
import { ConflictError } from '../../foundation/errors/app-error.js';

const ALLOWED_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  REQUESTED: ['SLOT_PROPOSED', 'CONFIRMED', 'RESCHEDULE_REQUESTED', 'CANCELLED'],
  SLOT_PROPOSED: ['CONFIRMED', 'RESCHEDULE_REQUESTED', 'CANCELLED'],
  CONFIRMED: ['RESCHEDULE_REQUESTED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'],
  RESCHEDULE_REQUESTED: ['CONFIRMED', 'SLOT_PROPOSED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
  NO_SHOW: ['RESCHEDULE_REQUESTED', 'CANCELLED'],
};

export function assertAppointmentTransition(current: AppointmentStatus, target: AppointmentStatus): void {
  if (!ALLOWED_TRANSITIONS[current].includes(target)) {
    throw new ConflictError(
      `Cannot transition appointment from ${current} to ${target}`,
      'INVALID_APPOINTMENT_TRANSITION',
    );
  }
}
