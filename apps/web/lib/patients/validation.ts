import { normalizeEmail, validateEmail } from "@/lib/auth/validation";
import { normalizeIndianPhone } from "@/lib/onboarding/validation";
import { isValidUuid } from "@/lib/rbac/invitations";
import type {
  PatientContactRelation,
  PatientGender,
} from "@/lib/rbac/permissions";

export const PATIENT_PAGE_SIZE_DEFAULT = 20;
export const PATIENT_PAGE_SIZE_MAX = 50;
export const PATIENT_MIN_BIRTH_YEAR = 1900;
export const PATIENT_SEARCH_MAX_LENGTH = 120;

export type PatientAgeMode = "none" | "dob" | "approx_age";

export const PATIENT_GENDER_OPTIONS: ReadonlyArray<{
  value: PatientGender;
  label: string;
}> = [
  { value: "female", label: "Female" },
  { value: "male", label: "Male" },
  { value: "other", label: "Other" },
  { value: "prefer_not_to_say", label: "Prefer not to say" },
] as const;

export const PATIENT_RELATION_OPTIONS: ReadonlyArray<{
  value: PatientContactRelation;
  label: string;
}> = [
  { value: "parent", label: "Parent" },
  { value: "guardian", label: "Guardian" },
  { value: "spouse", label: "Spouse" },
  { value: "child", label: "Child" },
  { value: "sibling", label: "Sibling" },
  { value: "other", label: "Other" },
] as const;

export interface PatientFormInput {
  clinicId: string;
  fullName: string;
  ageMode: PatientAgeMode;
  dateOfBirth?: string | null;
  approximateAgeYears?: string | number | null;
  gender?: PatientGender | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  emergencyContactRelation?: PatientContactRelation | null;
}

export interface NormalizedPatientInput {
  clinicId: string;
  fullName: string;
  dateOfBirth: string | null;
  approximateBirthYear: number | null;
  gender: PatientGender | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  emergencyContactRelation: PatientContactRelation | null;
}

export type PatientValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; fieldErrors: Record<string, string>; message: string };

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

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

export function collapsePatientWhitespace(
  value: string | null | undefined
): string {
  return (value ?? "").trim().replace(/\s+/g, " ");
}

export function getClinicTodayParts(
  clinicTimezone: string | null | undefined
): { todayIso: string; year: number; month: number; day: number } {
  const tz = (clinicTimezone ?? "Asia/Kolkata").trim() || "Asia/Kolkata";
  let formatted = "";
  try {
    formatted = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    formatted = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  }
  const match = formatted.match(ISO_DATE_PATTERN);
  if (!match) {
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth() + 1;
    const d = now.getUTCDate();
    return {
      todayIso: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
      year: y,
      month: m,
      day: d,
    };
  }
  return {
    todayIso: formatted,
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

function isValidIsoCalendarDate(value: string): boolean {
  const match = value.match(ISO_DATE_PATTERN);
  if (!match) {
    return false;
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function formatPatientAgeSummary(
  dateOfBirth: string | null | undefined,
  approximateBirthYear: number | null | undefined,
  clinicTimezone: string | null | undefined = "Asia/Kolkata"
): { label: string; isApproximate: boolean } | null {
  const { year: curYear, month: curMonth, day: curDay } =
    getClinicTodayParts(clinicTimezone);

  if (dateOfBirth && isValidIsoCalendarDate(dateOfBirth)) {
    const match = dateOfBirth.match(ISO_DATE_PATTERN);
    if (match) {
      const birthYear = Number(match[1]);
      const birthMonth = Number(match[2]);
      const birthDay = Number(match[3]);
      let years = curYear - birthYear;
      if (
        curMonth < birthMonth ||
        (curMonth === birthMonth && curDay < birthDay)
      ) {
        years -= 1;
      }
      if (years < 0) {
        return { label: "0 yrs", isApproximate: false };
      }
      if (years === 0) {
        let months = (curYear - birthYear) * 12 + (curMonth - birthMonth);
        if (curDay < birthDay) {
          months -= 1;
        }
        months = Math.max(0, months);
        return {
          label: months === 1 ? "1 month" : `${months} months`,
          isApproximate: false,
        };
      }
      return {
        label: years === 1 ? "1 yr" : `${years} yrs`,
        isApproximate: false,
      };
    }
  }

  if (
    approximateBirthYear !== null &&
    approximateBirthYear !== undefined &&
    Number.isInteger(approximateBirthYear)
  ) {
    const years = Math.max(0, curYear - approximateBirthYear);
    return {
      label: `~${years} ${years === 1 ? "yr" : "yrs"} (approx.)`,
      isApproximate: true,
    };
  }

  return null;
}

export function validatePatientInput(
  input: PatientFormInput,
  clinicTimezone: string | null | undefined = "Asia/Kolkata"
): PatientValidationResult<NormalizedPatientInput> {
  const fieldErrors: Record<string, string> = {};
  const { todayIso, year: clinicYear } = getClinicTodayParts(clinicTimezone);

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }

  const fullName = collapsePatientWhitespace(input.fullName);
  if (fullName.length < 1 || fullName.length > 120 || hasControlChars(fullName)) {
    fieldErrors.fullName =
      "Patient full name must be between 1 and 120 valid characters.";
  }

  let dateOfBirth: string | null = null;
  let approximateBirthYear: number | null = null;

  if (input.ageMode === "dob") {
    const rawDob = (input.dateOfBirth ?? "").trim();
    if (!rawDob) {
      fieldErrors.dateOfBirth =
        "Enter the date of birth or switch to approximate age / unknown.";
    } else if (!isValidIsoCalendarDate(rawDob)) {
      fieldErrors.dateOfBirth = "Enter a valid calendar date (YYYY-MM-DD).";
    } else if (rawDob < `${PATIENT_MIN_BIRTH_YEAR}-01-01` || rawDob > todayIso) {
      fieldErrors.dateOfBirth = `Date of birth must be between ${PATIENT_MIN_BIRTH_YEAR}-01-01 and ${todayIso}.`;
    } else {
      dateOfBirth = rawDob;
    }
  } else if (input.ageMode === "approx_age") {
    const rawAge =
      input.approximateAgeYears === null || input.approximateAgeYears === undefined
        ? ""
        : String(input.approximateAgeYears).trim();
    const maxAllowedAge = Math.max(0, clinicYear - PATIENT_MIN_BIRTH_YEAR);
    if (!rawAge || !/^\d{1,3}$/.test(rawAge)) {
      fieldErrors.approximateAgeYears = `Enter a whole number between 0 and ${maxAllowedAge}.`;
    } else {
      const ageNum = Number(rawAge);
      if (!Number.isInteger(ageNum) || ageNum < 0 || ageNum > maxAllowedAge) {
        fieldErrors.approximateAgeYears = `Approximate age must be between 0 and ${maxAllowedAge} years.`;
      } else {
        approximateBirthYear = clinicYear - ageNum;
      }
    }
  }

  let gender: PatientGender | null = null;
  if (input.gender) {
    if (
      !PATIENT_GENDER_OPTIONS.some((opt) => opt.value === input.gender)
    ) {
      fieldErrors.gender = "Select a valid gender option.";
    } else {
      gender = input.gender;
    }
  }

  let phone: string | null = null;
  const rawPhone = (input.phone ?? "").trim();
  if (rawPhone) {
    const normalizedPhone = normalizeIndianPhone(rawPhone);
    if (!normalizedPhone) {
      fieldErrors.phone =
        "Enter a valid 10-digit Indian phone number (e.g. 9876543210 or +91 9876543210).";
    } else {
      phone = normalizedPhone;
    }
  }

  let email: string | null = null;
  const rawEmail = (input.email ?? "").trim();
  if (rawEmail) {
    const emailErr = validateEmail(rawEmail);
    if (emailErr) {
      fieldErrors.email = emailErr;
    } else {
      email = normalizeEmail(rawEmail);
    }
  }

  let address: string | null = null;
  const rawAddress = (input.address ?? "").trim();
  if (rawAddress) {
    if (rawAddress.length > 300 || hasControlChars(rawAddress, true)) {
      fieldErrors.address = "Address must be 300 characters or fewer.";
    } else {
      address = rawAddress;
    }
  }

  let emergencyContactName: string | null = null;
  const emergName = collapsePatientWhitespace(input.emergencyContactName);
  if (emergName) {
    if (emergName.length > 120 || hasControlChars(emergName)) {
      fieldErrors.emergencyContactName =
        "Emergency or guardian contact name must be 120 characters or fewer.";
    } else {
      emergencyContactName = emergName;
    }
  }

  let emergencyContactPhone: string | null = null;
  const rawEmergPhone = (input.emergencyContactPhone ?? "").trim();
  if (rawEmergPhone) {
    const normEmerg = normalizeIndianPhone(rawEmergPhone);
    if (!normEmerg) {
      fieldErrors.emergencyContactPhone =
        "Enter a valid 10-digit Indian phone number for the emergency contact.";
    } else {
      emergencyContactPhone = normEmerg;
    }
  }

  let emergencyContactRelation: PatientContactRelation | null = null;
  if (input.emergencyContactRelation) {
    if (
      !PATIENT_RELATION_OPTIONS.some(
        (opt) => opt.value === input.emergencyContactRelation
      )
    ) {
      fieldErrors.emergencyContactRelation = "Select a valid contact relation.";
    } else if (!emergencyContactName && !emergencyContactPhone) {
      fieldErrors.emergencyContactRelation =
        "Enter an emergency contact name or phone number when specifying relation.";
    } else {
      emergencyContactRelation = input.emergencyContactRelation;
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      fieldErrors,
      message: "Please review the highlighted patient details.",
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId,
      fullName,
      dateOfBirth,
      approximateBirthYear,
      gender,
      phone,
      email,
      address,
      emergencyContactName,
      emergencyContactPhone,
      emergencyContactRelation,
    },
  };
}
