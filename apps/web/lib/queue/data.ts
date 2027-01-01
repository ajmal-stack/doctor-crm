import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@doctor-crm/database";
import { validateQueueBoardPaginationInput } from "@/lib/queue/validation";
import { isValidUuid } from "@/lib/rbac/invitations";
import type {
  AppointmentBookingSource,
  AppointmentStatus,
  ClinicDoctorStatus,
  PatientStatus,
  QueuePriorityReason,
  QueueTokenStatus,
} from "@/lib/rbac/permissions";
import { isValidIsoDate } from "@/lib/schedules/validation";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";

export interface ClinicQueueSummary {
  id: string;
  clinicId: string;
  clinicDoctorId: string;
  doctorProfileId: string;
  doctorProfessionalName: string;
  doctorSpecialization: string;
  doctorStatus: ClinicDoctorStatus;
  queueCode: string;
  displayName: string;
  roomLabel: string | null;
  isAcceptingCheckins: boolean;
  isActive: boolean;
  orderingPolicy: string;
  configVersion: number;
  tokenEventSeq: number;
  snapshotVersion: number;
  waitingCount: number;
  calledCount: number;
  skippedCount: number;
  inConsultationCount: number;
  completedTodayCount: number;
  cancelledTodayCount: number;
  noShowTodayCount: number;
  staleUnclosedCount: number;
  openInConsultationStaleCount: number;
}

export interface ClinicQueuesPayload {
  clinicId: string;
  clinicTimezone: string;
  clinicToday: string;
  nextTokenNumber: number;
  scope: "clinic" | "own";
  queues: ClinicQueueSummary[];
}

export interface QueueBoardQueueMeta {
  id: string;
  clinicDoctorId: string;
  doctorProfessionalName: string;
  doctorSpecialization: string;
  doctorStatus: ClinicDoctorStatus;
  queueCode: string;
  displayName: string;
  roomLabel: string | null;
  isAcceptingCheckins: boolean;
  isActive: boolean;
  configVersion: number;
  tokenEventSeq: number;
  snapshotVersion: number;
}

export interface QueueBoardTokenItem {
  tokenId: string;
  queueId: string;
  queueDisplayName: string;
  roomLabel: string | null;
  queueDate: string;
  timezone: string;
  tokenNumber: number;
  tokenDisplay: string;
  status: QueueTokenStatus;
  version: number;
  priorityTier: number;
  priorityReason: QueuePriorityReason | null;
  effectiveWaitingAt: string;
  checkedInAt: string;
  calledAt: string | null;
  skippedAt: string | null;
  consultationStartedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  noShowAt: string | null;
  appointmentId: string;
  appointmentCode: string;
  appointmentStartAt: string;
  appointmentEndAt: string;
  appointmentStatus: AppointmentStatus;
  bookingSource: AppointmentBookingSource;
  patientId: string;
  patientCode: string;
  patientFullName: string;
  patientStatus: PatientStatus;
  patientPhone: string | null;
  clinicDoctorId: string;
  doctorProfessionalName: string;
  doctorSpecialization: string;
  visitId: string | null;
  canUndoCheckIn: boolean;
  canMarkNoShow: boolean;
}

export interface EligibleCheckInAppointmentItem {
  appointmentId: string;
  appointmentCode: string;
  appointmentDate: string;
  startAt: string;
  endAt: string;
  bookingSource: AppointmentBookingSource;
  version: number;
  patientId: string;
  patientCode: string;
  patientFullName: string;
  patientPhone: string | null;
  patientStatus: PatientStatus;
  clinicDoctorId: string;
  doctorProfessionalName: string;
  doctorSpecialization: string;
  queueId: string | null;
  queueDisplayName: string | null;
  roomLabel: string | null;
  queueAcceptingCheckins: boolean;
  isPastScheduledEnd: boolean;
  isLateArrival: boolean;
}

export interface PastDueNoShowAppointmentItem {
  appointmentId: string;
  appointmentCode: string;
  appointmentDate: string;
  startAt: string;
  endAt: string;
  bookingSource: AppointmentBookingSource;
  version: number;
  patientId: string;
  patientCode: string;
  patientFullName: string;
  patientPhone: string | null;
  clinicDoctorId: string;
  doctorProfessionalName: string;
}

export interface QueueBoardPaginationMeta {
  tokensLimit: number;
  tokensOffset: number;
  tokensReturned: number;
  tokensTotalCount: number;
  tokensHasMore: boolean;
  eligibleLimit: number;
  eligibleOffset: number;
  eligibleReturned: number;
  eligibleTotalCount: number;
  eligibleHasMore: boolean;
  pastDueNoShowLimit: number;
  pastDueNoShowReturned: number;
  pastDueNoShowTotalCount: number;
  pastDueNoShowHasMore: boolean;
}

export interface ClinicQueueBoardData {
  clinicId: string;
  clinicTimezone: string;
  clinicToday: string;
  selectedDate: string;
  nextTokenNumber: number;
  scope: "clinic" | "own";
  canCheckin: boolean;
  canManageSettings: boolean;
  canCloseStaleTokens: boolean;
  queues: QueueBoardQueueMeta[];
  tokens: QueueBoardTokenItem[];
  eligibleAppointments: EligibleCheckInAppointmentItem[];
  pastDueNoShowAppointments: PastDueNoShowAppointmentItem[];
  staleSummary: {
    staleCount: number;
    oldestStaleDate: string | null;
    openInConsultationCount: number;
  };
  pagination: QueueBoardPaginationMeta;
}

export interface QueueTokenSlipData {
  tokenId: string;
  clinicId: string;
  clinicName: string;
  queueId: string;
  queueDisplayName: string;
  roomLabel: string | null;
  queueDate: string;
  timezone: string;
  tokenNumber: number;
  tokenDisplay: string;
  tokenStatus: QueueTokenStatus;
  checkedInAt: string;
  appointmentId: string;
  doctorProfessionalName: string;
}

export interface AppointmentQueueStub {
  hasToken: boolean;
  hasActiveToken: boolean;
  tokenId: string | null;
  tokenNumber: number | null;
  tokenDisplay: string | null;
  tokenStatus: QueueTokenStatus | null;
  tokenVersion: number | null;
  queueId: string | null;
  queueDisplayName: string | null;
  roomLabel: string | null;
  queueDate: string | null;
  checkedInAt: string | null;
  clinicToday: string;
  canCheckIn: boolean;
  canUndoCheckIn: boolean;
  canMarkTokenNoShow: boolean;
  canMarkAppointmentNoShow: boolean;
  canPrintSlip: boolean;
}

export interface DirectoryAppointmentQueueStub {
  appointmentId: string;
  tokenId: string;
  tokenNumber: number;
  tokenDisplay: string;
  tokenStatus: QueueTokenStatus;
  tokenVersion: number;
  queueId: string;
  checkedInAt: string;
}

export type QueueReadResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      code:
        | "UNAUTHENTICATED"
        | "FORBIDDEN"
        | "FEATURE_DISABLED"
        | "NOT_FOUND"
        | "RATE_LIMITED"
        | "VALIDATION_ERROR"
        | "FAILED";
      message: string;
      retryAfterSeconds?: number;
    };

function mapQueueReadFailure<T>(
  failure: ParsedRpcError,
  fallbackMessage: string
): QueueReadResult<T> {
  if (isRateLimitedError(failure)) {
    return {
      ok: false,
      code: "RATE_LIMITED",
      message:
        failure.message ??
        "Too many queue requests. Please wait before trying again.",
      retryAfterSeconds: failure.retryAfterSeconds,
    };
  }

  switch (failure.code) {
    case "UNAUTHENTICATED":
      return {
        ok: false,
        code: "UNAUTHENTICATED",
        message: failure.message ?? "Your session is no longer active.",
      };
    case "FEATURE_DISABLED":
      return {
        ok: false,
        code: "FEATURE_DISABLED",
        message:
          failure.message ??
          "Queue operations and check-in features are not currently enabled for this clinic.",
      };
    case "FORBIDDEN":
      return {
        ok: false,
        code: "FORBIDDEN",
        message:
          failure.message ??
          "You are not authorized to access queue operations in this clinic.",
      };
    case "NOT_FOUND":
      return {
        ok: false,
        code: "NOT_FOUND",
        message: failure.message ?? "Requested queue record was not found.",
      };
    case "VALIDATION_ERROR":
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: failure.message ?? fallbackMessage,
      };
    default:
      return {
        ok: false,
        code: "FAILED",
        message: failure.message ?? fallbackMessage,
      };
  }
}

export async function loadClinicQueueOperationsEnabled(
  supabase: SupabaseClient<Database>,
  clinicId: string
): Promise<boolean> {
  if (!isValidUuid(clinicId)) {
    return false;
  }

  const { data, error } = await supabase.rpc(
    "get_clinic_queue_operations_status",
    {
      p_clinic_id: clinicId,
    }
  );

  if (error || !Array.isArray(data) || data.length === 0) {
    return false;
  }

  return Boolean(data[0]?.queue_operations_enabled);
}

export async function loadClinicQueues(
  supabase: SupabaseClient<Database>,
  clinicId: string
): Promise<QueueReadResult<ClinicQueuesPayload>> {
  if (!isValidUuid(clinicId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic identifier.",
    };
  }

  const { data, error } = await supabase.rpc("get_clinic_queues", {
    p_clinic_id: clinicId,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapQueueReadFailure(parsed, "Unable to load clinic queues.");
  }

  const raw = parsed.data;
  const rawQueues = Array.isArray(raw.queues) ? raw.queues : [];
  const queues: ClinicQueueSummary[] = rawQueues
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object")
    )
    .map((q) => ({
      id: String(q.id),
      clinicId: String(q.clinic_id ?? clinicId),
      clinicDoctorId: String(q.clinic_doctor_id),
      doctorProfileId: String(q.doctor_profile_id),
      doctorProfessionalName: String(q.doctor_professional_name ?? "Doctor"),
      doctorSpecialization: String(q.doctor_specialization ?? ""),
      doctorStatus:
        (q.doctor_status as ClinicDoctorStatus | undefined) ?? "active",
      queueCode: String(q.queue_code ?? ""),
      displayName: String(q.display_name ?? ""),
      roomLabel: typeof q.room_label === "string" ? q.room_label : null,
      isAcceptingCheckins: Boolean(q.is_accepting_checkins),
      isActive: Boolean(q.is_active),
      orderingPolicy: String(q.ordering_policy ?? "check_in_order"),
      configVersion: Number(q.config_version ?? 1),
      tokenEventSeq: Number(q.token_event_seq ?? 0),
      snapshotVersion: Number(q.snapshot_version ?? 0),
      waitingCount: Number(q.waiting_count ?? 0),
      calledCount: Number(q.called_count ?? 0),
      skippedCount: Number(q.skipped_count ?? 0),
      inConsultationCount: Number(q.in_consultation_count ?? 0),
      completedTodayCount: Number(q.completed_today_count ?? 0),
      cancelledTodayCount: Number(q.cancelled_today_count ?? 0),
      noShowTodayCount: Number(q.no_show_today_count ?? 0),
      staleUnclosedCount: Number(q.stale_unclosed_count ?? 0),
      openInConsultationStaleCount: Number(
        q.open_in_consultation_stale_count ?? 0
      ),
    }));

  return {
    ok: true,
    data: {
      clinicId: String(raw.clinic_id ?? clinicId),
      clinicTimezone: String(raw.clinic_timezone ?? "Asia/Kolkata"),
      clinicToday: String(raw.clinic_today ?? ""),
      nextTokenNumber: Number(raw.next_token_number ?? 1),
      scope: raw.scope === "own" ? "own" : "clinic",
      queues,
    },
  };
}

export async function loadClinicQueueBoard(
  supabase: SupabaseClient<Database>,
  params: {
    clinicId: string;
    queueDate?: string | null;
    queueId?: string | null;
    tokenLimit?: number | null;
    tokenOffset?: number | null;
    eligibleLimit?: number | null;
    eligibleOffset?: number | null;
  }
): Promise<QueueReadResult<ClinicQueueBoardData>> {
  if (!isValidUuid(params.clinicId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic identifier.",
    };
  }
  if (params.queueDate && !isValidIsoDate(params.queueDate)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Queue date filter must be a valid YYYY-MM-DD date.",
    };
  }
  if (params.queueId && !isValidUuid(params.queueId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid doctor queue identifier.",
    };
  }

  const pageValidation = validateQueueBoardPaginationInput({
    tokenLimit: params.tokenLimit,
    tokenOffset: params.tokenOffset,
    eligibleLimit: params.eligibleLimit,
    eligibleOffset: params.eligibleOffset,
  });
  if (!pageValidation.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: pageValidation.message,
    };
  }

  const { data, error } = await supabase.rpc("get_clinic_queue_board", {
    p_clinic_id: params.clinicId,
    p_queue_date: params.queueDate ?? undefined,
    p_queue_id: params.queueId ?? undefined,
    p_token_limit: pageValidation.data.tokenLimit,
    p_token_offset: pageValidation.data.tokenOffset,
    p_eligible_limit: pageValidation.data.eligibleLimit,
    p_eligible_offset: pageValidation.data.eligibleOffset,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapQueueReadFailure(parsed, "Unable to load clinic queue board.");
  }

  const raw = parsed.data;
  const rawQueues = Array.isArray(raw.queues) ? raw.queues : [];
  const rawTokens = Array.isArray(raw.tokens) ? raw.tokens : [];
  const rawEligible = Array.isArray(raw.eligible_appointments)
    ? raw.eligible_appointments
    : [];
  const rawPastDue = Array.isArray(raw.past_due_no_show_appointments)
    ? raw.past_due_no_show_appointments
    : [];
  const staleRaw =
    raw.stale_summary && typeof raw.stale_summary === "object"
      ? (raw.stale_summary as Record<string, unknown>)
      : {};
  const pageRaw =
    raw.pagination && typeof raw.pagination === "object"
      ? (raw.pagination as Record<string, unknown>)
      : {};

  return {
    ok: true,
    data: {
      clinicId: String(raw.clinic_id ?? params.clinicId),
      clinicTimezone: String(raw.clinic_timezone ?? "Asia/Kolkata"),
      clinicToday: String(raw.clinic_today ?? ""),
      selectedDate: String(raw.selected_date ?? raw.clinic_today ?? ""),
      nextTokenNumber: Number(raw.next_token_number ?? 1),
      scope: raw.scope === "own" ? "own" : "clinic",
      canCheckin: Boolean(raw.can_checkin),
      canManageSettings: Boolean(raw.can_manage_settings),
      canCloseStaleTokens: Boolean(raw.can_close_stale_tokens),
      queues: rawQueues
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object")
        )
        .map((q) => ({
          id: String(q.id),
          clinicDoctorId: String(q.clinic_doctor_id),
          doctorProfessionalName: String(q.doctor_professional_name ?? "Doctor"),
          doctorSpecialization: String(q.doctor_specialization ?? ""),
          doctorStatus:
            (q.doctor_status as ClinicDoctorStatus | undefined) ?? "active",
          queueCode: String(q.queue_code ?? ""),
          displayName: String(q.display_name ?? ""),
          roomLabel: typeof q.room_label === "string" ? q.room_label : null,
          isAcceptingCheckins: Boolean(q.is_accepting_checkins),
          isActive: Boolean(q.is_active),
          configVersion: Number(q.config_version ?? 1),
          tokenEventSeq: Number(q.token_event_seq ?? 0),
          snapshotVersion: Number(q.snapshot_version ?? 0),
        })),
      tokens: rawTokens
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object")
        )
        .map((t) => ({
          tokenId: String(t.token_id),
          queueId: String(t.queue_id),
          queueDisplayName: String(t.queue_display_name ?? ""),
          roomLabel: typeof t.room_label === "string" ? t.room_label : null,
          queueDate: String(t.queue_date),
          timezone: String(t.timezone ?? "Asia/Kolkata"),
          tokenNumber: Number(t.token_number),
          tokenDisplay: String(t.token_display),
          status: t.status as QueueTokenStatus,
          version: Number(t.version ?? 1),
          priorityTier: Number(t.priority_tier ?? 0),
          priorityReason:
            (t.priority_reason as QueuePriorityReason | null) ?? null,
          effectiveWaitingAt: String(t.effective_waiting_at),
          checkedInAt: String(t.checked_in_at),
          calledAt: typeof t.called_at === "string" ? t.called_at : null,
          skippedAt: typeof t.skipped_at === "string" ? t.skipped_at : null,
          consultationStartedAt:
            typeof t.consultation_started_at === "string"
              ? t.consultation_started_at
              : null,
          completedAt:
            typeof t.completed_at === "string" ? t.completed_at : null,
          cancelledAt:
            typeof t.cancelled_at === "string" ? t.cancelled_at : null,
          noShowAt: typeof t.no_show_at === "string" ? t.no_show_at : null,
          appointmentId: String(t.appointment_id),
          appointmentCode: String(t.appointment_code),
          appointmentStartAt: String(t.appointment_start_at),
          appointmentEndAt: String(t.appointment_end_at),
          appointmentStatus: t.appointment_status as AppointmentStatus,
          bookingSource: t.booking_source as AppointmentBookingSource,
          patientId: String(t.patient_id),
          patientCode: String(t.patient_code),
          patientFullName: String(t.patient_full_name),
          patientStatus: t.patient_status as PatientStatus,
          patientPhone:
            typeof t.patient_phone === "string" ? t.patient_phone : null,
          clinicDoctorId: String(t.clinic_doctor_id),
          doctorProfessionalName: String(t.doctor_professional_name ?? ""),
          doctorSpecialization: String(t.doctor_specialization ?? ""),
          visitId: typeof t.visit_id === "string" ? t.visit_id : null,
          canUndoCheckIn: Boolean(t.can_undo_check_in),
          canMarkNoShow: Boolean(t.can_mark_no_show),
        })),
      eligibleAppointments: rawEligible
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object")
        )
        .map((a) => ({
          appointmentId: String(a.appointment_id),
          appointmentCode: String(a.appointment_code),
          appointmentDate: String(a.appointment_date),
          startAt: String(a.start_at),
          endAt: String(a.end_at),
          bookingSource: a.booking_source as AppointmentBookingSource,
          version: Number(a.version ?? 1),
          patientId: String(a.patient_id),
          patientCode: String(a.patient_code),
          patientFullName: String(a.patient_full_name),
          patientPhone:
            typeof a.patient_phone === "string" ? a.patient_phone : null,
          patientStatus: a.patient_status as PatientStatus,
          clinicDoctorId: String(a.clinic_doctor_id),
          doctorProfessionalName: String(a.doctor_professional_name ?? ""),
          doctorSpecialization: String(a.doctor_specialization ?? ""),
          queueId: typeof a.queue_id === "string" ? a.queue_id : null,
          queueDisplayName:
            typeof a.queue_display_name === "string"
              ? a.queue_display_name
              : null,
          roomLabel: typeof a.room_label === "string" ? a.room_label : null,
          queueAcceptingCheckins: Boolean(a.queue_accepting_checkins),
          isPastScheduledEnd: Boolean(a.is_past_scheduled_end),
          isLateArrival: Boolean(a.is_late_arrival),
        })),
      pastDueNoShowAppointments: rawPastDue
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object")
        )
        .map((a) => ({
          appointmentId: String(a.appointment_id),
          appointmentCode: String(a.appointment_code),
          appointmentDate: String(a.appointment_date),
          startAt: String(a.start_at),
          endAt: String(a.end_at),
          bookingSource: a.booking_source as AppointmentBookingSource,
          version: Number(a.version ?? 1),
          patientId: String(a.patient_id),
          patientCode: String(a.patient_code),
          patientFullName: String(a.patient_full_name),
          patientPhone:
            typeof a.patient_phone === "string" ? a.patient_phone : null,
          clinicDoctorId: String(a.clinic_doctor_id),
          doctorProfessionalName: String(a.doctor_professional_name ?? ""),
        })),
      staleSummary: {
        staleCount: Number(staleRaw.stale_count ?? 0),
        oldestStaleDate:
          typeof staleRaw.oldest_stale_date === "string"
            ? staleRaw.oldest_stale_date
            : null,
        openInConsultationCount: Number(
          staleRaw.open_in_consultation_count ?? 0
        ),
      },
      pagination: {
        tokensLimit: Number(
          pageRaw.tokens_limit ?? pageValidation.data.tokenLimit
        ),
        tokensOffset: Number(
          pageRaw.tokens_offset ?? pageValidation.data.tokenOffset
        ),
        tokensReturned: Number(pageRaw.tokens_returned ?? rawTokens.length),
        tokensTotalCount: Number(
          pageRaw.tokens_total_count ?? rawTokens.length
        ),
        tokensHasMore: Boolean(pageRaw.tokens_has_more),
        eligibleLimit: Number(
          pageRaw.eligible_limit ?? pageValidation.data.eligibleLimit
        ),
        eligibleOffset: Number(
          pageRaw.eligible_offset ?? pageValidation.data.eligibleOffset
        ),
        eligibleReturned: Number(
          pageRaw.eligible_returned ?? rawEligible.length
        ),
        eligibleTotalCount: Number(
          pageRaw.eligible_total_count ?? rawEligible.length
        ),
        eligibleHasMore: Boolean(pageRaw.eligible_has_more),
        pastDueNoShowLimit: Number(pageRaw.past_due_no_show_limit ?? 100),
        pastDueNoShowReturned: Number(
          pageRaw.past_due_no_show_returned ?? rawPastDue.length
        ),
        pastDueNoShowTotalCount: Number(
          pageRaw.past_due_no_show_total_count ?? rawPastDue.length
        ),
        pastDueNoShowHasMore: Boolean(pageRaw.past_due_no_show_has_more),
      },
    },
  };
}

export async function loadQueueTokenSlip(
  supabase: SupabaseClient<Database>,
  params: { clinicId: string; queueTokenId: string }
): Promise<QueueReadResult<QueueTokenSlipData>> {
  if (!isValidUuid(params.clinicId) || !isValidUuid(params.queueTokenId)) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Requested token slip was not found.",
    };
  }

  const { data, error } = await supabase.rpc("get_queue_token_slip", {
    p_clinic_id: params.clinicId,
    p_queue_token_id: params.queueTokenId,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapQueueReadFailure(parsed, "Unable to load printable token slip.");
  }

  const raw = parsed.data;
  return {
    ok: true,
    data: {
      tokenId: String(raw.token_id),
      clinicId: String(raw.clinic_id ?? params.clinicId),
      clinicName: String(raw.clinic_name ?? ""),
      queueId: String(raw.queue_id),
      queueDisplayName: String(raw.queue_display_name ?? ""),
      roomLabel: typeof raw.room_label === "string" ? raw.room_label : null,
      queueDate: String(raw.queue_date),
      timezone: String(raw.timezone ?? "Asia/Kolkata"),
      tokenNumber: Number(raw.token_number),
      tokenDisplay: String(raw.token_display),
      tokenStatus: raw.token_status as QueueTokenStatus,
      checkedInAt: String(raw.checked_in_at),
      appointmentId: String(raw.appointment_id),
      doctorProfessionalName: String(raw.doctor_professional_name ?? ""),
    },
  };
}

export async function loadAppointmentQueueStub(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  appointmentId: string
): Promise<QueueReadResult<AppointmentQueueStub>> {
  if (!isValidUuid(clinicId) || !isValidUuid(appointmentId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic or appointment identifier.",
    };
  }

  const { data, error } = await supabase.rpc("get_appointment_queue_stub", {
    p_clinic_id: clinicId,
    p_appointment_id: appointmentId,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapQueueReadFailure(
      parsed,
      "Unable to load appointment queue status."
    );
  }

  const raw = parsed.data;
  return {
    ok: true,
    data: {
      hasToken: Boolean(raw.has_token),
      hasActiveToken: Boolean(raw.has_active_token),
      tokenId: typeof raw.token_id === "string" ? raw.token_id : null,
      tokenNumber:
        raw.token_number !== null && raw.token_number !== undefined
          ? Number(raw.token_number)
          : null,
      tokenDisplay:
        typeof raw.token_display === "string" ? raw.token_display : null,
      tokenStatus: (raw.token_status as QueueTokenStatus | null) ?? null,
      tokenVersion:
        raw.token_version !== null && raw.token_version !== undefined
          ? Number(raw.token_version)
          : null,
      queueId: typeof raw.queue_id === "string" ? raw.queue_id : null,
      queueDisplayName:
        typeof raw.queue_display_name === "string"
          ? raw.queue_display_name
          : null,
      roomLabel: typeof raw.room_label === "string" ? raw.room_label : null,
      queueDate: typeof raw.queue_date === "string" ? raw.queue_date : null,
      checkedInAt:
        typeof raw.checked_in_at === "string" ? raw.checked_in_at : null,
      clinicToday: String(raw.clinic_today ?? ""),
      canCheckIn: Boolean(raw.can_check_in),
      canUndoCheckIn: Boolean(raw.can_undo_check_in),
      canMarkTokenNoShow: Boolean(raw.can_mark_token_no_show),
      canMarkAppointmentNoShow: Boolean(raw.can_mark_appointment_no_show),
      canPrintSlip: Boolean(raw.can_print_slip),
    },
  };
}

export async function loadClinicAppointmentQueueStubs(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  appointmentIds: string[]
): Promise<QueueReadResult<Record<string, DirectoryAppointmentQueueStub>>> {
  if (!isValidUuid(clinicId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid clinic identifier.",
    };
  }

  const cleanIds = appointmentIds.filter((id) => isValidUuid(id)).slice(0, 50);
  if (cleanIds.length === 0) {
    return { ok: true, data: {} };
  }

  const { data, error } = await supabase.rpc(
    "get_clinic_appointment_queue_stubs",
    {
      p_clinic_id: clinicId,
      p_appointment_ids: cleanIds,
    }
  );

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapQueueReadFailure(
      parsed,
      "Unable to load directory token badges."
    );
  }

  const rawStubs = Array.isArray(parsed.data.stubs) ? parsed.data.stubs : [];
  const map: Record<string, DirectoryAppointmentQueueStub> = {};
  for (const item of rawStubs) {
    if (!item || typeof item !== "object") continue;
    const s = item as Record<string, unknown>;
    const appointmentId = String(s.appointment_id ?? "");
    if (!appointmentId) continue;
    map[appointmentId] = {
      appointmentId,
      tokenId: String(s.token_id),
      tokenNumber: Number(s.token_number),
      tokenDisplay: String(s.token_display),
      tokenStatus: s.token_status as QueueTokenStatus,
      tokenVersion: Number(s.token_version ?? 1),
      queueId: String(s.queue_id),
      checkedInAt: String(s.checked_in_at),
    };
  }

  return { ok: true, data: map };
}
