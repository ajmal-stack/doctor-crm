"use server";

import { revalidatePath } from "next/cache";
import { getClinicAccessContext, getCurrentUser } from "@/lib/auth/guards";
import {
  type AppointmentStatus,
  hasAnyClinicPermission,
  hasClinicPermission,
  type QueueTokenStatus,
} from "@/lib/rbac/permissions";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import {
  type ClinicQueueBoardData,
  type ClinicQueuesPayload,
  loadClinicQueueBoard,
  loadClinicQueues,
} from "./data";
import {
  validateCheckInAppointmentInput,
  validateCloseStaleTokensInput,
  validateTokenActionInput,
  validateUpdateClinicQueueSettingsInput,
} from "./validation";

export interface QueueActionResult<T = undefined> {
  ok: boolean;
  code?:
    | "UNAUTHENTICATED"
    | "FORBIDDEN"
    | "FEATURE_DISABLED"
    | "RESTRICTED_MEMBERSHIP"
    | "VALIDATION_ERROR"
    | "STALE_WRITE"
    | "IDEMPOTENCY_CONFLICT"
    | "INVALID_STATE"
    | "CONCURRENCY_CONFLICT"
    | "COUNTER_EXHAUSTED"
    | "DOCTOR_UNAVAILABLE"
    | "QUEUE_UNAVAILABLE"
    | "QUEUE_PAUSED"
    | "CONFLICT"
    | "NOT_FOUND"
    | "RATE_LIMITED"
    | "FAILED";
  message?: string;
  retryAfterSeconds?: number;
  fieldErrors?: Record<string, string>;
  data?: T;
}

export interface CheckInResultPayload {
  tokenId: string;
  clinicId: string;
  queueId: string;
  queueCode: string | null;
  queueDisplayName: string | null;
  roomLabel: string | null;
  appointmentId: string;
  appointmentCode: string;
  appointmentStatus: AppointmentStatus;
  appointmentVersion: number;
  patientId: string;
  patientCode: string;
  patientFullName: string;
  doctorProfessionalName: string;
  tokenNumber: number;
  tokenDisplay: string;
  tokenStatus: QueueTokenStatus;
  tokenVersion: number;
  queueDate: string;
  timezone: string;
  checkedInAt: string;
  queueEventId: string | null;
  idempotentReplay: boolean;
  supersededByLaterChanges: boolean;
}

export interface TokenLifecycleResultPayload {
  tokenId: string;
  clinicId: string;
  queueId: string;
  appointmentId: string;
  appointmentCode: string;
  appointmentStatus: AppointmentStatus;
  appointmentVersion: number;
  tokenNumber: number;
  tokenDisplay: string;
  tokenStatus: QueueTokenStatus;
  tokenVersion: number;
  queueEventId: string | null;
  idempotentReplay: boolean;
  supersededByLaterChanges: boolean;
}

export interface CloseStaleTokensResultPayload {
  closedCount: number;
  processedCount: number;
  skippedCount: number;
  remainingCount: number;
  hasMore: boolean;
  batchLimit: number;
  closedTokenDisplays: string[];
  openInConsultationCount: number;
  clinicToday: string;
  idempotentReplay: boolean;
}

export interface QueueSettingsUpdatedPayload {
  id: string;
  clinicId: string;
  clinicDoctorId: string;
  queueCode: string;
  displayName: string;
  roomLabel: string | null;
  isAcceptingCheckins: boolean;
  isActive: boolean;
  configVersion: number;
  tokenEventSeq: number;
  snapshotVersion: number;
  updatedAt: string;
}

function mapQueueRpcFailure<T>(
  failure: ParsedRpcError,
  fallbackMessage: string
): QueueActionResult<T> {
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
    case "UNAUTHENTICATED":
      return { ok: false, code: "UNAUTHENTICATED", message: baseMessage };
    case "FEATURE_DISABLED":
      return { ok: false, code: "FEATURE_DISABLED", message: baseMessage };
    case "FORBIDDEN":
      return { ok: false, code: "FORBIDDEN", message: baseMessage };
    case "VALIDATION_ERROR":
      return { ok: false, code: "VALIDATION_ERROR", message: baseMessage };
    case "STALE_WRITE":
      return { ok: false, code: "STALE_WRITE", message: baseMessage };
    case "IDEMPOTENCY_CONFLICT":
      return { ok: false, code: "IDEMPOTENCY_CONFLICT", message: baseMessage };
    case "INVALID_STATE":
      return { ok: false, code: "INVALID_STATE", message: baseMessage };
    case "CONCURRENCY_CONFLICT":
      return { ok: false, code: "CONCURRENCY_CONFLICT", message: baseMessage };
    case "COUNTER_EXHAUSTED":
      return { ok: false, code: "COUNTER_EXHAUSTED", message: baseMessage };
    case "DOCTOR_UNAVAILABLE":
      return { ok: false, code: "DOCTOR_UNAVAILABLE", message: baseMessage };
    case "QUEUE_UNAVAILABLE":
      return { ok: false, code: "QUEUE_UNAVAILABLE", message: baseMessage };
    case "QUEUE_PAUSED":
      return { ok: false, code: "QUEUE_PAUSED", message: baseMessage };
    case "CONFLICT":
      return { ok: false, code: "CONFLICT", message: baseMessage };
    case "NOT_FOUND":
      return { ok: false, code: "NOT_FOUND", message: baseMessage };
    default:
      return { ok: false, code: "FAILED", message: baseMessage };
  }
}

export async function fetchClinicQueuesAction(
  clinicId: string
): Promise<QueueActionResult<ClinicQueuesPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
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
      message: "Your access to this clinic is currently restricted.",
    };
  }

  if (!hasAnyClinicPermission(context.role, ["queues.view", "queues.view_own"])) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "You are not authorized to view clinic queues.",
    };
  }

  const res = await loadClinicQueues(context.supabase, clinicId);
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

export async function fetchClinicQueueBoardAction(params: {
  clinicId: string;
  queueDate?: string | null;
  queueId?: string | null;
  tokenLimit?: number | null;
  tokenOffset?: number | null;
  eligibleLimit?: number | null;
  eligibleOffset?: number | null;
}): Promise<QueueActionResult<ClinicQueueBoardData>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const context = await getClinicAccessContext(params.clinicId);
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

  if (!hasAnyClinicPermission(context.role, ["queues.view", "queues.view_own"])) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "You are not authorized to view the clinic queue board.",
    };
  }

  const res = await loadClinicQueueBoard(context.supabase, params);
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

export async function checkInAppointmentAction(input: {
  clinicId: string;
  appointmentId: string;
  expectedAppointmentVersion: number;
  idempotencyKey: string;
  originDeviceId?: string | null;
  clientReferenceId?: string | null;
}): Promise<QueueActionResult<CheckInResultPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateCheckInAppointmentInput(input);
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

  if (!hasClinicPermission(context.role, "queues.checkin")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can check in patients.",
    };
  }

  const { data, error } = await context.supabase.rpc("check_in_appointment", {
    p_clinic_id: validated.data.clinicId,
    p_appointment_id: validated.data.appointmentId,
    p_expected_appointment_version: validated.data.expectedAppointmentVersion,
    p_idempotency_key: validated.data.idempotencyKey,
    p_origin_device_id: undefined,
    p_client_reference_id: validated.data.clientReferenceId ?? undefined,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapQueueRpcFailure(
      parsed,
      "Unable to check in patient and issue queue token."
    );
  }

  const raw = parsed.data;
  const appointmentId = String(
    raw.appointment_id ?? validated.data.appointmentId
  );

  revalidatePath("/dashboard/queue");
  revalidatePath("/dashboard/appointments");
  revalidatePath(`/dashboard/appointments/${appointmentId}`);
  revalidatePath("/dashboard");
  revalidatePath("/my-appointments");

  return {
    ok: true,
    message:
      parsed.message ?? `Patient checked in with Token ${String(raw.token_display ?? "")}.`,
    data: {
      tokenId: String(raw.token_id),
      clinicId: String(raw.clinic_id ?? validated.data.clinicId),
      queueId: String(raw.queue_id),
      queueCode: typeof raw.queue_code === "string" ? raw.queue_code : null,
      queueDisplayName:
        typeof raw.queue_display_name === "string"
          ? raw.queue_display_name
          : null,
      roomLabel: typeof raw.room_label === "string" ? raw.room_label : null,
      appointmentId,
      appointmentCode: String(raw.appointment_code ?? ""),
      appointmentStatus:
        (raw.appointment_status as AppointmentStatus | undefined) ?? "checked_in",
      appointmentVersion: Number(raw.appointment_version ?? 2),
      patientId: String(raw.patient_id ?? ""),
      patientCode: String(raw.patient_code ?? ""),
      patientFullName: String(raw.patient_full_name ?? "Patient"),
      doctorProfessionalName: String(
        raw.doctor_professional_name ?? "Doctor"
      ),
      tokenNumber: Number(raw.token_number),
      tokenDisplay: String(raw.token_display),
      tokenStatus:
        (raw.token_status as QueueTokenStatus | undefined) ?? "waiting",
      tokenVersion: Number(raw.token_version ?? 1),
      queueDate: String(raw.queue_date ?? ""),
      timezone: String(raw.timezone ?? "Asia/Kolkata"),
      checkedInAt: String(raw.checked_in_at ?? new Date().toISOString()),
      queueEventId:
        typeof raw.queue_event_id === "string" ? raw.queue_event_id : null,
      idempotentReplay: Boolean(raw.idempotent_replay),
      supersededByLaterChanges: Boolean(raw.superseded_by_later_changes),
    },
  };
}

export async function undoCheckInAction(input: {
  clinicId: string;
  queueTokenId: string;
  expectedTokenVersion: number;
  idempotencyKey: string;
}): Promise<QueueActionResult<TokenLifecycleResultPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateTokenActionInput(input);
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

  if (!hasClinicPermission(context.role, "queues.undo_checkin")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can undo check-in.",
    };
  }

  const { data, error } = await context.supabase.rpc("undo_check_in", {
    p_clinic_id: validated.data.clinicId,
    p_queue_token_id: validated.data.queueTokenId,
    p_expected_token_version: validated.data.expectedTokenVersion,
    p_idempotency_key: validated.data.idempotencyKey,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapQueueRpcFailure(parsed, "Unable to undo patient check-in.");
  }

  const raw = parsed.data;
  const appointmentId = String(raw.appointment_id ?? "");

  revalidatePath("/dashboard/queue");
  revalidatePath("/dashboard/appointments");
  if (appointmentId) {
    revalidatePath(`/dashboard/appointments/${appointmentId}`);
  }
  revalidatePath("/dashboard");
  revalidatePath("/my-appointments");

  return {
    ok: true,
    message:
      parsed.message ??
      `Check-in undone for Token ${String(raw.token_display ?? "")}.`,
    data: {
      tokenId: String(raw.token_id ?? validated.data.queueTokenId),
      clinicId: String(raw.clinic_id ?? validated.data.clinicId),
      queueId: String(raw.queue_id ?? ""),
      appointmentId,
      appointmentCode: String(raw.appointment_code ?? ""),
      appointmentStatus:
        (raw.appointment_status as AppointmentStatus | undefined) ?? "scheduled",
      appointmentVersion: Number(raw.appointment_version ?? 2),
      tokenNumber: Number(raw.token_number),
      tokenDisplay: String(raw.token_display),
      tokenStatus:
        (raw.token_status as QueueTokenStatus | undefined) ?? "cancelled",
      tokenVersion: Number(raw.token_version ?? 2),
      queueEventId:
        typeof raw.queue_event_id === "string" ? raw.queue_event_id : null,
      idempotentReplay: Boolean(raw.idempotent_replay),
      supersededByLaterChanges: Boolean(raw.superseded_by_later_changes),
    },
  };
}

export async function markTokenNoShowAction(input: {
  clinicId: string;
  queueTokenId: string;
  expectedTokenVersion: number;
  idempotencyKey: string;
}): Promise<QueueActionResult<TokenLifecycleResultPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateTokenActionInput(input);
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

  if (!hasClinicPermission(context.role, "queues.no_show")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners, managers, and receptionists can mark queue tokens as no-show.",
    };
  }

  const { data, error } = await context.supabase.rpc("mark_token_no_show", {
    p_clinic_id: validated.data.clinicId,
    p_queue_token_id: validated.data.queueTokenId,
    p_expected_token_version: validated.data.expectedTokenVersion,
    p_idempotency_key: validated.data.idempotencyKey,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapQueueRpcFailure(parsed, "Unable to mark token as no-show.");
  }

  const raw = parsed.data;
  const appointmentId = String(raw.appointment_id ?? "");

  revalidatePath("/dashboard/queue");
  revalidatePath("/dashboard/appointments");
  if (appointmentId) {
    revalidatePath(`/dashboard/appointments/${appointmentId}`);
  }
  revalidatePath("/dashboard");
  revalidatePath("/my-appointments");

  return {
    ok: true,
    message:
      parsed.message ??
      `Token ${String(raw.token_display ?? "")} marked as no-show.`,
    data: {
      tokenId: String(raw.token_id ?? validated.data.queueTokenId),
      clinicId: String(raw.clinic_id ?? validated.data.clinicId),
      queueId: String(raw.queue_id ?? ""),
      appointmentId,
      appointmentCode: String(raw.appointment_code ?? ""),
      appointmentStatus:
        (raw.appointment_status as AppointmentStatus | undefined) ?? "no_show",
      appointmentVersion: Number(raw.appointment_version ?? 2),
      tokenNumber: Number(raw.token_number),
      tokenDisplay: String(raw.token_display),
      tokenStatus:
        (raw.token_status as QueueTokenStatus | undefined) ?? "no_show",
      tokenVersion: Number(raw.token_version ?? 2),
      queueEventId:
        typeof raw.queue_event_id === "string" ? raw.queue_event_id : null,
      idempotentReplay: Boolean(raw.idempotent_replay),
      supersededByLaterChanges: Boolean(raw.superseded_by_later_changes),
    },
  };
}

export async function closeStaleQueueTokensAction(input: {
  clinicId: string;
  queueId?: string | null;
  idempotencyKey?: string | null;
  batchLimit?: number | null;
}): Promise<QueueActionResult<CloseStaleTokensResultPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateCloseStaleTokensInput(input);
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

  if (!hasClinicPermission(context.role, "queues.stale.close")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners and managers can close previous-day unstarted queue tokens.",
    };
  }

  const { data, error } = await context.supabase.rpc(
    "close_stale_queue_tokens",
    {
      p_clinic_id: validated.data.clinicId,
      p_queue_id: validated.data.queueId ?? undefined,
      p_idempotency_key: validated.data.idempotencyKey ?? undefined,
      p_batch_limit: validated.data.batchLimit,
    }
  );

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapQueueRpcFailure(
      parsed,
      "Unable to close previous-day unstarted queue tokens."
    );
  }

  const raw = parsed.data;
  const closedDisplays = Array.isArray(raw.closed_token_displays)
    ? raw.closed_token_displays.map(String)
    : [];

  revalidatePath("/dashboard/queue");
  revalidatePath("/dashboard/appointments");
  revalidatePath("/dashboard");
  revalidatePath("/my-appointments");

  const closedCount = Number(raw.closed_count ?? 0);
  return {
    ok: true,
    message: parsed.message ?? "Previous-day unstarted tokens reviewed.",
    data: {
      closedCount,
      processedCount: Number(raw.processed_count ?? closedCount),
      skippedCount: Number(raw.skipped_count ?? 0),
      remainingCount: Number(raw.remaining_count ?? 0),
      hasMore: Boolean(raw.has_more),
      batchLimit: Number(raw.batch_limit ?? validated.data.batchLimit),
      closedTokenDisplays: closedDisplays,
      openInConsultationCount: Number(raw.open_in_consultation_count ?? 0),
      clinicToday: String(raw.clinic_today ?? ""),
      idempotentReplay: Boolean(raw.idempotent_replay),
    },
  };
}

export async function updateClinicQueueSettingsAction(input: {
  clinicId: string;
  queueId: string;
  displayName: string;
  roomLabel?: string | null;
  isAcceptingCheckins: boolean;
  isActive: boolean;
  expectedConfigVersion: number;
}): Promise<QueueActionResult<QueueSettingsUpdatedPayload>> {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const validated = validateUpdateClinicQueueSettingsInput(input);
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

  if (!hasClinicPermission(context.role, "queues.settings.manage")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        "Only active clinic owners and managers can update queue settings.",
    };
  }

  const { data, error } = await context.supabase.rpc(
    "update_clinic_queue_settings",
    {
      p_clinic_id: validated.data.clinicId,
      p_queue_id: validated.data.queueId,
      p_display_name: validated.data.displayName,
      p_room_label: validated.data.roomLabel ?? "",
      p_is_accepting_checkins: validated.data.isAcceptingCheckins,
      p_is_active: validated.data.isActive,
      p_expected_config_version: validated.data.expectedConfigVersion,
    }
  );

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapQueueRpcFailure(parsed, "Unable to update queue settings.");
  }

  const raw = parsed.data;
  revalidatePath("/dashboard/queue");
  revalidatePath("/dashboard/appointments");

  return {
    ok: true,
    message: parsed.message ?? "Queue settings saved.",
    data: {
      id: String(raw.id ?? validated.data.queueId),
      clinicId: String(raw.clinic_id ?? validated.data.clinicId),
      clinicDoctorId: String(raw.clinic_doctor_id ?? ""),
      queueCode: String(raw.queue_code ?? ""),
      displayName: String(raw.display_name ?? validated.data.displayName),
      roomLabel: typeof raw.room_label === "string" ? raw.room_label : null,
      isAcceptingCheckins: Boolean(raw.is_accepting_checkins),
      isActive: Boolean(raw.is_active),
      configVersion: Number(
        raw.config_version ?? validated.data.expectedConfigVersion + 1
      ),
      tokenEventSeq: Number(raw.token_event_seq ?? 0),
      snapshotVersion: Number(raw.snapshot_version ?? 0),
      updatedAt: String(raw.updated_at ?? new Date().toISOString()),
    },
  };
}
