"use client";

import React from "react";
import {
  CalendarOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  SwapOutlined,
} from "@ant-design/icons";
import { Empty, Tag, Timeline } from "antd";
import { StatusBadge, type SemanticTone } from "@/components/dashboard/ui-primitives";
import {
  type AppointmentChangeReasonCode,
  type AppointmentEventType,
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatCurrencyAmount,
  getAppointmentChangeReasonLabel,
} from "@/lib/appointments/validation";
import {
  type AppointmentStatus,
  getAppointmentStatusLabel,
  getClinicRoleLabel,
  isValidClinicRole,
} from "@/lib/rbac/permissions";

export interface SharedLifecycleEventRow {
  eventId: string;
  eventType: AppointmentEventType;
  appointmentVersion: number;
  previousStatus: AppointmentStatus | null;
  newStatus: AppointmentStatus;
  previousAppointmentDate: string | null;
  previousStartAt: string | null;
  previousEndAt: string | null;
  previousDurationMinutes: number | null;
  previousConsultationFee: number | null;
  previousRescheduleCount: number | null;
  previousPatientRescheduleCount: number | null;
  newAppointmentDate: string;
  newStartAt: string;
  newEndAt: string;
  newDurationMinutes: number;
  newConsultationFee: number;
  newRescheduleCount: number;
  newPatientRescheduleCount: number;
  currency: string;
  timezone: string;
  reasonCode: AppointmentChangeReasonCode | null;
  actorType: "clinic_staff" | "patient_account";
  actorRole?: string | null;
  actorDisplayName: string;
  createdAt: string;
}

function formatTimestampShort(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: tz || "Asia/Kolkata",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function getEventTone(eventType: AppointmentEventType): SemanticTone {
  switch (eventType) {
    case "created":
    case "checked_in":
      return "info";
    case "rescheduled":
    case "check_in_cancelled":
    case "consultation_started":
      return "warning";
    case "consultation_completed":
      return "success";
    case "cancelled":
    case "marked_no_show":
      return "error";
  }
}

function getEventTitle(eventType: AppointmentEventType): string {
  switch (eventType) {
    case "created":
      return "Appointment Scheduled";
    case "checked_in":
      return "Checked In for Queue";
    case "check_in_cancelled":
      return "Check-In Undone";
    case "rescheduled":
      return "Appointment Rescheduled";
    case "consultation_started":
      return "Consultation Started";
    case "consultation_completed":
      return "Consultation Completed";
    case "cancelled":
      return "Appointment Cancelled";
    case "marked_no_show":
      return "Marked No Show";
  }
}

function getEventDot(eventType: AppointmentEventType): React.ReactNode {
  switch (eventType) {
    case "created":
    case "checked_in":
    case "consultation_completed":
      return <CheckCircleOutlined className="text-teal-700" />;
    case "rescheduled":
    case "check_in_cancelled":
    case "consultation_started":
      return <SwapOutlined className="text-amber-600" />;
    case "cancelled":
    case "marked_no_show":
      return <CloseCircleOutlined className="text-red-600" />;
  }
}

export function AppointmentLifecycleTimeline({
  events,
  showStaffRole = false,
  emptyDescription = "No lifecycle events recorded yet.",
}: {
  events: SharedLifecycleEventRow[];
  showStaffRole?: boolean;
  emptyDescription?: string;
}) {
  if (events.length === 0) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyDescription} />;
  }

  return (
    <Timeline
      className="pt-1"
      items={events.map((evt) => {
        const feeChanged =
          evt.eventType === "rescheduled" &&
          evt.previousConsultationFee !== null &&
          evt.previousConsultationFee !== evt.newConsultationFee;
        const durationChanged =
          evt.eventType === "rescheduled" &&
          evt.previousDurationMinutes !== null &&
          evt.previousDurationMinutes !== evt.newDurationMinutes;

        return {
          key: evt.eventId,
          dot: getEventDot(evt.eventType),
          content: (
            <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs text-slate-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge
                    label={getEventTitle(evt.eventType)}
                    tone={getEventTone(evt.eventType)}
                  />
                  <Tag className="m-0 font-mono text-[11px]">
                    v{evt.appointmentVersion}
                  </Tag>
                  {evt.eventType === "rescheduled" ? (
                    <Tag color="blue" className="m-0 text-[11px]">
                      Reschedule #{evt.newRescheduleCount}
                      {evt.actorType === "patient_account"
                        ? ` (Online #${evt.newPatientRescheduleCount})`
                        : ""}
                    </Tag>
                  ) : null}
                </div>
                <span className="text-[11px] text-slate-500">
                  {formatTimestampShort(evt.createdAt, evt.timezone)}
                </span>
              </div>

              {evt.eventType === "rescheduled" &&
              evt.previousStartAt &&
              evt.previousEndAt &&
              evt.previousAppointmentDate ? (
                <div className="grid gap-1.5 rounded-md border border-amber-200/80 bg-amber-50/60 p-2 text-xs sm:grid-cols-2">
                  <div>
                    <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                      Previous Slot
                    </div>
                    <div className="font-medium text-slate-700 line-through">
                      {formatClinicDateLabel(
                        evt.previousAppointmentDate,
                        evt.timezone
                      )}
                    </div>
                    <div className="text-slate-600 line-through">
                      {formatClinicTimeRange(
                        evt.previousStartAt,
                        evt.previousEndAt,
                        evt.timezone
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {evt.previousDurationMinutes} min ·{" "}
                      {formatCurrencyAmount(
                        evt.previousConsultationFee ?? evt.newConsultationFee,
                        evt.currency
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-medium uppercase tracking-wide text-teal-800">
                      New Confirmed Slot
                    </div>
                    <div className="font-semibold text-slate-900">
                      {formatClinicDateLabel(evt.newAppointmentDate, evt.timezone)}
                    </div>
                    <div className="font-medium text-teal-800">
                      {formatClinicTimeRange(
                        evt.newStartAt,
                        evt.newEndAt,
                        evt.timezone
                      )}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      {evt.newDurationMinutes} min ·{" "}
                      {formatCurrencyAmount(evt.newConsultationFee, evt.currency)}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2 text-slate-700">
                  <CalendarOutlined className="text-slate-400" />
                  <span className="font-medium text-slate-900">
                    {formatClinicDateLabel(evt.newAppointmentDate, evt.timezone)}
                  </span>
                  <span>·</span>
                  <span>
                    {formatClinicTimeRange(
                      evt.newStartAt,
                      evt.newEndAt,
                      evt.timezone
                    )}
                  </span>
                  <span>·</span>
                  <span>
                    {evt.newDurationMinutes} min ·{" "}
                    {formatCurrencyAmount(evt.newConsultationFee, evt.currency)}
                  </span>
                </div>
              )}

              {feeChanged || durationChanged ? (
                <div className="flex flex-wrap gap-1.5">
                  {feeChanged && evt.previousConsultationFee !== null ? (
                    <Tag color="gold" className="m-0 text-[11px]">
                      Fee updated:{" "}
                      {formatCurrencyAmount(
                        evt.previousConsultationFee,
                        evt.currency
                      )}{" "}
                      → {formatCurrencyAmount(evt.newConsultationFee, evt.currency)}
                    </Tag>
                  ) : null}
                  {durationChanged && evt.previousDurationMinutes !== null ? (
                    <Tag color="gold" className="m-0 text-[11px]">
                      Duration updated: {evt.previousDurationMinutes}m →{" "}
                      {evt.newDurationMinutes}m
                    </Tag>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
                <span>
                  <strong className="font-medium text-slate-800">Actor:</strong>{" "}
                  {evt.actorDisplayName}
                  {showStaffRole &&
                  evt.actorRole &&
                  isValidClinicRole(evt.actorRole)
                    ? ` (${getClinicRoleLabel(evt.actorRole)})`
                    : ""}
                </span>
                {evt.reasonCode ? (
                  <span>
                    <strong className="font-medium text-slate-800">Reason:</strong>{" "}
                    {getAppointmentChangeReasonLabel(evt.reasonCode)}
                  </span>
                ) : null}
                <span>
                  <strong className="font-medium text-slate-800">Status:</strong>{" "}
                  {evt.previousStatus
                    ? `${getAppointmentStatusLabel(evt.previousStatus)} → ${getAppointmentStatusLabel(evt.newStatus)}`
                    : getAppointmentStatusLabel(evt.newStatus)}
                </span>
              </div>
            </div>
          ),
        };
      })}
    />
  );
}
