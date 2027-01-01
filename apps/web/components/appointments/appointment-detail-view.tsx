"use client";

import React, { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeftOutlined,
  CalendarOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  FileTextOutlined,
  HistoryOutlined,
  MedicineBoxOutlined,
  PlayCircleOutlined,
  PrinterOutlined,
  RollbackOutlined,
  StopOutlined,
  SwapOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Alert, Button, Descriptions, Tag } from "antd";
import {
  AppointmentCancelModal,
  AppointmentRescheduleModal,
} from "@/components/appointments/appointment-lifecycle-modals";
import { AppointmentLifecycleTimeline } from "@/components/appointments/appointment-lifecycle-timeline";
import {
  PageHeader,
  SectionCard,
  SecurityNoticeBanner,
  StatusBadge,
  type SemanticTone,
} from "@/components/dashboard/ui-primitives";
import {
  MarkAppointmentNoShowModal,
  MarkTokenNoShowModal,
  UndoCheckInModal,
} from "@/components/queue/queue-action-modals";
import { TokenConfirmationModal } from "@/components/queue/token-confirmation-modal";
import type { AppointmentMutationResultPayload } from "@/lib/appointments/actions";
import type {
  AppointmentDetailRecord,
  AppointmentHistoryEventItem,
} from "@/lib/appointments/data";
import {
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatCurrencyAmount,
  getAppointmentChangeReasonLabel,
} from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import { formatPatientAgeSummary } from "@/lib/patients/validation";
import {
  checkInAppointmentAction,
  type CheckInResultPayload,
} from "@/lib/queue/actions";
import type { AppointmentQueueStub } from "@/lib/queue/data";
import {
  formatTokenIssuedTime,
  resolveQueueMutationIdempotencyKey,
} from "@/lib/queue/validation";
import {
  type AppointmentStatus,
  type ClinicRole,
  getAppointmentBookingSourceLabel,
  getAppointmentStatusLabel,
  getPatientGenderLabel,
  getQueueTokenStatusLabel,
  getVisitStatusLabel,
  hasClinicPermission,
} from "@/lib/rbac/permissions";
import { startPatientVisitAction } from "@/lib/visits/actions";
import { CLINICAL_DISABLED_USER_MESSAGE } from "@/components/visits/clinical-unavailable-state";
import type { AppointmentVisitStub } from "@/lib/visits/data";
import { resolveVisitMutationIdempotencyKey } from "@/lib/visits/validation";

function getStatusTone(status: AppointmentStatus): SemanticTone {
  switch (status) {
    case "scheduled":
      return "info";
    case "checked_in":
    case "in_progress":
      return "warning";
    case "completed":
      return "success";
    case "cancelled":
    case "no_show":
      return "error";
  }
}

function formatTimestamp(iso: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: timezone || "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function AppointmentDetailView({
  clinicId,
  clinicName,
  currentRole,
  appointment,
  clinicToday,
  maxAdvanceDays = 90,
  initialHistory = [],
  historyError = null,
  visitStub = null,
  clinicalConsultationsEnabled = true,
  queueStub = null,
  queueOperationsEnabled = false,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  appointment: AppointmentDetailRecord;
  clinicToday: string;
  maxAdvanceDays?: number;
  initialHistory?: AppointmentHistoryEventItem[];
  historyError?: string | null;
  visitStub?: AppointmentVisitStub | null;
  clinicalConsultationsEnabled?: boolean;
  queueStub?: AppointmentQueueStub | null;
  queueOperationsEnabled?: boolean;
}) {
  const router = useRouter();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [cancelOpen, setCancelOpen] = useState(false);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [isStartingVisit, startVisitTransition] = useTransition();
  const [startVisitError, setStartVisitError] = useState<string | null>(null);
  const startIdemRef = useRef<{ key: string | null; sig: string | null }>({
    key: null,
    sig: null,
  });

  const [isCheckingIn, startCheckInTransition] = useTransition();
  const checkInIdemRef = useRef<{ key: string | null; sig: string | null }>({
    key: null,
    sig: null,
  });
  const [confirmedToken, setConfirmedToken] =
    useState<CheckInResultPayload | null>(null);
  const [undoOpen, setUndoOpen] = useState(false);
  const [tokenNoShowOpen, setTokenNoShowOpen] = useState(false);
  const [apptNoShowOpen, setApptNoShowOpen] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const [mutationNotice, setMutationNotice] = useState<{
    type: "success" | "warning";
    title: string;
    description: string;
  } | null>(null);

  const canViewContact = hasClinicPermission(
    currentRole,
    "appointments.contact.view"
  );
  const canViewPatients = hasClinicPermission(currentRole, "patients.view");
  const canViewDoctors = hasClinicPermission(currentRole, "doctors.view");
  const canCancel = hasClinicPermission(currentRole, "appointments.cancel");
  const canReschedule = hasClinicPermission(
    currentRole,
    "appointments.reschedule"
  );
  const canViewHistory = hasClinicPermission(
    currentRole,
    "appointments.history.view"
  );
  const canCheckInPerm = hasClinicPermission(currentRole, "queues.checkin");
  const canUndoCheckInPerm = hasClinicPermission(
    currentRole,
    "queues.undo_checkin"
  );
  const canNoShowPerm = hasClinicPermission(currentRole, "queues.no_show");
  const canPrintSlipPerm = hasClinicPermission(currentRole, "queues.slip.print");

  const isDoctorRestricted =
    appointment.doctorStatus !== "active" ||
    appointment.doctorMemberStatus !== "active";

  const hasAppointmentStarted =
    new Date(appointment.startAt).getTime() <= nowMs;
  const hasAppointmentEnded = new Date(appointment.endAt).getTime() <= nowMs;
  const isScheduled = appointment.status === "scheduled";
  const isCheckedIn = appointment.status === "checked_in";
  const canSubmitCancel =
    canCancel &&
    ((isScheduled && !hasAppointmentStarted) || isCheckedIn);
  const canSubmitReschedule =
    canReschedule &&
    isScheduled &&
    !hasAppointmentStarted &&
    appointment.patientStatus === "active" &&
    !isDoctorRestricted &&
    appointment.rescheduleCount < 100;
  const canSubmitAppointmentNoShow =
    canNoShowPerm &&
    isScheduled &&
    (queueOperationsEnabled
      ? Boolean(queueStub?.canMarkAppointmentNoShow)
      : hasAppointmentEnded);

  const rescheduleBlockHint = !isScheduled
    ? null
    : hasAppointmentStarted
      ? "Consultation start time has already passed."
      : appointment.patientStatus !== "active"
        ? "Patient record is archived and cannot be rescheduled."
        : isDoctorRestricted
          ? "Doctor practice or clinic membership is currently inactive."
          : appointment.rescheduleCount >= 100
            ? "Maximum appointment reschedule count reached."
            : null;

  const handleLifecycleSuccess = (
    actionLabel: "rescheduled" | "cancelled",
    result: AppointmentMutationResultPayload
  ) => {
    if (result.supersededByLaterChanges) {
      setMutationNotice({
        type: "warning",
        title: "Appointment has changed since this request was first processed",
        description:
          "Your retry matched an earlier update, and a newer update already exists. Showing the latest appointment details.",
      });
    } else {
      setMutationNotice({
        type: "success",
        title:
          actionLabel === "rescheduled"
            ? `Appointment ${appointment.appointmentCode} rescheduled`
            : `Appointment ${appointment.appointmentCode} cancelled`,
        description:
          actionLabel === "rescheduled"
            ? `Updated to ${formatClinicDateLabel(result.appointmentDate, result.timezone)} · ${formatClinicTimeRange(result.startAt, result.endAt, result.timezone)}.`
            : "This time slot has been released and recorded in the appointment lifecycle timeline.",
      });
    }
    router.refresh();
  };

  const handleStartConsultation = () => {
    setStartVisitError(null);
    const idem = resolveVisitMutationIdempotencyKey({
      previousKey: startIdemRef.current.key,
      previousSignature: startIdemRef.current.sig,
      nextSignatureObj: {
        clinicId,
        appointmentId: appointment.id,
        expectedAppointmentVersion: appointment.version,
      },
      generateKey: () => crypto.randomUUID(),
    });
    startIdemRef.current = { key: idem.key, sig: idem.signature };

    startVisitTransition(async () => {
      try {
        const res = await startPatientVisitAction({
          clinicId,
          appointmentId: appointment.id,
          expectedAppointmentVersion: appointment.version,
          idempotencyKey: idem.key,
        });

        if (!res.ok || !res.data) {
          setStartVisitError(
            res.message ?? "Unable to start consultation for this appointment."
          );
          return;
        }

        startIdemRef.current = { key: null, sig: null };
        router.push(
          buildDashboardHref(`/dashboard/visits/${res.data.visitId}`, clinicId)
        );
      } catch {
        // Keep startIdemRef.current intact so retrying unchanged appointment safely replays on server.
        setStartVisitError(
          "Connection was interrupted before consultation initiation confirmation arrived. Click Start Consultation again to safely retry without creating a duplicate visit, or refresh the page."
        );
      }
    });
  };

  const handleCheckIn = () => {
    setStartVisitError(null);
    const resolved = resolveQueueMutationIdempotencyKey({
      previousKey: checkInIdemRef.current.key,
      previousSignature: checkInIdemRef.current.sig,
      nextSignatureObj: {
        op: "check_in",
        clinicId,
        appointmentId: appointment.id,
        expectedAppointmentVersion: appointment.version,
      },
      generateKey: () => crypto.randomUUID(),
    });
    checkInIdemRef.current = { key: resolved.key, sig: resolved.signature };

    startCheckInTransition(async () => {
      try {
        const res = await checkInAppointmentAction({
          clinicId,
          appointmentId: appointment.id,
          expectedAppointmentVersion: appointment.version,
          idempotencyKey: resolved.key,
        });

        if (!res.ok || !res.data) {
          setStartVisitError(
            res.message ?? "Unable to check in patient for this appointment."
          );
          return;
        }

        checkInIdemRef.current = { key: null, sig: null };
        setConfirmedToken(res.data);
        setMutationNotice({
          type: "success",
          title: `Checked in — Token #${res.data.tokenDisplay}`,
          description: res.data.idempotentReplay
            ? "Existing check-in token returned."
            : "Queue token generated atomically.",
        });
        router.refresh();
      } catch {
        setStartVisitError(
          "Connection was interrupted during check-in. Click Check In Patient again to safely confirm or refresh the page."
        );
      }
    });
  };

  const handleQueueModalSuccess = (msg: string) => {
    setMutationNotice({
      type: "success",
      title: msg,
      description: "Appointment and queue records updated.",
    });
    router.refresh();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Appointment ${appointment.appointmentCode}`}
        subtitle={`${formatClinicDateLabel(appointment.appointmentDate, appointment.timezone)} · ${formatClinicTimeRange(appointment.startAt, appointment.endAt, appointment.timezone)} (${clinicName})`}
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              label={getAppointmentStatusLabel(appointment.status)}
              tone={getStatusTone(appointment.status)}
            />
            {queueOperationsEnabled &&
            queueStub?.hasActiveToken &&
            queueStub.tokenDisplay ? (
              <Tag color="cyan" className="m-0 font-mono">
                Token #{queueStub.tokenDisplay}
              </Tag>
            ) : null}
            {appointment.rescheduleCount > 0 ? (
              <Tag color="purple" className="m-0">
                Rescheduled {appointment.rescheduleCount}x
              </Tag>
            ) : null}
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href={buildDashboardHref("/dashboard/appointments", clinicId)}>
              <Button icon={<ArrowLeftOutlined />}>Back to Appointments</Button>
            </Link>
            {queueOperationsEnabled && canCheckInPerm && queueStub?.canCheckIn ? (
              <Button
                type="primary"
                icon={<CheckCircleOutlined />}
                loading={isCheckingIn}
                onClick={handleCheckIn}
              >
                Check In Patient
              </Button>
            ) : null}
            {queueOperationsEnabled &&
            canPrintSlipPerm &&
            queueStub?.canPrintSlip &&
            queueStub.tokenId ? (
              <Link
                href={buildDashboardHref(
                  `/dashboard/queue/tokens/${queueStub.tokenId}/slip`,
                  clinicId
                )}
              >
                <Button icon={<PrinterOutlined />}>
                  Print Token Slip (#{queueStub.tokenDisplay})
                </Button>
              </Link>
            ) : null}
            {queueOperationsEnabled &&
            canUndoCheckInPerm &&
            queueStub?.canUndoCheckIn ? (
              <Button
                icon={<RollbackOutlined />}
                onClick={() => setUndoOpen(true)}
              >
                Undo Check-In
              </Button>
            ) : null}
            {queueOperationsEnabled &&
            canNoShowPerm &&
            queueStub?.canMarkTokenNoShow ? (
              <Button
                danger
                icon={<StopOutlined />}
                onClick={() => setTokenNoShowOpen(true)}
              >
                Mark Token No-Show
              </Button>
            ) : null}
            {canSubmitAppointmentNoShow ? (
              <Button
                danger
                icon={<StopOutlined />}
                onClick={() => setApptNoShowOpen(true)}
              >
                Mark No-Show
              </Button>
            ) : null}
            {clinicalConsultationsEnabled && visitStub?.canStartConsultation ? (
              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                loading={isStartingVisit}
                onClick={handleStartConsultation}
              >
                Start Consultation
              </Button>
            ) : null}
            {clinicalConsultationsEnabled &&
            visitStub?.canOpenClinicalWorkspace &&
            visitStub.visitId ? (
              <Link
                href={buildDashboardHref(
                  `/dashboard/visits/${visitStub.visitId}`,
                  clinicId
                )}
              >
                <Button type="primary" icon={<FileTextOutlined />}>
                  {visitStub.visitStatus === "draft"
                    ? `Resume Consultation (${visitStub.visitCode ?? "Draft"})`
                    : `View Consultation (${visitStub.visitCode ?? "Finalized"})`}
                </Button>
              </Link>
            ) : null}
            {canReschedule && isScheduled ? (
              <Button
                icon={<SwapOutlined />}
                disabled={!canSubmitReschedule}
                title={rescheduleBlockHint ?? undefined}
                onClick={() => setRescheduleOpen(true)}
              >
                Reschedule
              </Button>
            ) : null}
            {canCancel && (isScheduled || isCheckedIn) ? (
              <Button
                danger
                icon={<CloseCircleOutlined />}
                disabled={!canSubmitCancel}
                title={
                  isScheduled && hasAppointmentStarted
                    ? "Consultation start time has already passed."
                    : undefined
                }
                onClick={() => setCancelOpen(true)}
              >
                Cancel Appointment
              </Button>
            ) : null}
          </div>
        }
      />

      {!clinicalConsultationsEnabled ? (
        <Alert
          type="info"
          showIcon
          className="rounded-lg"
          title="Clinical Consultations Not Enabled"
          description={`${CLINICAL_DISABLED_USER_MESSAGE} Appointment scheduling, rescheduling, cancellation, and patient details remain active.`}
        />
      ) : null}

      {startVisitError ? (
        <Alert
          type="error"
          showIcon
          closable
          onClose={() => setStartVisitError(null)}
          className="rounded-lg"
          title="Could not start consultation"
          description={startVisitError}
        />
      ) : null}

      {mutationNotice ? (
        <Alert
          type={mutationNotice.type}
          showIcon
          closable
          onClose={() => setMutationNotice(null)}
          className="rounded-lg"
          title={mutationNotice.title}
          description={mutationNotice.description}
        />
      ) : null}

      {appointment.status === "cancelled" ? (
        <Alert
          type="error"
          showIcon
          className="rounded-lg"
          title="Appointment Cancelled"
          description={`Reason: ${getAppointmentChangeReasonLabel(appointment.cancellationReasonCode)}${
            appointment.cancelledAt
              ? ` · Cancelled on ${formatTimestamp(appointment.cancelledAt, appointment.timezone)}`
              : ""
          }${
            appointment.cancelledByActorType === "patient_account"
              ? " by Online Patient Self-Service"
              : appointment.cancelledByName
                ? ` by ${appointment.cancelledByName}`
                : ""
          }.`}
        />
      ) : null}

      {appointment.status === "no_show" ? (
        <Alert
          type="error"
          showIcon
          className="rounded-lg"
          title="Appointment Marked as No-Show"
          description="The patient did not complete check-in or consultation and the appointment slot closed as No Show."
        />
      ) : null}

      {isCheckedIn && queueOperationsEnabled && queueStub?.hasActiveToken ? (
        <Alert
          type="info"
          showIcon
          className="rounded-lg"
          title={`Checked In — Queue Token #${queueStub.tokenDisplay}`}
          description={`Queue: ${queueStub.queueDisplayName ?? "Doctor Queue"}${
            queueStub.roomLabel ? ` (${queueStub.roomLabel})` : ""
          }${
            queueStub.checkedInAt
              ? ` · Checked in at ${formatTokenIssuedTime(queueStub.checkedInAt, appointment.timezone)}`
              : ""
          }. Rescheduling is disabled unless check-in is undone first.`}
        />
      ) : null}

      {isScheduled && rescheduleBlockHint && canReschedule ? (
        <Alert
          type="info"
          showIcon
          className="rounded-lg"
          title="Rescheduling Unavailable"
          description={rescheduleBlockHint}
        />
      ) : null}

      {!canViewContact ? (
        <SecurityNoticeBanner
          title="Clinical Privacy Masking Active"
          description="Patient phone and email contact details are masked for practitioner view in accordance with clinic RBAC policies."
          type="info"
        />
      ) : null}

      {appointment.patientStatus === "archived" ? (
        <Alert
          type="warning"
          showIcon
          className="rounded-lg"
          title="Patient record is currently archived"
          description="This scheduled appointment was preserved automatically for audit continuity. Operational follow-up may be required before the visit."
        />
      ) : null}

      {isDoctorRestricted ? (
        <Alert
          type="warning"
          showIcon
          className="rounded-lg"
          title="Associated clinic doctor is currently inactive or restricted"
          description={`Current clinic doctor status: ${appointment.doctorStatus}, membership status: ${appointment.doctorMemberStatus}. Review staffing or reassign in a future workflow before consultation time.`}
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard
          title="Appointment Snapshot & Lifecycle Metadata"
          description="Current booked slot details and lifecycle counters. Earlier slot, fee, and duration changes remain recorded below."
          extra={<CalendarOutlined className="text-teal-700" />}
        >
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="Appointment Reference">
              <span className="font-mono font-semibold text-teal-800">
                {appointment.appointmentCode}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="Status">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  label={getAppointmentStatusLabel(appointment.status)}
                  tone={getStatusTone(appointment.status)}
                />
                {queueOperationsEnabled &&
                queueStub?.hasToken &&
                queueStub.tokenDisplay &&
                queueStub.tokenStatus ? (
                  <Tag color="cyan" className="m-0 font-mono text-[11px]">
                    Token #{queueStub.tokenDisplay} ·{" "}
                    {getQueueTokenStatusLabel(queueStub.tokenStatus)}
                  </Tag>
                ) : null}
                {clinicalConsultationsEnabled &&
                visitStub?.hasVisit &&
                visitStub.visitStatus ? (
                  <Tag
                    color={
                      visitStub.visitStatus === "finalized" ? "green" : "gold"
                    }
                    className="m-0 font-mono text-[11px]"
                  >
                    Visit {visitStub.visitCode} ·{" "}
                    {getVisitStatusLabel(visitStub.visitStatus)}
                  </Tag>
                ) : null}
              </div>
            </Descriptions.Item>
            <Descriptions.Item label="Consultation Date">
              {formatClinicDateLabel(
                appointment.appointmentDate,
                appointment.timezone
              )}
            </Descriptions.Item>
            <Descriptions.Item label="Time Window">
              {formatClinicTimeRange(
                appointment.startAt,
                appointment.endAt,
                appointment.timezone
              )}{" "}
              ({appointment.timezone})
            </Descriptions.Item>
            <Descriptions.Item label="Duration Snapshot">
              {appointment.appointmentDurationMinutes} minutes
            </Descriptions.Item>
            <Descriptions.Item label="Consultation Fee Snapshot">
              {formatCurrencyAmount(
                appointment.consultationFee,
                appointment.currency
              )}
            </Descriptions.Item>
            <Descriptions.Item label="Booking Source">
              <Tag
                color={
                  appointment.bookingSource === "online"
                    ? "green"
                    : appointment.bookingSource === "walk_in"
                      ? "blue"
                      : "default"
                }
                className="m-0"
              >
                {getAppointmentBookingSourceLabel(appointment.bookingSource)}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Schedule Revision Snapshot">
              Revision {appointment.scheduleVersion}
            </Descriptions.Item>
            <Descriptions.Item label="Booked By">
              {appointment.bookingActorType === "patient_account" ||
              appointment.bookingSource === "online"
                ? "Online Self-Service"
                : appointment.createdByName ?? "Authorized clinic staff"}{" "}
              · {formatTimestamp(appointment.createdAt, appointment.timezone)}
            </Descriptions.Item>
            <Descriptions.Item label="Reschedule Count">
              {appointment.rescheduleCount} total ({appointment.patientRescheduleCount}{" "}
              patient self-service)
            </Descriptions.Item>
            {appointment.lastRescheduledAt ? (
              <Descriptions.Item label="Last Rescheduled">
                {formatTimestamp(appointment.lastRescheduledAt, appointment.timezone)}
                {appointment.lastRescheduledByActorType === "patient_account"
                  ? " · Patient self-service"
                  : appointment.lastRescheduledByName
                    ? ` · ${appointment.lastRescheduledByName}`
                    : ""}
                {appointment.lastRescheduleReasonCode
                  ? ` (${getAppointmentChangeReasonLabel(appointment.lastRescheduleReasonCode)})`
                  : ""}
              </Descriptions.Item>
            ) : null}
            {appointment.cancelledAt ? (
              <Descriptions.Item label="Cancellation Record">
                {formatTimestamp(appointment.cancelledAt, appointment.timezone)}
                {appointment.cancelledByActorType === "patient_account"
                  ? " · Patient self-service"
                  : appointment.cancelledByName
                    ? ` · ${appointment.cancelledByName}`
                    : ""}
                {appointment.cancellationReasonCode
                  ? ` (${getAppointmentChangeReasonLabel(appointment.cancellationReasonCode)})`
                  : ""}
              </Descriptions.Item>
            ) : null}
          </Descriptions>
        </SectionCard>

        <div className="space-y-6">
          <SectionCard
            title="Patient Summary"
            description="Clinic-scoped patient demographic identity."
            extra={
              canViewPatients ? (
                <Link
                  href={buildDashboardHref(
                    `/dashboard/patients/${appointment.patientId}`,
                    clinicId
                  )}
                >
                  <Button size="small" icon={<UserOutlined />}>
                    Open Patient Record
                  </Button>
                </Link>
              ) : null
            }
          >
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="Full Name">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">
                    {appointment.patientFullName}
                  </span>
                  {appointment.patientStatus === "archived" ? (
                    <Tag color="warning" className="m-0">
                      Archived
                    </Tag>
                  ) : null}
                </div>
              </Descriptions.Item>
              <Descriptions.Item label="Patient Code">
                <span className="font-mono">{appointment.patientCode}</span>
              </Descriptions.Item>
              <Descriptions.Item label="Gender">
                {getPatientGenderLabel(appointment.patientGender)}
              </Descriptions.Item>
              <Descriptions.Item label="Age Summary">
                {formatPatientAgeSummary(
                  appointment.patientDateOfBirth,
                  appointment.patientApproximateBirthYear,
                  appointment.timezone
                )?.label ?? "Not recorded"}
              </Descriptions.Item>
              {canViewContact ? (
                <>
                  <Descriptions.Item label="Phone">
                    {appointment.patientPhone
                      ? formatIndianPhoneForDisplay(appointment.patientPhone)
                      : "Not recorded"}
                  </Descriptions.Item>
                  <Descriptions.Item label="Email">
                    {appointment.patientEmail ?? "Not recorded"}
                  </Descriptions.Item>
                </>
              ) : (
                <Descriptions.Item label="Contact Information">
                  <Tag className="m-0">Masked for doctor role</Tag>
                </Descriptions.Item>
              )}
            </Descriptions>
          </SectionCard>

          <SectionCard
            title="Assigned Doctor"
            description="Practicing clinician assigned to this consultation slot."
            extra={
              canViewDoctors ? (
                <Link
                  href={buildDashboardHref(
                    `/dashboard/doctors/${appointment.clinicDoctorId}`,
                    clinicId
                  )}
                >
                  <Button size="small" icon={<MedicineBoxOutlined />}>
                    Doctor Profile
                  </Button>
                </Link>
              ) : null
            }
          >
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="Doctor">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">
                    {appointment.doctorProfessionalName}
                  </span>
                  {isDoctorRestricted ? (
                    <Tag color="warning" className="m-0">
                      {appointment.doctorStatus}
                    </Tag>
                  ) : null}
                </div>
              </Descriptions.Item>
              <Descriptions.Item label="Specialization">
                {appointment.doctorSpecialization}
              </Descriptions.Item>
              <Descriptions.Item label="Qualifications">
                {appointment.doctorQualifications}
              </Descriptions.Item>
              {appointment.doctorRegistrationNumber ? (
                <Descriptions.Item label="Medical Registration">
                  {appointment.doctorRegistrationNumber}
                  {appointment.doctorRegistrationCouncil
                    ? ` (${appointment.doctorRegistrationCouncil})`
                    : ""}
                </Descriptions.Item>
              ) : null}
            </Descriptions>
          </SectionCard>
        </div>
      </div>

      {canViewHistory ? (
        <SectionCard
          title="Appointment Lifecycle History"
          description="Append-only timeline capturing booking, rescheduling, and cancellation snapshots."
          extra={<HistoryOutlined className="text-teal-700" />}
        >
          {historyError ? (
            <Alert
              type="warning"
              showIcon
              className="rounded-lg"
              title="Unable to load lifecycle history"
              description={historyError}
            />
          ) : (
            <AppointmentLifecycleTimeline events={initialHistory} showStaffRole />
          )}
        </SectionCard>
      ) : null}

      {clinicalConsultationsEnabled ? (
        <Alert
          type="info"
          showIcon
          className="rounded-lg"
          title="Clinical Consultation & Queue Lifecycle"
          description="Eligible same-day appointments can be checked in into a daily doctor queue token and started directly into a clinical consultation by the assigned doctor."
        />
      ) : null}

      <TokenConfirmationModal
        open={Boolean(confirmedToken)}
        clinicId={clinicId}
        result={confirmedToken}
        onClose={() => setConfirmedToken(null)}
      />

      {queueStub?.tokenId &&
      queueStub.tokenDisplay &&
      queueStub.tokenVersion ? (
        <>
          <UndoCheckInModal
            open={undoOpen}
            onClose={() => setUndoOpen(false)}
            clinicId={clinicId}
            target={{
              tokenId: queueStub.tokenId,
              tokenDisplay: queueStub.tokenDisplay,
              tokenVersion: queueStub.tokenVersion,
              appointmentCode: appointment.appointmentCode,
              patientFullName: appointment.patientFullName,
            }}
            onSuccess={handleQueueModalSuccess}
          />
          <MarkTokenNoShowModal
            open={tokenNoShowOpen}
            onClose={() => setTokenNoShowOpen(false)}
            clinicId={clinicId}
            target={{
              tokenId: queueStub.tokenId,
              tokenDisplay: queueStub.tokenDisplay,
              tokenVersion: queueStub.tokenVersion,
              appointmentCode: appointment.appointmentCode,
              patientFullName: appointment.patientFullName,
            }}
            onSuccess={handleQueueModalSuccess}
          />
        </>
      ) : null}

      <MarkAppointmentNoShowModal
        open={apptNoShowOpen}
        onClose={() => setApptNoShowOpen(false)}
        clinicId={clinicId}
        target={{
          appointmentId: appointment.id,
          appointmentCode: appointment.appointmentCode,
          version: appointment.version,
          patientFullName: appointment.patientFullName,
        }}
        onSuccess={handleQueueModalSuccess}
      />

      {canCancel ? (
        <AppointmentCancelModal
          open={cancelOpen}
          onClose={() => setCancelOpen(false)}
          mode="staff"
          clinicId={clinicId}
          appointment={{
            id: appointment.id,
            appointmentCode: appointment.appointmentCode,
            patientFullName: appointment.patientFullName,
            doctorProfessionalName: appointment.doctorProfessionalName,
            appointmentDate: appointment.appointmentDate,
            startAt: appointment.startAt,
            endAt: appointment.endAt,
            appointmentDurationMinutes: appointment.appointmentDurationMinutes,
            consultationFee: appointment.consultationFee,
            currency: appointment.currency,
            timezone: appointment.timezone,
            scheduleVersion: appointment.scheduleVersion,
            version: appointment.version,
            rescheduleCount: appointment.rescheduleCount,
            patientRescheduleCount: appointment.patientRescheduleCount,
          }}
          onSuccess={(result) => handleLifecycleSuccess("cancelled", result)}
        />
      ) : null}

      {canReschedule ? (
        <AppointmentRescheduleModal
          open={rescheduleOpen}
          onClose={() => setRescheduleOpen(false)}
          mode="staff"
          clinicId={clinicId}
          clinicToday={clinicToday}
          maxAdvanceDays={maxAdvanceDays}
          appointment={{
            id: appointment.id,
            appointmentCode: appointment.appointmentCode,
            patientFullName: appointment.patientFullName,
            doctorProfessionalName: appointment.doctorProfessionalName,
            appointmentDate: appointment.appointmentDate,
            startAt: appointment.startAt,
            endAt: appointment.endAt,
            appointmentDurationMinutes: appointment.appointmentDurationMinutes,
            consultationFee: appointment.consultationFee,
            currency: appointment.currency,
            timezone: appointment.timezone,
            scheduleVersion: appointment.scheduleVersion,
            version: appointment.version,
            rescheduleCount: appointment.rescheduleCount,
            patientRescheduleCount: appointment.patientRescheduleCount,
          }}
          onSuccess={(result) => handleLifecycleSuccess("rescheduled", result)}
        />
      ) : null}
    </div>
  );
}
