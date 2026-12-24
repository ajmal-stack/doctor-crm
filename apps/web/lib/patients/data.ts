import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@doctor-crm/database";
import { isValidUuid } from "@/lib/rbac/invitations";
import type {
  ClinicRole,
  PatientContactRelation,
  PatientGender,
  PatientStatus,
} from "@/lib/rbac/permissions";
import { isRateLimitedError, parseRpcEnvelope } from "@/lib/supabase/rpc-envelope";
import { PATIENT_PAGE_SIZE_DEFAULT, PATIENT_PAGE_SIZE_MAX } from "./validation";

export interface PatientKeysetCursor {
  createdAt: string;
  id: string;
}

export interface ClinicPatientDirectoryRow {
  id: string;
  clinicId: string;
  patientCode: string;
  fullName: string;
  gender: PatientGender | null;
  dateOfBirth: string | null;
  approximateBirthYear: number | null;
  phone: string | null;
  status: PatientStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ClinicPatientDetails {
  id: string;
  clinicId: string;
  patientCode: string;
  fullName: string;
  gender: PatientGender | null;
  dateOfBirth: string | null;
  approximateBirthYear: number | null;
  clinicTimezone: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  emergencyContactRelation: PatientContactRelation | null;
  status: PatientStatus;
  version: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
  updatedByName: string | null;
}

export interface PatientDuplicateCandidate {
  patientId: string | null;
  patientCode: string | null;
  fullName: string;
  dateOfBirth: string | null;
  approximateBirthYear: number | null;
  phone: string | null;
  status: PatientStatus;
  matchReasons: string[];
  canOpenRecord: boolean;
}

export type PatientReadResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      code: "FORBIDDEN" | "RATE_LIMITED" | "VALIDATION_ERROR" | "FAILED";
      message: string;
      retryAfterSeconds?: number;
    };

function mapReadRpcError<T>(
  error: unknown,
  fallbackMessage: string
): PatientReadResult<T> {
  const parsed = parseRpcEnvelope<never>(null, error);
  if (!parsed.ok) {
    if (isRateLimitedError(parsed)) {
      const waitSuffix =
        typeof parsed.retryAfterSeconds === "number"
          ? ` Please wait ${parsed.retryAfterSeconds} seconds before trying again.`
          : " Please wait before trying again.";
      return {
        ok: false,
        code: "RATE_LIMITED",
        message: `${parsed.message ?? "Too many requests."}${waitSuffix}`.trim(),
        retryAfterSeconds: parsed.retryAfterSeconds,
      };
    }

    if (parsed.code === "42501" || parsed.status === 403) {
      return {
        ok: false,
        code: "FORBIDDEN",
        message:
          parsed.message ??
          "You are not authorized to access patient records for this clinic.",
      };
    }

    if (parsed.code === "22023" || parsed.status === 400) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: parsed.message ?? "Invalid search or filter parameters.",
      };
    }

    return {
      ok: false,
      code: "FAILED",
      message: parsed.message ?? fallbackMessage,
    };
  }

  return {
    ok: false,
    code: "FAILED",
    message: fallbackMessage,
  };
}

/**
 * Verifies whether a user with the `doctor` role also holds an active
 * `clinic_doctors` association in this clinic (required for read-only patient access).
 * Owners retain authorized owner permissions independently of doctor profile status.
 */
export async function checkClinicDoctorPatientEligibility(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  userId: string,
  role: ClinicRole
): Promise<boolean> {
  if (role !== "doctor") {
    return true;
  }
  if (!isValidUuid(clinicId) || !isValidUuid(userId)) {
    return false;
  }
  const { data, error } = await supabase
    .from("clinic_doctors")
    .select("id")
    .eq("clinic_id", clinicId)
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();

  return !error && Boolean(data?.id);
}

export async function loadClinicPatientsPage(
  supabase: SupabaseClient<Database>,
  params: {
    clinicId: string;
    search?: string | null;
    statusFilter?: PatientStatus | null;
    cursor?: PatientKeysetCursor | null;
    pageSize?: number;
  }
): Promise<
  PatientReadResult<{
    rows: ClinicPatientDirectoryRow[];
    hasMore: boolean;
    nextCursor: PatientKeysetCursor | null;
  }>
> {
  if (!isValidUuid(params.clinicId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic identifier.",
    };
  }

  const clampedSize = Math.min(
    Math.max(params.pageSize ?? PATIENT_PAGE_SIZE_DEFAULT, 1),
    PATIENT_PAGE_SIZE_MAX
  );

  const { data, error } = await supabase.rpc("get_clinic_patients", {
    p_clinic_id: params.clinicId,
    p_search: params.search?.trim() ? params.search.trim() : undefined,
    p_status_filter: params.statusFilter ?? undefined,
    p_cursor_created_at: params.cursor?.createdAt ?? undefined,
    p_cursor_id: params.cursor?.id ?? undefined,
    p_page_size: clampedSize,
  });

  if (error) {
    return mapReadRpcError(error, "Unable to load clinic patient directory.");
  }

  const list = data ?? [];
  const hasMore = list[0]?.has_more ?? false;
  const rows: ClinicPatientDirectoryRow[] = list.map((row) => ({
    id: row.id,
    clinicId: row.clinic_id,
    patientCode: row.patient_code,
    fullName: row.full_name,
    gender: row.gender,
    dateOfBirth: row.date_of_birth,
    approximateBirthYear: row.approximate_birth_year,
    phone: row.phone,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  const lastRow = rows.at(-1);
  const nextCursor =
    hasMore && lastRow
      ? { createdAt: lastRow.createdAt, id: lastRow.id }
      : null;

  return {
    ok: true,
    data: {
      rows,
      hasMore,
      nextCursor,
    },
  };
}

export async function loadClinicPatientDetails(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  patientId: string
): Promise<PatientReadResult<ClinicPatientDetails | null>> {
  if (!isValidUuid(clinicId) || !isValidUuid(patientId)) {
    return { ok: true, data: null };
  }

  const { data, error } = await supabase.rpc("get_clinic_patient_details", {
    p_clinic_id: clinicId,
    p_patient_id: patientId,
  });

  if (error) {
    return mapReadRpcError(error, "Unable to load patient details.");
  }

  const row = data?.[0];
  if (!row) {
    return { ok: true, data: null };
  }

  return {
    ok: true,
    data: {
      id: row.id,
      clinicId: row.clinic_id,
      patientCode: row.patient_code,
      fullName: row.full_name,
      gender: row.gender,
      dateOfBirth: row.date_of_birth,
      approximateBirthYear: row.approximate_birth_year,
      clinicTimezone: row.clinic_timezone,
      phone: row.phone,
      email: row.email,
      address: row.address,
      emergencyContactName: row.emergency_contact_name,
      emergencyContactPhone: row.emergency_contact_phone,
      emergencyContactRelation: row.emergency_contact_relation,
      status: row.status,
      version: row.version,
      archivedAt: row.archived_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      createdByName: row.created_by_name,
      updatedByName: row.updated_by_name,
    },
  };
}
