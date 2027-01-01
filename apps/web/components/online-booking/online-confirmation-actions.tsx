"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CloseCircleOutlined,
  HistoryOutlined,
  SwapOutlined,
} from "@ant-design/icons";
import { Alert, Button, Modal, Tag } from "antd";
import {
  AppointmentCancelModal,
  AppointmentRescheduleModal,
} from "@/components/appointments/appointment-lifecycle-modals";
import { AppointmentLifecycleTimeline } from "@/components/appointments/appointment-lifecycle-timeline";
import type { AppointmentMutationResultPayload } from "@/lib/appointments/actions";
import {
  evaluatePatientSelfServiceEligibility,
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatNoticeCutoffLabel,
  getAppointmentChangeReasonLabel,
} from "@/lib/appointments/validation";
import type {
  OnlineAppointmentConfirmationDetail,
  OnlineAppointmentEventItem,
} from "@/lib/online-booking/data";
import { PatientInlineOtpCard } from "./patient-inline-otp-card";

export function OnlineConfirmationActions({
  appointment,
  verifiedEmail,
  clinicToday,
  initialEvents,
  eventsError,
}: {
  appointment: OnlineAppointmentConfirmationDetail;
  verifiedEmail: string;
  clinicToday: string;
  initialEvents: OnlineAppointmentEventItem[];
  eventsError?: string | null;
}) {
  const router = useRouter();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [cancelOpen, setCancelOpen] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [notice, setNotice] = useState<{
    type: "success" | "warning";
    title: string;
    description: string;
  } | null>(null);

  const eligibility = evaluatePatientSelfServiceEligibility({
    status: appointment.status,
    startAtIso: appointment.startAt,
    nowMs,
    allowPatientSelfCancellation: appointment.allowPatientSelfCancellation,
    allowPatientSelfRescheduling: appointment.allowPatientSelfRescheduling,
    patientCancellationCutoffMinutes:
      appointment.patientCancellationCutoffMinutes,
    patientRescheduleCutoffMinutes: appointment.patientRescheduleCutoffMinutes,
    maxPatientReschedulesPerAppointment:
      appointment.maxPatientReschedulesPerAppointment,
    patientRescheduleCount: appointment.patientRescheduleCount,
    rescheduleCount: appointment.rescheduleCount,
    clinicOnlineBookingEnabled: appointment.clinicOnlineBookingEnabled,
    doctorOnlineBookingEnabled: appointment.doctorOnlineBookingEnabled,
    doctorStatus: appointment.doctorStatus,
    doctorMemberStatus: appointment.doctorMemberStatus,
    patientStatus: appointment.patientStatus,
  });

  const handleSuccess = (
    actionType: "rescheduled" | "cancelled",
    result: AppointmentMutationResultPayload
  ) => {
    if (result.supersededByLaterChanges) {
      setNotice({
        type: "warning",
        title: "Appointment changed after this update was first recorded",
        description:
          "Your earlier update request already completed, and a newer update has been applied since then. Showing current appointment state.",
      });
    } else {
      setNotice({
        type: "success",
        title:
          actionType === "rescheduled"
            ? "Appointment rescheduled"
            : "Appointment cancelled",
        description:
          actionType === "rescheduled"
            ? `Confirmed for ${formatClinicDateLabel(result.appointmentDate, result.timezone)} · ${formatClinicTimeRange(result.startAt, result.endAt, result.timezone)}.`
            : "Your appointment slot has been released.",
      });
    }
    router.refresh();
  };

  return (
    <div className="space-y-5">
      {notice ? (
        <Alert
          type={notice.type}
          showIcon
          closable
          onClose={() => setNotice(null)}
          className="rounded-lg"
          title={notice.title}
          description={notice.description}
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
              ? ` · Recorded on ${new Intl.DateTimeFormat("en-IN", {
                  timeZone: appointment.timezone || "Asia/Kolkata",
                  dateStyle: "medium",
                  timeStyle: "short",
                }).format(new Date(appointment.cancelledAt))}`
              : ""
          }.`}
        />
      ) : null}

      {appointment.status === "checked_in" ? (
        <Alert
          type="info"
          showIcon
          className="rounded-lg"
          title="Checked In at Clinic Desk"
          description="Your arrival is checked in for today's consultation queue. Please wait for the clinic to call your token; online cancellation and rescheduling are disabled."
        />
      ) : null}

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 text-base font-semibold text-slate-900">
              Manage This Appointment
            </h2>
            <p className="m-0 mt-1 text-xs text-slate-600">
              Cancellation cutoff:{" "}
              <strong>
                {formatNoticeCutoffLabel(
                  appointment.patientCancellationCutoffMinutes
                )}
              </strong>{" "}
              · Reschedule cutoff:{" "}
              <strong>
                {formatNoticeCutoffLabel(
                  appointment.patientRescheduleCutoffMinutes
                )}
              </strong>{" "}
              · Self-service reschedules remaining:{" "}
              <strong>
                {eligibility.reschedulesRemaining}/
                {appointment.maxPatientReschedulesPerAppointment}
              </strong>
            </p>
          </div>
          {appointment.rescheduleCount > 0 ? (
            <Tag color="purple" className="m-0">
              Rescheduled {appointment.rescheduleCount}x
            </Tag>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <Button
            icon={<SwapOutlined />}
            disabled={!eligibility.canReschedule}
            title={eligibility.rescheduleBlockReason ?? undefined}
            onClick={() => setRescheduleOpen(true)}
          >
            Reschedule Slot
          </Button>
          <Button
            danger
            icon={<CloseCircleOutlined />}
            disabled={!eligibility.canCancel}
            title={eligibility.cancelBlockReason ?? undefined}
            onClick={() => setCancelOpen(true)}
          >
            Cancel Appointment
          </Button>
        </div>

        {appointment.status === "scheduled" &&
        (eligibility.rescheduleBlockReason || eligibility.cancelBlockReason) ? (
          <div className="mt-3 space-y-1 text-xs text-slate-600">
            {eligibility.rescheduleBlockReason ? (
              <div>Rescheduling note: {eligibility.rescheduleBlockReason}</div>
            ) : null}
            {eligibility.cancelBlockReason ? (
              <div>Cancellation note: {eligibility.cancelBlockReason}</div>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div>
            <h2 className="m-0 text-base font-semibold text-slate-900">
              Appointment History
            </h2>
            <p className="m-0 mt-0.5 text-xs text-slate-500">
              Timeline of booking, time/fee updates, and cancellation events.
            </p>
          </div>
          <HistoryOutlined className="text-teal-700" />
        </div>

        {eventsError ? (
          <Alert
            type="warning"
            showIcon
            className="rounded-lg"
            title="History temporarily unavailable"
            description={eventsError}
          />
        ) : (
          <AppointmentLifecycleTimeline
            events={initialEvents}
            showStaffRole={false}
          />
        )}
      </section>

      <AppointmentCancelModal
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        mode="patient"
        clinicId={appointment.clinicId}
        clinicSlug={appointment.clinicSlug}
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
        onSuccess={(result) => handleSuccess("cancelled", result)}
        onReauthRequired={() => {
          setCancelOpen(false);
          setReauthOpen(true);
        }}
      />

      <AppointmentRescheduleModal
        open={rescheduleOpen}
        onClose={() => setRescheduleOpen(false)}
        mode="patient"
        clinicId={appointment.clinicId}
        clinicSlug={appointment.clinicSlug}
        clinicToday={clinicToday}
        maxAdvanceDays={30}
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
        onSuccess={(result) => handleSuccess("rescheduled", result)}
        onReauthRequired={() => {
          setRescheduleOpen(false);
          setReauthOpen(true);
        }}
      />

      <Modal
        open={reauthOpen}
        onCancel={() => setReauthOpen(false)}
        footer={null}
        title="Verify Your Email Session"
        width={480}
        destroyOnHidden
      >
        <PatientInlineOtpCard
          mode="reauth"
          fixedEmail={verifiedEmail}
          clinicSlug={appointment.clinicSlug}
          onVerified={() => setReauthOpen(false)}
        />
      </Modal>
    </div>
  );
}
