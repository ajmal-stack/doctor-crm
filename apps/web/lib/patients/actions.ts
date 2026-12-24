"use server";

import { revalidatePath } from "next/cache";
import { getClinicAccessContext, getCurrentUser } from "@/lib/auth/guards";
import { normalizeIndianPhone } from "@/lib/onboarding/validation";
import { isValidUuid } from "@/lib/rbac/invitations";
import {
  hasClinicPermission,
  type PatientStatus,
} from "@/lib/rbac/permissions";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import {
  checkClinicDoctorPatientEligibility,
  type ClinicPatientDirectoryRow,
  loadClinicPatientsPage,
  type PatientDuplicateCandidate,
  type PatientKeysetCursor,
} from "./data";
import {
  collapsePatientWhitespace,
  type PatientFormInput,
  validatePatientInput,
} from "./validation";

export interface PatientActionResult<T = undefined> {
  ok: boolean;
  code?:
    | "UNAUTHENTICATED"
    | "FORBIDDEN"
    | "VALIDATION_ERROR"
    | "CONFLICT"
    | "IDEMPOTENCY_CONFLICT"
    | "STALE_WRITE"
    | "COUNTER_EXHAUSTED"
    | "INVALID_STATE"
    | "NOT_FOUND"
    | "RESTRICTED_MEMBERSHIP"
    | "RATE_LIMITED"
    | "FAILED";
  message?: string;
  retryAfterSeconds?: number;
  fieldErrors?: Record<string, string>;
  data?: T;
}

function mapPatientRpcFailure<T>(
  failure: ParsedRpcError,
  fallbackMessage: string
): PatientActionResult<T> {
  const baseMessage = failure.message ?? fallbackMessage;
  if (isRateLimitedError(failure)) {
    const waitSuffix =
      typeof failure.retryAfterSeconds === "number"
        ? ` Please wait ${failure.retryAfterSeconds} seconds before trying again.`
        : " Please wait before trying again.";
    return {
      ok: false,
      code: "RATE_LIMITED",
      message: `${baseMessage}${waitSuffix}`.trim(),
      retryAfterSeconds: failure.retryAfterSeconds,
    };
  }

  switch (failure.code) {
    case "FORBIDDEN":
      return { ok: false, code: "FORBIDDEN", message: baseMessage };
    case "IDEMPOTENCY_CONFLICT":
      return { ok: false, code: "IDEMPOTENCY_CONFLICT", message: baseMessage };
    case "STALE_WRITE":
      return { ok: false, code: "STALE_WRITE", message: baseMessage };
    case "COUNTER_EXHAUSTED":
      return { ok: false, code: "COUNTER_EXHAUSTED", message: baseMessage };
    case "INVALID_STATE":
      return { ok: false, code: "INVALID_STATE", message: baseMessage };
    case "NOT_FOUND":
      return { ok: false, code: "NOT_FOUND", message: baseMessage };
    case "CONFLICT":
      return { ok: false, code: "CONFLICT", message: baseMessage };
    case "VALIDATION_ERROR":
      return { ok: false, code: "VALIDATION_ERROR", message: baseMessage };
    default:
      return { ok: false, code: "FAILED", message: baseMessage };
  }
}

function revalidatePatientPaths(patientId?: string): void {
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/patients");
  revalidatePath("/dashboard/patients/new");
  if (patientId && isValidUuid(patientId)) {
    revalidatePath(`/dashboard/patients/${patientId}`);
    revalidatePath(`/dashboard/patients/${patientId}/edit`);
  }
}

export async function searchClinicPatientsAction(input: {
  clinicId: string;
  search?: string | null;
  statusFilter?: PatientStatus | null;
  cursor?: PatientKeysetCursor | null;
  pageSize?: number;
}): Promise<
  PatientActionResult<{
    rows: ClinicPatientDirectoryRow[];
    hasMore: boolean;
    nextCursor: PatientKeysetCursor | null;
  }>
> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  if (!isValidUuid(input.clinicId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic identifier.",
    };
  }

  const context = await getClinicAccessContext(input.clinicId);
  if (!context || context.accessState.status !== "active" || !context.role) {
    return {
      ok: false,
      code:
        context?.accessState.status === "restricted"
          ? "RESTRICTED_MEMBERSHIP"
          : "FORBIDDEN",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "patients.view")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "You do not have permission to view clinic patients.",
    };
  }

  const eligibleDoctor = await checkClinicDoctorPatientEligibility(
    context.supabase,
    input.clinicId,
    user.id,
    context.role
  );
  if (!eligibleDoctor) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "An active clinic doctor association is required to access patient demographics.",
    };
  }

  const readResult = await loadClinicPatientsPage(context.supabase, input);
  if (!readResult.ok) {
    return {
      ok: false,
      code: readResult.code,
      message: readResult.message,
      retryAfterSeconds: readResult.retryAfterSeconds,
    };
  }

  return {
    ok: true,
    data: readResult.data,
  };
}

export async function checkPatientDuplicatesAction(input: {
  clinicId: string;
  fullName?: string | null;
  phone?: string | null;
  dateOfBirth?: string | null;
  patientCode?: string | null;
}): Promise<PatientActionResult<PatientDuplicateCandidate[]>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  if (!isValidUuid(input.clinicId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic identifier.",
    };
  }

  const context = await getClinicAccessContext(input.clinicId);
  if (
    !context ||
    context.accessState.status !== "active" ||
    !context.role ||
    !context.membership ||
    context.membership.clinic_id !== input.clinicId
  ) {
    return {
      ok: false,
      code:
        context?.accessState.status === "restricted"
          ? "RESTRICTED_MEMBERSHIP"
          : "FORBIDDEN",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "patients.register")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "You do not have permission to check for duplicate patients.",
    };
  }

  const cleanName = collapsePatientWhitespace(input.fullName);
  const cleanPhone = input.phone ? normalizeIndianPhone(input.phone) : null;
  const cleanDob = (input.dateOfBirth ?? "").trim() || null;
  const cleanCode = (input.patientCode ?? "").trim().toUpperCase() || null;

  if (!cleanCode && !cleanPhone && (!cleanName || !cleanDob)) {
    return { ok: true, data: [] };
  }

  const { data, error } = await context.supabase.rpc(
    "check_patient_duplicates",
    {
      p_clinic_id: input.clinicId,
      p_full_name: cleanName || undefined,
      p_phone: cleanPhone ?? undefined,
      p_date_of_birth: cleanDob ?? undefined,
      p_patient_code: cleanCode ?? undefined,
    }
  );

  if (error) {
    const parsed = parseRpcEnvelope<never>(null, error);
    if (!parsed.ok) {
      return mapPatientRpcFailure(
        parsed,
        "Unable to check duplicate patient records."
      );
    }
    return {
      ok: false,
      code: "FAILED",
      message: "Unable to check duplicate patient records.",
    };
  }

  return {
    ok: true,
    data: (data ?? []).map((row) => ({
      patientId: row.patient_id,
      patientCode: row.patient_code,
      fullName: row.full_name,
      dateOfBirth: row.date_of_birth,
      approximateBirthYear: row.approximate_birth_year,
      phone: row.phone,
      status: row.status,
      matchReasons: row.match_reasons ?? [],
      canOpenRecord: row.can_open_record,
    })),
  };
}

export async function createPatientAction(
  idempotencyKey: string,
  input: PatientFormInput
): Promise<
  PatientActionResult<{
    id: string;
    clinicId: string;
    patientCode: string;
    fullName: string;
    status: PatientStatus;
    version: number;
    replayed: boolean;
  }>
> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  if (!isValidUuid(idempotencyKey)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid registration submission key. Please refresh and try again.",
    };
  }

  if (!isValidUuid(input.clinicId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic identifier.",
    };
  }

  const context = await getClinicAccessContext(input.clinicId);
  if (
    !context ||
    context.accessState.status !== "active" ||
    !context.role ||
    !context.clinic ||
    !context.membership ||
    context.membership.clinic_id !== input.clinicId
  ) {
    return {
      ok: false,
      code:
        context?.accessState.status === "restricted"
          ? "RESTRICTED_MEMBERSHIP"
          : "FORBIDDEN",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "patients.register")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can register patients.",
    };
  }

  const clinicTz = context.clinic.clinic_settings?.timezone ?? "Asia/Kolkata";
  const validated = validatePatientInput(input, clinicTz);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const { data, error } = await context.supabase.rpc("create_patient", {
    p_clinic_id: validated.data.clinicId,
    p_idempotency_key: idempotencyKey,
    p_full_name: validated.data.fullName,
    p_date_of_birth: validated.data.dateOfBirth ?? undefined,
    p_approximate_birth_year:
      validated.data.approximateBirthYear ?? undefined,
    p_gender: validated.data.gender ?? undefined,
    p_phone: validated.data.phone ?? undefined,
    p_email: validated.data.email ?? undefined,
    p_address: validated.data.address ?? undefined,
    p_emergency_contact_name:
      validated.data.emergencyContactName ?? undefined,
    p_emergency_contact_phone:
      validated.data.emergencyContactPhone ?? undefined,
    p_emergency_contact_relation:
      validated.data.emergencyContactRelation ?? undefined,
  });

  const envelope = parseRpcEnvelope<{
    id: string;
    clinic_id: string;
    patient_code: string;
    full_name: string;
    status: PatientStatus;
    version: number;
    replayed: boolean;
  }>(data, error);

  if (!envelope.ok) {
    return mapPatientRpcFailure(envelope, "Unable to register patient.");
  }

  revalidatePatientPaths(envelope.data.id);
  return {
    ok: true,
    message: envelope.message,
    data: {
      id: envelope.data.id,
      clinicId: envelope.data.clinic_id,
      patientCode: envelope.data.patient_code,
      fullName: envelope.data.full_name,
      status: envelope.data.status,
      version: envelope.data.version,
      replayed: envelope.data.replayed,
    },
  };
}

export async function updatePatientAction(
  patientId: string,
  expectedVersion: number,
  input: PatientFormInput
): Promise<
  PatientActionResult<{
    id: string;
    clinicId: string;
    patientCode: string;
    version: number;
    updatedAt: string;
  }>
> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  if (!isValidUuid(patientId) || !isValidUuid(input.clinicId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic or patient identifier.",
    };
  }

  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "A valid record version is required.",
    };
  }

  const context = await getClinicAccessContext(input.clinicId);
  if (
    !context ||
    context.accessState.status !== "active" ||
    !context.role ||
    !context.clinic ||
    !context.membership ||
    context.membership.clinic_id !== input.clinicId
  ) {
    return {
      ok: false,
      code:
        context?.accessState.status === "restricted"
          ? "RESTRICTED_MEMBERSHIP"
          : "FORBIDDEN",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "patients.edit")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can update patient details.",
    };
  }

  const clinicTz = context.clinic.clinic_settings?.timezone ?? "Asia/Kolkata";
  const validated = validatePatientInput(input, clinicTz);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const { data, error } = await context.supabase.rpc("update_patient", {
    p_clinic_id: validated.data.clinicId,
    p_patient_id: patientId,
    p_expected_version: expectedVersion,
    p_full_name: validated.data.fullName,
    p_date_of_birth: validated.data.dateOfBirth ?? undefined,
    p_approximate_birth_year:
      validated.data.approximateBirthYear ?? undefined,
    p_gender: validated.data.gender ?? undefined,
    p_phone: validated.data.phone ?? undefined,
    p_email: validated.data.email ?? undefined,
    p_address: validated.data.address ?? undefined,
    p_emergency_contact_name:
      validated.data.emergencyContactName ?? undefined,
    p_emergency_contact_phone:
      validated.data.emergencyContactPhone ?? undefined,
    p_emergency_contact_relation:
      validated.data.emergencyContactRelation ?? undefined,
  });

  const envelope = parseRpcEnvelope<{
    id: string;
    clinic_id: string;
    patient_code: string;
    version: number;
    updated_at: string;
  }>(data, error);

  if (!envelope.ok) {
    return mapPatientRpcFailure(envelope, "Unable to update patient details.");
  }

  revalidatePatientPaths(patientId);
  return {
    ok: true,
    message: envelope.message,
    data: {
      id: envelope.data.id,
      clinicId: envelope.data.clinic_id,
      patientCode: envelope.data.patient_code,
      version: envelope.data.version,
      updatedAt: envelope.data.updated_at,
    },
  };
}

export async function updatePatientStatusAction(input: {
  clinicId: string;
  patientId: string;
  newStatus: PatientStatus;
  expectedVersion: number;
}): Promise<
  PatientActionResult<{
    id: string;
    clinicId: string;
    patientCode: string;
    status: PatientStatus;
    version: number;
    archivedAt: string | null;
  }>
> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  if (!isValidUuid(input.clinicId) || !isValidUuid(input.patientId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic or patient identifier.",
    };
  }

  if (!["active", "archived"].includes(input.newStatus)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Unsupported patient status.",
    };
  }

  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "A valid record version is required.",
    };
  }

  const context = await getClinicAccessContext(input.clinicId);
  if (
    !context ||
    context.accessState.status !== "active" ||
    !context.role ||
    !context.membership ||
    context.membership.clinic_id !== input.clinicId
  ) {
    return {
      ok: false,
      code:
        context?.accessState.status === "restricted"
          ? "RESTRICTED_MEMBERSHIP"
          : "FORBIDDEN",
      message: "Your access to this clinic is restricted.",
    };
  }

  const requiredPerm =
    input.newStatus === "archived" ? "patients.archive" : "patients.restore";
  if (!hasClinicPermission(context.role, requiredPerm)) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners and managers can archive or restore patients.",
    };
  }

  const { data, error } = await context.supabase.rpc("update_patient_status", {
    p_clinic_id: input.clinicId,
    p_patient_id: input.patientId,
    p_new_status: input.newStatus,
    p_expected_version: input.expectedVersion,
  });

  const envelope = parseRpcEnvelope<{
    id: string;
    clinic_id: string;
    patient_code: string;
    status: PatientStatus;
    version: number;
    archived_at: string | null;
  }>(data, error);

  if (!envelope.ok) {
    return mapPatientRpcFailure(envelope, "Unable to change patient status.");
  }

  revalidatePatientPaths(input.patientId);
  return {
    ok: true,
    message: envelope.message,
    data: {
      id: envelope.data.id,
      clinicId: envelope.data.clinic_id,
      patientCode: envelope.data.patient_code,
      status: envelope.data.status,
      version: envelope.data.version,
      archivedAt: envelope.data.archived_at,
    },
  };
}
