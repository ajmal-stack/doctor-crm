import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@doctor-crm/database";
import { isValidUuid } from "@/lib/rbac/invitations";
import type {
  ClinicDoctorStatus,
  ClinicMemberStatus,
  ClinicRole,
} from "@/lib/rbac/permissions";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import {
  type ScheduleExceptionReason,
  type ScheduleExceptionType,
  validateDateRangeQuery,
  type WeekdayNumber,
} from "./validation";

export interface WeeklyIntervalItem {
  id: string;
  dayOfWeek: WeekdayNumber;
  startTime: string;
  endTime: string;
  startMinute: number;
  endMinute: number;
  updatedAt: string;
}

export interface ClinicDoctorScheduleData {
  clinicDoctorId: string;
  clinicId: string;
  isOwnProfile: boolean;
  professionalName: string;
  specialization: string;
  doctorStatus: ClinicDoctorStatus;
  memberRole: ClinicRole;
  memberStatus: ClinicMemberStatus;
  appointmentDuration: number;
  scheduleVersion: number;
  clinicTimezone: string;
  clinicToday: string;
  weeklyIntervals: WeeklyIntervalItem[];
}

export interface ScheduleExceptionItem {
  id: string;
  exceptionDate: string;
  exceptionType: ScheduleExceptionType;
  reasonCategory: ScheduleExceptionReason;
  startTime: string | null;
  endTime: string | null;
  effectiveStartMinute: number;
  effectiveEndMinute: number;
  updatedAt: string;
}

export interface DoctorScheduleExceptionsData {
  clinicDoctorId: string;
  clinicId: string;
  scheduleVersion: number;
  clinicTimezone: string;
  clinicToday: string;
  startDate: string;
  endDate: string;
  exceptions: ScheduleExceptionItem[];
}

export interface AvailableSlotItem {
  slotDate: string;
  slotStartAt: string;
  slotEndAt: string;
  startLocalTime: string;
  endLocalTime: string;
  durationMinutes: number;
  scheduleSource: "weekly" | "custom_window";
  scheduleVersion: number;
  clinicTimezone: string;
}

export type ScheduleReadResult<T> =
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

function mapScheduleRpcError<T>(
  parsed: ParsedRpcError,
  fallbackMessage: string
): ScheduleReadResult<T> {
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

  if (parsed.code === "FORBIDDEN" || parsed.code === "42501" || parsed.status === 403) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        parsed.message ?? "You are not authorized to view doctor schedules.",
    };
  }

  if (parsed.code === "NOT_FOUND" || parsed.status === 404) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: parsed.message ?? "Doctor schedule not found in this clinic.",
    };
  }

  if (parsed.code === "VALIDATION_ERROR" || parsed.code === "22023" || parsed.status === 400) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: parsed.message ?? "Invalid schedule request parameters.",
    };
  }

  return {
    ok: false,
    code: "FAILED",
    message: parsed.message ?? fallbackMessage,
  };
}

interface RawSchedulePayload {
  clinic_doctor_id: string;
  clinic_id: string;
  is_own_profile: boolean;
  professional_name: string;
  specialization: string;
  doctor_status: ClinicDoctorStatus;
  member_role: ClinicRole;
  member_status: ClinicMemberStatus;
  appointment_duration: number;
  schedule_version: number;
  clinic_timezone: string;
  clinic_today: string;
  weekly_intervals: {
    id: string;
    day_of_week: number;
    start_time: string;
    end_time: string;
    start_minute: number;
    end_minute: number;
    updated_at: string;
  }[];
}

interface RawExceptionsPayload {
  clinic_doctor_id: string;
  clinic_id: string;
  schedule_version: number;
  clinic_timezone: string;
  clinic_today: string;
  start_date: string;
  end_date: string;
  exceptions: {
    id: string;
    exception_date: string;
    exception_type: ScheduleExceptionType;
    reason_category: ScheduleExceptionReason;
    start_time: string | null;
    end_time: string | null;
    effective_start_minute: number;
    effective_end_minute: number;
    updated_at: string;
  }[];
}

export async function loadClinicDoctorSchedule(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  clinicDoctorId: string
): Promise<ScheduleReadResult<ClinicDoctorScheduleData>> {
  if (!isValidUuid(clinicId) || !isValidUuid(clinicDoctorId)) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Invalid clinic or doctor association identifier.",
    };
  }

  const { data, error } = await supabase.rpc("get_clinic_doctor_schedule", {
    p_clinic_id: clinicId,
    p_clinic_doctor_id: clinicDoctorId,
  });

  const envelope = parseRpcEnvelope<RawSchedulePayload>(data, error);
  if (!envelope.ok) {
    return mapScheduleRpcError(envelope, "Unable to load doctor schedule.");
  }

  const raw = envelope.data;
  return {
    ok: true,
    data: {
      clinicDoctorId: raw.clinic_doctor_id,
      clinicId: raw.clinic_id,
      isOwnProfile: Boolean(raw.is_own_profile),
      professionalName: raw.professional_name,
      specialization: raw.specialization,
      doctorStatus: raw.doctor_status,
      memberRole: raw.member_role,
      memberStatus: raw.member_status,
      appointmentDuration: raw.appointment_duration,
      scheduleVersion: raw.schedule_version,
      clinicTimezone: raw.clinic_timezone,
      clinicToday: raw.clinic_today,
      weeklyIntervals: (raw.weekly_intervals ?? []).map((item) => ({
        id: item.id,
        dayOfWeek: item.day_of_week as WeekdayNumber,
        startTime: item.start_time,
        endTime: item.end_time,
        startMinute: item.start_minute,
        endMinute: item.end_minute,
        updatedAt: item.updated_at,
      })),
    },
  };
}

export async function loadDoctorScheduleExceptions(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  clinicDoctorId: string,
  startDate: string,
  endDate: string,
  clinicTimezone = "Asia/Kolkata"
): Promise<ScheduleReadResult<DoctorScheduleExceptionsData>> {
  if (!isValidUuid(clinicId) || !isValidUuid(clinicDoctorId)) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Invalid clinic or doctor association identifier.",
    };
  }

  const rangeCheck = validateDateRangeQuery({
    startDate,
    endDate,
    mode: "exceptions",
    clinicTimezone,
  });
  if (!rangeCheck.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: rangeCheck.message,
    };
  }

  const { data, error } = await supabase.rpc("get_doctor_schedule_exceptions", {
    p_clinic_id: clinicId,
    p_clinic_doctor_id: clinicDoctorId,
    p_start_date: rangeCheck.startDate,
    p_end_date: rangeCheck.endDate,
  });

  const envelope = parseRpcEnvelope<RawExceptionsPayload>(data, error);
  if (!envelope.ok) {
    return mapScheduleRpcError(
      envelope,
      "Unable to load doctor schedule exceptions."
    );
  }

  const raw = envelope.data;
  return {
    ok: true,
    data: {
      clinicDoctorId: raw.clinic_doctor_id,
      clinicId: raw.clinic_id,
      scheduleVersion: raw.schedule_version,
      clinicTimezone: raw.clinic_timezone,
      clinicToday: raw.clinic_today,
      startDate: raw.start_date,
      endDate: raw.end_date,
      exceptions: (raw.exceptions ?? []).map((item) => ({
        id: item.id,
        exceptionDate: item.exception_date,
        exceptionType: item.exception_type,
        reasonCategory: item.reason_category,
        startTime: item.start_time,
        endTime: item.end_time,
        effectiveStartMinute: item.effective_start_minute,
        effectiveEndMinute: item.effective_end_minute,
        updatedAt: item.updated_at,
      })),
    },
  };
}

export async function loadDoctorAvailableSlots(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  clinicDoctorId: string,
  startDate: string,
  endDate: string,
  clinicTimezone = "Asia/Kolkata"
): Promise<ScheduleReadResult<AvailableSlotItem[]>> {
  if (!isValidUuid(clinicId) || !isValidUuid(clinicDoctorId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic or doctor association identifier.",
    };
  }

  const rangeCheck = validateDateRangeQuery({
    startDate,
    endDate,
    mode: "slots",
    clinicTimezone,
  });
  if (!rangeCheck.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: rangeCheck.message,
    };
  }

  const { data, error } = await supabase.rpc("get_doctor_available_slots", {
    p_clinic_id: clinicId,
    p_clinic_doctor_id: clinicDoctorId,
    p_start_date: rangeCheck.startDate,
    p_end_date: rangeCheck.endDate,
  });

  if (error) {
    const parsed = parseRpcEnvelope<never>(null, error);
    if (!parsed.ok) {
      return mapScheduleRpcError(
        parsed,
        "Unable to load available consultation slots."
      );
    }
    return {
      ok: false,
      code: "FAILED",
      message: "Unable to load available consultation slots.",
    };
  }

  const slots: AvailableSlotItem[] = (data ?? []).map((row) => ({
    slotDate: row.slot_date,
    slotStartAt: row.slot_start_at,
    slotEndAt: row.slot_end_at,
    startLocalTime: row.start_local_time,
    endLocalTime: row.end_local_time,
    durationMinutes: row.duration_minutes,
    scheduleSource:
      row.schedule_source === "custom_window" ? "custom_window" : "weekly",
    scheduleVersion: row.schedule_version,
    clinicTimezone: row.clinic_timezone,
  }));

  return { ok: true, data: slots };
}
