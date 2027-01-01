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
  loadClinicAppointmentQueueStubs,
  loadClinicQueueOperationsEnabled,
} from "@/lib/queue/data";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import {
  type AppointmentDirectoryPageData,
  type AppointmentHistoryEventItem,
  type AppointmentKeysetCursor,
  type AppointmentSummaryData,
  loadAppointmentHistory,
  loadClinicAppointmentDetails,
  loadClinicAppointmentsPage,
  loadClinicAppointmentSummary,
  loadRescheduleAvailableSlots,
  type RescheduleAvailableSlotItem,
} from "./data";
import {
  type AppointmentChangeReasonCode,
  MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS,
  type StaffBookingSource,
  validateCancelAppointmentInput,
  validateCreateAppointmentInput,
  validateMarkAppointmentNoShowInput,
  validateRescheduleAppointmentInput,
  validateUpdateClinicAppointmentPoliciesInput,
} from "./validation";

export interface FeeChangedPayload {
  currentFee: number;
  currency: string;
  appointmentDurationMinutes: number;
  scheduleVersion: number;
  feeChanged?: boolean;
  durationChanged?: boolean;
}

export interface AppointmentMutationSnapshot {
  id: string;
  clinicId: string;
  appointmentCode: string;
  appointmentEventId: string | null;
  eventType: "rescheduled" | "cancelled" | null;
  status: AppointmentStatus;
  version: number;
  appointmentDate: string;
  startAt: string;
  endAt: string;
  appointmentDurationMinutes: number;
  consultationFee: number;
  currency: string;
  timezone: string;
  scheduleVersion: number;
  bookingSource: AppointmentBookingSource;
  rescheduleCount: number;
  patientRescheduleCount: number;
  lastRescheduledAt: string | null;
  lastRescheduleReasonCode: AppointmentChangeReasonCode | null;
  cancelledAt: string | null;
  cancellationReasonCode: AppointmentChangeReasonCode | null;
  reasonCode: AppointmentChangeReasonCode | null;
  actorType: "clinic_staff" | "patient_account" | null;
}

export interface AppointmentMutationResultPayload
  extends AppointmentMutationSnapshot {
  idempotentReplay: boolean;
  supersededByLaterChanges: boolean;
  replayedMutation: AppointmentMutationSnapshot;
  currentAppointment: AppointmentMutationSnapshot;
}

export interface ClinicPoliciesUpdatedPayload {
  clinicId: string;
  allowPatientSelfCancellation: boolean;
  allowPatientSelfRescheduling: boolean;
  patientCancellationCutoffMinutes: number;
  patientRescheduleCutoffMinutes: number;
  maxPatientReschedulesPerAppointment: number;
  policyVersion: number;
  updatedAt: string;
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
    | "POLICY_RESTRICTED"
    | "POLICY_WINDOW_EXPIRED"
    | "RESCHEDULE_LIMIT_REACHED"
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
    feeChanged:
      typeof obj.fee_changed === "boolean" ? obj.fee_changed : undefined,
    durationChanged:
      typeof obj.duration_changed === "boolean"
        ? obj.duration_changed
        : undefined,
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
    case "POLICY_RESTRICTED":
      return { ok: false, code: "POLICY_RESTRICTED", message: baseMessage };
    case "POLICY_WINDOW_EXPIRED":
      return { ok: false, code: "POLICY_WINDOW_EXPIRED", message: baseMessage };
    case "RESCHEDULE_LIMIT_REACHED":
      return {
        ok: false,
        code: "RESCHEDULE_LIMIT_REACHED",
        message: baseMessage,
      };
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
  revalidatePath("/dashboard/queue");
  revalidatePath("/dashboard/schedules");
  revalidatePath("/my-appointments");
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

  let queueStubs = res.data.queueStubs;
  if (
    res.data.rows.length > 0 &&
    hasAnyClinicPermission(context.role, ["queues.view", "queues.view_own"])
  ) {
    const queueEnabled = await loadClinicQueueOperationsEnabled(
      context.supabase,
      input.clinicId
    );
    if (queueEnabled) {
      const stubRes = await loadClinicAppointmentQueueStubs(
        context.supabase,
        input.clinicId,
        res.data.rows.map((r) => r.id)
      );
      if (stubRes.ok) {
        queueStubs = stubRes.data;
      }
    }
  }

  return {
    ok: true,
    data: {
      ...res.data,
      queueStubs,
    },
  };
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

function parseMutationSnapshot(raw: unknown): AppointmentMutationSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || typeof obj.clinic_id !== "string") {
    return null;
  }
  return {
    id: obj.id,
    clinicId: obj.clinic_id,
    appointmentCode: String(obj.appointment_code ?? ""),
    appointmentEventId:
      typeof obj.appointment_event_id === "string"
        ? obj.appointment_event_id
        : null,
    eventType:
      obj.event_type === "cancelled" || obj.event_type === "rescheduled"
        ? obj.event_type
        : null,
    status: String(obj.status ?? "scheduled") as AppointmentStatus,
    version: Number(obj.version ?? 1),
    appointmentDate: String(obj.appointment_date ?? ""),
    startAt: String(obj.start_at ?? ""),
    endAt: String(obj.end_at ?? ""),
    appointmentDurationMinutes: Number(obj.appointment_duration_minutes ?? 15),
    consultationFee: Number(obj.consultation_fee ?? 0),
    currency: String(obj.currency ?? "INR"),
    timezone: String(obj.timezone ?? "Asia/Kolkata"),
    scheduleVersion: Number(obj.schedule_version ?? 1),
    bookingSource: String(
      obj.booking_source ?? "staff"
    ) as AppointmentBookingSource,
    rescheduleCount: Number(obj.reschedule_count ?? 0),
    patientRescheduleCount: Number(obj.patient_reschedule_count ?? 0),
    lastRescheduledAt:
      typeof obj.last_rescheduled_at === "string"
        ? obj.last_rescheduled_at
        : null,
    lastRescheduleReasonCode:
      typeof obj.last_reschedule_reason_code === "string"
        ? (obj.last_reschedule_reason_code as AppointmentChangeReasonCode)
        : null,
    cancelledAt:
      typeof obj.cancelled_at === "string" ? obj.cancelled_at : null,
    cancellationReasonCode:
      typeof obj.cancellation_reason_code === "string"
        ? (obj.cancellation_reason_code as AppointmentChangeReasonCode)
        : null,
    reasonCode:
      typeof obj.reason_code === "string"
        ? (obj.reason_code as AppointmentChangeReasonCode)
        : null,
    actorType:
      obj.actor_type === "patient_account"
        ? "patient_account"
        : obj.actor_type === "clinic_staff"
          ? "clinic_staff"
          : null,
  };
}

function parseMutationResultPayload(
  raw: Record<string, unknown>
): AppointmentMutationResultPayload | null {
  const top = parseMutationSnapshot(raw);
  if (!top) {
    return null;
  }
  const replayed = parseMutationSnapshot(raw.replayed_mutation) ?? top;
  const current = parseMutationSnapshot(raw.current_appointment) ?? top;
  return {
    ...top,
    idempotentReplay: Boolean(raw.idempotent_replay),
    supersededByLaterChanges: Boolean(raw.superseded_by_later_changes),
    replayedMutation: replayed,
    currentAppointment: current,
  };
}

export async function cancelAppointmentAction(input: {
  clinicId: string;
  appointmentId: string;
  reasonCode: string;
  expectedVersion: number;
  idempotencyKey: string;
}): Promise<AppointmentActionResult<AppointmentMutationResultPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateCancelAppointmentInput(input);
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
      message: "Your access to this clinic is currently restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "appointments.cancel")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can cancel appointments.",
    };
  }

  const { data, error } = await context.supabase.rpc("cancel_appointment", {
    p_clinic_id: validated.data.clinicId,
    p_appointment_id: validated.data.appointmentId,
    p_reason_code: validated.data.reasonCode,
    p_expected_version: validated.data.expectedVersion,
    p_idempotency_key: validated.data.idempotencyKey,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapAppointmentRpcFailure(
      parsed,
      "Unable to cancel appointment. Please refresh and try again."
    );
  }

  const payload = parseMutationResultPayload(parsed.data);
  if (!payload) {
    return {
      ok: false,
      code: "FAILED",
      message: "Cancellation returned an unexpected response.",
    };
  }

  revalidateAppointmentPaths(payload.id);
  revalidatePath("/my-appointments");

  return {
    ok: true,
    message: parsed.message ?? "Appointment cancelled successfully.",
    data: payload,
  };
}

export async function rescheduleAppointmentAction(input: {
  clinicId: string;
  appointmentId: string;
  newStartAt: string;
  expectedScheduleVersion: number;
  expectedConsultationFee: number;
  expectedDurationMinutes: number;
  reasonCode: string;
  expectedVersion: number;
  idempotencyKey: string;
}): Promise<AppointmentActionResult<AppointmentMutationResultPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateRescheduleAppointmentInput(input);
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
      message: "Your access to this clinic is currently restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "appointments.reschedule")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can reschedule appointments.",
    };
  }

  const { data, error } = await context.supabase.rpc("reschedule_appointment", {
    p_clinic_id: validated.data.clinicId,
    p_appointment_id: validated.data.appointmentId,
    p_new_start_at: validated.data.newStartAt,
    p_expected_schedule_version: validated.data.expectedScheduleVersion,
    p_expected_consultation_fee: validated.data.expectedConsultationFee,
    p_expected_duration_minutes: validated.data.expectedDurationMinutes,
    p_reason_code: validated.data.reasonCode,
    p_expected_version: validated.data.expectedVersion,
    p_idempotency_key: validated.data.idempotencyKey,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapAppointmentRpcFailure(
      parsed,
      "Unable to reschedule appointment. Please refresh and try again."
    );
  }

  const payload = parseMutationResultPayload(parsed.data);
  if (!payload) {
    return {
      ok: false,
      code: "FAILED",
      message: "Reschedule returned an unexpected response.",
    };
  }

  revalidateAppointmentPaths(payload.id);
  revalidatePath("/my-appointments");

  return {
    ok: true,
    message: parsed.message ?? "Appointment rescheduled successfully.",
    data: payload,
  };
}

export async function fetchAppointmentHistoryAction(input: {
  clinicId: string;
  appointmentId: string;
}): Promise<AppointmentActionResult<AppointmentHistoryEventItem[]>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  if (!isValidUuid(input.clinicId) || !isValidUuid(input.appointmentId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic or appointment identifier.",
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
      message: "Your access to this clinic is currently restricted.",
    };
  }

  if (
    !hasAnyClinicPermission(context.role, [
      "appointments.history.view",
      "appointments.view",
      "appointments.view_own",
    ])
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "You are not authorized to view appointment history.",
    };
  }

  const result = await loadAppointmentHistory(
    context.supabase,
    input.clinicId,
    input.appointmentId
  );

  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      retryAfterSeconds: result.retryAfterSeconds,
    };
  }

  return { ok: true, data: result.data };
}

export async function fetchRescheduleSlotsAction(input: {
  clinicId: string;
  appointmentId: string;
  startDate: string;
  endDate: string;
}): Promise<
  AppointmentActionResult<{
    slots: RescheduleAvailableSlotItem[];
    doctorStatus: ClinicDoctorStatus;
    memberStatus: ClinicMemberStatus;
    patientStatus: PatientStatus;
    consultationFee: number;
    appointmentDuration: number;
    scheduleVersion: number;
    currency: string;
    isEligibleToReschedule: boolean;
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

  if (
    !isValidUuid(input.clinicId) ||
    !isValidUuid(input.appointmentId) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(input.startDate) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(input.endDate)
  ) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Valid clinic, appointment, and date range are required.",
    };
  }

  const startMs = Date.parse(`${input.startDate}T00:00:00Z`);
  const endMs = Date.parse(`${input.endDate}T00:00:00Z`);
  const spanDays = Math.floor((endMs - startMs) / 86_400_000) + 1;
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    spanDays < 1 ||
    spanDays > MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS
  ) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: `Slot lookup range must be between 1 and ${MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS} days inclusive.`,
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
      message: "Your access to this clinic is currently restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "appointments.reschedule")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can reschedule appointments.",
    };
  }

  const detailResult = await loadClinicAppointmentDetails(
    context.supabase,
    input.clinicId,
    input.appointmentId
  );
  if (!detailResult.ok) {
    return {
      ok: false,
      code: detailResult.code,
      message: detailResult.message,
      retryAfterSeconds: detailResult.retryAfterSeconds,
    };
  }

  const [doctorDetails, slotsResult] = await Promise.all([
    loadClinicDoctorDetails(context.supabase, input.clinicId, detailResult.data.clinicDoctorId),
    loadRescheduleAvailableSlots(context.supabase, {
      clinicId: input.clinicId,
      appointmentId: input.appointmentId,
      startDate: input.startDate,
      endDate: input.endDate,
    }),
  ]);

  if (!doctorDetails) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Associated clinic doctor was not found.",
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

  const isEligibleToReschedule =
    detailResult.data.status === "scheduled" &&
    Date.parse(detailResult.data.startAt) > Date.now() &&
    detailResult.data.patientStatus === "active" &&
    doctorDetails.doctorStatus === "active" &&
    doctorDetails.memberStatus === "active" &&
    isPractitionerEligibleRole(doctorDetails.memberRole);

  return {
    ok: true,
    data: {
      slots: isEligibleToReschedule ? slotsResult.data : [],
      doctorStatus: doctorDetails.doctorStatus,
      memberStatus: doctorDetails.memberStatus,
      patientStatus: detailResult.data.patientStatus,
      consultationFee: doctorDetails.consultationFee,
      appointmentDuration: doctorDetails.appointmentDuration,
      scheduleVersion: doctorDetails.scheduleVersion,
      currency: doctorDetails.currency,
      isEligibleToReschedule,
    },
  };
}

export async function updateClinicAppointmentPoliciesAction(input: {
  clinicId: string;
  allowPatientSelfCancellation: boolean;
  allowPatientSelfRescheduling: boolean;
  patientCancellationCutoffMinutes: number;
  patientRescheduleCutoffMinutes: number;
  maxPatientReschedulesPerAppointment: number;
  expectedPolicyVersion: number;
}): Promise<AppointmentActionResult<ClinicPoliciesUpdatedPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateUpdateClinicAppointmentPoliciesInput(input);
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
      message: "Your access to this clinic is currently restricted.",
    };
  }

  if (!hasClinicPermission(context.role, "clinic.settings.update")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners can update cancellation and rescheduling policies.",
    };
  }

  const { data, error } = await context.supabase.rpc(
    "update_clinic_appointment_policies",
    {
      p_clinic_id: validated.data.clinicId,
      p_allow_patient_self_cancellation:
        validated.data.allowPatientSelfCancellation,
      p_allow_patient_self_rescheduling:
        validated.data.allowPatientSelfRescheduling,
      p_patient_cancellation_cutoff_minutes:
        validated.data.patientCancellationCutoffMinutes,
      p_patient_reschedule_cutoff_minutes:
        validated.data.patientRescheduleCutoffMinutes,
      p_max_patient_reschedules_per_appointment:
        validated.data.maxPatientReschedulesPerAppointment,
      p_expected_policy_version: validated.data.expectedPolicyVersion,
    }
  );

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapAppointmentRpcFailure(
      parsed,
      "Unable to save clinic cancellation and rescheduling policies."
    );
  }

  const raw = parsed.data;
  revalidatePath("/dashboard/clinic");
  revalidatePath("/dashboard/appointments");
  revalidatePath("/my-appointments");
  if (context.clinic?.slug) {
    revalidatePath(`/book/${context.clinic.slug}`);
  }

  return {
    ok: true,
    message: parsed.message ?? "Clinic appointment policies saved.",
    data: {
      clinicId: String(raw.clinic_id ?? validated.data.clinicId),
      allowPatientSelfCancellation: Boolean(raw.allow_patient_self_cancellation),
      allowPatientSelfRescheduling: Boolean(raw.allow_patient_self_rescheduling),
      patientCancellationCutoffMinutes: Number(
        raw.patient_cancellation_cutoff_minutes ?? 120
      ),
      patientRescheduleCutoffMinutes: Number(
        raw.patient_reschedule_cutoff_minutes ?? 120
      ),
      maxPatientReschedulesPerAppointment: Number(
        raw.max_patient_reschedules_per_appointment ?? 2
      ),
      policyVersion: Number(raw.policy_version ?? 1),
      updatedAt: String(raw.updated_at ?? new Date().toISOString()),
    },
  };
}

export interface AppointmentNoShowPayload {
  id: string;
  clinicId: string;
  appointmentCode: string;
  appointmentEventId: string | null;
  status: AppointmentStatus;
  version: number;
  idempotentReplay: boolean;
  supersededByLaterChanges: boolean;
}

export async function markAppointmentNoShowAction(input: {
  clinicId: string;
  appointmentId: string;
  expectedVersion: number;
  idempotencyKey: string;
}): Promise<AppointmentActionResult<AppointmentNoShowPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateMarkAppointmentNoShowInput(input);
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
      message: "Your access to this clinic is currently restricted.",
    };
  }

  if (
    !hasAnyClinicPermission(context.role, [
      "queues.no_show",
      "appointments.cancel",
    ])
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can mark appointments as no-show.",
    };
  }

  const { data, error } = await context.supabase.rpc(
    "mark_appointment_no_show",
    {
      p_clinic_id: validated.data.clinicId,
      p_appointment_id: validated.data.appointmentId,
      p_expected_version: validated.data.expectedVersion,
      p_idempotency_key: validated.data.idempotencyKey,
    }
  );

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapAppointmentRpcFailure(
      parsed,
      "Unable to mark appointment as no-show."
    );
  }

  const raw = parsed.data;
  revalidateAppointmentPaths(validated.data.appointmentId);

  return {
    ok: true,
    message: parsed.message ?? "Appointment marked as no-show.",
    data: {
      id: String(raw.id ?? validated.data.appointmentId),
      clinicId: String(raw.clinic_id ?? validated.data.clinicId),
      appointmentCode: String(raw.appointment_code ?? ""),
      appointmentEventId:
        typeof raw.appointment_event_id === "string"
          ? raw.appointment_event_id
          : null,
      status: (raw.status as AppointmentStatus | undefined) ?? "no_show",
      version: Number(raw.version ?? validated.data.expectedVersion + 1),
      idempotentReplay: Boolean(raw.idempotent_replay),
      supersededByLaterChanges: Boolean(raw.superseded_by_later_changes),
    },
  };
}
