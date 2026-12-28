import { validatePatientInput } from "@/lib/patients/validation";
import { normalizeIndianPhone } from "@/lib/onboarding/validation";
import { isValidUuid } from "@/lib/rbac/invitations";
import type {
  PatientAccountLinkRelation,
  PatientContactRelation,
  PatientGender,
} from "@/lib/rbac/permissions";
import {
  addClinicCalendarDays,
  diffCalendarDaysInclusive,
  isValidIsoDate,
} from "@/lib/schedules/validation";

export const ONLINE_BOOKING_PRIVACY_NOTICE_VERSION =
  "2026-12-online-booking-v1";

export const MAX_PUBLIC_SLOTS_WINDOW_DAYS = 7;

export const PATIENT_ACCOUNT_LINK_RELATION_OPTIONS: ReadonlyArray<{
  value: PatientAccountLinkRelation;
  label: string;
}> = [
  { value: "self", label: "Self (myself)" },
  { value: "child", label: "Child" },
  { value: "parent", label: "Parent" },
  { value: "spouse", label: "Spouse" },
  { value: "sibling", label: "Sibling" },
  { value: "guardian", label: "Guardian" },
  { value: "other", label: "Other dependent" },
] as const;

export const ONLINE_BOOKING_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidPublicClinicSlug(slug: string | null | undefined): boolean {
  if (!slug) {
    return false;
  }
  const normalized = slug.trim().toLowerCase();
  return (
    normalized.length >= 2 &&
    normalized.length <= 80 &&
    ONLINE_BOOKING_SLUG_PATTERN.test(normalized)
  );
}

export function isValidPatientLinkRelation(
  value: unknown
): value is PatientAccountLinkRelation {
  return (
    typeof value === "string" &&
    PATIENT_ACCOUNT_LINK_RELATION_OPTIONS.some((opt) => opt.value === value)
  );
}

export function validatePublicSlotsWindow(params: {
  clinicToday: string;
  maxDays: number;
  startDate: string;
  endDate: string;
}): { ok: true; startDate: string; endDate: string } | { ok: false; message: string } {
  if (!isValidIsoDate(params.startDate) || !isValidIsoDate(params.endDate)) {
    return { ok: false, message: "Select valid calendar dates." };
  }
  if (params.startDate > params.endDate) {
    return { ok: false, message: "Start date must be on or before end date." };
  }
  if (params.startDate < params.clinicToday) {
    return { ok: false, message: "Cannot load slots in the past." };
  }
  const horizonEnd = addClinicCalendarDays(params.clinicToday, params.maxDays);
  if (params.endDate > horizonEnd) {
    return {
      ok: false,
      message: `Public online booking opens up to ${params.maxDays} days ahead (through ${horizonEnd}).`,
    };
  }
  const span = diffCalendarDaysInclusive(params.startDate, params.endDate);
  if (span < 1 || span > MAX_PUBLIC_SLOTS_WINDOW_DAYS) {
    return {
      ok: false,
      message: `Available slots can be loaded up to ${MAX_PUBLIC_SLOTS_WINDOW_DAYS} days at a time.`,
    };
  }
  return { ok: true, startDate: params.startDate, endDate: params.endDate };
}

export interface OnlineBookingNewPatientDraft {
  relationshipLabel: PatientAccountLinkRelation;
  fullName: string;
  ageMode: "none" | "dob" | "approx_age";
  dateOfBirth?: string | null;
  approximateAgeYears?: string | number | null;
  gender?: PatientGender | null;
  phone?: string | null;
  address?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  emergencyContactRelation?: PatientContactRelation | null;
}

export interface OnlineBookingSelectionFingerprint {
  actorUserId: string;
  clinicId: string;
  clinicDoctorId: string;
  startAt: string;
  expectedScheduleVersion: number;
  expectedConsultationFee: number;
  patientMode: "existing_link" | "new_patient";
  patientId: string | null;
  privacyNoticeVersion: string;
  privacyAcknowledged: boolean;
  newPatientSignature: string | null;
}

export function buildNewPatientSignature(params: {
  relationshipLabel: PatientAccountLinkRelation;
  fullName: string;
  dateOfBirth: string | null;
  approximateBirthYear: number | null;
  gender: PatientGender | null;
  phone: string | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  emergencyContactRelation: PatientContactRelation | null;
}): string {
  return JSON.stringify([
    params.relationshipLabel,
    params.fullName,
    params.dateOfBirth ?? "",
    params.approximateBirthYear ?? "",
    params.gender ?? "",
    params.phone ?? "",
    params.address ?? "",
    params.emergencyContactName ?? "",
    params.emergencyContactPhone ?? "",
    params.emergencyContactRelation ?? "",
  ]);
}

export function resolveOnlineBookingIdempotencyKey(params: {
  previousKey: string | null;
  previousSelection: OnlineBookingSelectionFingerprint | null;
  nextSelection: OnlineBookingSelectionFingerprint;
  forceRotate?: boolean;
  generateKey: () => string;
}): string {
  if (params.forceRotate || !params.previousKey || !params.previousSelection) {
    return params.generateKey();
  }
  const prev = params.previousSelection;
  const next = params.nextSelection;
  const unchanged =
    prev.actorUserId === next.actorUserId &&
    prev.clinicId === next.clinicId &&
    prev.clinicDoctorId === next.clinicDoctorId &&
    prev.startAt === next.startAt &&
    prev.expectedScheduleVersion === next.expectedScheduleVersion &&
    prev.expectedConsultationFee === next.expectedConsultationFee &&
    prev.patientMode === next.patientMode &&
    prev.patientId === next.patientId &&
    prev.privacyNoticeVersion === next.privacyNoticeVersion &&
    prev.privacyAcknowledged === next.privacyAcknowledged &&
    prev.newPatientSignature === next.newPatientSignature;

  return unchanged ? params.previousKey : params.generateKey();
}

export interface CreateOnlineAppointmentClientInput {
  clinicId: string;
  clinicDoctorId: string;
  startAt: string;
  expectedScheduleVersion: number;
  idempotencyKey: string;
  expectedConsultationFee: number;
  patientMode: "existing_link" | "new_patient";
  patientId?: string | null;
  newPatient?: OnlineBookingNewPatientDraft | null;
  privacyAcknowledged: boolean;
  privacyNoticeVersion?: string;
}

export interface ValidatedOnlineBookingInput {
  clinicId: string;
  clinicDoctorId: string;
  startAt: string;
  expectedScheduleVersion: number;
  idempotencyKey: string;
  expectedConsultationFee: number;
  patientMode: "existing_link" | "new_patient";
  patientId: string | null;
  newPatient: {
    relationshipLabel: PatientAccountLinkRelation;
    fullName: string;
    dateOfBirth: string | null;
    approximateBirthYear: number | null;
    gender: PatientGender | null;
    phone: string | null;
    address: string | null;
    emergencyContactName: string | null;
    emergencyContactPhone: string | null;
    emergencyContactRelation: PatientContactRelation | null;
  } | null;
  privacyAcknowledged: boolean;
  privacyNoticeVersion: string;
}

export function validateCreateOnlineAppointmentInput(
  input: CreateOnlineAppointmentClientInput,
  clinicTimezone = "Asia/Kolkata"
):
  | { ok: true; data: ValidatedOnlineBookingInput }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Clinic identifier is invalid.";
  }
  if (!isValidUuid(input.clinicDoctorId)) {
    fieldErrors.clinicDoctorId = "Select an eligible doctor.";
  }
  const parsedMs = Date.parse((input.startAt ?? "").trim());
  if (!Number.isFinite(parsedMs)) {
    fieldErrors.startAt = "Select an available consultation time slot.";
  }
  if (
    !Number.isInteger(input.expectedScheduleVersion) ||
    input.expectedScheduleVersion < 1
  ) {
    fieldErrors.expectedScheduleVersion =
      "Schedule snapshot changed. Refresh slots and try again.";
  }
  if (!isValidUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey = "Booking request token is invalid.";
  }

  const rawFee = Number(input.expectedConsultationFee);
  const roundedFee = Math.round(rawFee * 100) / 100;
  if (
    input.expectedConsultationFee === undefined ||
    input.expectedConsultationFee === null ||
    !Number.isFinite(rawFee) ||
    rawFee < 0 ||
    rawFee > 1_000_000 ||
    Math.abs(rawFee - roundedFee) > 1e-9
  ) {
    fieldErrors.expectedConsultationFee =
      "Confirm the displayed consultation fee before booking.";
  }

  const noticeVer =
    (input.privacyNoticeVersion ?? ONLINE_BOOKING_PRIVACY_NOTICE_VERSION).trim() ||
    ONLINE_BOOKING_PRIVACY_NOTICE_VERSION;

  if (!input.privacyAcknowledged) {
    fieldErrors.privacyAcknowledged =
      "Please acknowledge the clinic booking privacy notice before confirming.";
  }

  let validatedPatientId: string | null = null;
  let validatedNewPatient: ValidatedOnlineBookingInput["newPatient"] = null;

  if (input.patientMode === "existing_link") {
    if (!isValidUuid(input.patientId)) {
      fieldErrors.patientId = "Select a linked patient profile for this booking.";
    } else {
      validatedPatientId = input.patientId!.trim();
    }
  } else {
    const draft = input.newPatient;
    if (!draft) {
      fieldErrors.fullName = "Enter patient details for your first visit.";
    } else {
      if (!isValidPatientLinkRelation(draft.relationshipLabel)) {
        fieldErrors.relationshipLabel =
          "Select who this appointment is for (Self or Dependent).";
      }
      const patientCheck = validatePatientInput(
        {
          clinicId: input.clinicId,
          fullName: draft.fullName,
          ageMode: draft.ageMode,
          dateOfBirth: draft.dateOfBirth,
          approximateAgeYears: draft.approximateAgeYears,
          gender: draft.gender,
          phone: draft.phone,
          email: null,
          address: draft.address,
          emergencyContactName: draft.emergencyContactName,
          emergencyContactPhone: draft.emergencyContactPhone,
          emergencyContactRelation: draft.emergencyContactRelation,
        },
        clinicTimezone
      );
      if (!patientCheck.ok) {
        Object.assign(fieldErrors, patientCheck.fieldErrors);
      } else {
        validatedNewPatient = {
          relationshipLabel: draft.relationshipLabel,
          fullName: patientCheck.data.fullName,
          dateOfBirth: patientCheck.data.dateOfBirth,
          approximateBirthYear: patientCheck.data.approximateBirthYear,
          gender: patientCheck.data.gender,
          phone: patientCheck.data.phone,
          address: patientCheck.data.address,
          emergencyContactName: patientCheck.data.emergencyContactName,
          emergencyContactPhone: patientCheck.data.emergencyContactPhone,
          emergencyContactRelation: patientCheck.data.emergencyContactRelation,
        };
      }
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    const firstMsg =
      Object.values(fieldErrors)[0] ??
      "Please review the highlighted booking fields.";
    return { ok: false, message: firstMsg, fieldErrors };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      clinicDoctorId: input.clinicDoctorId.trim(),
      startAt: new Date(parsedMs).toISOString(),
      expectedScheduleVersion: input.expectedScheduleVersion,
      idempotencyKey: input.idempotencyKey.trim(),
      expectedConsultationFee: roundedFee,
      patientMode: input.patientMode,
      patientId: validatedPatientId,
      newPatient: validatedNewPatient,
      privacyAcknowledged: true,
      privacyNoticeVersion: noticeVer,
    },
  };
}

export const ONLINE_BOOKING_MIN_LEAD_OPTIONS = [
  0, 15, 30, 60, 120, 240, 1440,
] as const;

export interface UpdateClinicOnlineBookingSettingsInput {
  clinicId: string;
  onlineBookingEnabled: boolean;
  minLeadMinutes: number;
  maxDays: number;
  maxActivePerUser: number;
  publicBookingDisplayAddress?: string | null;
  publicBookingContactPhone?: string | null;
}

export function validateClinicOnlineBookingSettingsInput(
  input: UpdateClinicOnlineBookingSettingsInput
):
  | {
      ok: true;
      data: {
        clinicId: string;
        onlineBookingEnabled: boolean;
        minLeadMinutes: number;
        maxDays: number;
        maxActivePerUser: number;
        publicBookingDisplayAddress: string | null;
        publicBookingContactPhone: string | null;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }

  if (
    !Number.isInteger(input.minLeadMinutes) ||
    !(ONLINE_BOOKING_MIN_LEAD_OPTIONS as readonly number[]).includes(
      input.minLeadMinutes
    )
  ) {
    fieldErrors.minLeadMinutes =
      "Lead time must be 0, 15, 30, 60, 120, 240, or 1440 minutes.";
  }

  if (
    !Number.isInteger(input.maxDays) ||
    input.maxDays < 1 ||
    input.maxDays > 30
  ) {
    fieldErrors.maxDays =
      "Advance booking window must be between 1 and 30 calendar days.";
  }

  if (
    !Number.isInteger(input.maxActivePerUser) ||
    input.maxActivePerUser < 1 ||
    input.maxActivePerUser > 5
  ) {
    fieldErrors.maxActivePerUser =
      "Maximum active bookings per user must be between 1 and 5.";
  }

  let normalizedAddr: string | null = null;
  const rawAddr = (input.publicBookingDisplayAddress ?? "").trim();
  if (rawAddr) {
    if (
      rawAddr.length < 2 ||
      rawAddr.length > 300 ||
      /[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(rawAddr)
    ) {
      fieldErrors.publicBookingDisplayAddress =
        "Public booking display address must be between 2 and 300 valid characters.";
    } else {
      normalizedAddr = rawAddr;
    }
  }

  let normalizedPhone: string | null = null;
  const rawPhone = (input.publicBookingContactPhone ?? "").trim();
  if (rawPhone) {
    const p = normalizeIndianPhone(rawPhone);
    if (!p) {
      fieldErrors.publicBookingContactPhone =
        "Enter a valid 10-digit Indian phone number (e.g. 9876543210 or +91 9876543210).";
    } else {
      normalizedPhone = p;
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      fieldErrors,
      message:
        Object.values(fieldErrors)[0] ?? "Invalid online booking settings.",
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      onlineBookingEnabled: Boolean(input.onlineBookingEnabled),
      minLeadMinutes: input.minLeadMinutes,
      maxDays: input.maxDays,
      maxActivePerUser: input.maxActivePerUser,
      publicBookingDisplayAddress: normalizedAddr,
      publicBookingContactPhone: normalizedPhone,
    },
  };
}
