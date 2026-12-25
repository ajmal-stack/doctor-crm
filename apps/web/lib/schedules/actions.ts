"use server";

import { revalidatePath } from "next/cache";
import { getClinicAccessContext, getCurrentUser } from "@/lib/auth/guards";
import { isValidUuid } from "@/lib/rbac/invitations";
import { hasClinicPermission } from "@/lib/rbac/permissions";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import {
  type AvailableSlotItem,
  type ClinicDoctorScheduleData,
  type DoctorScheduleExceptionsData,
  loadClinicDoctorSchedule,
  loadDoctorAvailableSlots,
  loadDoctorScheduleExceptions,
  type ScheduleReadResult,
} from "./data";
import {
  type DateReplacementMode,
  type ScheduleExceptionReason,
  type TimeWindowInput,
  validateDateScheduleReplacementInput,
  validateWeeklyScheduleInput,
  type WeeklyIntervalInput,
} from "./validation";

export interface ScheduleActionResult<T = undefined> {
  ok: boolean;
  code?:
    | "UNAUTHENTICATED"
    | "FORBIDDEN"
    | "VALIDATION_ERROR"
    | "OVERLAP_CONFLICT"
    | "BOOKED_APPOINTMENTS_CONFLICT"
    | "CONCURRENCY_CONFLICT"
    | "STALE_WRITE"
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

function mapScheduleActionFailure<T>(
  failure: ParsedRpcError,
  fallbackMessage: string
): ScheduleActionResult<T> {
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
    case "OVERLAP_CONFLICT":
      return { ok: false, code: "OVERLAP_CONFLICT", message: baseMessage };
    case "BOOKED_APPOINTMENTS_CONFLICT":
      return {
        ok: false,
        code: "BOOKED_APPOINTMENTS_CONFLICT",
        message: baseMessage,
      };
    case "CONCURRENCY_CONFLICT":
      return {
        ok: false,
        code: "CONCURRENCY_CONFLICT",
        message: baseMessage,
      };
    case "STALE_WRITE":
      return { ok: false, code: "STALE_WRITE", message: baseMessage };
    case "INVALID_STATE":
      return { ok: false, code: "INVALID_STATE", message: baseMessage };
    case "NOT_FOUND":
      return { ok: false, code: "NOT_FOUND", message: baseMessage };
    case "VALIDATION_ERROR":
      return { ok: false, code: "VALIDATION_ERROR", message: baseMessage };
    default:
      return { ok: false, code: "FAILED", message: baseMessage };
  }
}

function revalidateSchedulePaths(clinicDoctorId?: string): void {
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/schedules");
  revalidatePath("/dashboard/doctors");
  if (clinicDoctorId && isValidUuid(clinicDoctorId)) {
    revalidatePath(`/dashboard/schedules/${clinicDoctorId}`);
    revalidatePath(`/dashboard/doctors/${clinicDoctorId}`);
  }
}

export async function fetchClinicDoctorScheduleAction(input: {
  clinicId: string;
  clinicDoctorId: string;
}): Promise<ScheduleReadResult<ClinicDoctorScheduleData>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Your session has expired. Please sign in again.",
    };
  }

  if (!isValidUuid(input.clinicId) || !isValidUuid(input.clinicDoctorId)) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Invalid clinic or doctor association identifier.",
    };
  }

  const context = await getClinicAccessContext(input.clinicId);
  if (
    !context ||
    context.accessState.status !== "active" ||
    !context.role ||
    !context.clinic
  ) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Active clinic access is required to view doctor schedules.",
    };
  }

  if (!hasClinicPermission(context.role, "schedules.view")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Your role does not have schedule viewing permissions.",
    };
  }

  return loadClinicDoctorSchedule(
    context.supabase,
    context.clinic.id,
    input.clinicDoctorId
  );
}

export async function fetchDoctorExceptionsAndSlotsAction(input: {
  clinicId: string;
  clinicDoctorId: string;
  exceptionStartDate: string;
  exceptionEndDate: string;
  slotStartDate: string;
  slotEndDate: string;
}): Promise<{
  exceptionsResult: ScheduleReadResult<DoctorScheduleExceptionsData>;
  slotsResult: ScheduleReadResult<AvailableSlotItem[]>;
}> {
  const { user } = await getCurrentUser();
  if (!user) {
    const unauth: ScheduleReadResult<never> = {
      ok: false,
      code: "FORBIDDEN",
      message: "Your session has expired. Please sign in again.",
    };
    return { exceptionsResult: unauth, slotsResult: unauth };
  }

  if (!isValidUuid(input.clinicId) || !isValidUuid(input.clinicDoctorId)) {
    const bad: ScheduleReadResult<never> = {
      ok: false,
      code: "NOT_FOUND",
      message: "Invalid clinic or doctor association identifier.",
    };
    return { exceptionsResult: bad, slotsResult: bad };
  }

  const context = await getClinicAccessContext(input.clinicId);
  if (
    !context ||
    context.accessState.status !== "active" ||
    !context.role ||
    !context.clinic
  ) {
    const forbidden: ScheduleReadResult<never> = {
      ok: false,
      code: "FORBIDDEN",
      message: "Active clinic access is required to view schedules.",
    };
    return { exceptionsResult: forbidden, slotsResult: forbidden };
  }

  const canViewSchedules = hasClinicPermission(context.role, "schedules.view");
  const canViewSlots = hasClinicPermission(
    context.role,
    "schedules.slots.view"
  );

  const clinicTz = context.clinic.clinic_settings?.timezone ?? "Asia/Kolkata";

  const [exceptionsResult, slotsResult] = await Promise.all([
    canViewSchedules
      ? loadDoctorScheduleExceptions(
          context.supabase,
          context.clinic.id,
          input.clinicDoctorId,
          input.exceptionStartDate,
          input.exceptionEndDate,
          clinicTz
        )
      : Promise.resolve<ScheduleReadResult<DoctorScheduleExceptionsData>>({
          ok: false,
          code: "FORBIDDEN",
          message: "You do not have permission to view schedule exceptions.",
        }),
    canViewSlots
      ? loadDoctorAvailableSlots(
          context.supabase,
          context.clinic.id,
          input.clinicDoctorId,
          input.slotStartDate,
          input.slotEndDate,
          clinicTz
        )
      : Promise.resolve<ScheduleReadResult<AvailableSlotItem[]>>({
          ok: false,
          code: "FORBIDDEN",
          message: "You do not have permission to view available slots.",
        }),
  ]);

  return { exceptionsResult, slotsResult };
}

export async function replaceDoctorWeeklyScheduleAction(input: {
  clinicId: string;
  clinicDoctorId: string;
  expectedScheduleVersion: number;
  intervals: WeeklyIntervalInput[];
}): Promise<
  ScheduleActionResult<{
    clinicDoctorId: string;
    scheduleVersion: number;
    intervalCount: number;
    activeDaysCount: number;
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

  const validated = validateWeeklyScheduleInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const context = await getClinicAccessContext(validated.data.clinicId);
  if (
    !context ||
    context.accessState.status !== "active" ||
    !context.role ||
    !context.clinic
  ) {
    return {
      ok: false,
      code:
        context?.accessState.status === "restricted"
          ? "RESTRICTED_MEMBERSHIP"
          : "FORBIDDEN",
      message: "Active clinic access is required to manage doctor schedules.",
    };
  }

  if (!hasClinicPermission(context.role, "schedules.manage")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners and managers can modify doctor weekly schedules.",
    };
  }

  const { data, error } = await context.supabase.rpc(
    "replace_doctor_weekly_schedule",
    {
      p_clinic_id: validated.data.clinicId,
      p_clinic_doctor_id: validated.data.clinicDoctorId,
      p_expected_schedule_version: validated.data.expectedScheduleVersion,
      p_intervals: validated.data.intervals.map((row) => ({
        day_of_week: row.dayOfWeek,
        start_time: row.startTime,
        end_time: row.endTime,
      })),
    }
  );

  const envelope = parseRpcEnvelope<{
    clinic_doctor_id: string;
    schedule_version: number;
    interval_count: number;
    active_days_count: number;
  }>(data, error);

  if (!envelope.ok) {
    return mapScheduleActionFailure(
      envelope,
      "Unable to save weekly schedule changes."
    );
  }

  revalidateSchedulePaths(validated.data.clinicDoctorId);

  return {
    ok: true,
    message: envelope.message ?? "Weekly schedule updated successfully.",
    data: {
      clinicDoctorId: envelope.data.clinic_doctor_id,
      scheduleVersion: envelope.data.schedule_version,
      intervalCount: envelope.data.interval_count,
      activeDaysCount: envelope.data.active_days_count,
    },
  };
}

export async function replaceDoctorDateScheduleAction(input: {
  clinicId: string;
  clinicDoctorId: string;
  exceptionDate: string;
  expectedScheduleVersion: number;
  mode: DateReplacementMode;
  reasonCategory: ScheduleExceptionReason | null;
  windows: TimeWindowInput[];
}): Promise<
  ScheduleActionResult<{
    clinicDoctorId: string;
    exceptionDate: string;
    mode: DateReplacementMode;
    scheduleVersion: number;
    windowCount: number;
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
  if (
    !context ||
    context.accessState.status !== "active" ||
    !context.role ||
    !context.clinic
  ) {
    return {
      ok: false,
      code:
        context?.accessState.status === "restricted"
          ? "RESTRICTED_MEMBERSHIP"
          : "FORBIDDEN",
      message: "Active clinic access is required to manage date overrides.",
    };
  }

  if (!hasClinicPermission(context.role, "schedules.exceptions.manage")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners and managers can manage date schedule overrides.",
    };
  }

  const clinicTimezone =
    context.clinic.clinic_settings?.timezone ?? "Asia/Kolkata";

  const validated = validateDateScheduleReplacementInput({
    ...input,
    clinicTimezone,
  });
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const { data, error } = await context.supabase.rpc(
    "replace_doctor_date_schedule",
    {
      p_clinic_id: validated.data.clinicId,
      p_clinic_doctor_id: validated.data.clinicDoctorId,
      p_exception_date: validated.data.exceptionDate,
      p_expected_schedule_version: validated.data.expectedScheduleVersion,
      p_mode: validated.data.mode,
      p_reason_category: validated.data.reasonCategory ?? undefined,
      p_windows: validated.data.windows.map((w) => ({
        start_time: w.startTime,
        end_time: w.endTime,
      })),
    }
  );

  const envelope = parseRpcEnvelope<{
    clinic_doctor_id: string;
    exception_date: string;
    mode: DateReplacementMode;
    schedule_version: number;
    window_count: number;
  }>(data, error);

  if (!envelope.ok) {
    return mapScheduleActionFailure(
      envelope,
      "Unable to save date schedule override."
    );
  }

  revalidateSchedulePaths(validated.data.clinicDoctorId);

  return {
    ok: true,
    message: envelope.message ?? "Date schedule updated successfully.",
    data: {
      clinicDoctorId: envelope.data.clinic_doctor_id,
      exceptionDate: envelope.data.exception_date,
      mode: envelope.data.mode,
      scheduleVersion: envelope.data.schedule_version,
      windowCount: envelope.data.window_count,
    },
  };
}
