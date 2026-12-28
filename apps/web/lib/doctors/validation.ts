import { isValidUuid } from "@/lib/rbac/invitations";

export const DOCTOR_FEE_MIN = 0;
export const DOCTOR_FEE_MAX = 1_000_000;
export const DOCTOR_DURATION_OPTIONS = [10, 15, 20, 30] as const;
export const UNVERIFIED_CREDENTIAL_LABEL = "Self-reported — not verified";

export type DoctorDurationOption = (typeof DOCTOR_DURATION_OPTIONS)[number];

export interface DoctorProfileInput {
  professionalName: string;
  specialization: string;
  qualifications: string;
  registrationNumber?: string | null;
  registrationCouncil?: string | null;
  yearsOfExperience?: number | string | null;
  bio?: string | null;
}

export interface NormalizedDoctorProfileInput {
  professionalName: string;
  specialization: string;
  qualifications: string;
  registrationNumber: string | null;
  registrationCouncil: string | null;
  yearsOfExperience: number | null;
  bio: string | null;
}

export interface AssociateDoctorInput {
  clinicId: string;
  clinicMemberId: string;
  consultationFee: number | string;
  appointmentDuration: number | string;
  onlineBookingEnabled?: boolean;
}

export interface ClinicDoctorSettingsInput {
  clinicId: string;
  clinicDoctorId: string;
  consultationFee: number | string;
  appointmentDuration: number | string;
  onlineBookingEnabled?: boolean;
  expectedScheduleVersion?: number | null;
}

export type DoctorValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; fieldErrors: Record<string, string>; message: string };

const REGISTRATION_NUMBER_PATTERN = /^[A-Z0-9][A-Z0-9/-]{1,62}[A-Z0-9]$/;
const FINITE_TWO_DECIMAL_PATTERN = /^\d+(?:\.\d{1,2})?$/;

function hasControlChars(value: string, allowNewlinesAndTabs = false): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 127) {
      return true;
    }
    if (code >= 1 && code <= 31) {
      if (allowNewlinesAndTabs && (code === 9 || code === 10 || code === 13)) {
        continue;
      }
      return true;
    }
  }
  return false;
}

export function collapseDoctorWhitespace(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ");
}

export function normalizeRegistrationNumber(
  value: string | null | undefined
): string | null {
  const collapsed = (value ?? "").trim().replace(/\s+/g, "").toUpperCase();
  return collapsed.length > 0 ? collapsed : null;
}

export function parseDoctorConsultationFee(
  raw: number | string | null | undefined
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === "") {
    return {
      ok: false,
      error: "Consultation fee is required (minimum 0.00).",
    };
  }

  let normalizedStr: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      return {
        ok: false,
        error: "Consultation fee must be a valid finite amount.",
      };
    }
    normalizedStr = String(raw);
  } else if (typeof raw === "string") {
    normalizedStr = raw.trim();
  } else {
    return {
      ok: false,
      error: "Consultation fee must be a valid amount.",
    };
  }

  if (!FINITE_TWO_DECIMAL_PATTERN.test(normalizedStr)) {
    return {
      ok: false,
      error:
        "Enter a non-negative amount with at most 2 decimal places (e.g. 500 or 750.50).",
    };
  }

  const parsed = Number(normalizedStr);
  if (!Number.isFinite(parsed) || parsed < DOCTOR_FEE_MIN || parsed > DOCTOR_FEE_MAX) {
    return {
      ok: false,
      error: "Consultation fee must be between 0.00 and 1,000,000.00.",
    };
  }

  return { ok: true, value: Math.round(parsed * 100) / 100 };
}

export function parseDoctorAppointmentDuration(
  raw: number | string | null | undefined
): { ok: true; value: DoctorDurationOption } | { ok: false; error: string } {
  const num = typeof raw === "string" ? Number(raw.trim()) : raw;
  if (
    typeof num !== "number" ||
    !Number.isInteger(num) ||
    !(DOCTOR_DURATION_OPTIONS as readonly number[]).includes(num)
  ) {
    return {
      ok: false,
      error: "Appointment duration must be 10, 15, 20, or 30 minutes.",
    };
  }
  return { ok: true, value: num as DoctorDurationOption };
}

export function validateDoctorProfileInput(
  input: DoctorProfileInput
): DoctorValidationResult<NormalizedDoctorProfileInput> {
  const fieldErrors: Record<string, string> = {};

  const professionalName = collapseDoctorWhitespace(input.professionalName);
  const specialization = collapseDoctorWhitespace(input.specialization);
  const qualifications = collapseDoctorWhitespace(input.qualifications);
  const registrationNumber = normalizeRegistrationNumber(input.registrationNumber);
  const registrationCouncilRaw = collapseDoctorWhitespace(input.registrationCouncil);
  const registrationCouncil =
    registrationCouncilRaw.length > 0 ? registrationCouncilRaw : null;
  const bioTrimmed = (input.bio ?? "").trim();
  const bio = bioTrimmed.length > 0 ? bioTrimmed : null;

  if (
    professionalName.length < 2 ||
    professionalName.length > 120 ||
    hasControlChars(professionalName)
  ) {
    fieldErrors.professionalName =
      "Professional name must be between 2 and 120 characters.";
  }

  if (
    specialization.length < 2 ||
    specialization.length > 120 ||
    hasControlChars(specialization)
  ) {
    fieldErrors.specialization =
      "Specialization must be between 2 and 120 characters.";
  }

  if (
    qualifications.length < 2 ||
    qualifications.length > 240 ||
    hasControlChars(qualifications)
  ) {
    fieldErrors.qualifications =
      "Qualifications must be between 2 and 240 characters.";
  }

  if (Boolean(registrationNumber) !== Boolean(registrationCouncil)) {
    const pairMessage =
      "Provide both medical registration number and medical council together, or leave both blank.";
    if (!registrationNumber) {
      fieldErrors.registrationNumber = pairMessage;
    }
    if (!registrationCouncil) {
      fieldErrors.registrationCouncil = pairMessage;
    }
  } else {
    if (
      registrationNumber &&
      (registrationNumber.length < 3 ||
        registrationNumber.length > 64 ||
        !REGISTRATION_NUMBER_PATTERN.test(registrationNumber))
    ) {
      fieldErrors.registrationNumber =
        "Registration number must be 3 to 64 alphanumeric characters (hyphens or slashes permitted).";
    }
    if (
      registrationCouncil &&
      (registrationCouncil.length < 2 ||
        registrationCouncil.length > 120 ||
        hasControlChars(registrationCouncil))
    ) {
      fieldErrors.registrationCouncil =
        "Medical council name must be between 2 and 120 characters.";
    }
  }

  let yearsOfExperience: number | null = null;
  if (
    input.yearsOfExperience !== undefined &&
    input.yearsOfExperience !== null &&
    String(input.yearsOfExperience).trim() !== ""
  ) {
    const parsedExp =
      typeof input.yearsOfExperience === "number"
        ? input.yearsOfExperience
        : Number(String(input.yearsOfExperience).trim());
    if (
      !Number.isInteger(parsedExp) ||
      parsedExp < 0 ||
      parsedExp > 80
    ) {
      fieldErrors.yearsOfExperience =
        "Years of experience must be a whole number between 0 and 80.";
    } else {
      yearsOfExperience = parsedExp;
    }
  }

  if (bio && (bio.length > 1500 || hasControlChars(bio, true))) {
    fieldErrors.bio =
      "Professional biography must be 1,500 characters or fewer.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      fieldErrors,
      message: "Please review the highlighted doctor profile fields.",
    };
  }

  return {
    ok: true,
    data: {
      professionalName,
      specialization,
      qualifications,
      registrationNumber,
      registrationCouncil,
      yearsOfExperience,
      bio,
    },
  };
}

export function validateAssociateDoctorInput(input: AssociateDoctorInput): DoctorValidationResult<{
  clinicId: string;
  clinicMemberId: string;
  consultationFee: number;
  appointmentDuration: DoctorDurationOption;
  onlineBookingEnabled: boolean;
}> {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (!isValidUuid(input.clinicMemberId)) {
    fieldErrors.clinicMemberId = "Select an eligible clinic member.";
  }

  const feeResult = parseDoctorConsultationFee(input.consultationFee);
  if (!feeResult.ok) {
    fieldErrors.consultationFee = feeResult.error;
  }

  const durationResult = parseDoctorAppointmentDuration(
    input.appointmentDuration
  );
  if (!durationResult.ok) {
    fieldErrors.appointmentDuration = durationResult.error;
  }

  if (
    input.onlineBookingEnabled !== undefined &&
    typeof input.onlineBookingEnabled !== "boolean"
  ) {
    fieldErrors.onlineBookingEnabled =
      "Online booking setting must be true or false.";
  }

  if (Object.keys(fieldErrors).length > 0 || !feeResult.ok || !durationResult.ok) {
    return {
      ok: false,
      fieldErrors,
      message: "Please review the clinic association details.",
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId,
      clinicMemberId: input.clinicMemberId,
      consultationFee: feeResult.value,
      appointmentDuration: durationResult.value,
      onlineBookingEnabled: Boolean(input.onlineBookingEnabled ?? false),
    },
  };
}

export function validateClinicDoctorSettingsInput(
  input: ClinicDoctorSettingsInput
): DoctorValidationResult<{
  clinicId: string;
  clinicDoctorId: string;
  consultationFee: number;
  appointmentDuration: DoctorDurationOption;
  onlineBookingEnabled: boolean;
  expectedScheduleVersion: number | null;
}> {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (!isValidUuid(input.clinicDoctorId)) {
    fieldErrors.clinicDoctorId = "Invalid clinic doctor association identifier.";
  }

  const feeResult = parseDoctorConsultationFee(input.consultationFee);
  if (!feeResult.ok) {
    fieldErrors.consultationFee = feeResult.error;
  }

  const durationResult = parseDoctorAppointmentDuration(
    input.appointmentDuration
  );
  if (!durationResult.ok) {
    fieldErrors.appointmentDuration = durationResult.error;
  }

  if (
    input.onlineBookingEnabled !== undefined &&
    typeof input.onlineBookingEnabled !== "boolean"
  ) {
    fieldErrors.onlineBookingEnabled =
      "Online booking setting must be true or false.";
  }

  let normalizedExpectedVersion: number | null = null;
  if (
    input.expectedScheduleVersion !== undefined &&
    input.expectedScheduleVersion !== null
  ) {
    const ver = Number(input.expectedScheduleVersion);
    if (!Number.isInteger(ver) || ver < 1) {
      fieldErrors.expectedScheduleVersion = "Invalid schedule version.";
    } else {
      normalizedExpectedVersion = ver;
    }
  }

  if (Object.keys(fieldErrors).length > 0 || !feeResult.ok || !durationResult.ok) {
    return {
      ok: false,
      fieldErrors,
      message: "Please review the consultation fee and duration settings.",
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId,
      clinicDoctorId: input.clinicDoctorId,
      consultationFee: feeResult.value,
      appointmentDuration: durationResult.value,
      onlineBookingEnabled: Boolean(input.onlineBookingEnabled ?? false),
      expectedScheduleVersion: normalizedExpectedVersion,
    },
  };
}

export function formatDoctorFee(
  amount: number,
  currency: string | null | undefined
): string {
  const code = (currency ?? "INR").trim().toUpperCase() || "INR";
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${code} ${amount.toFixed(2)}`;
  }
}
