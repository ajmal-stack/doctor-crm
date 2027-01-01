"use client";

import React, { useRef, useState, useTransition } from "react";
import {
  ExclamationCircleOutlined,
  RollbackOutlined,
  SettingOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { Alert, Button, Input, Modal, Switch } from "antd";
import { markAppointmentNoShowAction } from "@/lib/appointments/actions";
import {
  closeStaleQueueTokensAction,
  markTokenNoShowAction,
  undoCheckInAction,
  updateClinicQueueSettingsAction,
} from "@/lib/queue/actions";
import {
  QUEUE_DISPLAY_NAME_MAX,
  QUEUE_DISPLAY_NAME_MIN,
  QUEUE_ROOM_LABEL_MAX,
  resolveQueueMutationIdempotencyKey,
} from "@/lib/queue/validation";

export function UndoCheckInModal(props: {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  target: {
    tokenId: string;
    tokenDisplay: string;
    tokenVersion: number;
    appointmentCode: string;
    patientFullName: string;
  } | null;
  onSuccess: (message: string) => void;
}) {
  if (!props.open || !props.target) {
    return null;
  }
  return (
    <UndoCheckInModalInner
      key={`undo:${props.target.tokenId}:${props.target.tokenVersion}`}
      onClose={props.onClose}
      clinicId={props.clinicId}
      target={props.target}
      onSuccess={props.onSuccess}
    />
  );
}

function UndoCheckInModalInner({
  onClose,
  clinicId,
  target,
  onSuccess,
}: {
  onClose: () => void;
  clinicId: string;
  target: {
    tokenId: string;
    tokenDisplay: string;
    tokenVersion: number;
    appointmentCode: string;
    patientFullName: string;
  };
  onSuccess: (message: string) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const idemRef = useRef<{ key: string | null; signature: string | null }>({
    key: null,
    signature: null,
  });

  const handleConfirm = () => {
    setErrorMsg(null);
    const resolved = resolveQueueMutationIdempotencyKey({
      previousKey: idemRef.current.key,
      previousSignature: idemRef.current.signature,
      nextSignatureObj: {
        op: "undo_check_in",
        clinicId,
        tokenId: target.tokenId,
        tokenVersion: target.tokenVersion,
      },
      generateKey: () => crypto.randomUUID(),
    });
    idemRef.current = { key: resolved.key, signature: resolved.signature };

    startTransition(async () => {
      try {
        const res = await undoCheckInAction({
          clinicId,
          queueTokenId: target.tokenId,
          expectedTokenVersion: target.tokenVersion,
          idempotencyKey: resolved.key,
        });

        if (!res.ok) {
          setErrorMsg(res.message ?? "Unable to undo check-in.");
          return;
        }

        idemRef.current = { key: null, signature: null };
        onClose();
        onSuccess(
          res.message ??
            `Check-in undone for Token #${target.tokenDisplay}.`
        );
      } catch {
        // Retain idemRef so a subsequent click after a dropped request replays idempotently.
        setErrorMsg(
          "Connection interrupted before confirmation arrived. Click Undo Check-In again to safely retry or refresh."
        );
      }
    });
  };

  return (
    <Modal
      open
      onCancel={() => {
        if (!isPending) onClose();
      }}
      footer={[
        <Button key="cancel" onClick={onClose} disabled={isPending}>
          Keep Checked In
        </Button>,
        <Button
          key="confirm"
          type="primary"
          danger
          icon={<RollbackOutlined />}
          loading={isPending}
          onClick={handleConfirm}
        >
          Undo Check-In
        </Button>,
      ]}
      title={
        <span className="inline-flex items-center gap-2 text-amber-800">
          <RollbackOutlined />
          <span>Undo Check-In — Token #{target.tokenDisplay}</span>
        </span>
      }
    >
      <div className="space-y-3 pt-2">
        <p className="m-0 text-sm text-slate-700">
          Undo arrival check-in for{" "}
          <strong className="text-slate-900">{target.patientFullName}</strong> (
          <span className="font-mono text-xs">{target.appointmentCode}</span>)?
        </p>

        <Alert
          type="warning"
          showIcon
          className="rounded-lg"
          title="Token number will be permanently retired"
          description={`The appointment will revert to Scheduled status so the patient can reschedule or check in later. Token #${target.tokenDisplay} cannot be reassigned or reused today.`}
        />

        {errorMsg ? (
          <Alert type="error" showIcon className="rounded-lg" title={errorMsg} />
        ) : null}
      </div>
    </Modal>
  );
}

export function MarkTokenNoShowModal(props: {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  target: {
    tokenId: string;
    tokenDisplay: string;
    tokenVersion: number;
    appointmentCode: string;
    patientFullName: string;
  } | null;
  onSuccess: (message: string) => void;
}) {
  if (!props.open || !props.target) {
    return null;
  }
  return (
    <MarkTokenNoShowModalInner
      key={`tok-ns:${props.target.tokenId}:${props.target.tokenVersion}`}
      onClose={props.onClose}
      clinicId={props.clinicId}
      target={props.target}
      onSuccess={props.onSuccess}
    />
  );
}

function MarkTokenNoShowModalInner({
  onClose,
  clinicId,
  target,
  onSuccess,
}: {
  onClose: () => void;
  clinicId: string;
  target: {
    tokenId: string;
    tokenDisplay: string;
    tokenVersion: number;
    appointmentCode: string;
    patientFullName: string;
  };
  onSuccess: (message: string) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const idemRef = useRef<{ key: string | null; signature: string | null }>({
    key: null,
    signature: null,
  });

  const handleConfirm = () => {
    setErrorMsg(null);
    const resolved = resolveQueueMutationIdempotencyKey({
      previousKey: idemRef.current.key,
      previousSignature: idemRef.current.signature,
      nextSignatureObj: {
        op: "mark_token_no_show",
        clinicId,
        tokenId: target.tokenId,
        tokenVersion: target.tokenVersion,
      },
      generateKey: () => crypto.randomUUID(),
    });
    idemRef.current = { key: resolved.key, signature: resolved.signature };

    startTransition(async () => {
      try {
        const res = await markTokenNoShowAction({
          clinicId,
          queueTokenId: target.tokenId,
          expectedTokenVersion: target.tokenVersion,
          idempotencyKey: resolved.key,
        });

        if (!res.ok) {
          setErrorMsg(res.message ?? "Unable to mark token as no-show.");
          return;
        }

        idemRef.current = { key: null, signature: null };
        onClose();
        onSuccess(
          res.message ??
            `Token #${target.tokenDisplay} marked as no-show.`
        );
      } catch {
        setErrorMsg(
          "Connection interrupted before no-show confirmation arrived. Retry to confirm safely."
        );
      }
    });
  };

  return (
    <Modal
      open
      onCancel={() => {
        if (!isPending) onClose();
      }}
      footer={[
        <Button key="cancel" onClick={onClose} disabled={isPending}>
          Cancel
        </Button>,
        <Button
          key="confirm"
          type="primary"
          danger
          icon={<StopOutlined />}
          loading={isPending}
          onClick={handleConfirm}
        >
          Confirm Token No-Show
        </Button>,
      ]}
      title={
        <span className="inline-flex items-center gap-2 text-rose-700">
          <ExclamationCircleOutlined />
          <span>Mark Token #{target.tokenDisplay} No-Show</span>
        </span>
      }
    >
      <div className="space-y-3 pt-2">
        <p className="m-0 text-sm text-slate-700">
          Mark checked-in patient{" "}
          <strong className="text-slate-900">{target.patientFullName}</strong> (
          <span className="font-mono text-xs">{target.appointmentCode}</span>)
          and Token <strong className="font-mono">#{target.tokenDisplay}</strong>{" "}
          as no-show?
        </p>

        <Alert
          type="warning"
          showIcon
          className="rounded-lg"
          title="Terminal lifecycle update"
          description="Both the queue token and the paired appointment will move cleanly to No Show in the lifecycle ledger."
        />

        {errorMsg ? (
          <Alert type="error" showIcon className="rounded-lg" title={errorMsg} />
        ) : null}
      </div>
    </Modal>
  );
}

export function MarkAppointmentNoShowModal(props: {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  target: {
    appointmentId: string;
    appointmentCode: string;
    version: number;
    patientFullName: string;
  } | null;
  onSuccess: (message: string) => void;
}) {
  if (!props.open || !props.target) {
    return null;
  }
  return (
    <MarkAppointmentNoShowModalInner
      key={`appt-ns:${props.target.appointmentId}:${props.target.version}`}
      onClose={props.onClose}
      clinicId={props.clinicId}
      target={props.target}
      onSuccess={props.onSuccess}
    />
  );
}

function MarkAppointmentNoShowModalInner({
  onClose,
  clinicId,
  target,
  onSuccess,
}: {
  onClose: () => void;
  clinicId: string;
  target: {
    appointmentId: string;
    appointmentCode: string;
    version: number;
    patientFullName: string;
  };
  onSuccess: (message: string) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const idemRef = useRef<{ key: string | null; signature: string | null }>({
    key: null,
    signature: null,
  });

  const handleConfirm = () => {
    setErrorMsg(null);
    const resolved = resolveQueueMutationIdempotencyKey({
      previousKey: idemRef.current.key,
      previousSignature: idemRef.current.signature,
      nextSignatureObj: {
        op: "mark_appointment_no_show",
        clinicId,
        appointmentId: target.appointmentId,
        version: target.version,
      },
      generateKey: () => crypto.randomUUID(),
    });
    idemRef.current = { key: resolved.key, signature: resolved.signature };

    startTransition(async () => {
      try {
        const res = await markAppointmentNoShowAction({
          clinicId,
          appointmentId: target.appointmentId,
          expectedVersion: target.version,
          idempotencyKey: resolved.key,
        });

        if (!res.ok) {
          setErrorMsg(res.message ?? "Unable to mark appointment as no-show.");
          return;
        }

        idemRef.current = { key: null, signature: null };
        onClose();
        onSuccess(
          res.message ??
            `Appointment ${target.appointmentCode} marked as no-show.`
        );
      } catch {
        setErrorMsg(
          "Connection interrupted before no-show confirmation arrived. Click again to retry safely."
        );
      }
    });
  };

  return (
    <Modal
      open
      onCancel={() => {
        if (!isPending) onClose();
      }}
      footer={[
        <Button key="cancel" onClick={onClose} disabled={isPending}>
          Cancel
        </Button>,
        <Button
          key="confirm"
          type="primary"
          danger
          icon={<StopOutlined />}
          loading={isPending}
          onClick={handleConfirm}
        >
          Confirm Appointment No-Show
        </Button>,
      ]}
      title={
        <span className="inline-flex items-center gap-2 text-rose-700">
          <ExclamationCircleOutlined />
          <span>Mark Appointment {target.appointmentCode} No-Show</span>
        </span>
      }
    >
      <div className="space-y-3 pt-2">
        <p className="m-0 text-sm text-slate-700">
          Mark unchecked-in scheduled appointment{" "}
          <strong className="font-mono text-xs text-slate-900">
            {target.appointmentCode}
          </strong>{" "}
          for <strong className="text-slate-900">{target.patientFullName}</strong>{" "}
          as no-show?
        </p>

        <Alert
          type="info"
          showIcon
          className="rounded-lg"
          title="Post-end-time no-show policy"
          description="Unchecked-in scheduled appointments can only be marked no-show after their scheduled slot end time has passed."
        />

        {errorMsg ? (
          <Alert type="error" showIcon className="rounded-lg" title={errorMsg} />
        ) : null}
      </div>
    </Modal>
  );
}

export function CloseStaleTokensModal(props: {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  queueId?: string | null;
  staleCount: number;
  oldestStaleDate: string | null;
  openInConsultationCount: number;
  onSuccess: (message: string) => void;
  onRefresh?: () => void;
}) {
  if (!props.open) {
    return null;
  }
  return (
    <CloseStaleTokensModalInner
      key={`stale:${props.clinicId}:${props.queueId ?? "all"}`}
      onClose={props.onClose}
      clinicId={props.clinicId}
      queueId={props.queueId}
      staleCount={props.staleCount}
      oldestStaleDate={props.oldestStaleDate}
      openInConsultationCount={props.openInConsultationCount}
      onSuccess={props.onSuccess}
      onRefresh={props.onRefresh}
    />
  );
}

const STALE_UI_BATCH_LIMIT = 50;

function CloseStaleTokensModalInner({
  onClose,
  clinicId,
  queueId,
  staleCount,
  oldestStaleDate,
  openInConsultationCount,
  onSuccess,
  onRefresh,
}: {
  onClose: () => void;
  clinicId: string;
  queueId?: string | null;
  staleCount: number;
  oldestStaleDate: string | null;
  openInConsultationCount: number;
  onSuccess: (message: string) => void;
  onRefresh?: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [remainingCount, setRemainingCount] = useState(staleCount);
  const [batchSeq, setBatchSeq] = useState(1);
  const [lastBatchInfo, setLastBatchInfo] = useState<string | null>(null);
  const idemRef = useRef<{ key: string | null; signature: string | null }>({
    key: null,
    signature: null,
  });

  const batchTargetCount = Math.min(STALE_UI_BATCH_LIMIT, remainingCount);

  const handleConfirm = async () => {
    if (submitting) return;
    setErrorMsg(null);
    const resolved = resolveQueueMutationIdempotencyKey({
      previousKey: idemRef.current.key,
      previousSignature: idemRef.current.signature,
      nextSignatureObj: {
        op: "close_stale",
        clinicId,
        queueId: queueId ?? null,
        batchSeq,
        batchLimit: STALE_UI_BATCH_LIMIT,
      },
      generateKey: () => crypto.randomUUID(),
    });
    idemRef.current = { key: resolved.key, signature: resolved.signature };

    setSubmitting(true);
    try {
      const res = await closeStaleQueueTokensAction({
        clinicId,
        queueId,
        idempotencyKey: resolved.key,
        batchLimit: STALE_UI_BATCH_LIMIT,
      });

      if (!res.ok) {
        setErrorMsg(
          res.message ?? "Unable to close previous-day unstarted tokens."
        );
        return;
      }

      const nextRemaining = res.data?.remainingCount ?? 0;
      const hasMore = Boolean(res.data?.hasMore || nextRemaining > 0);
      const closedNow = res.data?.closedCount ?? 0;
      idemRef.current = { key: null, signature: null };

      if (hasMore) {
        setRemainingCount(nextRemaining);
        setBatchSeq((prev) => prev + 1);
        setLastBatchInfo(
          `Closed ${closedNow} previous-day token(s) in this batch. ${nextRemaining} unstarted previous-day token(s) still remain.`
        );
        setSubmitting(false);
        onRefresh?.();
        return;
      }

      onClose();
      onSuccess(
        res.message ?? `Closed ${closedNow} previous-day token(s).`
      );
    } catch {
      setErrorMsg(
        "Connection interrupted before closure confirmation arrived. Retry safely."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open
      onCancel={() => {
        if (!submitting) onClose();
      }}
      footer={[
        <Button key="cancel" onClick={onClose} disabled={submitting}>
          {lastBatchInfo ? "Done" : "Cancel"}
        </Button>,
        <Button
          key="confirm"
          type="primary"
          loading={submitting}
          disabled={submitting || remainingCount === 0}
          onClick={handleConfirm}
        >
          {lastBatchInfo
            ? `Close Next ${batchTargetCount} Token${batchTargetCount === 1 ? "" : "s"}`
            : `Close ${batchTargetCount} Previous-Day Token${batchTargetCount === 1 ? "" : "s"}`}
        </Button>,
      ]}
      title="Close Previous-Day Unstarted Queue Tokens"
    >
      <div className="space-y-3 pt-2">
        <p className="m-0 text-sm text-slate-700">
          {remainingCount} unstarted pre-consultation token
          {remainingCount === 1 ? "" : "s"} from prior dates
          {oldestStaleDate ? ` (since ${oldestStaleDate})` : ""} will be marked
          as <strong className="text-slate-900">No Show</strong> alongside
          their paired appointments in bounded batches of up to{" "}
          {STALE_UI_BATCH_LIMIT}, with full audit attribution.
        </p>

        {lastBatchInfo ? (
          <Alert
            type="success"
            showIcon
            className="rounded-lg"
            title={lastBatchInfo}
            description="Click Close Next below to process the remaining previous-day tokens."
          />
        ) : null}

        {openInConsultationCount > 0 ? (
          <Alert
            type="info"
            showIcon
            className="rounded-lg"
            title={`${openInConsultationCount} unfinished consultation${openInConsultationCount === 1 ? "" : "s"} preserved`}
            description="Tokens currently in consultation from prior dates are never automatically closed and remain open for clinical completion by their doctor."
          />
        ) : null}

        {errorMsg ? (
          <Alert type="error" showIcon className="rounded-lg" title={errorMsg} />
        ) : null}
      </div>
    </Modal>
  );
}

export function QueueSettingsModal(props: {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  queue: {
    id: string;
    queueCode: string;
    doctorProfessionalName: string;
    displayName: string;
    roomLabel: string | null;
    isAcceptingCheckins: boolean;
    isActive: boolean;
    configVersion: number;
  } | null;
  onSuccess: (message: string) => void;
}) {
  if (!props.open || !props.queue) {
    return null;
  }
  return (
    <QueueSettingsModalInner
      key={`q-set:${props.queue.id}:${props.queue.configVersion}`}
      onClose={props.onClose}
      clinicId={props.clinicId}
      queue={props.queue}
      onSuccess={props.onSuccess}
    />
  );
}

function QueueSettingsModalInner({
  onClose,
  clinicId,
  queue,
  onSuccess,
}: {
  onClose: () => void;
  clinicId: string;
  queue: {
    id: string;
    queueCode: string;
    doctorProfessionalName: string;
    displayName: string;
    roomLabel: string | null;
    isAcceptingCheckins: boolean;
    isActive: boolean;
    configVersion: number;
  };
  onSuccess: (message: string) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [displayName, setDisplayName] = useState(queue.displayName);
  const [roomLabel, setRoomLabel] = useState(queue.roomLabel ?? "");
  const [isAcceptingCheckins, setIsAcceptingCheckins] = useState(
    queue.isAcceptingCheckins
  );
  const [isActive, setIsActive] = useState(queue.isActive);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSave = () => {
    setErrorMsg(null);
    const trimmed = displayName.trim();
    if (
      trimmed.length < QUEUE_DISPLAY_NAME_MIN ||
      trimmed.length > QUEUE_DISPLAY_NAME_MAX
    ) {
      setErrorMsg(
        `Queue display name must be ${QUEUE_DISPLAY_NAME_MIN} to ${QUEUE_DISPLAY_NAME_MAX} characters.`
      );
      return;
    }
    if (roomLabel.trim().length > QUEUE_ROOM_LABEL_MAX) {
      setErrorMsg(
        `Room label must be at most ${QUEUE_ROOM_LABEL_MAX} characters.`
      );
      return;
    }

    startTransition(async () => {
      try {
        const res = await updateClinicQueueSettingsAction({
          clinicId,
          queueId: queue.id,
          displayName: trimmed,
          roomLabel: roomLabel.trim() || null,
          isAcceptingCheckins,
          isActive,
          expectedConfigVersion: queue.configVersion,
        });

        if (!res.ok) {
          setErrorMsg(res.message ?? "Unable to save queue settings.");
          return;
        }

        onClose();
        onSuccess(res.message ?? "Queue settings saved.");
      } catch {
        setErrorMsg("Unable to save queue settings right now.");
      }
    });
  };

  return (
    <Modal
      open
      onCancel={() => {
        if (!isPending) onClose();
      }}
      footer={[
        <Button key="cancel" onClick={onClose} disabled={isPending}>
          Cancel
        </Button>,
        <Button
          key="save"
          type="primary"
          icon={<SettingOutlined />}
          loading={isPending}
          onClick={handleSave}
        >
          Save Queue Settings
        </Button>,
      ]}
      title={`Queue Settings — ${queue.doctorProfessionalName}`}
    >
      <div className="space-y-4 pt-2">
        <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          Queue code: <strong className="font-mono text-slate-900">{queue.queueCode}</strong>{" "}
          · Config v{queue.configVersion}
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="queue-settings-display-name"
            className="block text-xs font-medium text-slate-700"
          >
            Display Name
          </label>
          <Input
            id="queue-settings-display-name"
            value={displayName}
            maxLength={QUEUE_DISPLAY_NAME_MAX}
            onChange={(e) => setDisplayName(e.target.value)}
            disabled={isPending}
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="queue-settings-room-label"
            className="block text-xs font-medium text-slate-700"
          >
            Consultation Room Label (optional)
          </label>
          <Input
            id="queue-settings-room-label"
            value={roomLabel}
            maxLength={QUEUE_ROOM_LABEL_MAX}
            placeholder="e.g., Room 1 / OPD Cabin A"
            onChange={(e) => setRoomLabel(e.target.value)}
            disabled={isPending}
          />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5">
          <div>
            <div className="text-sm font-medium text-slate-900">
              Accepting Desk Check-Ins
            </div>
            <div className="text-xs text-slate-500">
              Pause check-ins temporarily without deactivating the queue.
            </div>
          </div>
          <Switch
            aria-label="Accepting Desk Check-Ins"
            checked={isAcceptingCheckins}
            onChange={setIsAcceptingCheckins}
            disabled={isPending}
          />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5">
          <div>
            <div className="text-sm font-medium text-slate-900">
              Queue Active
            </div>
            <div className="text-xs text-slate-500">
              Inactive queues reject new check-ins across clinic desks.
            </div>
          </div>
          <Switch
            aria-label="Queue Active"
            checked={isActive}
            onChange={setIsActive}
            disabled={isPending}
          />
        </div>

        {errorMsg ? (
          <Alert type="error" showIcon className="rounded-lg" title={errorMsg} />
        ) : null}
      </div>
    </Modal>
  );
}
