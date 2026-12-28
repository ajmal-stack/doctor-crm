import { isValidUuid } from "@/lib/rbac/invitations";
import type {
  AppointmentBookingSource,
  AppointmentStatus,
} from "@/lib/rbac/permissions";
import {
  diffCalendarDaysInclusive,
  isValidIsoDate,
} from "@/lib/schedules/validation";

export const MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS = 31;
export const DEFAULT_APPOINTMENT_DIRECTORY_WINDOW_DAYS = 7;
export const MAX_BOOKING_HORIZON_DAYS = 90;
export const APPOINTMENT_PAGE_SIZE_DEFAULT = 25;
export const APPOINTMENT_PAGE_SIZE_MAX = 50;

const VALID_APPOINTMENT_STATUSES: readonly AppointmentStatus[] = [
  "scheduled",
  "checked_in",
  "in_progress",
  "completed",
  "cancelled",
  "no_show",
];

const VALID_BOOKING_SOURCES: readonly AppointmentBookingSource[] = [
  "staff",
  "walk_in",
  "online",
];

export type StaffBookingSource = "staff" | "walk_in";

export interface CreateAppointmentInput {
  clinicId: string;
  patientId: string;
  clinicDoctorId: string;
  startAt: string;
  expectedScheduleVersion: number;
  idempotencyKey: string;
  expectedConsultationFee: number;
  bookingSource?: StaffBookingSource;
}

export interface ValidatedCreateAppointmentInput {
  clinicId: string;
  patientId: string;
  clinicDoctorId: string;
  startAt: string;
  expectedScheduleVersion: number;
  idempotencyKey: string;
  expectedConsultationFee: number;
  bookingSource: StaffBookingSource;
}

export interface AppointmentDirectoryFilterInput {
  clinicId: string;
  startDate?: string | null;
  endDate?: string | null;
  clinicDoctorId?: string | null;
  patientId?: string | null;
  status?: AppointmentStatus | null;
  bookingSource?: AppointmentBookingSource | null;
  cursorStartAt?: string | null;
  cursorId?: string | null;
  pageSize?: number;
}

export interface BookingSelectionFingerprint {
  clinicId: string;
  patientId: string;
  clinicDoctorId: string;
  startAt: string;
  expectedScheduleVersion: number;
  expectedConsultationFee: number;
  bookingSource?: AppointmentBookingSource;
}

export function isValidAppointmentStatus(
  value: unknown
): value is AppointmentStatus {
  return (
    typeof value === "string" &&
    (VALID_APPOINTMENT_STATUSES as readonly string[]).includes(value)
  );
}

export function isValidAppointmentBookingSource(
  value: unknown
): value is AppointmentBookingSource {
  return (
    typeof value === "string" &&
    (VALID_BOOKING_SOURCES as readonly string[]).includes(value)
  );
}

export function isValidStaffBookingSource(
  value: unknown
): value is StaffBookingSource {
  return value === "staff" || value === "walk_in";
}

export function isFiniteIsoTimestamp(value: string | null | undefined): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  const parsedMs = Date.parse(trimmed);
  return Number.isFinite(parsedMs);
}

/**
 * Pure helper managing client booking idempotency keys:
 * - Preserves the same key across ambiguous retry attempts when selection is unchanged
 * - Rotates ONLY when logical booking selection changes or staff explicitly reconfirms FEE_CHANGED
 */
export function resolveBookingIdempotencyKey(params: {
  previousKey: string | null;
  previousSelection: BookingSelectionFingerprint | null;
  nextSelection: BookingSelectionFingerprint;
  forceRotate?: boolean;
  generateKey: () => string;
}): string {
  if (params.forceRotate || !params.previousKey || !params.previousSelection) {
    return params.generateKey();
  }

  const unchanged =
    params.previousSelection.clinicId === params.nextSelection.clinicId &&
    params.previousSelection.patientId === params.nextSelection.patientId &&
    params.previousSelection.clinicDoctorId ===
      params.nextSelection.clinicDoctorId &&
    params.previousSelection.startAt === params.nextSelection.startAt &&
    params.previousSelection.expectedScheduleVersion ===
      params.nextSelection.expectedScheduleVersion &&
    params.previousSelection.expectedConsultationFee ===
      params.nextSelection.expectedConsultationFee &&
    (params.previousSelection.bookingSource ?? "staff") ===
      (params.nextSelection.bookingSource ?? "staff");

  return unchanged ? params.previousKey : params.generateKey();
}

export function validateCreateAppointmentInput(
  input: CreateAppointmentInput
):
  | { ok: true; data: ValidatedCreateAppointmentInput }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Select an active clinic workspace.";
  }
  if (!isValidUuid(input.patientId)) {
    fieldErrors.patientId = "Select an active registered patient.";
  }
  if (!isValidUuid(input.clinicDoctorId)) {
    fieldErrors.clinicDoctorId = "Select an active clinic doctor.";
  }
  if (!isFiniteIsoTimestamp(input.startAt)) {
    fieldErrors.startAt = "Select a valid available consultation slot.";
  }
  if (
    !Number.isInteger(input.expectedScheduleVersion) ||
    input.expectedScheduleVersion < 1
  ) {
    fieldErrors.expectedScheduleVersion =
      "Schedule revision metadata is missing or invalid. Refresh slots first.";
  }
  if (!isValidUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey =
      "Booking request identifier is invalid. Please retry.";
  }

  if (
    input.bookingSource !== undefined &&
    !isValidStaffBookingSource(input.bookingSource)
  ) {
    fieldErrors.bookingSource =
      "Clinic staff can only book using Staff Desk or Walk-In channels.";
  }

  let normalizedFee = 0;
  if (
    input.expectedConsultationFee === undefined ||
    input.expectedConsultationFee === null ||
    typeof input.expectedConsultationFee !== "number"
  ) {
    fieldErrors.expectedConsultationFee =
      "Confirmed consultation fee is required to book an appointment.";
  } else {
    const rawFee = Number(input.expectedConsultationFee);
    const roundedFee = Math.round(rawFee * 100) / 100;
    if (
      !Number.isFinite(rawFee) ||
      rawFee < 0 ||
      rawFee > 1_000_000 ||
      Math.abs(rawFee - roundedFee) > 1e-9
    ) {
      fieldErrors.expectedConsultationFee =
        "Consultation fee preview must be between 0.00 and 1,000,000.00 with at most 2 decimals.";
    } else {
      normalizedFee = roundedFee;
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    const firstMsg = Object.values(fieldErrors)[0] ?? "Invalid booking details.";
    return { ok: false, message: firstMsg, fieldErrors };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      patientId: input.patientId.trim(),
      clinicDoctorId: input.clinicDoctorId.trim(),
      startAt: new Date(input.startAt.trim()).toISOString(),
      expectedScheduleVersion: input.expectedScheduleVersion,
      idempotencyKey: input.idempotencyKey.trim(),
      expectedConsultationFee: normalizedFee,
      bookingSource: input.bookingSource ?? "staff",
    },
  };
}

export function validateAppointmentDirectoryFilterInput(
  input: AppointmentDirectoryFilterInput
):
  | {
      ok: true;
      data: {
        clinicId: string;
        startDate: string | null;
        endDate: string | null;
        clinicDoctorId: string | null;
        patientId: string | null;
        status: AppointmentStatus | null;
        bookingSource: AppointmentBookingSource | null;
        cursorStartAt: string | null;
        cursorId: string | null;
        pageSize: number;
      };
    }
  | { ok: false; message: string } {
  if (!isValidUuid(input.clinicId)) {
    return { ok: false, message: "Invalid clinic identifier." };
  }

  const startDate = input.startDate ? input.startDate.trim() : null;
  const endDate = input.endDate ? input.endDate.trim() : null;

  if (Boolean(startDate) !== Boolean(endDate)) {
    return {
      ok: false,
      message: "Provide both start date and end date together.",
    };
  }

  if (startDate && endDate) {
    if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
      return {
        ok: false,
        message: "Dates must use valid YYYY-MM-DD calendar format.",
      };
    }
    if (startDate > endDate) {
      return {
        ok: false,
        message: "Start date must be on or before end date.",
      };
    }
    const span = diffCalendarDaysInclusive(startDate, endDate);
    if (span < 1 || span > MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS) {
      return {
        ok: false,
        message: `Appointment directory queries are limited to ${MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS} days inclusive.`,
      };
    }
  }

  if (input.clinicDoctorId && !isValidUuid(input.clinicDoctorId)) {
    return { ok: false, message: "Invalid doctor filter identifier." };
  }

  if (input.patientId && !isValidUuid(input.patientId)) {
    return { ok: false, message: "Invalid patient filter identifier." };
  }

  if (input.status && !isValidAppointmentStatus(input.status)) {
    return { ok: false, message: "Invalid appointment status filter." };
  }

  if (
    input.bookingSource &&
    !isValidAppointmentBookingSource(input.bookingSource)
  ) {
    return { ok: false, message: "Invalid booking source filter." };
  }

  const hasCursorStart = Boolean(input.cursorStartAt);
  const hasCursorId = Boolean(input.cursorId);
  if (hasCursorStart !== hasCursorId) {
    return {
      ok: false,
      message: "Incomplete pagination cursor supplied.",
    };
  }

  if (
    hasCursorStart &&
    (!isFiniteIsoTimestamp(input.cursorStartAt) || !isValidUuid(input.cursorId))
  ) {
    return { ok: false, message: "Invalid pagination cursor supplied." };
  }

  const rawPageSize = input.pageSize ?? APPOINTMENT_PAGE_SIZE_DEFAULT;
  const pageSize = Math.min(
    Math.max(Math.trunc(rawPageSize), 1),
    APPOINTMENT_PAGE_SIZE_MAX
  );

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      startDate,
      endDate,
      clinicDoctorId: input.clinicDoctorId ? input.clinicDoctorId.trim() : null,
      patientId: input.patientId ? input.patientId.trim() : null,
      status: input.status ?? null,
      bookingSource: input.bookingSource ?? null,
      cursorStartAt: input.cursorStartAt
        ? new Date(input.cursorStartAt.trim()).toISOString()
        : null,
      cursorId: input.cursorId ? input.cursorId.trim() : null,
      pageSize,
    },
  };
}

export function formatCurrencyAmount(
  amount: number,
  currency = "INR"
): string {
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: currency || "INR",
      minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency || "INR"} ${amount.toFixed(2)}`;
  }
}

export function formatClinicDateLabel(
  isoDateOrTimestamp: string,
  clinicTimezone = "Asia/Kolkata"
): string {
  try {
    const d =
      isoDateOrTimestamp.length === 10
        ? new Date(`${isoDateOrTimestamp}T12:00:00Z`)
        : new Date(isoDateOrTimestamp);
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: clinicTimezone || "Asia/Kolkata",
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(d);
  } catch {
    return isoDateOrTimestamp;
  }
}

export function formatClinicTimeRange(
  startAtIso: string,
  endAtIso: string,
  clinicTimezone = "Asia/Kolkata"
): string {
  try {
    const fmt = new Intl.DateTimeFormat("en-IN", {
      timeZone: clinicTimezone || "Asia/Kolkata",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
    return `${fmt.format(new Date(startAtIso))} – ${fmt.format(new Date(endAtIso))}`;
  } catch {
    return `${startAtIso} – ${endAtIso}`;
  }
}

