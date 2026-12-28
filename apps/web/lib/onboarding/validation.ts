import { normalizeEmail, validateEmail } from "@/lib/auth/validation";

export const CLINIC_TYPE_VALUE = "single_doctor" as const;
export const CLINIC_TYPE_LABEL = "Single-doctor clinic";

export const APPOINTMENT_DURATION_OPTIONS = [10, 15, 20, 30] as const;
export type AppointmentDurationOption =
  (typeof APPOINTMENT_DURATION_OPTIONS)[number];

export const DEFAULT_APPOINTMENT_DURATION: AppointmentDurationOption = 15;
export const DEFAULT_CLINIC_TIMEZONE = "Asia/Kolkata";
export const DEFAULT_CLINIC_CURRENCY = "INR";
export const DEFAULT_ONLINE_BOOKING_ENABLED = false;

export const INDIAN_STATES_AND_UTS = [
  "Andaman and Nicobar Islands",
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chandigarh",
  "Chhattisgarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jammu and Kashmir",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Ladakh",
  "Lakshadweep",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Puducherry",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
] as const;

const RESERVED_CLINIC_SLUGS = new Set([
  "admin",
  "api",
  "app",
  "auth",
  "billing",
  "book",
  "booking",
  "callback",
  "clinic",
  "clinics",
  "confirm",
  "dashboard",
  "doctor",
  "doctors",
  "forgot-password",
  "health",
  "help",
  "invite",
  "login",
  "logout",
  "my-appointments",
  "onboarding",
  "patient",
  "patients",
  "platform",
  "post-auth",
  "privacy",
  "register",
  "reset-password",
  "settings",
  "signup",
  "support",
  "terms",
  "verify-email",
]);

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PIN_CODE_PATTERN = /^[1-9][0-9]{5}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface OnboardingFieldErrors {
  clinicName?: string;
  slug?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  appointmentDuration?: string;
}

export interface OnboardingFormInput {
  clinicName: string;
  slug: string;
  phone: string;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
  appointmentDuration: number;
  timezone?: string;
  currency?: string;
  idempotencyKey?: string;
}

export interface NormalizedOnboardingInput {
  clinicName: string;
  slug: string;
  phone: string;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  appointmentDuration: AppointmentDurationOption;
  timezone: typeof DEFAULT_CLINIC_TIMEZONE;
  currency: typeof DEFAULT_CLINIC_CURRENCY;
  onlineBookingEnabled: typeof DEFAULT_ONLINE_BOOKING_ENABLED;
  idempotencyKey: string | null;
}

function hasControlChars(value: string): boolean {
  return /[\u0000-\u001F\u007F]/.test(value);
}

export function normalizeClinicName(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function validateClinicName(value: string): string | null {
  const normalized = normalizeClinicName(value);
  if (!normalized) {
    return "Clinic name is required.";
  }
  if (hasControlChars(normalized)) {
    return "Clinic name contains invalid characters.";
  }
  if (normalized.length < 2) {
    return "Clinic name must be at least 2 characters.";
  }
  if (normalized.length > 160) {
    return "Clinic name must be 160 characters or fewer.";
  }
  return null;
}

export function normalizeClinicSlug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

export function generateClinicSlug(clinicName: string): string {
  const base = normalizeClinicSlug(clinicName);
  if (!base) {
    return "";
  }
  if (RESERVED_CLINIC_SLUGS.has(base)) {
    return `${base.slice(0, 72)}-clinic`;
  }
  if (base.length < 2) {
    return `${base}-clinic`;
  }
  return base;
}

export function buildCandidateSlugs(baseSlug: string): string[] {
  const cleanBase = normalizeClinicSlug(baseSlug) || "clinic";
  const prefix = cleanBase.slice(0, 72).replace(/-+$/g, "") || "clinic";
  return [2, 3, 4, 5].map((suffix) => `${prefix}-${suffix}`);
}

export function validateClinicSlug(value: string): string | null {
  const slug = value.trim().toLowerCase();
  if (!slug) {
    return "Workspace slug is required.";
  }
  if (slug.length < 2) {
    return "Workspace slug must be at least 2 characters.";
  }
  if (slug.length > 80) {
    return "Workspace slug must be 80 characters or fewer.";
  }
  if (!SLUG_PATTERN.test(slug)) {
    return "Use lowercase letters, numbers, and single hyphens only.";
  }
  if (RESERVED_CLINIC_SLUGS.has(slug)) {
    return "This workspace slug is reserved. Please choose another.";
  }
  return null;
}

export function normalizeIndianPhone(value: string): string | null {
  const compact = value.trim().replace(/[\s\-().]/g, "");
  if (!compact || !/^\+?\d+$/.test(compact)) {
    return null;
  }

  let digits = "";
  const mobileMatch = compact.match(/^(?:\+?91|0)?([6-9]\d{9})$/);
  if (mobileMatch?.[1]) {
    digits = mobileMatch[1];
  } else {
    const landlineMatch = compact.match(/^(?:\+?91|0)([1-9]\d{9})$/);
    if (landlineMatch?.[1]) {
      digits = landlineMatch[1];
    }
  }

  if (!digits || /^(\d)\1{9}$/.test(digits)) {
    return null;
  }

  return `+91${digits}`;
}

export function validateIndianPhone(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return "Clinic phone number is required.";
  }
  if (!normalizeIndianPhone(trimmed)) {
    return "Enter a valid 10-digit Indian phone number (e.g., 9876543210 or +91 9876543210).";
  }
  return null;
}

export function formatIndianPhoneForDisplay(phone: string | null | undefined): string {
  if (!phone) return "";
  const match = phone.match(/^\+91(\d{5})(\d{5})$/);
  if (match) {
    return `+91 ${match[1]} ${match[2]}`;
  }
  return phone;
}

export function normalizeOptionalText(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed.length > 0 ? trimmed : null;
}

export function validateOptionalClinicEmail(
  value: string | null | undefined
): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    return null;
  }
  return validateEmail(trimmed);
}

export function validateOptionalAddress(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (hasControlChars(trimmed)) {
    return "Street address contains invalid characters.";
  }
  if (trimmed.length > 250) {
    return "Street address must be 250 characters or fewer.";
  }
  return null;
}

export function validateOptionalCity(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (hasControlChars(trimmed)) {
    return "City contains invalid characters.";
  }
  if (trimmed.length > 100) {
    return "City must be 100 characters or fewer.";
  }
  return null;
}

export function validateOptionalState(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (hasControlChars(trimmed)) {
    return "State contains invalid characters.";
  }
  if (trimmed.length > 100) {
    return "State must be 100 characters or fewer.";
  }
  return null;
}

export function normalizePinCode(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function validateOptionalPinCode(
  value: string | null | undefined
): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    return null;
  }
  if (!PIN_CODE_PATTERN.test(trimmed)) {
    return "Enter a valid 6-digit Indian PIN code (e.g., 560001).";
  }
  return null;
}

export function validateAppointmentDuration(value: unknown): string | null {
  if (
    typeof value !== "number" ||
    !APPOINTMENT_DURATION_OPTIONS.includes(value as AppointmentDurationOption)
  ) {
    return "Choose a valid default appointment duration (10, 15, 20, or 30 minutes).";
  }
  return null;
}

export function getFirstErrorStep(errors: OnboardingFieldErrors): number {
  if (errors.clinicName || errors.slug) return 0;
  if (
    errors.phone ||
    errors.email ||
    errors.address ||
    errors.city ||
    errors.state ||
    errors.pincode
  ) {
    return 1;
  }
  if (errors.appointmentDuration) return 2;
  return 0;
}

export function validateOnboardingInput(input: OnboardingFormInput):
  | { ok: true; data: NormalizedOnboardingInput }
  | { ok: false; fieldErrors: OnboardingFieldErrors; step: number } {
  const fieldErrors: OnboardingFieldErrors = {};

  const clinicNameError = validateClinicName(input.clinicName ?? "");
  if (clinicNameError) fieldErrors.clinicName = clinicNameError;

  const slug = (input.slug ?? "").trim().toLowerCase();
  const slugError = validateClinicSlug(slug);
  if (slugError) fieldErrors.slug = slugError;

  const phoneError = validateIndianPhone(input.phone ?? "");
  if (phoneError) fieldErrors.phone = phoneError;

  const emailError = validateOptionalClinicEmail(input.email);
  if (emailError) fieldErrors.email = emailError;

  const addressError = validateOptionalAddress(input.address);
  if (addressError) fieldErrors.address = addressError;

  const cityError = validateOptionalCity(input.city);
  if (cityError) fieldErrors.city = cityError;

  const stateError = validateOptionalState(input.state);
  if (stateError) fieldErrors.state = stateError;

  const pincodeError = validateOptionalPinCode(input.pincode);
  if (pincodeError) fieldErrors.pincode = pincodeError;

  const durationError = validateAppointmentDuration(input.appointmentDuration);
  if (durationError) fieldErrors.appointmentDuration = durationError;

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      fieldErrors,
      step: getFirstErrorStep(fieldErrors),
    };
  }

  const normalizedPhone = normalizeIndianPhone(input.phone);
  if (!normalizedPhone) {
    return {
      ok: false,
      fieldErrors: {
        phone:
          "Enter a valid 10-digit Indian phone number (e.g., 9876543210 or +91 9876543210).",
      },
      step: 1,
    };
  }

  const normalizedEmail = normalizeOptionalText(input.email);
  const rawKey = typeof input.idempotencyKey === "string"
    ? input.idempotencyKey.trim()
    : "";

  return {
    ok: true,
    data: {
      clinicName: normalizeClinicName(input.clinicName),
      slug,
      phone: normalizedPhone,
      email: normalizedEmail ? normalizeEmail(normalizedEmail) : null,
      address: normalizeOptionalText(input.address),
      city: normalizeOptionalText(input.city),
      state: normalizeOptionalText(input.state),
      pincode: normalizePinCode(input.pincode),
      appointmentDuration: input.appointmentDuration as AppointmentDurationOption,
      timezone: DEFAULT_CLINIC_TIMEZONE,
      currency: DEFAULT_CLINIC_CURRENCY,
      onlineBookingEnabled: DEFAULT_ONLINE_BOOKING_ENABLED,
      idempotencyKey: UUID_PATTERN.test(rawKey) ? rawKey : null,
    },
  };
}
