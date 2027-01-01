"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Alert, Button } from "antd";
import {
  PageHeader,
  SectionCard,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import type {
  ClinicDoctorDirectoryItem,
  OwnDoctorProfileRecord,
} from "@/lib/doctors/data";
import {
  type ClinicRole,
  getClinicDoctorStatusLabel,
  hasClinicPermission,
} from "@/lib/rbac/permissions";
import { ClinicDoctorConfigForm } from "./clinic-doctor-config-form";
import { DoctorProfileForm } from "./doctor-profile-form";

export function DoctorEditView({
  clinicId,
  clinicName,
  currentRole,
  doctor,
  ownProfile,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  doctor: ClinicDoctorDirectoryItem;
  ownProfile: OwnDoctorProfileRecord | null;
}) {
  const canConfigureClinic = hasClinicPermission(
    currentRole,
    "doctors.configure"
  );
  const canEditOwnProfile =
    doctor.isOwnProfile &&
    hasClinicPermission(currentRole, "doctor_profile.edit_own") &&
    ownProfile !== null;

  if (!canConfigureClinic && !canEditOwnProfile) {
    return (
      <AccessDeniedState
        embedded
        clinicId={clinicId}
        clinicName={clinicName}
        role={currentRole}
        requiredAccessLabel="Clinic Owner (clinic practice settings) or the practitioner themselves (own shared professional identity)"
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Edit ${doctor.professionalName}`}
        subtitle={`Manage authorized settings for ${clinicName}.`}
        badge={
          <StatusBadge
            label={getClinicDoctorStatusLabel(doctor.doctorStatus)}
            tone={
              doctor.doctorStatus === "active"
                ? "success"
                : doctor.doctorStatus === "suspended"
                  ? "warning"
                  : "neutral"
            }
          />
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Link
              href={buildDashboardHref(
                `/dashboard/doctors/${doctor.clinicDoctorId}`,
                clinicId
              )}
            >
              <Button icon={<ArrowLeftOutlined />}>Back to Profile</Button>
            </Link>
            <Link href={buildDashboardHref("/dashboard/doctors", clinicId)}>
              <Button>All Doctors</Button>
            </Link>
          </div>
        }
      />

      {canConfigureClinic && !doctor.isOwnProfile ? (
        <Alert
          type="info"
          showIcon
          className="rounded-xl"
          title="Clinic-scoped configuration only"
          description="You can update consultation fees and appointment slot duration for this clinic. Only the doctor themselves can modify their shared professional credentials or biography."
        />
      ) : null}

      {canConfigureClinic ? (
        <SectionCard
          title="Clinic Practice Settings"
          description={`Applies exclusively to ${clinicName}.`}
        >
          <ClinicDoctorConfigForm
            key={`${doctor.clinicDoctorId}:${doctor.scheduleVersion}`}
            clinicId={clinicId}
            clinicDoctorId={doctor.clinicDoctorId}
            clinicName={clinicName}
            currency={doctor.currency}
            initialConsultationFee={doctor.consultationFee}
            initialAppointmentDuration={doctor.appointmentDuration}
            initialScheduleVersion={doctor.scheduleVersion}
            initialOnlineBookingEnabled={doctor.onlineBookingEnabled}
            doctorStatus={doctor.doctorStatus}
          />
        </SectionCard>
      ) : null}

      {canEditOwnProfile && ownProfile ? (
        <SectionCard
          title="Shared Professional Identity"
          description="Your personal practitioner credentials and clinical bio across clinics."
        >
          <DoctorProfileForm
            mode="edit"
            clinicId={clinicId}
            clinicDoctorId={doctor.clinicDoctorId}
            initialProfile={ownProfile}
          />
        </SectionCard>
      ) : null}
    </div>
  );
}
