"use server";

import { revalidatePath } from "next/cache";
import { getClinicAccessContext, getCurrentUser } from "@/lib/auth/guards";
import { loadClinicDoctorDetails } from "@/lib/doctors/data";
import {
  type ClinicPatientDirectoryRow,
  loadClinicPatientsPage,
} from "@/lib/patients/data";
import { isValidUuid } from "@/lib/rbac/invitations";
import {
  type AppointmentBookingSource,
  type AppointmentStatus,
  type ClinicDoctorStatus,
  type ClinicMemberStatus,
  hasAnyClinicPermission,
  hasClinicPermission,
  isPractitionerEligibleRole,
  type PatientStatus,
} from "@/lib/rbac/permissions";
import {
  type AvailableSlotItem,
  loadDoctorAvailableSlots,
} from "@/lib/schedules/data";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import {
  type AppointmentDirectoryPageData,
  type AppointmentKeysetCursor,
  type AppointmentSummaryData,
  loadClinicAppointmentsPage,
  loadClinicAppointmentSummary,
} from "./data";
import {
  type StaffBookingSource,
  validateCreateAppointmentInput,
} from "./validation";

export interface FeeChangedPayload {
  currentFee: number;
  currency: string;
  appointmentDurationMinutes: number;
  scheduleVersion: number;
}

export interface CreatedAppointmentPayload {
  id: string;
  clinicId: string;
  appointmentCode: string;
  patientId: string;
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

export interface AppointmentActionResult<T = undefined> {
  ok: boolean;
  code?:
    | "UNAUTHENTICATED"
    | "FORBIDDEN"
    | "VALIDATION_ERROR"
    | "FEE_CHANGED"
    | "SLOT_UNAVAILABLE"
    | "DOCTOR_UNAVAILABLE"
    | "PATIENT_CONFLICT"
    | "STALE_WRITE"
    | "IDEMPOTENCY_CONFLICT"
    | "COUNTER_EXHAUSTED"
    | "INVALID_STATE"
    | "CONCURRENCY_CONFLICT"
    | "NOT_FOUND"
    | "RESTRICTED_MEMBERSHIP"
    | "RATE_LIMITED"
    | "FAILED";
  message?: string;
  retryAfterSeconds?: number;
  fieldErrors?: Record<string, string>;
  feeChanged?: FeeChangedPayload;
  data?: T;
}

export interface BookingDoctorSlotsPayload {
  slots: AvailableSlotItem[];
  doctorInfo: {
    clinicDoctorId: string;
    consultationFee: number;
    appointmentDuration: number;
    scheduleVersion: number;
    currency: string;
    doctorStatus: ClinicDoctorStatus;
    memberStatus: ClinicMemberStatus;
    isBookable: boolean;
  };
}

function extractFeeChangedPayload(raw: unknown): FeeChangedPayload | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const currentFee = Number(obj.current_fee);
  const scheduleVersion = Number(obj.schedule_version);
  const appointmentDurationMinutes = Number(obj.appointment_duration_minutes);
  const currency = typeof obj.currency === "string" ? obj.currency : "INR";
  if (
    !Number.isFinite(currentFee) ||
    !Number.isInteger(scheduleVersion) ||
    !Number.isInteger(appointmentDurationMinutes)
  ) {
    return undefined;
  }
  return {
    currentFee,
    currency,
    appointmentDurationMinutes,
    scheduleVersion,
  };
}

function mapAppointmentRpcFailure<T>(
  failure: ParsedRpcError,
  fallbackMessage: string
): AppointmentActionResult<T> {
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
    case "FEE_CHANGED":
      return {
        ok: false,
        code: "FEE_CHANGED",
        message: baseMessage,
        feeChanged: extractFeeChangedPayload(failure.data),
      };
    case "SLOT_UNAVAILABLE":
      return { ok: false, code: "SLOT_UNAVAILABLE", message: baseMessage };
    case "DOCTOR_UNAVAILABLE":
      return { ok: false, code: "DOCTOR_UNAVAILABLE", message: baseMessage };
    case "PATIENT_CONFLICT":
      return { ok: false, code: "PATIENT_CONFLICT", message: baseMessage };
    case "STALE_WRITE":
      return { ok: false, code: "STALE_WRITE", message: baseMessage };
    case "IDEMPOTENCY_CONFLICT":
      return { ok: false, code: "IDEMPOTENCY_CONFLICT", message: baseMessage };
    case "COUNTER_EXHAUSTED":
      return { ok: false, code: "COUNTER_EXHAUSTED", message: baseMessage };
    case "INVALID_STATE":
      return { ok: false, code: "INVALID_STATE", message: baseMessage };
    case "CONCURRENCY_CONFLICT":
      return { ok: false, code: "CONCURRENCY_CONFLICT", message: baseMessage };
    case "FORBIDDEN":
      return { ok: false, code: "FORBIDDEN", message: baseMessage };
    case "NOT_FOUND":
      return { ok: false, code: "NOT_FOUND", message: baseMessage };
    case "VALIDATION_ERROR":
      return { ok: false, code: "VALIDATION_ERROR", message: baseMessage };
    default:
      return { ok: false, code: "FAILED", message: baseMessage };
  }
}

function revalidateAppointmentPaths(
  appointmentId?: string,
  clinicDoctorId?: string
): void {
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/appointments");
  revalidatePath("/dashboard/appointments/new");
  revalidatePath("/dashboard/schedules");
  if (appointmentId && isValidUuid(appointmentId)) {
    revalidatePath(`/dashboard/appointments/${appointmentId}`);
  }
  if (clinicDoctorId && isValidUuid(clinicDoctorId)) {
    revalidatePath(`/dashboard/schedules/${clinicDoctorId}`);
  }
}

export async function createAppointmentAction(input: {
  clinicId: string;
  patientId: string;
  clinicDoctorId: string;
  startAt: string;
  expectedScheduleVersion: number;
  idempotencyKey: string;
  expectedConsultationFee: number;
  bookingSource?: StaffBookingSource;
}): Promise<AppointmentActionResult<CreatedAppointmentPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateCreateAppointmentInput(input);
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
      code:
        context?.accessState.status === "restricted"
          ? "RESTRICTED_MEMBERSHIP"
          : "FORBIDDEN",
      message: "Your access to this clinic is restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "appointments.create")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can book appointments.",
    };
  }

  const { data, error } = await context.supabase.rpc("create_appointment", {
    p_clinic_id: validated.data.clinicId,
    p_patient_id: validated.data.patientId,
    p_clinic_doctor_id: validated.data.clinicDoctorId,
    p_start_at: validated.data.startAt,
    p_expected_schedule_version: validated.data.expectedScheduleVersion,
    p_idempotency_key: validated.data.idempotencyKey,
    p_expected_consultation_fee: validated.data.expectedConsultationFee,
    p_booking_source: validated.data.bookingSource,
  });

  const parsed = parseRpcEnvelope<{
    id: string;
    clinic_id: string;
    appointment_code: string;
    patient_id: string;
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
    return mapAppointmentRpcFailure(
      parsed,
      "Unable to schedule the selected appointment."
    );
  }

  revalidateAppointmentPaths(parsed.data.id, parsed.data.clinic_doctor_id);

  return {
    ok: true,
    message: parsed.message ?? "Appointment scheduled successfully.",
    data: {
      id: parsed.data.id,
      clinicId: parsed.data.clinic_id,
      appointmentCode: parsed.data.appointment_code,
      patientId: parsed.data.patient_id,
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

export async function fetchClinicAppointmentsAction(input: {
  clinicId: string;
  startDate?: string | null;
  endDate?: string | null;
  clinicDoctorId?: string | null;
  patientId?: string | null;
  status?: AppointmentStatus | null;
  bookingSource?: AppointmentBookingSource | null;
  cursor?: AppointmentKeysetCursor | null;
  pageSize?: number;
}): Promise<AppointmentActionResult<AppointmentDirectoryPageData>> {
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

  if (
    !hasAnyClinicPermission(context.role, [
      "appointments.view",
      "appointments.view_own",
    ])
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "You do not have permission to view clinic appointments.",
    };
  }

  const res = await loadClinicAppointmentsPage(context.supabase, input);
  if (!res.ok) {
    return {
      ok: false,
      code: res.code,
      message: res.message,
      retryAfterSeconds: res.retryAfterSeconds,
    };
  }

  return { ok: true, data: res.data };
}

export async function fetchAppointmentSummaryAction(
  clinicId: string
): Promise<AppointmentActionResult<AppointmentSummaryData>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  if (!isValidUuid(clinicId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic identifier.",
    };
  }

  const context = await getClinicAccessContext(clinicId);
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

  if (
    !hasAnyClinicPermission(context.role, [
      "appointments.view",
      "appointments.view_own",
    ])
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "You do not have permission to view appointment metrics.",
    };
  }

  const res = await loadClinicAppointmentSummary(context.supabase, clinicId);
  if (!res.ok) {
    return {
      ok: false,
      code: res.code,
      message: res.message,
      retryAfterSeconds: res.retryAfterSeconds,
    };
  }

  return { ok: true, data: res.data };
}

export async function searchPatientsForAppointmentsAction(input: {
  clinicId: string;
  search?: string | null;
  statusFilter?: PatientStatus | null;
}): Promise<
  AppointmentActionResult<{
    rows: ClinicPatientDirectoryRow[];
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

  if (
    !hasAnyClinicPermission(context.role, [
      "appointments.create",
      "appointments.view",
    ])
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "You do not have permission to search clinic patients here.",
    };
  }

  const statusFilter = hasClinicPermission(context.role, "appointments.create")
    ? (input.statusFilter ?? "active")
    : input.statusFilter ?? null;

  const pageRes = await loadClinicPatientsPage(context.supabase, {
    clinicId: input.clinicId,
    search: input.search,
    statusFilter,
    pageSize: 20,
  });

  if (!pageRes.ok) {
    return {
      ok: false,
      code: pageRes.code,
      message: pageRes.message,
      retryAfterSeconds: pageRes.retryAfterSeconds,
    };
  }

  return {
    ok: true,
    data: { rows: pageRes.data.rows },
  };
}

export async function fetchDoctorSlotsForBookingAction(input: {
  clinicId: string;
  clinicDoctorId: string;
  startDate: string;
  endDate: string;
}): Promise<AppointmentActionResult<BookingDoctorSlotsPayload>> {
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
      message: "Valid clinic and doctor identifiers are required.",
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

  if (!hasClinicPermission(context.role, "appointments.create")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can book appointments.",
    };
  }

  const [doctorDetails, slotsResult] = await Promise.all([
    loadClinicDoctorDetails(
      context.supabase,
      input.clinicId,
      input.clinicDoctorId
    ),
    loadDoctorAvailableSlots(
      context.supabase,
      input.clinicId,
      input.clinicDoctorId,
      input.startDate,
      input.endDate,
      context.clinic?.clinic_settings?.timezone ?? "Asia/Kolkata"
    ),
  ]);

  if (!doctorDetails) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Selected clinic doctor was not found.",
    };
  }

  if (!slotsResult.ok) {
    return {
      ok: false,
      code: slotsResult.code,
      message: slotsResult.message,
      retryAfterSeconds: slotsResult.retryAfterSeconds,
    };
  }

  const isBookable =
    doctorDetails.doctorStatus === "active" &&
    doctorDetails.memberStatus === "active" &&
    isPractitionerEligibleRole(doctorDetails.memberRole);

  return {
    ok: true,
    data: {
      slots: isBookable ? slotsResult.data : [],
      doctorInfo: {
        clinicDoctorId: doctorDetails.clinicDoctorId,
        consultationFee: doctorDetails.consultationFee,
        appointmentDuration: doctorDetails.appointmentDuration,
        scheduleVersion: doctorDetails.scheduleVersion,
        currency: doctorDetails.currency,
        doctorStatus: doctorDetails.doctorStatus,
        memberStatus: doctorDetails.memberStatus,
        isBookable,
      },
    },
  };
}
