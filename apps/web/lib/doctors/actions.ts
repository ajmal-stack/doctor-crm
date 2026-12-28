"use server";

import { revalidatePath } from "next/cache";
import { getClinicAccessContext, getCurrentUser } from "@/lib/auth/guards";
import { isValidUuid } from "@/lib/rbac/invitations";
import {
  type ClinicDoctorStatus,
  hasClinicPermission,
  isPractitionerEligibleRole,
} from "@/lib/rbac/permissions";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import {
  type AssociateDoctorInput,
  type ClinicDoctorSettingsInput,
  type DoctorProfileInput,
  validateAssociateDoctorInput,
  validateClinicDoctorSettingsInput,
  validateDoctorProfileInput,
} from "./validation";

export interface DoctorActionResult<T = undefined> {
  ok: boolean;
  code?:
    | "UNAUTHENTICATED"
    | "FORBIDDEN"
    | "VALIDATION_ERROR"
    | "CONFLICT"
    | "BOOKED_APPOINTMENTS_CONFLICT"
    | "CONCURRENCY_CONFLICT"
    | "STALE_WRITE"
    | "INVALID_STATE"
    | "PROFILE_REQUIRED"
    | "NOT_FOUND"
    | "RESTRICTED_MEMBERSHIP"
    | "RATE_LIMITED"
    | "FAILED";
  message?: string;
  retryAfterSeconds?: number;
  fieldErrors?: Record<string, string>;
  data?: T;
}

function mapDoctorRpcFailure<T>(
  failure: ParsedRpcError,
  fallbackMessage: string
): DoctorActionResult<T> {
  const baseMessage = failure.message ?? fallbackMessage;
  if (isRateLimitedError(failure)) {
    const retryMsg =
      typeof failure.retryAfterSeconds === "number"
        ? ` Please wait ${failure.retryAfterSeconds} seconds before trying again.`
        : " Please wait before trying again.";
    return {
      ok: false,
      code: "RATE_LIMITED",
      message: `${baseMessage}${retryMsg}`.trim(),
      retryAfterSeconds: failure.retryAfterSeconds,
    };
  }

  switch (failure.code) {
    case "FORBIDDEN":
      return { ok: false, code: "FORBIDDEN", message: baseMessage };
    case "CONFLICT":
      return { ok: false, code: "CONFLICT", message: baseMessage };
    case "BOOKED_APPOINTMENTS_CONFLICT":
      return {
        ok: false,
        code: "BOOKED_APPOINTMENTS_CONFLICT",
        message: failure.message ?? baseMessage,
      };
    case "CONCURRENCY_CONFLICT":
      return {
        ok: false,
        code: "CONCURRENCY_CONFLICT",
        message: failure.message ?? baseMessage,
      };
    case "STALE_WRITE":
      return {
        ok: false,
        code: "STALE_WRITE",
        message: failure.message ?? baseMessage,
      };
    case "PROFILE_REQUIRED":
      return { ok: false, code: "PROFILE_REQUIRED", message: baseMessage };
    case "INVALID_STATE":
      return {
        ok: false,
        code: "INVALID_STATE",
        message: failure.message ?? baseMessage,
      };
    case "NOT_FOUND":
      return { ok: false, code: "NOT_FOUND", message: baseMessage };
    case "VALIDATION_ERROR":
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: failure.message ?? baseMessage,
      };
    default:
      return {
        ok: false,
        code: "FAILED",
        message: baseMessage,
      };
  }
}

function revalidateDoctorPaths(clinicDoctorId?: string): void {
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/doctors");
  revalidatePath("/dashboard/doctors/new");
  revalidatePath("/dashboard/schedules");
  if (clinicDoctorId && isValidUuid(clinicDoctorId)) {
    revalidatePath(`/dashboard/doctors/${clinicDoctorId}`);
    revalidatePath(`/dashboard/doctors/${clinicDoctorId}/edit`);
    revalidatePath(`/dashboard/schedules/${clinicDoctorId}`);
  }
}

export async function createOwnDoctorProfileAction(
  clinicId: string,
  input: DoctorProfileInput
): Promise<DoctorActionResult<{ id: string }>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const context = await getClinicAccessContext(
    isValidUuid(clinicId) ? clinicId : undefined
  );
  if (!context) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "A verified account is required.",
    };
  }

  if (context.accessState.status === "restricted") {
    return {
      ok: false,
      code: "RESTRICTED_MEMBERSHIP",
      message: "Your clinic access is currently restricted.",
    };
  }

  if (
    context.accessState.status !== "active" ||
    !context.membership ||
    !context.role
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "An active clinic membership is required.",
    };
  }

  if (
    !hasClinicPermission(context.role, "doctor_profile.create_self") ||
    !isPractitionerEligibleRole(context.role)
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "An active clinic owner or doctor membership is required to create a doctor profile.",
    };
  }

  const validated = validateDoctorProfileInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const { data, error } = await context.supabase.rpc("create_doctor_profile", {
    p_professional_name: validated.data.professionalName,
    p_specialization: validated.data.specialization,
    p_qualifications: validated.data.qualifications,
    p_registration_number: validated.data.registrationNumber ?? undefined,
    p_registration_council: validated.data.registrationCouncil ?? undefined,
    p_years_of_experience: validated.data.yearsOfExperience ?? undefined,
    p_bio: validated.data.bio ?? undefined,
  });

  const envelope = parseRpcEnvelope<{ id: string }>(data, error);
  if (!envelope.ok) {
    return mapDoctorRpcFailure(
      envelope,
      "Unable to create your professional doctor profile."
    );
  }

  revalidateDoctorPaths();
  return {
    ok: true,
    message: envelope.message,
    data: { id: envelope.data.id },
  };
}

export async function updateOwnDoctorProfileAction(
  clinicId: string,
  clinicDoctorId: string | null,
  input: DoctorProfileInput
): Promise<DoctorActionResult<{ id: string }>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const context = await getClinicAccessContext(
    isValidUuid(clinicId) ? clinicId : undefined
  );
  if (!context) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "A verified account is required.",
    };
  }

  if (context.accessState.status === "restricted") {
    return {
      ok: false,
      code: "RESTRICTED_MEMBERSHIP",
      message: "Your clinic access is currently restricted.",
    };
  }

  if (
    context.accessState.status !== "active" ||
    !context.membership ||
    !context.role
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "An active clinic membership is required.",
    };
  }

  if (!hasClinicPermission(context.role, "doctor_profile.edit_own")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Only practicing clinicians can update their own doctor profile.",
    };
  }

  const validated = validateDoctorProfileInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const { data, error } = await context.supabase.rpc("update_doctor_profile", {
    p_professional_name: validated.data.professionalName,
    p_specialization: validated.data.specialization,
    p_qualifications: validated.data.qualifications,
    p_registration_number: validated.data.registrationNumber ?? undefined,
    p_registration_council: validated.data.registrationCouncil ?? undefined,
    p_years_of_experience: validated.data.yearsOfExperience ?? undefined,
    p_bio: validated.data.bio ?? undefined,
  });

  const envelope = parseRpcEnvelope<{ id: string }>(data, error);
  if (!envelope.ok) {
    return mapDoctorRpcFailure(
      envelope,
      "Unable to update your professional doctor profile."
    );
  }

  revalidateDoctorPaths(clinicDoctorId ?? undefined);
  return {
    ok: true,
    message: envelope.message,
    data: { id: envelope.data.id },
  };
}

export async function associateDoctorWithClinicAction(
  input: AssociateDoctorInput
): Promise<DoctorActionResult<{ id: string; clinicId: string }>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateAssociateDoctorInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const context = await getClinicAccessContext(validated.data.clinicId);
  if (!context) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "A verified account is required.",
    };
  }

  if (context.accessState.status === "restricted") {
    return {
      ok: false,
      code: "RESTRICTED_MEMBERSHIP",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (
    context.accessState.status !== "active" ||
    !context.membership ||
    !context.role ||
    context.membership.clinic_id !== validated.data.clinicId
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "doctors.associate")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Only active clinic owners can associate doctors with a clinic.",
    };
  }

  const { data, error } = await context.supabase.rpc(
    "associate_doctor_with_clinic",
    {
      p_clinic_id: validated.data.clinicId,
      p_clinic_member_id: validated.data.clinicMemberId,
      p_consultation_fee: validated.data.consultationFee,
      p_appointment_duration: validated.data.appointmentDuration,
      p_online_booking_enabled: validated.data.onlineBookingEnabled,
    }
  );

  const envelope = parseRpcEnvelope<{ id: string; clinic_id: string }>(
    data,
    error
  );
  if (!envelope.ok) {
    return mapDoctorRpcFailure(
      envelope,
      "Unable to associate this doctor with the clinic."
    );
  }

  revalidateDoctorPaths(envelope.data.id);
  return {
    ok: true,
    message: envelope.message,
    data: {
      id: envelope.data.id,
      clinicId: envelope.data.clinic_id,
    },
  };
}

export async function updateClinicDoctorSettingsAction(
  input: ClinicDoctorSettingsInput
): Promise<DoctorActionResult<{ id: string; scheduleVersion: number }>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateClinicDoctorSettingsInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const context = await getClinicAccessContext(validated.data.clinicId);
  if (!context) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "A verified account is required.",
    };
  }

  if (context.accessState.status === "restricted") {
    return {
      ok: false,
      code: "RESTRICTED_MEMBERSHIP",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (
    context.accessState.status !== "active" ||
    !context.membership ||
    !context.role ||
    context.membership.clinic_id !== validated.data.clinicId
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "doctors.configure")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners can update doctor clinic configuration.",
    };
  }

  const { data, error } = await context.supabase.rpc(
    "update_clinic_doctor_settings",
    {
      p_clinic_id: validated.data.clinicId,
      p_clinic_doctor_id: validated.data.clinicDoctorId,
      p_consultation_fee: validated.data.consultationFee,
      p_appointment_duration: validated.data.appointmentDuration,
      p_online_booking_enabled: validated.data.onlineBookingEnabled,
      p_expected_schedule_version:
        validated.data.expectedScheduleVersion ?? undefined,
    }
  );

  const envelope = parseRpcEnvelope<{ id: string; schedule_version: number }>(
    data,
    error
  );
  if (!envelope.ok) {
    return mapDoctorRpcFailure(
      envelope,
      "Unable to save doctor clinic configuration."
    );
  }

  revalidateDoctorPaths(validated.data.clinicDoctorId);
  return {
    ok: true,
    message: envelope.message,
    data: {
      id: envelope.data.id,
      scheduleVersion: envelope.data.schedule_version,
    },
  };
}

export async function updateClinicDoctorStatusAction(input: {
  clinicId: string;
  clinicDoctorId: string;
  newStatus: ClinicDoctorStatus;
}): Promise<DoctorActionResult<{ id: string; status: ClinicDoctorStatus }>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  if (!isValidUuid(input.clinicId) || !isValidUuid(input.clinicDoctorId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic or doctor identifier.",
    };
  }

  if (!["active", "suspended", "inactive"].includes(input.newStatus)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Unsupported doctor status.",
    };
  }

  const context = await getClinicAccessContext(input.clinicId);
  if (!context) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "A verified account is required.",
    };
  }

  if (context.accessState.status === "restricted") {
    return {
      ok: false,
      code: "RESTRICTED_MEMBERSHIP",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (
    context.accessState.status !== "active" ||
    !context.membership ||
    !context.role ||
    context.membership.clinic_id !== input.clinicId
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "doctors.status.update")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Only active clinic owners can change clinic doctor status.",
    };
  }

  const { data, error } = await context.supabase.rpc(
    "update_clinic_doctor_status",
    {
      p_clinic_id: input.clinicId,
      p_clinic_doctor_id: input.clinicDoctorId,
      p_new_status: input.newStatus,
    }
  );

  const envelope = parseRpcEnvelope<{
    id: string;
    status: ClinicDoctorStatus;
  }>(data, error);
  if (!envelope.ok) {
    return mapDoctorRpcFailure(
      envelope,
      "Unable to update doctor clinic status."
    );
  }

  revalidateDoctorPaths(input.clinicDoctorId);
  return {
    ok: true,
    message: envelope.message,
    data: { id: envelope.data.id, status: envelope.data.status },
  };
}
