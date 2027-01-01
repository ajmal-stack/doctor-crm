"use client";

import React, { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ApartmentOutlined,
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  ReloadOutlined,
  SettingOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { Alert, Button, Select, Tag } from "antd";
import {
  PageHeader,
  SectionCard,
  SecurityNoticeBanner,
  StatCard,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import { formatClinicDateLabel } from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import {
  checkInAppointmentAction,
  type CheckInResultPayload,
  fetchClinicQueueBoardAction,
} from "@/lib/queue/actions";
import type {
  ClinicQueueBoardData,
  EligibleCheckInAppointmentItem,
  PastDueNoShowAppointmentItem,
  QueueBoardQueueMeta,
  QueueBoardTokenItem,
} from "@/lib/queue/data";
import { resolveQueueMutationIdempotencyKey } from "@/lib/queue/validation";
import { type ClinicRole, hasClinicPermission } from "@/lib/rbac/permissions";
import { createScopedAsyncCoordinator } from "@/lib/schedules/async-guard";
import {
  CloseStaleTokensModal,
  MarkAppointmentNoShowModal,
  MarkTokenNoShowModal,
  QueueSettingsModal,
  UndoCheckInModal,
} from "./queue-action-modals";
import { QueueBoardList } from "./queue-board-list";
import { QueueCheckinPanel } from "./queue-checkin-panel";
import { TokenConfirmationModal } from "./token-confirmation-modal";

export function QueueWorkspaceView({
  clinicId,
  clinicName,
  currentRole,
  initialBoard,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  initialBoard: ClinicQueueBoardData;
}) {
  const router = useRouter();
  const [board, setBoard] = useState<ClinicQueueBoardData>(initialBoard);
  const [selectedDate, setSelectedDate] = useState<string>(
    initialBoard.selectedDate
  );
  const [selectedQueueId, setSelectedQueueId] = useState<string>("all");
  const [tokenOffset, setTokenOffset] = useState<number>(
    initialBoard.pagination.tokensOffset
  );
  const [eligibleOffset, setEligibleOffset] = useState<number>(
    initialBoard.pagination.eligibleOffset
  );
  const [isLoadingBoard, startBoardTransition] = useTransition();
  const coordinatorRef = useRef(createScopedAsyncCoordinator(clinicId, "all"));

  const [checkingInId, setCheckingInId] = useState<string | null>(null);
  const checkInIdemRef = useRef<{ key: string | null; signature: string | null }>({
    key: null,
    signature: null,
  });

  const [banner, setBanner] = useState<{
    type: "success" | "warning" | "error" | "info";
    title: string;
    description?: string;
  } | null>(null);

  const [confirmedToken, setConfirmedToken] =
    useState<CheckInResultPayload | null>(null);
  const [undoTarget, setUndoTarget] = useState<QueueBoardTokenItem | null>(
    null
  );
  const [tokenNoShowTarget, setTokenNoShowTarget] =
    useState<QueueBoardTokenItem | null>(null);
  const [apptNoShowTarget, setApptNoShowTarget] =
    useState<PastDueNoShowAppointmentItem | null>(null);
  const [closeStaleOpen, setCloseStaleOpen] = useState(false);
  const [settingsTarget, setSettingsTarget] =
    useState<QueueBoardQueueMeta | null>(null);

  const [syncedInitialBoard, setSyncedInitialBoard] = useState(initialBoard);
  if (syncedInitialBoard !== initialBoard) {
    setSyncedInitialBoard(initialBoard);
    if (selectedDate === initialBoard.selectedDate) {
      setBoard(initialBoard);
    }
  }

  useEffect(() => {
    const coord = coordinatorRef.current;
    coord.setScope(clinicId, "all");
    return () => {
      coord.dispose();
    };
  }, [clinicId]);

  const reloadBoard = (
    nextDate: string,
    nextQueueId: string,
    nextTokenOffset = tokenOffset,
    nextEligibleOffset = eligibleOffset
  ) => {
    const ticket = coordinatorRef.current.begin("queue-board-load");
    startBoardTransition(async () => {
      try {
        const res = await fetchClinicQueueBoardAction({
          clinicId,
          queueDate: nextDate,
          queueId: nextQueueId === "all" ? null : nextQueueId,
          tokenLimit: board.pagination.tokensLimit,
          tokenOffset: nextTokenOffset,
          eligibleLimit: board.pagination.eligibleLimit,
          eligibleOffset: nextEligibleOffset,
        });

        if (!coordinatorRef.current.isCurrent(ticket)) {
          return;
        }

        if (!res.ok || !res.data) {
          setBanner({
            type: res.code === "RATE_LIMITED" ? "warning" : "error",
            title: "Unable to refresh queue board",
            description: res.message,
          });
          return;
        }

        setBoard(res.data);
        setSelectedDate(res.data.selectedDate);
        setTokenOffset(res.data.pagination.tokensOffset);
        setEligibleOffset(res.data.pagination.eligibleOffset);
      } catch {
        if (!coordinatorRef.current.isCurrent(ticket)) {
          return;
        }
        setBanner({
          type: "error",
          title: "Connection issue while refreshing queue board",
          description: "Please try refreshing again.",
        });
      }
    });
  };

  const handleCheckIn = async (item: EligibleCheckInAppointmentItem) => {
    setBanner(null);
    const resolved = resolveQueueMutationIdempotencyKey({
      previousKey: checkInIdemRef.current.key,
      previousSignature: checkInIdemRef.current.signature,
      nextSignatureObj: {
        op: "check_in",
        clinicId,
        appointmentId: item.appointmentId,
        expectedAppointmentVersion: item.version,
      },
      generateKey: () => crypto.randomUUID(),
    });
    checkInIdemRef.current = { key: resolved.key, signature: resolved.signature };
    setCheckingInId(item.appointmentId);

    try {
      const res = await checkInAppointmentAction({
        clinicId,
        appointmentId: item.appointmentId,
        expectedAppointmentVersion: item.version,
        idempotencyKey: resolved.key,
      });

      if (!res.ok || !res.data) {
        setBanner({
          type:
            res.code === "RATE_LIMITED" || res.code === "STALE_WRITE"
              ? "warning"
              : "error",
          title: "Check-in could not be completed",
          description: res.message ?? "Refresh and verify appointment status.",
        });
        if (res.code === "STALE_WRITE" || res.code === "INVALID_STATE") {
          reloadBoard(selectedDate, selectedQueueId);
        }
        return;
      }

      checkInIdemRef.current = { key: null, signature: null };
      setConfirmedToken(res.data);
      setBanner({
        type: "success",
        title: `Checked in ${res.data.patientFullName} — Token #${res.data.tokenDisplay}`,
        description: res.data.idempotentReplay
          ? "Confirmed existing token from earlier check-in attempt."
          : `${res.data.queueDisplayName ?? "Doctor Queue"} · Checked in cleanly.`,
      });
      reloadBoard(selectedDate, selectedQueueId);
      router.refresh();
    } catch {
      // Keep checkInIdemRef intact so clicking Check In again safely replays on server without duplicate token.
      setBanner({
        type: "warning",
        title: "Connection interrupted during check-in",
        description:
          "Your check-in may have already allocated a token on the server. Click Check In again for the same appointment or click Refresh Board to verify before retrying.",
      });
    } finally {
      setCheckingInId(null);
    }
  };

  const handleMutationSuccess = (msg: string) => {
    setBanner({
      type: "success",
      title: msg,
    });
    reloadBoard(selectedDate, selectedQueueId);
    router.refresh();
  };

  const waitingCount = useMemo(
    () => board.tokens.filter((t) => t.status === "waiting").length,
    [board.tokens]
  );
  const inConsultationCount = useMemo(
    () => board.tokens.filter((t) => t.status === "in_consultation").length,
    [board.tokens]
  );
  const completedCount = useMemo(
    () => board.tokens.filter((t) => t.status === "completed").length,
    [board.tokens]
  );

  const nextTokenDisplay = String(board.nextTokenNumber).padStart(3, "0");
  const isViewingToday = selectedDate === board.clinicToday;
  const isTokensPaginated =
    board.pagination.tokensHasMore || board.pagination.tokensOffset > 0;
  const pageCountSuffix = isTokensPaginated
    ? ` (page ${Math.floor(board.pagination.tokensOffset / board.pagination.tokensLimit) + 1} · ${board.pagination.tokensTotalCount} total tokens)`
    : "";

  const canCreateAppt = hasClinicPermission(currentRole, "appointments.create");
  const canMarkApptNoShow = hasClinicPermission(currentRole, "queues.no_show");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live Queue & Check-In"
        subtitle={`${clinicName} · ${formatClinicDateLabel(board.selectedDate, board.clinicTimezone)} (${board.clinicTimezone})`}
        badge={
          <StatusBadge
            label={
              board.scope === "own"
                ? "Doctor Queue (Read-Only)"
                : "Clinic Check-In Desk"
            }
            tone={board.scope === "own" ? "neutral" : "info"}
          />
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              icon={<ReloadOutlined />}
              loading={isLoadingBoard}
              onClick={() => reloadBoard(selectedDate, selectedQueueId)}
            >
              Refresh Board
            </Button>
            {canCreateAppt ? (
              <Link
                href={buildDashboardHref("/dashboard/appointments/new", clinicId)}
              >
                <Button type="default" icon={<CalendarOutlined />}>
                  Walk-In / New Booking
                </Button>
              </Link>
            ) : (
              <Link href={buildDashboardHref("/dashboard/appointments", clinicId)}>
                <Button icon={<CalendarOutlined />}>My Appointments</Button>
              </Link>
            )}
          </div>
        }
      />

      {board.scope === "own" ? (
        <SecurityNoticeBanner
          title="Practitioner Queue Read-Only Scope"
          description="You are viewing only today's tokens for your own clinic doctor queue. Check-in, token retirement, and queue configuration belong to front-desk and clinic management staff."
          type="info"
        />
      ) : null}

      {board.staleSummary.staleCount > 0 ? (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          className="rounded-lg"
          title={`${board.staleSummary.staleCount} previous-day unstarted token${board.staleSummary.staleCount === 1 ? "" : "s"} awaiting manual closure`}
          description={
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                Unstarted tokens from prior dates
                {board.staleSummary.oldestStaleDate
                  ? ` (since ${board.staleSummary.oldestStaleDate})`
                  : ""}{" "}
                do not automatically close overnight.
                {board.staleSummary.openInConsultationCount > 0
                  ? ` ${board.staleSummary.openInConsultationCount} in-consultation token(s) remain untouched.`
                  : ""}
              </span>
              {board.canCloseStaleTokens ? (
                <Button
                  size="small"
                  type="primary"
                  onClick={() => setCloseStaleOpen(true)}
                >
                  Review & Close Previous-Day Tokens
                </Button>
              ) : null}
            </div>
          }
        />
      ) : null}

      {banner ? (
        <Alert
          type={banner.type}
          showIcon
          closable
          onClose={() => setBanner(null)}
          className="rounded-lg"
          title={banner.title}
          description={banner.description}
        />
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Waiting Now"
          value={waitingCount}
          hint={`Patients checked in & waiting${pageCountSuffix}`}
          icon={<ClockCircleOutlined />}
          tone="teal"
        />
        <StatCard
          label="In Consultation"
          value={inConsultationCount}
          hint={`Linked with active draft visits${pageCountSuffix}`}
          icon={<ApartmentOutlined />}
          tone="amber"
        />
        <StatCard
          label="Completed Today"
          value={completedCount}
          hint={`Finalized consultations with tokens${pageCountSuffix}`}
          icon={<CheckCircleOutlined />}
          tone="navy"
        />
        <StatCard
          label="Next Clinic Token #"
          value={`#${nextTokenDisplay}`}
          hint={`Daily sequence · resets midnight (${board.clinicTimezone})`}
          icon={<ApartmentOutlined />}
          tone="slate"
        />
      </div>

      <SectionCard
        title="Doctor Queues & Filters"
        description="Daily clinic-wide sequential tokens feed doctor-specific waiting queues."
        extra={
          <div className="flex flex-wrap items-center gap-2">
            {board.queues.length > 1 ? (
              <Select
                aria-label="Filter by doctor queue"
                value={selectedQueueId}
                disabled={isLoadingBoard}
                onChange={(val) => {
                  setSelectedQueueId(val);
                  setTokenOffset(0);
                  setEligibleOffset(0);
                  reloadBoard(selectedDate, val, 0, 0);
                }}
                style={{ minWidth: 220 }}
                options={[
                  { value: "all", label: "All Doctor Queues" },
                  ...board.queues.map((q) => ({
                    value: q.id,
                    label: `${q.doctorProfessionalName} (${q.queueCode})`,
                  })),
                ]}
              />
            ) : null}
            <div className="flex items-center gap-1.5">
              <label htmlFor="queue-date-picker" className="sr-only">
                Queue Date
              </label>
              <input
                id="queue-date-picker"
                type="date"
                aria-label="Queue date"
                value={selectedDate}
                disabled={isLoadingBoard}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next) {
                    setSelectedDate(next);
                    setTokenOffset(0);
                    setEligibleOffset(0);
                    reloadBoard(next, selectedQueueId, 0, 0);
                  }
                }}
                className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
              />
              {!isViewingToday ? (
                <Button
                  size="small"
                  onClick={() => {
                    setSelectedDate(board.clinicToday);
                    setTokenOffset(0);
                    setEligibleOffset(0);
                    reloadBoard(board.clinicToday, selectedQueueId, 0, 0);
                  }}
                >
                  Today
                </Button>
              ) : null}
            </div>
          </div>
        }
      >
        {board.queues.length === 0 ? (
          <Alert
            type="info"
            showIcon
            className="rounded-lg"
            title="No doctor queues configured yet"
            description="Queues are created automatically whenever an active doctor is associated with this clinic."
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {board.queues.map((q) => (
              <div
                key={q.id}
                className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-xs font-semibold text-teal-800">
                      {q.queueCode}
                    </span>
                    <Tag
                      color={q.isActive ? "success" : "default"}
                      className="m-0 text-[11px]"
                    >
                      {q.isActive ? "Active" : "Inactive"}
                    </Tag>
                    <Tag
                      color={q.isAcceptingCheckins ? "cyan" : "warning"}
                      className="m-0 text-[11px]"
                    >
                      {q.isAcceptingCheckins ? "Accepting Check-Ins" : "Paused"}
                    </Tag>
                  </div>
                  <div className="truncate text-sm font-semibold text-slate-900">
                    {q.displayName}
                  </div>
                  <div className="text-xs text-slate-600">
                    {q.doctorProfessionalName}
                    {q.roomLabel ? ` · ${q.roomLabel}` : ""}
                  </div>
                </div>

                {board.canManageSettings ? (
                  <Button
                    size="small"
                    icon={<SettingOutlined />}
                    aria-label={`Configure ${q.displayName}`}
                    onClick={() => setSettingsTarget(q)}
                  >
                    Settings
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      {!isViewingToday ? (
        <Alert
          type="info"
          showIcon
          className="rounded-lg"
          title={`Viewing historical / alternate queue date (${formatClinicDateLabel(selectedDate, board.clinicTimezone)})`}
          description="Desk check-ins can only be performed on today's clinic calendar date. Switch back to Today to check in arrivals."
        />
      ) : null}

      {board.canCheckin && isViewingToday ? (
        <QueueCheckinPanel
          clinicId={clinicId}
          clinicTimezone={board.clinicTimezone}
          eligibleAppointments={board.eligibleAppointments}
          pastDueNoShowAppointments={board.pastDueNoShowAppointments}
          eligibleTotalCount={board.pagination.eligibleTotalCount}
          eligibleOffset={board.pagination.eligibleOffset}
          eligibleLimit={board.pagination.eligibleLimit}
          eligibleHasMore={board.pagination.eligibleHasMore}
          pastDueTotalCount={board.pagination.pastDueNoShowTotalCount}
          pastDueHasMore={board.pagination.pastDueNoShowHasMore}
          loading={isLoadingBoard}
          checkingInAppointmentId={checkingInId}
          canMarkAppointmentNoShow={canMarkApptNoShow}
          onCheckIn={handleCheckIn}
          onRequestAppointmentNoShow={(item) => setApptNoShowTarget(item)}
          onEligiblePageChange={(nextOffset) => {
            setEligibleOffset(nextOffset);
            reloadBoard(selectedDate, selectedQueueId, tokenOffset, nextOffset);
          }}
        />
      ) : null}

      <QueueBoardList
        clinicId={clinicId}
        selectedDate={board.selectedDate}
        clinicTimezone={board.clinicTimezone}
        currentRole={currentRole}
        tokens={board.tokens}
        tokensOffset={board.pagination.tokensOffset}
        tokensLimit={board.pagination.tokensLimit}
        tokensTotalCount={board.pagination.tokensTotalCount}
        tokensHasMore={board.pagination.tokensHasMore}
        loading={isLoadingBoard}
        onRequestUndoCheckIn={(tok) => setUndoTarget(tok)}
        onRequestMarkTokenNoShow={(tok) => setTokenNoShowTarget(tok)}
        onTokensPageChange={(nextOffset) => {
          setTokenOffset(nextOffset);
          reloadBoard(selectedDate, selectedQueueId, nextOffset, eligibleOffset);
        }}
      />

      <TokenConfirmationModal
        open={Boolean(confirmedToken)}
        clinicId={clinicId}
        result={confirmedToken}
        onClose={() => setConfirmedToken(null)}
      />

      <UndoCheckInModal
        open={Boolean(undoTarget)}
        clinicId={clinicId}
        target={
          undoTarget
            ? {
                tokenId: undoTarget.tokenId,
                tokenDisplay: undoTarget.tokenDisplay,
                tokenVersion: undoTarget.version,
                appointmentCode: undoTarget.appointmentCode,
                patientFullName: undoTarget.patientFullName,
              }
            : null
        }
        onClose={() => setUndoTarget(null)}
        onSuccess={handleMutationSuccess}
      />

      <MarkTokenNoShowModal
        open={Boolean(tokenNoShowTarget)}
        clinicId={clinicId}
        target={
          tokenNoShowTarget
            ? {
                tokenId: tokenNoShowTarget.tokenId,
                tokenDisplay: tokenNoShowTarget.tokenDisplay,
                tokenVersion: tokenNoShowTarget.version,
                appointmentCode: tokenNoShowTarget.appointmentCode,
                patientFullName: tokenNoShowTarget.patientFullName,
              }
            : null
        }
        onClose={() => setTokenNoShowTarget(null)}
        onSuccess={handleMutationSuccess}
      />

      <MarkAppointmentNoShowModal
        open={Boolean(apptNoShowTarget)}
        clinicId={clinicId}
        target={
          apptNoShowTarget
            ? {
                appointmentId: apptNoShowTarget.appointmentId,
                appointmentCode: apptNoShowTarget.appointmentCode,
                version: apptNoShowTarget.version,
                patientFullName: apptNoShowTarget.patientFullName,
              }
            : null
        }
        onClose={() => setApptNoShowTarget(null)}
        onSuccess={handleMutationSuccess}
      />

      <CloseStaleTokensModal
        open={closeStaleOpen}
        clinicId={clinicId}
        queueId={selectedQueueId === "all" ? null : selectedQueueId}
        staleCount={board.staleSummary.staleCount}
        oldestStaleDate={board.staleSummary.oldestStaleDate}
        openInConsultationCount={board.staleSummary.openInConsultationCount}
        onClose={() => setCloseStaleOpen(false)}
        onSuccess={handleMutationSuccess}
        onRefresh={() => {
          reloadBoard(selectedDate, selectedQueueId, tokenOffset, eligibleOffset);
          router.refresh();
        }}
      />

      <QueueSettingsModal
        open={Boolean(settingsTarget)}
        clinicId={clinicId}
        queue={settingsTarget}
        onClose={() => setSettingsTarget(null)}
        onSuccess={handleMutationSuccess}
      />
    </div>
  );
}
