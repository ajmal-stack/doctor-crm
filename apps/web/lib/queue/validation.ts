import type { SemanticTone } from "@/components/dashboard/ui-primitives";
import { isValidUuid } from "@/lib/rbac/invitations";
import type { QueueTokenStatus } from "@/lib/rbac/permissions";

export const QUEUE_DISPLAY_NAME_MIN = 2;
export const QUEUE_DISPLAY_NAME_MAX = 120;
export const QUEUE_ROOM_LABEL_MAX = 40;
export const QUEUE_BOARD_LIMIT_MIN = 1;
export const QUEUE_BOARD_LIMIT_MAX = 200;
export const QUEUE_BOARD_DEFAULT_LIMIT = 100;
export const QUEUE_BOARD_OFFSET_MAX = 10000;
export const STALE_TOKEN_BATCH_LIMIT_MIN = 1;
export const STALE_TOKEN_BATCH_LIMIT_MAX = 100;
export const STALE_TOKEN_BATCH_DEFAULT_LIMIT = 50;

export const TOKEN_SLIP_PRINT_LAYOUTS = [
  "thermal-80",
  "thermal-58",
  "a4",
] as const;

export type TokenSlipPrintLayout = (typeof TOKEN_SLIP_PRINT_LAYOUTS)[number];

export const QUEUE_DISABLED_USER_MESSAGE =
  "Queue operations and check-in features are not currently enabled for this clinic.";

const CONTROL_CHAR_SINGLE_LINE = /[\x01-\x1F\x7F]/;

export function getQueueTokenStatusTone(status: QueueTokenStatus): SemanticTone {
  switch (status) {
    case "waiting":
      return "info";
    case "called":
    case "in_consultation":
      return "warning";
    case "completed":
      return "success";
    case "skipped":
      return "neutral";
    case "cancelled":
    case "no_show":
      return "error";
  }
}

export function evaluateQueueFeatureVisibility(params: {
  hasQueuePermission: boolean;
  queueOperationsEnabled: boolean;
}): {
  accessMode: "denied" | "feature_disabled" | "authorized";
} {
  if (!params.hasQueuePermission) {
    return { accessMode: "denied" };
  }
  if (!params.queueOperationsEnabled) {
    return { accessMode: "feature_disabled" };
  }
  return { accessMode: "authorized" };
}

/**
 * Generates or reuses a per-mutation idempotency UUID.
 * Keeps the same key when retrying an identical logical request after a network drop,
 * and rotates to a fresh UUID whenever the target record, version, or payload changes.
 */
export function resolveQueueMutationIdempotencyKey(params: {
  previousKey: string | null;
  previousSignature: string | null;
  nextSignatureObj: Record<string, unknown>;
  generateKey: () => string;
}): { key: string; signature: string; rotated: boolean } {
  const signature = JSON.stringify(params.nextSignatureObj);
  if (
    params.previousKey &&
    isValidUuid(params.previousKey) &&
    params.previousSignature === signature
  ) {
    return {
      key: params.previousKey,
      signature,
      rotated: false,
    };
  }
  return {
    key: params.generateKey(),
    signature,
    rotated: true,
  };
}

export interface CheckInAppointmentInput {
  clinicId: string;
  appointmentId: string;
  expectedAppointmentVersion: number;
  idempotencyKey: string;
  originDeviceId?: string | null;
  clientReferenceId?: string | null;
}

export function validateCheckInAppointmentInput(
  input: CheckInAppointmentInput
):
  | {
      ok: true;
      data: {
        clinicId: string;
        appointmentId: string;
        expectedAppointmentVersion: number;
        idempotencyKey: string;
        originDeviceId: string | null;
        clientReferenceId: string | null;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (!isValidUuid(input.appointmentId)) {
    fieldErrors.appointmentId = "Invalid appointment identifier.";
  }
  if (
    !Number.isInteger(input.expectedAppointmentVersion) ||
    input.expectedAppointmentVersion < 1
  ) {
    fieldErrors.expectedAppointmentVersion =
      "Valid appointment version is required.";
  }
  if (!isValidUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey = "Valid idempotency key is required.";
  }
  if (input.originDeviceId && input.originDeviceId.trim().length > 0) {
    fieldErrors.originDeviceId =
      "Offline device provenance is rejected in cloud-only Phase 4.1.";
  }
  if (input.clientReferenceId && !isValidUuid(input.clientReferenceId)) {
    fieldErrors.clientReferenceId = "Client reference must be a valid UUID.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ?? "Invalid check-in request details.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      appointmentId: input.appointmentId.trim(),
      expectedAppointmentVersion: input.expectedAppointmentVersion,
      idempotencyKey: input.idempotencyKey.trim(),
      originDeviceId: null,
      clientReferenceId: input.clientReferenceId?.trim() || null,
    },
  };
}

export interface QueueBoardPaginationInput {
  tokenLimit?: number | null;
  tokenOffset?: number | null;
  eligibleLimit?: number | null;
  eligibleOffset?: number | null;
}

export function validateQueueBoardPaginationInput(
  input: QueueBoardPaginationInput
):
  | {
      ok: true;
      data: {
        tokenLimit: number;
        tokenOffset: number;
        eligibleLimit: number;
        eligibleOffset: number;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  const tokenLimit = input.tokenLimit ?? QUEUE_BOARD_DEFAULT_LIMIT;
  const tokenOffset = input.tokenOffset ?? 0;
  const eligibleLimit = input.eligibleLimit ?? QUEUE_BOARD_DEFAULT_LIMIT;
  const eligibleOffset = input.eligibleOffset ?? 0;

  if (
    !Number.isInteger(tokenLimit) ||
    tokenLimit < QUEUE_BOARD_LIMIT_MIN ||
    tokenLimit > QUEUE_BOARD_LIMIT_MAX
  ) {
    fieldErrors.tokenLimit = `Token page size must be an integer between ${QUEUE_BOARD_LIMIT_MIN} and ${QUEUE_BOARD_LIMIT_MAX}.`;
  }
  if (
    !Number.isInteger(tokenOffset) ||
    tokenOffset < 0 ||
    tokenOffset > QUEUE_BOARD_OFFSET_MAX
  ) {
    fieldErrors.tokenOffset = `Token offset must be an integer between 0 and ${QUEUE_BOARD_OFFSET_MAX}.`;
  }
  if (
    !Number.isInteger(eligibleLimit) ||
    eligibleLimit < QUEUE_BOARD_LIMIT_MIN ||
    eligibleLimit > QUEUE_BOARD_LIMIT_MAX
  ) {
    fieldErrors.eligibleLimit = `Check-in list page size must be an integer between ${QUEUE_BOARD_LIMIT_MIN} and ${QUEUE_BOARD_LIMIT_MAX}.`;
  }
  if (
    !Number.isInteger(eligibleOffset) ||
    eligibleOffset < 0 ||
    eligibleOffset > QUEUE_BOARD_OFFSET_MAX
  ) {
    fieldErrors.eligibleOffset = `Check-in list offset must be an integer between 0 and ${QUEUE_BOARD_OFFSET_MAX}.`;
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ?? "Invalid queue pagination parameters.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      tokenLimit,
      tokenOffset,
      eligibleLimit,
      eligibleOffset,
    },
  };
}

export interface QueueTokenActionInput {
  clinicId: string;
  queueTokenId: string;
  expectedTokenVersion: number;
  idempotencyKey: string;
}

export function validateTokenActionInput(
  input: QueueTokenActionInput
):
  | {
      ok: true;
      data: {
        clinicId: string;
        queueTokenId: string;
        expectedTokenVersion: number;
        idempotencyKey: string;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (!isValidUuid(input.queueTokenId)) {
    fieldErrors.queueTokenId = "Invalid queue token identifier.";
  }
  if (
    !Number.isInteger(input.expectedTokenVersion) ||
    input.expectedTokenVersion < 1
  ) {
    fieldErrors.expectedTokenVersion = "Valid token version is required.";
  }
  if (!isValidUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey = "Valid idempotency key is required.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ?? "Invalid queue token update request.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      queueTokenId: input.queueTokenId.trim(),
      expectedTokenVersion: input.expectedTokenVersion,
      idempotencyKey: input.idempotencyKey.trim(),
    },
  };
}

export interface CloseStaleTokensInput {
  clinicId: string;
  queueId?: string | null;
  idempotencyKey?: string | null;
  batchLimit?: number | null;
}

export function validateCloseStaleTokensInput(
  input: CloseStaleTokensInput
):
  | {
      ok: true;
      data: {
        clinicId: string;
        queueId: string | null;
        idempotencyKey: string | null;
        batchLimit: number;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  const batchLimit = input.batchLimit ?? STALE_TOKEN_BATCH_DEFAULT_LIMIT;

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (input.queueId && !isValidUuid(input.queueId)) {
    fieldErrors.queueId = "Invalid doctor queue identifier.";
  }
  if (input.idempotencyKey && !isValidUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey = "Invalid idempotency key.";
  }
  if (
    !Number.isInteger(batchLimit) ||
    batchLimit < STALE_TOKEN_BATCH_LIMIT_MIN ||
    batchLimit > STALE_TOKEN_BATCH_LIMIT_MAX
  ) {
    fieldErrors.batchLimit = `Stale closure batch limit must be between ${STALE_TOKEN_BATCH_LIMIT_MIN} and ${STALE_TOKEN_BATCH_LIMIT_MAX}.`;
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ?? "Invalid stale token closure request.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      queueId: input.queueId?.trim() || null,
      idempotencyKey: input.idempotencyKey?.trim() || null,
      batchLimit,
    },
  };
}

export interface UpdateClinicQueueSettingsInput {
  clinicId: string;
  queueId: string;
  displayName: string;
  roomLabel?: string | null;
  isAcceptingCheckins: boolean;
  isActive: boolean;
  expectedConfigVersion: number;
}

export function validateUpdateClinicQueueSettingsInput(
  input: UpdateClinicQueueSettingsInput
):
  | {
      ok: true;
      data: {
        clinicId: string;
        queueId: string;
        displayName: string;
        roomLabel: string | null;
        isAcceptingCheckins: boolean;
        isActive: boolean;
        expectedConfigVersion: number;
      };
    }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (!isValidUuid(input.queueId)) {
    fieldErrors.queueId = "Invalid doctor queue identifier.";
  }
  const trimmedName = (input.displayName ?? "").trim();
  if (
    trimmedName.length < QUEUE_DISPLAY_NAME_MIN ||
    trimmedName.length > QUEUE_DISPLAY_NAME_MAX ||
    CONTROL_CHAR_SINGLE_LINE.test(trimmedName)
  ) {
    fieldErrors.displayName = `Queue display name must be ${QUEUE_DISPLAY_NAME_MIN} to ${QUEUE_DISPLAY_NAME_MAX} printable characters.`;
  }

  const trimmedRoom = (input.roomLabel ?? "").trim();
  if (
    trimmedRoom.length > QUEUE_ROOM_LABEL_MAX ||
    CONTROL_CHAR_SINGLE_LINE.test(trimmedRoom)
  ) {
    fieldErrors.roomLabel = `Room label must be at most ${QUEUE_ROOM_LABEL_MAX} printable characters.`;
  }

  if (typeof input.isAcceptingCheckins !== "boolean") {
    fieldErrors.isAcceptingCheckins =
      "Accepting check-ins setting must be true or false.";
  }
  if (typeof input.isActive !== "boolean") {
    fieldErrors.isActive = "Queue active status must be true or false.";
  }
  if (
    !Number.isInteger(input.expectedConfigVersion) ||
    input.expectedConfigVersion < 1
  ) {
    fieldErrors.expectedConfigVersion =
      "Valid queue configuration version is required.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ?? "Invalid queue settings payload.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      queueId: input.queueId.trim(),
      displayName: trimmedName,
      roomLabel: trimmedRoom.length > 0 ? trimmedRoom : null,
      isAcceptingCheckins: input.isAcceptingCheckins,
      isActive: input.isActive,
      expectedConfigVersion: input.expectedConfigVersion,
    },
  };
}

export function formatTokenIssuedTime(iso: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: timezone || "Asia/Kolkata",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
