import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@doctor-crm/database";
import { isValidUuid } from "@/lib/rbac/invitations";
import type {
  AppointmentBookingSource,
  AppointmentStatus,
  ClinicDoctorStatus,
  ClinicMemberStatus,
  ClinicRole,
  PatientGender,
  PatientStatus,
} from "@/lib/rbac/permissions";
import type { DirectoryAppointmentQueueStub } from "@/lib/queue/data";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import {
  APPOINTMENT_PAGE_SIZE_DEFAULT,
  type AppointmentChangeReasonCode,
  type AppointmentEventType,
  validateAppointmentDirectoryFilterInput,
} from "./validation";

export interface AppointmentSummaryData {
  clinicId: string;
  clinicTimezone: string;
  clinicToday: string;
  todayTotal: number;
  todayScheduled: number;
  todayCheckedIn: number;
  todayInProgress: number;
  todayCompleted: number;
  todayCancelled: number;
  todayNoShow: number;
  upcoming7DaysScheduled: number;
  scope: "clinic" | "own";
}

export interface AppointmentDirectoryRow {
  id: string;
  clinicId: string;
  appointmentCode: string;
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
  patientId: string;
  patientCode: string;
  patientFullName: string;
  patientStatus: PatientStatus;
  patientPhone: string | null;
  clinicDoctorId: string;
  doctorProfessionalName: string;
  doctorSpecialization: string;
  doctorStatus: ClinicDoctorStatus;
  createdAt: string;
  updatedAt: string;
  rescheduleCount: number;
  patientRescheduleCount: number;
  lastRescheduledAt: string | null;
  cancelledAt: string | null;
  cancellationReasonCode: AppointmentChangeReasonCode | null;
}

export interface AppointmentDetailRecord {
  id: string;
  clinicId: string;
  appointmentCode: string;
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
  bookingActorType: "clinic_staff" | "patient_account";
  version: number;
  patientId: string;
  patientCode: string;
  patientFullName: string;
  patientGender: PatientGender | null;
  patientDateOfBirth: string | null;
  patientApproximateBirthYear: number | null;
  patientPhone: string | null;
  patientEmail: string | null;
  patientStatus: PatientStatus;
  clinicDoctorId: string;
  doctorProfessionalName: string;
  doctorSpecialization: string;
  doctorQualifications: string;
  doctorRegistrationNumber: string | null;
  doctorRegistrationCouncil: string | null;
  doctorStatus: ClinicDoctorStatus;
  doctorMemberStatus: ClinicMemberStatus;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  rescheduleCount: number;
  patientRescheduleCount: number;
  lastRescheduledAt: string | null;
  lastRescheduledByName: string | null;
  lastRescheduledByActorType: "clinic_staff" | "patient_account" | null;
  lastRescheduleReasonCode: AppointmentChangeReasonCode | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancelledByActorType: "clinic_staff" | "patient_account" | null;
  cancellationReasonCode: AppointmentChangeReasonCode | null;
  doctorMemberRole: ClinicRole | null;
}

export interface AppointmentHistoryEventItem {
  eventId: string;
  clinicId: string;
  appointmentId: string;
  eventType: AppointmentEventType;
  appointmentVersion: number;
  previousStatus: AppointmentStatus | null;
  newStatus: AppointmentStatus;
  previousAppointmentDate: string | null;
  previousStartAt: string | null;
  previousEndAt: string | null;
  previousDurationMinutes: number | null;
  previousConsultationFee: number | null;
  previousScheduleVersion: number | null;
  previousRescheduleCount: number | null;
  previousPatientRescheduleCount: number | null;
  newAppointmentDate: string;
  newStartAt: string;
  newEndAt: string;
  newDurationMinutes: number;
  newConsultationFee: number;
  newScheduleVersion: number;
  newRescheduleCount: number;
  newPatientRescheduleCount: number;
  currency: string;
  timezone: string;
  reasonCode: AppointmentChangeReasonCode | null;
  actorType: "clinic_staff" | "patient_account";
  actorRole: string | null;
  actorDisplayName: string;
  createdAt: string;
}

export interface RescheduleAvailableSlotItem {
  slotDate: string;
  slotStartAt: string;
  slotEndAt: string;
  startLocalTime: string;
  endLocalTime: string;
  durationMinutes: number;
  scheduleSource: string;
  scheduleVersion: number;
  clinicTimezone: string;
  consultationFee: number;
  currency: string;
}

export interface AppointmentKeysetCursor {
  startAt: string;
  id: string;
}

export interface AppointmentDirectoryPageData {
  rows: AppointmentDirectoryRow[];
  hasMore: boolean;
  nextCursor: AppointmentKeysetCursor | null;
  queueStubs?: Record<string, DirectoryAppointmentQueueStub>;
}

export type AppointmentReadResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      code:
        | "FORBIDDEN"
        | "NOT_FOUND"
        | "RATE_LIMITED"
        | "VALIDATION_ERROR"
        | "FAILED";
      message: string;
      retryAfterSeconds?: number;
    };

function mapAppointmentReadError<T>(
  error: unknown,
  fallbackMessage: string
): AppointmentReadResult<T> {
  const parsedResult = parseRpcEnvelope<unknown>(null, error);
  const parsed: ParsedRpcError | null = !parsedResult.ok ? parsedResult : null;
  if (parsed && isRateLimitedError(parsed)) {
    return {
      ok: false,
      code: "RATE_LIMITED",
      message:
        parsed.message ??
        "Too many appointment requests. Please wait before trying again.",
      retryAfterSeconds: parsed.retryAfterSeconds,
    };
  }

  const pgCode =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";

  if (pgCode === "42501" || parsed?.code === "FORBIDDEN") {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        parsed?.message ?? "You are not authorized to view these appointments.",
    };
  }

  if (pgCode === "22023" || parsed?.code === "VALIDATION_ERROR") {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: parsed?.message ?? fallbackMessage,
    };
  }

  return {
    ok: false,
    code: "FAILED",
    message: parsed?.message ?? fallbackMessage,
  };
}

function mapDirectoryRow(
  row: Database["public"]["Functions"]["get_clinic_appointments_v2"]["Returns"][number]
): AppointmentDirectoryRow {
  return {
    id: row.id,
    clinicId: row.clinic_id,
    appointmentCode: row.appointment_code,
    appointmentDate: row.appointment_date,
    startAt: row.start_at,
    endAt: row.end_at,
    appointmentDurationMinutes: row.appointment_duration_minutes,
    consultationFee: Number(row.consultation_fee),
    currency: row.currency,
    timezone: row.timezone,
    scheduleVersion: row.schedule_version,
    status: row.status,
    bookingSource: row.booking_source,
    patientId: row.patient_id,
    patientCode: row.patient_code,
    patientFullName: row.patient_full_name,
    patientStatus: row.patient_status,
    patientPhone: row.patient_phone,
    clinicDoctorId: row.clinic_doctor_id,
    doctorProfessionalName: row.doctor_professional_name,
    doctorSpecialization: row.doctor_specialization,
    doctorStatus: row.doctor_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    rescheduleCount: row.reschedule_count,
    patientRescheduleCount: row.patient_reschedule_count,
    lastRescheduledAt: row.last_rescheduled_at,
    cancelledAt: row.cancelled_at,
    cancellationReasonCode: row.cancellation_reason_code,
  };
}

export async function checkClinicDoctorAppointmentEligibility(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  userId: string,
  role: ClinicRole
): Promise<boolean> {
  if (role !== "doctor") {
    return true;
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

export async function loadClinicAppointmentSummary(
  supabase: SupabaseClient<Database>,
  clinicId: string
): Promise<AppointmentReadResult<AppointmentSummaryData>> {
  if (!isValidUuid(clinicId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic identifier.",
    };
  }

  const { data, error } = await supabase.rpc(
    "get_clinic_appointment_operational_summary_v2",
    {
      p_clinic_id: clinicId,
    }
  );

  if (error) {
    return mapAppointmentReadError(
      error,
      "Unable to load appointment summary metrics."
    );
  }

  const row = Array.isArray(data) && data.length > 0 ? data[0] : null;
  if (!row) {
    return {
      ok: false,
      code: "FAILED",
      message: "Appointment summary returned no data.",
    };
  }

  return {
    ok: true,
    data: {
      clinicId: row.clinic_id,
      clinicTimezone: row.clinic_timezone,
      clinicToday: row.clinic_today,
      todayTotal: row.today_total,
      todayScheduled: row.today_scheduled,
      todayCheckedIn: row.today_checked_in,
      todayInProgress: row.today_in_progress,
      todayCompleted: row.today_completed,
      todayCancelled: row.today_cancelled,
      todayNoShow: row.today_no_show,
      upcoming7DaysScheduled: row.upcoming_7_days_scheduled,
      scope: row.scope === "own" ? "own" : "clinic",
    },
  };
}

export async function loadClinicAppointmentsPage(
  supabase: SupabaseClient<Database>,
  params: {
    clinicId: string;
    startDate?: string | null;
    endDate?: string | null;
    clinicDoctorId?: string | null;
    patientId?: string | null;
    status?: AppointmentStatus | null;
    bookingSource?: AppointmentBookingSource | null;
    cursor?: AppointmentKeysetCursor | null;
    pageSize?: number;
  }
): Promise<AppointmentReadResult<AppointmentDirectoryPageData>> {
  const validated = validateAppointmentDirectoryFilterInput({
    clinicId: params.clinicId,
    startDate: params.startDate,
    endDate: params.endDate,
    clinicDoctorId: params.clinicDoctorId,
    patientId: params.patientId,
    status: params.status,
    bookingSource: params.bookingSource,
    cursorStartAt: params.cursor?.startAt,
    cursorId: params.cursor?.id,
    pageSize: params.pageSize ?? APPOINTMENT_PAGE_SIZE_DEFAULT,
  });

  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
    };
  }

  const { data, error } = await supabase.rpc("get_clinic_appointments_v2", {
    p_clinic_id: validated.data.clinicId,
    p_start_date: validated.data.startDate ?? undefined,
    p_end_date: validated.data.endDate ?? undefined,
    p_clinic_doctor_id: validated.data.clinicDoctorId ?? undefined,
    p_patient_id: validated.data.patientId ?? undefined,
    p_status: validated.data.status ?? undefined,
    p_booking_source: validated.data.bookingSource ?? undefined,
    p_cursor_start_at: validated.data.cursorStartAt ?? undefined,
    p_cursor_id: validated.data.cursorId ?? undefined,
    p_page_size: validated.data.pageSize,
  });

  if (error) {
    return mapAppointmentReadError(
      error,
      "Unable to load clinic appointments."
    );
  }

  const rawRows = Array.isArray(data) ? data : [];
  const rows = rawRows.map(mapDirectoryRow);
  const hasMore = rawRows.some((item) => item.has_more === true);
  const lastRow = rows[rows.length - 1] ?? null;

  return {
    ok: true,
    data: {
      rows,
      hasMore,
      nextCursor:
        hasMore && lastRow
          ? { startAt: lastRow.startAt, id: lastRow.id }
          : null,
    },
  };
}

export async function loadClinicAppointmentDetails(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  appointmentId: string
): Promise<AppointmentReadResult<AppointmentDetailRecord>> {
  if (!isValidUuid(clinicId) || !isValidUuid(appointmentId)) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Requested appointment was not found in this clinic.",
    };
  }

  const { data, error } = await supabase.rpc("get_clinic_appointment_details_v2", {
    p_clinic_id: clinicId,
    p_appointment_id: appointmentId,
  });

  if (error) {
    return mapAppointmentReadError(
      error,
      "Unable to load appointment details."
    );
  }

  const row = Array.isArray(data) && data.length > 0 ? data[0] : null;
  if (!row) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message:
        "This appointment does not exist in the selected clinic or is restricted.",
    };
  }

  return {
    ok: true,
    data: {
      id: row.id,
      clinicId: row.clinic_id,
      appointmentCode: row.appointment_code,
      appointmentDate: row.appointment_date,
      startAt: row.start_at,
      endAt: row.end_at,
      appointmentDurationMinutes: row.appointment_duration_minutes,
      consultationFee: Number(row.consultation_fee),
      currency: row.currency,
      timezone: row.timezone,
      scheduleVersion: row.schedule_version,
      status: row.status,
      bookingSource: row.booking_source,
      bookingActorType:
        row.booking_actor_type === "patient_account"
          ? "patient_account"
          : "clinic_staff",
      version: row.version,
      patientId: row.patient_id,
      patientCode: row.patient_code,
      patientFullName: row.patient_full_name,
      patientGender: row.patient_gender,
      patientDateOfBirth: row.patient_date_of_birth,
      patientApproximateBirthYear: row.patient_approximate_birth_year,
      patientPhone: row.patient_phone,
      patientEmail: row.patient_email,
      patientStatus: row.patient_status,
      clinicDoctorId: row.clinic_doctor_id,
      doctorProfessionalName: row.doctor_professional_name,
      doctorSpecialization: row.doctor_specialization,
      doctorQualifications: row.doctor_qualifications,
      doctorRegistrationNumber: row.doctor_registration_number,
      doctorRegistrationCouncil: row.doctor_registration_council,
      doctorStatus: row.doctor_status,
      doctorMemberStatus: row.doctor_member_status,
      createdByName: row.created_by_name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      rescheduleCount: row.reschedule_count,
      patientRescheduleCount: row.patient_reschedule_count,
      lastRescheduledAt: row.last_rescheduled_at,
      lastRescheduledByName: row.last_rescheduled_by_name,
      lastRescheduledByActorType:
        row.last_rescheduled_by_actor_type === "patient_account"
          ? "patient_account"
          : row.last_rescheduled_by_actor_type === "clinic_staff"
            ? "clinic_staff"
            : null,
      lastRescheduleReasonCode: row.last_reschedule_reason_code,
      cancelledAt: row.cancelled_at,
      cancelledByName: row.cancelled_by_name,
      cancelledByActorType:
        row.cancelled_by_actor_type === "patient_account"
          ? "patient_account"
          : row.cancelled_by_actor_type === "clinic_staff"
            ? "clinic_staff"
            : null,
      cancellationReasonCode: row.cancellation_reason_code,
      doctorMemberRole: row.doctor_member_role,
    },
  };
}

export async function loadAppointmentHistory(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  appointmentId: string
): Promise<AppointmentReadResult<AppointmentHistoryEventItem[]>> {
  if (!isValidUuid(clinicId) || !isValidUuid(appointmentId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic or appointment identifier.",
    };
  }

  const { data, error } = await supabase.rpc("get_appointment_history", {
    p_clinic_id: clinicId,
    p_appointment_id: appointmentId,
  });

  if (error) {
    return mapAppointmentReadError(
      error,
      "Unable to load appointment lifecycle history."
    );
  }

  const rows = (Array.isArray(data) ? data : []).map(
    (
      row: Database["public"]["Functions"]["get_appointment_history"]["Returns"][number]
    ): AppointmentHistoryEventItem => ({
      eventId: row.event_id,
      clinicId: row.clinic_id,
      appointmentId: row.appointment_id,
      eventType: row.event_type,
      appointmentVersion: row.appointment_version,
      previousStatus: row.previous_status,
      newStatus: row.new_status,
      previousAppointmentDate: row.previous_appointment_date,
      previousStartAt: row.previous_start_at,
      previousEndAt: row.previous_end_at,
      previousDurationMinutes: row.previous_duration_minutes,
      previousConsultationFee:
        row.previous_consultation_fee === null
          ? null
          : Number(row.previous_consultation_fee),
      previousScheduleVersion: row.previous_schedule_version,
      previousRescheduleCount: row.previous_reschedule_count,
      previousPatientRescheduleCount: row.previous_patient_reschedule_count,
      newAppointmentDate: row.new_appointment_date,
      newStartAt: row.new_start_at,
      newEndAt: row.new_end_at,
      newDurationMinutes: row.new_duration_minutes,
      newConsultationFee: Number(row.new_consultation_fee),
      newScheduleVersion: row.new_schedule_version,
      newRescheduleCount: row.new_reschedule_count,
      newPatientRescheduleCount: row.new_patient_reschedule_count,
      currency: row.currency,
      timezone: row.timezone,
      reasonCode: row.reason_code,
      actorType:
        row.actor_type === "patient_account" ? "patient_account" : "clinic_staff",
      actorRole: row.actor_role,
      actorDisplayName: row.actor_display_name,
      createdAt: row.created_at,
    })
  );

  return { ok: true, data: rows };
}

export async function loadRescheduleAvailableSlots(
  supabase: SupabaseClient<Database>,
  params: {
    clinicId: string;
    appointmentId: string;
    startDate: string;
    endDate: string;
  }
): Promise<AppointmentReadResult<RescheduleAvailableSlotItem[]>> {
  if (!isValidUuid(params.clinicId) || !isValidUuid(params.appointmentId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic or appointment identifier.",
    };
  }

  const { data, error } = await supabase.rpc("get_reschedule_available_slots", {
    p_clinic_id: params.clinicId,
    p_appointment_id: params.appointmentId,
    p_start_date: params.startDate,
    p_end_date: params.endDate,
  });

  if (error) {
    return mapAppointmentReadError(
      error,
      "Unable to load available reschedule slots."
    );
  }

  const rows = (Array.isArray(data) ? data : []).map(
    (
      row: Database["public"]["Functions"]["get_reschedule_available_slots"]["Returns"][number]
    ): RescheduleAvailableSlotItem => ({
      slotDate: row.slot_date,
      slotStartAt: row.slot_start_at,
      slotEndAt: row.slot_end_at,
      startLocalTime: row.start_local_time,
      endLocalTime: row.end_local_time,
      durationMinutes: row.duration_minutes,
      scheduleSource: row.schedule_source,
      scheduleVersion: row.schedule_version,
      clinicTimezone: row.clinic_timezone,
      consultationFee: Number(row.consultation_fee),
      currency: row.currency,
    })
  );

  return { ok: true, data: rows };
}
