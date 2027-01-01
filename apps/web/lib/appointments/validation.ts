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

export type AppointmentEventType =
  | "created"
  | "rescheduled"
  | "cancelled"
  | "checked_in"
  | "check_in_cancelled"
  | "marked_no_show"
  | "consultation_started"
  | "consultation_completed";

export type AppointmentChangeReasonCode =
  | "patient_request"
  | "patient_schedule_conflict"
  | "other_personal_reason"
  | "doctor_unavailable"
  | "clinic_holiday_or_closure"
  | "clinic_schedule_adjustment"
  | "booked_in_error"
  | "duplicate_booking"
  | "administrative_cancellation"
  | "patient_requested_via_desk";

export const ALL_APPOINTMENT_CHANGE_REASON_CODES: readonly AppointmentChangeReasonCode[] =
  [
    "patient_request",
    "patient_schedule_conflict",
    "other_personal_reason",
    "doctor_unavailable",
    "clinic_holiday_or_closure",
    "clinic_schedule_adjustment",
    "booked_in_error",
    "duplicate_booking",
    "administrative_cancellation",
    "patient_requested_via_desk",
  ] as const;

export const PATIENT_SELF_SERVICE_REASON_CODES: readonly AppointmentChangeReasonCode[] =
  [
    "patient_request",
    "patient_schedule_conflict",
    "other_personal_reason",
  ] as const;

const CHANGE_REASON_LABELS: Record<AppointmentChangeReasonCode, string> = {
  patient_request: "Patient personal request",
  patient_schedule_conflict: "Schedule conflict",
  other_personal_reason: "Other personal reason",
  doctor_unavailable: "Doctor unavailable",
  clinic_holiday_or_closure: "Clinic holiday or closure",
  clinic_schedule_adjustment: "Clinic schedule adjustment",
  booked_in_error: "Booked in error",
  duplicate_booking: "Duplicate booking",
  administrative_cancellation: "Administrative cancellation",
  patient_requested_via_desk: "Patient requested via clinic desk",
};

export const STAFF_CANCELLATION_REASON_OPTIONS: ReadonlyArray<{
  value: AppointmentChangeReasonCode;
  label: string;
}> = [
  {
    value: "patient_requested_via_desk",
    label: CHANGE_REASON_LABELS.patient_requested_via_desk,
  },
  {
    value: "doctor_unavailable",
    label: CHANGE_REASON_LABELS.doctor_unavailable,
  },
  {
    value: "clinic_holiday_or_closure",
    label: CHANGE_REASON_LABELS.clinic_holiday_or_closure,
  },
  {
    value: "booked_in_error",
    label: CHANGE_REASON_LABELS.booked_in_error,
  },
  {
    value: "duplicate_booking",
    label: CHANGE_REASON_LABELS.duplicate_booking,
  },
  {
    value: "administrative_cancellation",
    label: CHANGE_REASON_LABELS.administrative_cancellation,
  },
  {
    value: "patient_schedule_conflict",
    label: CHANGE_REASON_LABELS.patient_schedule_conflict,
  },
  {
    value: "other_personal_reason",
    label: CHANGE_REASON_LABELS.other_personal_reason,
  },
];

export const STAFF_RESCHEDULE_REASON_OPTIONS: ReadonlyArray<{
  value: AppointmentChangeReasonCode;
  label: string;
}> = [
  {
    value: "patient_requested_via_desk",
    label: CHANGE_REASON_LABELS.patient_requested_via_desk,
  },
  {
    value: "patient_schedule_conflict",
    label: CHANGE_REASON_LABELS.patient_schedule_conflict,
  },
  {
    value: "doctor_unavailable",
    label: CHANGE_REASON_LABELS.doctor_unavailable,
  },
  {
    value: "clinic_schedule_adjustment",
    label: CHANGE_REASON_LABELS.clinic_schedule_adjustment,
  },
  {
    value: "clinic_holiday_or_closure",
    label: CHANGE_REASON_LABELS.clinic_holiday_or_closure,
  },
  {
    value: "other_personal_reason",
    label: CHANGE_REASON_LABELS.other_personal_reason,
  },
];

export const PATIENT_SELF_SERVICE_REASON_OPTIONS: ReadonlyArray<{
  value: AppointmentChangeReasonCode;
  label: string;
}> = [
  { value: "patient_request", label: "Change of plans / personal request" },
  {
    value: "patient_schedule_conflict",
    label: "Schedule conflict at chosen time",
  },
  { value: "other_personal_reason", label: "Other reason" },
];

export function isValidAppointmentChangeReason(
  value: unknown
): value is AppointmentChangeReasonCode {
  return (
    typeof value === "string" &&
    (ALL_APPOINTMENT_CHANGE_REASON_CODES as readonly string[]).includes(value)
  );
}

export function isValidPatientSelfServiceReason(
  value: unknown
): value is AppointmentChangeReasonCode {
  return (
    typeof value === "string" &&
    (PATIENT_SELF_SERVICE_REASON_CODES as readonly string[]).includes(value)
  );
}

export function getAppointmentChangeReasonLabel(
  code: string | null | undefined
): string {
  if (!code) {
    return "Not specified";
  }
  if (code in CHANGE_REASON_LABELS) {
    return CHANGE_REASON_LABELS[code as AppointmentChangeReasonCode];
  }
  return code;
}

export const APPOINTMENT_POLICY_CUTOFF_OPTIONS: ReadonlyArray<{
  value: number;
  label: string;
}> = [
  { value: 0, label: "Until scheduled start (0 min)" },
  { value: 30, label: "30 minutes before start" },
  { value: 60, label: "1 hour before start" },
  { value: 120, label: "2 hours before start (Recommended)" },
  { value: 240, label: "4 hours before start" },
  { value: 360, label: "6 hours before start" },
  { value: 720, label: "12 hours before start" },
  { value: 1440, label: "24 hours before start" },
  { value: 2880, label: "48 hours before start" },
];

export const APPOINTMENT_POLICY_CUTOFF_VALUES = [
  0, 30, 60, 120, 240, 360, 720, 1440, 2880,
] as const;

export const APPOINTMENT_POLICY_MAX_RESCHEDULES_OPTIONS = [
  0, 1, 2, 3, 4, 5,
] as const;

export const ALLOWED_APPOINTMENT_DURATIONS = [10, 15, 20, 30] as const;

const LIFECYCLE_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidLifecycleUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && LIFECYCLE_UUID_PATTERN.test(value.trim());
}

export interface AppointmentMutationSelectionFingerprint {
  operationType: "cancel" | "reschedule";
  clinicId: string;
  appointmentId: string;
  expectedVersion: number;
  reasonCode: AppointmentChangeReasonCode;
  newStartAt?: string | null;
  expectedScheduleVersion?: number | null;
  expectedConsultationFee?: number | null;
  expectedDurationMinutes?: number | null;
}

/**
 * Reuse an existing mutation idempotency key for identical retries while generating
 * a fresh UUID whenever any part of the mutation payload changes.
 */
export function resolveAppointmentMutationIdempotencyKey(params: {
  currentKey: string | null | undefined;
  previousSignature: string | null | undefined;
  next: AppointmentMutationSelectionFingerprint;
}): { key: string; signature: string } {
  const nextSignature = JSON.stringify([
    params.next.operationType,
    params.next.clinicId,
    params.next.appointmentId,
    params.next.expectedVersion,
    params.next.reasonCode,
    params.next.newStartAt ?? null,
    params.next.expectedScheduleVersion ?? null,
    typeof params.next.expectedConsultationFee === "number"
      ? Number(params.next.expectedConsultationFee.toFixed(2))
      : null,
    params.next.expectedDurationMinutes ?? null,
  ]);

  if (
    isValidLifecycleUuid(params.currentKey) &&
    params.previousSignature === nextSignature
  ) {
    return {
      key: params.currentKey.trim().toLowerCase(),
      signature: nextSignature,
    };
  }

  return {
    key: globalThis.crypto.randomUUID(),
    signature: nextSignature,
  };
}

export function validateMarkAppointmentNoShowInput(input: {
  clinicId: string;
  appointmentId: string;
  expectedVersion: number;
  idempotencyKey: string;
}):
  | {
      ok: true;
      data: {
        clinicId: string;
        appointmentId: string;
        expectedVersion: number;
        idempotencyKey: string;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidLifecycleUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (!isValidLifecycleUuid(input.appointmentId)) {
    fieldErrors.appointmentId = "Invalid appointment identifier.";
  }
  if (!isValidLifecycleUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey = "Invalid mutation idempotency key.";
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    fieldErrors.expectedVersion = "A valid appointment version is required.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message: Object.values(fieldErrors)[0] ?? "Invalid no-show request.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      appointmentId: input.appointmentId.trim(),
      expectedVersion: input.expectedVersion,
      idempotencyKey: input.idempotencyKey.trim(),
    },
  };
}

export function validateCancelAppointmentInput(
  input: {
    clinicId: string;
    appointmentId: string;
    reasonCode: string;
    expectedVersion: number;
    idempotencyKey: string;
  },
  options?: { patientSelfServiceOnly?: boolean }
):
  | {
      ok: true;
      data: {
        clinicId: string;
        appointmentId: string;
        reasonCode: AppointmentChangeReasonCode;
        expectedVersion: number;
        idempotencyKey: string;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidLifecycleUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (!isValidLifecycleUuid(input.appointmentId)) {
    fieldErrors.appointmentId = "Invalid appointment identifier.";
  }
  if (!isValidLifecycleUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey = "Invalid mutation idempotency key.";
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    fieldErrors.expectedVersion = "A valid appointment version is required.";
  }

  const validReason = options?.patientSelfServiceOnly
    ? isValidPatientSelfServiceReason(input.reasonCode)
    : isValidAppointmentChangeReason(input.reasonCode);

  if (!validReason) {
    fieldErrors.reasonCode = "Select a valid cancellation reason.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ?? "Invalid cancellation request.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      appointmentId: input.appointmentId.trim(),
      reasonCode: input.reasonCode as AppointmentChangeReasonCode,
      expectedVersion: input.expectedVersion,
      idempotencyKey: input.idempotencyKey.trim(),
    },
  };
}

export function validateRescheduleAppointmentInput(
  input: {
    clinicId: string;
    appointmentId: string;
    newStartAt: string;
    expectedScheduleVersion: number;
    expectedConsultationFee: number;
    expectedDurationMinutes: number;
    reasonCode: string;
    expectedVersion: number;
    idempotencyKey: string;
  },
  options?: { patientSelfServiceOnly?: boolean }
):
  | {
      ok: true;
      data: {
        clinicId: string;
        appointmentId: string;
        newStartAt: string;
        expectedScheduleVersion: number;
        expectedConsultationFee: number;
        expectedDurationMinutes: number;
        reasonCode: AppointmentChangeReasonCode;
        expectedVersion: number;
        idempotencyKey: string;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidLifecycleUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (!isValidLifecycleUuid(input.appointmentId)) {
    fieldErrors.appointmentId = "Invalid appointment identifier.";
  }
  if (!isValidLifecycleUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey = "Invalid mutation idempotency key.";
  }
  if (!isFiniteIsoTimestamp(input.newStartAt)) {
    fieldErrors.newStartAt = "Choose a valid new consultation slot.";
  }
  if (
    !Number.isInteger(input.expectedScheduleVersion) ||
    input.expectedScheduleVersion < 1
  ) {
    fieldErrors.expectedScheduleVersion = "A valid schedule version is required.";
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    fieldErrors.expectedVersion = "A valid appointment version is required.";
  }
  if (
    !Number.isInteger(input.expectedDurationMinutes) ||
    !(ALLOWED_APPOINTMENT_DURATIONS as readonly number[]).includes(
      input.expectedDurationMinutes
    )
  ) {
    fieldErrors.expectedDurationMinutes =
      "Consultation duration must be 10, 15, 20, or 30 minutes.";
  }
  if (
    typeof input.expectedConsultationFee !== "number" ||
    !Number.isFinite(input.expectedConsultationFee) ||
    input.expectedConsultationFee < 0 ||
    input.expectedConsultationFee > 1000000 ||
    Math.round(input.expectedConsultationFee * 100) !==
      input.expectedConsultationFee * 100
  ) {
    fieldErrors.expectedConsultationFee =
      "Confirmed consultation fee must be a finite non-negative amount with up to 2 decimal places.";
  }

  const validReason = options?.patientSelfServiceOnly
    ? isValidPatientSelfServiceReason(input.reasonCode)
    : isValidAppointmentChangeReason(input.reasonCode);
  if (!validReason) {
    fieldErrors.reasonCode = "Select a valid reschedule reason.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ?? "Invalid reschedule request.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      appointmentId: input.appointmentId.trim(),
      newStartAt: new Date(input.newStartAt).toISOString(),
      expectedScheduleVersion: input.expectedScheduleVersion,
      expectedConsultationFee: Number(input.expectedConsultationFee.toFixed(2)),
      expectedDurationMinutes: input.expectedDurationMinutes,
      reasonCode: input.reasonCode as AppointmentChangeReasonCode,
      expectedVersion: input.expectedVersion,
      idempotencyKey: input.idempotencyKey.trim(),
    },
  };
}

export function validateUpdateClinicAppointmentPoliciesInput(input: {
  clinicId: string;
  allowPatientSelfCancellation: boolean;
  allowPatientSelfRescheduling: boolean;
  patientCancellationCutoffMinutes: number;
  patientRescheduleCutoffMinutes: number;
  maxPatientReschedulesPerAppointment: number;
  expectedPolicyVersion: number;
}):
  | {
      ok: true;
      data: {
        clinicId: string;
        allowPatientSelfCancellation: boolean;
        allowPatientSelfRescheduling: boolean;
        patientCancellationCutoffMinutes: number;
        patientRescheduleCutoffMinutes: number;
        maxPatientReschedulesPerAppointment: number;
        expectedPolicyVersion: number;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidLifecycleUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (typeof input.allowPatientSelfCancellation !== "boolean") {
    fieldErrors.allowPatientSelfCancellation = "Invalid cancellation toggle.";
  }
  if (typeof input.allowPatientSelfRescheduling !== "boolean") {
    fieldErrors.allowPatientSelfRescheduling = "Invalid reschedule toggle.";
  }
  if (
    !Number.isInteger(input.patientCancellationCutoffMinutes) ||
    !(APPOINTMENT_POLICY_CUTOFF_VALUES as readonly number[]).includes(
      input.patientCancellationCutoffMinutes
    )
  ) {
    fieldErrors.patientCancellationCutoffMinutes =
      "Select a supported cancellation notice window.";
  }
  if (
    !Number.isInteger(input.patientRescheduleCutoffMinutes) ||
    !(APPOINTMENT_POLICY_CUTOFF_VALUES as readonly number[]).includes(
      input.patientRescheduleCutoffMinutes
    )
  ) {
    fieldErrors.patientRescheduleCutoffMinutes =
      "Select a supported reschedule notice window.";
  }
  if (
    !Number.isInteger(input.maxPatientReschedulesPerAppointment) ||
    input.maxPatientReschedulesPerAppointment < 0 ||
    input.maxPatientReschedulesPerAppointment > 5
  ) {
    fieldErrors.maxPatientReschedulesPerAppointment =
      "Maximum patient reschedules must be between 0 and 5.";
  }
  if (
    !Number.isInteger(input.expectedPolicyVersion) ||
    input.expectedPolicyVersion < 1
  ) {
    fieldErrors.expectedPolicyVersion = "Invalid policy version.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ??
        "Invalid clinic appointment policy settings.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      allowPatientSelfCancellation: input.allowPatientSelfCancellation,
      allowPatientSelfRescheduling: input.allowPatientSelfRescheduling,
      patientCancellationCutoffMinutes: input.patientCancellationCutoffMinutes,
      patientRescheduleCutoffMinutes: input.patientRescheduleCutoffMinutes,
      maxPatientReschedulesPerAppointment:
        input.maxPatientReschedulesPerAppointment,
      expectedPolicyVersion: input.expectedPolicyVersion,
    },
  };
}

export function formatNoticeCutoffLabel(minutes: number): string {
  if (minutes <= 0) {
    return "any time before start";
  }
  if (minutes < 60) {
    return `${minutes} minutes before start`;
  }
  const hours = minutes / 60;
  return `${hours} ${hours === 1 ? "hour" : "hours"} before start`;
}

export function evaluatePatientSelfServiceEligibility(params: {
  status: string;
  startAtIso: string;
  nowMs: number;
  rescheduleCount: number;
  patientRescheduleCount: number;
  patientStatus: string;
  doctorStatus: string;
  doctorMemberStatus: string;
  doctorOnlineBookingEnabled: boolean;
  clinicOnlineBookingEnabled: boolean;
  allowPatientSelfCancellation: boolean;
  allowPatientSelfRescheduling: boolean;
  patientCancellationCutoffMinutes: number;
  patientRescheduleCutoffMinutes: number;
  maxPatientReschedulesPerAppointment: number;
}): {
  canCancel: boolean;
  cancelBlockReason: string | null;
  canReschedule: boolean;
  rescheduleBlockReason: string | null;
  reschedulesRemaining: number;
  cancellationDeadlineIso: string | null;
  rescheduleDeadlineIso: string | null;
} {
  const startMs = Date.parse(params.startAtIso);
  const reschedulesRemaining = Math.max(
    0,
    params.maxPatientReschedulesPerAppointment - params.patientRescheduleCount
  );

  if (params.status === "cancelled") {
    return {
      canCancel: false,
      cancelBlockReason: "Appointment is already cancelled.",
      canReschedule: false,
      rescheduleBlockReason: "Cancelled appointments cannot be rescheduled.",
      reschedulesRemaining,
      cancellationDeadlineIso: null,
      rescheduleDeadlineIso: null,
    };
  }

  if (params.status === "checked_in") {
    return {
      canCancel: false,
      cancelBlockReason:
        "You have already checked in at the clinic desk. Please contact the clinic desk to make changes.",
      canReschedule: false,
      rescheduleBlockReason:
        "Rescheduling is disabled after clinic check-in. Please contact the clinic desk.",
      reschedulesRemaining,
      cancellationDeadlineIso: null,
      rescheduleDeadlineIso: null,
    };
  }

  if (params.status === "no_show") {
    return {
      canCancel: false,
      cancelBlockReason: "Appointment was marked as no-show.",
      canReschedule: false,
      rescheduleBlockReason: "No-show appointments cannot be rescheduled.",
      reschedulesRemaining,
      cancellationDeadlineIso: null,
      rescheduleDeadlineIso: null,
    };
  }

  if (params.status !== "scheduled") {
    return {
      canCancel: false,
      cancelBlockReason: "Only scheduled appointments can be cancelled.",
      canReschedule: false,
      rescheduleBlockReason: "Only scheduled appointments can be rescheduled.",
      reschedulesRemaining,
      cancellationDeadlineIso: null,
      rescheduleDeadlineIso: null,
    };
  }

  if (!Number.isFinite(startMs) || startMs <= params.nowMs) {
    return {
      canCancel: false,
      cancelBlockReason: "Scheduled consultation start time has passed.",
      canReschedule: false,
      rescheduleBlockReason: "Scheduled consultation start time has passed.",
      reschedulesRemaining,
      cancellationDeadlineIso: null,
      rescheduleDeadlineIso: null,
    };
  }

  const cancelDeadlineMs =
    startMs - Math.max(0, params.patientCancellationCutoffMinutes) * 60_000;
  const reschedDeadlineMs =
    startMs - Math.max(0, params.patientRescheduleCutoffMinutes) * 60_000;

  let canCancel = true;
  let cancelBlockReason: string | null = null;
  if (!params.allowPatientSelfCancellation) {
    canCancel = false;
    cancelBlockReason =
      "Self-service cancellation is disabled by this clinic. Please contact the clinic desk.";
  } else if (params.nowMs > cancelDeadlineMs) {
    canCancel = false;
    cancelBlockReason = `Online cancellation window closed (${formatNoticeCutoffLabel(params.patientCancellationCutoffMinutes)}). Contact the clinic desk.`;
  }

  let canReschedule = true;
  let rescheduleBlockReason: string | null = null;
  if (!params.allowPatientSelfRescheduling) {
    canReschedule = false;
    rescheduleBlockReason =
      "Self-service rescheduling is disabled by this clinic. Please contact the clinic desk.";
  } else if (params.patientStatus !== "active") {
    canReschedule = false;
    rescheduleBlockReason =
      "Patient profile is inactive for rescheduling. Please contact the clinic desk.";
  } else if (!params.clinicOnlineBookingEnabled || !params.doctorOnlineBookingEnabled) {
    canReschedule = false;
    rescheduleBlockReason =
      "Online rescheduling is currently paused for this clinic or doctor. Please contact the clinic desk.";
  } else if (
    params.doctorStatus !== "active" ||
    params.doctorMemberStatus !== "active"
  ) {
    canReschedule = false;
    rescheduleBlockReason =
      "Doctor is currently unavailable for rescheduling. Please contact the clinic desk or cancel.";
  } else if (
    params.patientRescheduleCount >= params.maxPatientReschedulesPerAppointment
  ) {
    canReschedule = false;
    rescheduleBlockReason = `Online reschedule limit reached (${params.patientRescheduleCount}/${params.maxPatientReschedulesPerAppointment}). Please contact the clinic desk.`;
  } else if (params.rescheduleCount >= 100) {
    canReschedule = false;
    rescheduleBlockReason = "Maximum reschedule limit reached.";
  } else if (params.nowMs > reschedDeadlineMs) {
    canReschedule = false;
    rescheduleBlockReason = `Online reschedule window closed (${formatNoticeCutoffLabel(params.patientRescheduleCutoffMinutes)}). Contact the clinic desk.`;
  }

  return {
    canCancel,
    cancelBlockReason,
    canReschedule,
    rescheduleBlockReason,
    reschedulesRemaining,
    cancellationDeadlineIso: new Date(cancelDeadlineMs).toISOString(),
    rescheduleDeadlineIso: new Date(reschedDeadlineMs).toISOString(),
  };
}

