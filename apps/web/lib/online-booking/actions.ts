"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import type { Json } from "@doctor-crm/database";
import {
  getClinicAccessContext,
  getCurrentUser,
  INVITE_CONTEXT_COOKIE,
  RECOVERY_FLOW_COOKIE,
} from "@/lib/auth/guards";
import { validateEmail, normalizeEmail } from "@/lib/auth/validation";
import {
  hasClinicPermission,
  type AppointmentBookingSource,
  type AppointmentStatus,
} from "@/lib/rbac/permissions";
import {
  isRateLimitedError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import { createClient } from "@/lib/supabase/server";
import {
  loadMyOnlineBookingPatients,
  loadPublicDoctorAvailableSlots,
  type OnlineLinkedPatientItem,
  type PublicAvailableSlotItem,
} from "./data";
import {
  type CreateOnlineAppointmentClientInput,
  isValidPublicClinicSlug,
  validateClinicOnlineBookingSettingsInput,
  validateCreateOnlineAppointmentInput,
} from "./validation";

function isOtpRateLimitError(error: {
  code?: string;
  status?: number;
  message?: string;
}): boolean {
  const msg = (error.message ?? "").toLowerCase();
  return (
    error.status === 429 ||
    error.code === "over_email_send_rate_limit" ||
    error.code === "over_request_rate_limit" ||
    msg.includes("rate limit") ||
    msg.includes("too many requests") ||
    msg.includes("security purposes")
  );
}

export interface PatientOtpActionResult<T = undefined> {
  ok: boolean;
  code?:
    | "VALIDATION_ERROR"
    | "RATE_LIMITED"
    | "SMTP_RESTRICTED"
    | "INVALID_OTP"
    | "FAILED";
  message?: string;
  data?: T;
}

export async function sendPatientBookingOtpAction(input: {
  email: string;
  clinicSlug: string;
  captchaToken?: string | null;
}): Promise<PatientOtpActionResult<{ email: string }>> {
  const email = normalizeEmail(input.email ?? "");
  const emailError = validateEmail(email);
  if (emailError) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: emailError,
    };
  }

  if (!isValidPublicClinicSlug(input.clinicSlug)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic booking link.",
    };
  }

  const supabase = await createClient();
  const cleanCaptcha =
    typeof input.captchaToken === "string" && input.captchaToken.trim()
      ? input.captchaToken.trim()
      : undefined;

  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: true,
      captchaToken: cleanCaptcha,
    },
  });

  if (error) {
    if (isOtpRateLimitError(error)) {
      return {
        ok: false,
        code: "RATE_LIMITED",
        message:
          "Too many verification code requests. Please wait a minute before requesting another code.",
      };
    }

    if (error.code === "email_address_not_authorized") {
      return {
        ok: false,
        code: "SMTP_RESTRICTED",
        message:
          "Verification emails cannot be delivered externally while custom SMTP DNS verification is pending.",
      };
    }

    if (
      error.code === "captcha_failed" ||
      error.message.toLowerCase().includes("captcha")
    ) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Human verification failed. Please retry the check and request a new code.",
      };
    }

    return {
      ok: false,
      code: "FAILED",
      message:
        "Unable to send verification code right now. Verify your email address and try again.",
    };
  }

  return {
    ok: true,
    message:
      "If email delivery is available for your address, a 6-digit verification code has been sent.",
    data: { email },
  };
}

export async function verifyPatientBookingOtpAction(input: {
  email: string;
  token: string;
  clinicSlug: string;
}): Promise<
  PatientOtpActionResult<{
    userId: string;
    verifiedEmail: string;
    accountType: string;
    isPatientOnly: boolean;
  }>
> {
  const email = normalizeEmail(input.email ?? "");
  const emailError = validateEmail(email);
  if (emailError) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: emailError,
    };
  }

  const token = (input.token ?? "").trim();
  if (!/^\d{6,8}$/.test(token)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Enter the 6-digit numeric verification code sent to your email.",
    };
  }

  const cleanSlug = (input.clinicSlug ?? "").trim().toLowerCase();
  if (!isValidPublicClinicSlug(cleanSlug)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic booking page.",
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({
    email,
    token,
    type: "email",
  });

  if (error || !data.user) {
    if (error && isOtpRateLimitError(error)) {
      return {
        ok: false,
        code: "RATE_LIMITED",
        message:
          "Too many verification attempts. Please wait before trying again.",
      };
    }
    return {
      ok: false,
      code: "INVALID_OTP",
      message:
        "Verification code is invalid or expired. Request a new code and try again.",
    };
  }

  const { data: enrollData } = await supabase.rpc(
    "enroll_patient_portal_account"
  );
  const enrollPayload =
    enrollData &&
    typeof enrollData === "object" &&
    !Array.isArray(enrollData) &&
    "data" in enrollData &&
    enrollData.data &&
    typeof enrollData.data === "object"
      ? (enrollData.data as Record<string, unknown>)
      : null;

  revalidatePath(`/book/${cleanSlug}`);

  return {
    ok: true,
    message: "Email verified for this appointment session.",
    data: {
      userId: data.user.id,
      verifiedEmail: normalizeEmail(data.user.email ?? email),
      accountType:
        typeof enrollPayload?.account_type === "string"
          ? enrollPayload.account_type
          : "patient_only",
      isPatientOnly: Boolean(enrollPayload?.is_patient_only ?? true),
    },
  };
}

export async function signOutPatientPortalAction(clinicSlug?: string | null) {
  const supabase = await createClient();
  await supabase.auth.signOut();

  const cookieStore = await cookies();
  cookieStore.delete(RECOVERY_FLOW_COOKIE);
  cookieStore.delete(INVITE_CONTEXT_COOKIE);

  if (clinicSlug && isValidPublicClinicSlug(clinicSlug)) {
    revalidatePath(`/book/${clinicSlug.trim().toLowerCase()}`);
  }
  revalidatePath("/", "layout");

  return { ok: true };
}

export async function fetchPublicDoctorSlotsAction(input: {
  clinicSlug: string;
  clinicDoctorId: string;
  clinicToday: string;
  maxDays: number;
  startDate: string;
  endDate: string;
}): Promise<
  | { ok: true; data: PublicAvailableSlotItem[] }
  | {
      ok: false;
      code: "UNAVAILABLE" | "VALIDATION_ERROR" | "RATE_LIMITED" | "FAILED";
      message: string;
      retryAfterSeconds?: number;
    }
> {
  const supabase = await createClient();
  return loadPublicDoctorAvailableSlots(supabase, input);
}

export async function fetchMyOnlineBookingPatientsAction(clinicId: string): Promise<
  | {
      ok: true;
      data: {
        patients: OnlineLinkedPatientItem[];
        activeUpcomingCount: number;
        maxActivePerUser: number;
        hasActiveSelfLink: boolean;
      };
    }
  | {
      ok: false;
      code: "REAUTH_REQUIRED" | "RATE_LIMITED" | "UNAVAILABLE" | "FAILED";
      message: string;
      retryAfterSeconds?: number;
    }
> {
  const supabase = await createClient();
  return loadMyOnlineBookingPatients(supabase, clinicId);
}

export interface OnlineBookingFeeChangedPayload {
  currentFee: number;
  currency: string;
  appointmentDurationMinutes: number;
  scheduleVersion: number;
}

export interface CreatedOnlineAppointmentPayload {
  id: string;
  clinicId: string;
  appointmentCode: string;
  patientId: string;
  patientCode: string;
  patientFullName: string;
  clinicDoctorId: string;
  appointmentDate: string;
  startAt: string;
  endAt: string;
  appointmentDurationMinutes: number;
  consultationFee: number;
  currency: string;
  timezone: string;
  scheduleVersion: number;
  status: AppointmentStatus;
  bookingSource: AppointmentBookingSource;
  version: number;
  createdAt: string;
  idempotentReplay: boolean;
}

export async function createOnlineAppointmentAction(
  clinicSlug: string,
  input: CreateOnlineAppointmentClientInput,
  clinicTimezone = "Asia/Kolkata"
): Promise<{
  ok: boolean;
  code?:
    | "UNAUTHENTICATED"
    | "REAUTH_REQUIRED"
    | "ONLINE_BOOKING_DISABLED"
    | "BOOKING_LIMIT_REACHED"
    | "FEE_CHANGED"
    | "SLOT_UNAVAILABLE"
    | "DOCTOR_UNAVAILABLE"
    | "PATIENT_CONFLICT"
    | "STALE_WRITE"
    | "IDEMPOTENCY_CONFLICT"
    | "COUNTER_EXHAUSTED"
    | "CONFLICT"
    | "INVALID_STATE"
    | "CONCURRENCY_CONFLICT"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "VALIDATION_ERROR"
    | "RATE_LIMITED"
    | "FAILED";
  message?: string;
  retryAfterSeconds?: number;
  fieldErrors?: Record<string, string>;
  feeChanged?: OnlineBookingFeeChangedPayload;
  data?: CreatedOnlineAppointmentPayload;
}> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Verify your email with a 6-digit code before confirming.",
    };
  }

  const validated = validateCreateOnlineAppointmentInput(input, clinicTimezone);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const npJson: Json | null =
    validated.data.patientMode === "new_patient" && validated.data.newPatient
      ? {
          relationship_label: validated.data.newPatient.relationshipLabel,
          full_name: validated.data.newPatient.fullName,
          date_of_birth: validated.data.newPatient.dateOfBirth,
          approximate_birth_year:
            validated.data.newPatient.approximateBirthYear,
          gender: validated.data.newPatient.gender,
          phone: validated.data.newPatient.phone,
          address: validated.data.newPatient.address,
          emergency_contact_name:
            validated.data.newPatient.emergencyContactName,
          emergency_contact_phone:
            validated.data.newPatient.emergencyContactPhone,
          emergency_contact_relation:
            validated.data.newPatient.emergencyContactRelation,
        }
      : null;

  const { data, error } = await supabase.rpc("create_online_appointment", {
    p_clinic_id: validated.data.clinicId,
    p_clinic_doctor_id: validated.data.clinicDoctorId,
    p_start_at: validated.data.startAt,
    p_expected_schedule_version: validated.data.expectedScheduleVersion,
    p_idempotency_key: validated.data.idempotencyKey,
    p_expected_consultation_fee: validated.data.expectedConsultationFee,
    p_patient_id: validated.data.patientId ?? undefined,
    p_new_patient: npJson ?? undefined,
    p_privacy_notice_version: validated.data.privacyNoticeVersion,
    p_privacy_acknowledged: validated.data.privacyAcknowledged,
  });

  const parsed = parseRpcEnvelope<{
    id: string;
    clinic_id: string;
    appointment_code: string;
    patient_id: string;
    patient_code?: string;
    patient_full_name?: string;
    clinic_doctor_id: string;
    appointment_date: string;
    start_at: string;
    end_at: string;
    appointment_duration_minutes: number;
    consultation_fee: number | string;
    currency: string;
    timezone: string;
    schedule_version: number;
    status: AppointmentStatus;
    booking_source: AppointmentBookingSource;
    version: number;
    created_at: string;
    idempotent_replay?: boolean;
  }>(data, error);

  if (!parsed.ok) {
    if (isRateLimitedError(parsed)) {
      const wait =
        typeof parsed.retryAfterSeconds === "number"
          ? ` Please wait ${parsed.retryAfterSeconds} seconds before trying again.`
          : "";
      return {
        ok: false,
        code: "RATE_LIMITED",
        message: `${parsed.message ?? "Too many booking requests."}${wait}`.trim(),
        retryAfterSeconds: parsed.retryAfterSeconds,
      };
    }

    let feeChanged: OnlineBookingFeeChangedPayload | undefined;
    if (
      parsed.code === "FEE_CHANGED" &&
      parsed.data &&
      typeof parsed.data === "object" &&
      !Array.isArray(parsed.data)
    ) {
      const rawFeeObj = parsed.data as Record<string, unknown>;
      const cf = Number(rawFeeObj.current_fee);
      const sv = Number(rawFeeObj.schedule_version);
      const dur = Number(rawFeeObj.appointment_duration_minutes);
      if (Number.isFinite(cf) && Number.isInteger(sv) && Number.isInteger(dur)) {
        feeChanged = {
          currentFee: cf,
          currency:
            typeof rawFeeObj.currency === "string" ? rawFeeObj.currency : "INR",
          appointmentDurationMinutes: dur,
          scheduleVersion: sv,
        };
      }
    }

    const mappedCode = (parsed.code ?? "FAILED") as NonNullable<
      Awaited<ReturnType<typeof createOnlineAppointmentAction>>["code"]
    >;

    return {
      ok: false,
      code: mappedCode,
      message: parsed.message ?? "Unable to confirm your online appointment.",
      feeChanged,
    };
  }

  const cleanSlug = clinicSlug.trim().toLowerCase();
  if (isValidPublicClinicSlug(cleanSlug)) {
    revalidatePath(`/book/${cleanSlug}`);
    revalidatePath(`/book/${cleanSlug}/confirmation/${parsed.data.id}`);
  }
  revalidatePath("/dashboard/appointments");

  return {
    ok: true,
    message: parsed.message ?? "Appointment confirmed successfully.",
    data: {
      id: parsed.data.id,
      clinicId: parsed.data.clinic_id,
      appointmentCode: parsed.data.appointment_code,
      patientId: parsed.data.patient_id,
      patientCode: parsed.data.patient_code ?? "",
      patientFullName: parsed.data.patient_full_name ?? "",
      clinicDoctorId: parsed.data.clinic_doctor_id,
      appointmentDate: parsed.data.appointment_date,
      startAt: parsed.data.start_at,
      endAt: parsed.data.end_at,
      appointmentDurationMinutes: Number(
        parsed.data.appointment_duration_minutes
      ),
      consultationFee: Number(parsed.data.consultation_fee),
      currency: parsed.data.currency,
      timezone: parsed.data.timezone,
      scheduleVersion: Number(parsed.data.schedule_version),
      status: parsed.data.status,
      bookingSource: parsed.data.booking_source,
      version: Number(parsed.data.version),
      createdAt: parsed.data.created_at,
      idempotentReplay: Boolean(parsed.data.idempotent_replay),
    },
  };
}

export async function updateClinicOnlineBookingSettingsAction(input: {
  clinicId: string;
  onlineBookingEnabled: boolean;
  minLeadMinutes: number;
  maxDays: number;
  maxActivePerUser: number;
  publicBookingDisplayAddress?: string | null;
  publicBookingContactPhone?: string | null;
}): Promise<{
  ok: boolean;
  code?:
    | "UNAUTHENTICATED"
    | "FORBIDDEN"
    | "VALIDATION_ERROR"
    | "RATE_LIMITED"
    | "FAILED";
  message: string;
  fieldErrors?: Record<string, string>;
  retryAfterSeconds?: number;
}> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateClinicOnlineBookingSettingsInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const context = await getClinicAccessContext(validated.data.clinicId);
  if (!context || context.accessState.status !== "active" || !context.role) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "clinic.settings.update")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners can update clinic online booking settings.",
    };
  }

  const { data, error } = await context.supabase.rpc(
    "update_clinic_online_booking_settings",
    {
      p_clinic_id: validated.data.clinicId,
      p_online_booking_enabled: validated.data.onlineBookingEnabled,
      p_min_lead_minutes: validated.data.minLeadMinutes,
      p_max_days: validated.data.maxDays,
      p_max_active_per_user: validated.data.maxActivePerUser,
      p_public_booking_display_address:
        validated.data.publicBookingDisplayAddress ?? undefined,
      p_public_booking_contact_phone:
        validated.data.publicBookingContactPhone ?? undefined,
    }
  );

  const parsed = parseRpcEnvelope(data, error);
  if (!parsed.ok) {
    if (isRateLimitedError(parsed)) {
      return {
        ok: false,
        code: "RATE_LIMITED",
        message: `${parsed.message ?? "Rate limit exceeded."}${
          typeof parsed.retryAfterSeconds === "number"
            ? ` Retry after ${parsed.retryAfterSeconds}s.`
            : ""
        }`.trim(),
        retryAfterSeconds: parsed.retryAfterSeconds,
      };
    }
    return {
      ok: false,
      code:
        parsed.code === "FORBIDDEN"
          ? "FORBIDDEN"
          : parsed.code === "VALIDATION_ERROR"
            ? "VALIDATION_ERROR"
            : "FAILED",
      message: parsed.message ?? "Unable to save clinic online booking settings.",
    };
  }

  revalidatePath("/dashboard/clinic");
  if (context.clinic?.slug) {
    revalidatePath(`/book/${context.clinic.slug}`);
  }

  return {
    ok: true,
    message: parsed.message ?? "Clinic online booking settings updated.",
  };
}
