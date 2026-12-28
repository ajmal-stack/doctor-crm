"use client";

import React from "react";
import Link from "next/link";
import {
  ArrowLeftOutlined,
  CalendarOutlined,
  MedicineBoxOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Alert, Button, Descriptions, Tag } from "antd";
import {
  PageHeader,
  SectionCard,
  SecurityNoticeBanner,
  StatusBadge,
  type SemanticTone,
} from "@/components/dashboard/ui-primitives";
import type { AppointmentDetailRecord } from "@/lib/appointments/data";
import {
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatCurrencyAmount,
} from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import { formatPatientAgeSummary } from "@/lib/patients/validation";
import {
  type AppointmentStatus,
  type ClinicRole,
  getAppointmentBookingSourceLabel,
  getAppointmentStatusLabel,
  getPatientGenderLabel,
  hasClinicPermission,
} from "@/lib/rbac/permissions";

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
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  appointment: AppointmentDetailRecord;
}) {
  const canViewContact = hasClinicPermission(
    currentRole,
    "appointments.contact.view"
  );
  const canViewPatients = hasClinicPermission(currentRole, "patients.view");
  const canViewDoctors = hasClinicPermission(currentRole, "doctors.view");

  const isDoctorRestricted =
    appointment.doctorStatus !== "active" ||
    appointment.doctorMemberStatus !== "active";

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Appointment ${appointment.appointmentCode}`}
        subtitle={`${formatClinicDateLabel(appointment.appointmentDate, appointment.timezone)} · ${formatClinicTimeRange(appointment.startAt, appointment.endAt, appointment.timezone)} (${clinicName})`}
        badge={
          <StatusBadge
            label={getAppointmentStatusLabel(appointment.status)}
            tone={getStatusTone(appointment.status)}
          />
        }
        actions={
          <Link href={buildDashboardHref("/dashboard/appointments", clinicId)}>
            <Button icon={<ArrowLeftOutlined />}>Back to Appointments</Button>
          </Link>
        }
      />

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
          title="Booked Snapshot & Schedule Metadata"
          description="Immutable fee, duration, and schedule revision captured atomically when booked."
          extra={<CalendarOutlined className="text-teal-700" />}
        >
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="Appointment Reference">
              <span className="font-mono font-semibold text-teal-800">
                {appointment.appointmentCode}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="Status">
              <StatusBadge
                label={getAppointmentStatusLabel(appointment.status)}
                tone={getStatusTone(appointment.status)}
              />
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

      <Alert
        type="info"
        showIcon
        className="rounded-lg"
        title="Staff Booking Scope (Phase 3.4)"
        description="Appointment status updates, check-ins, cancellations, rescheduling, and visit notes will become available in upcoming Phase 3.5–3.7 clinical workflows."
      />
    </div>
  );
}
