"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeftOutlined, CheckCircleOutlined } from "@ant-design/icons";
import { Alert, Button } from "antd";
import {
  PageHeader,
  SectionCard,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import type {
  AssociableClinicDoctorRecord,
  OwnDoctorProfileRecord,
} from "@/lib/doctors/data";
import {
  type ClinicRole,
  hasClinicPermission,
  isPractitionerEligibleRole,
} from "@/lib/rbac/permissions";
import { AssociateDoctorCard } from "./associate-doctor-card";
import { DoctorProfileForm } from "./doctor-profile-form";

export function DoctorNewView({
  clinicId,
  clinicName,
  currency,
  defaultAppointmentDuration,
  currentRole,
  userFullName,
  ownProfile,
  ownClinicDoctorId,
  associableDoctors,
}: {
  clinicId: string;
  clinicName: string;
  currency: string;
  defaultAppointmentDuration: number;
  currentRole: ClinicRole;
  userFullName: string;
  ownProfile: OwnDoctorProfileRecord | null;
  ownClinicDoctorId: string | null;
  associableDoctors: AssociableClinicDoctorRecord[];
}) {
  const canAssociate = hasClinicPermission(currentRole, "doctors.associate");
  const canCreateSelf =
    hasClinicPermission(currentRole, "doctor_profile.create_self") &&
    isPractitionerEligibleRole(currentRole);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Add or Associate Doctor"
        subtitle={`Onboard practitioners and assign clinic settings for ${clinicName}.`}
        actions={
          <Link href={buildDashboardHref("/dashboard/doctors", clinicId)}>
            <Button icon={<ArrowLeftOutlined />}>Back to Doctors</Button>
          </Link>
        }
      />

      {canAssociate ? (
        <SectionCard
          title="Associate Clinic Practitioner"
          description={`Link an eligible member of ${clinicName} who has completed their own professional doctor profile.`}
        >
          <AssociateDoctorCard
            clinicId={clinicId}
            clinicName={clinicName}
            currency={currency}
            defaultAppointmentDuration={defaultAppointmentDuration}
            associableDoctors={associableDoctors}
            hasOwnDoctorProfile={Boolean(ownProfile)}
            isSelfPractitionerEligible={canCreateSelf}
          />
        </SectionCard>
      ) : null}

      {canCreateSelf ? (
        <SectionCard
          title="Your Professional Doctor Profile"
          description="One shared professional identity per practitioner account across Doctor CRM."
          extra={
            ownProfile ? (
              <StatusBadge label="Profile Active" tone="success" />
            ) : (
              <StatusBadge label="Self-Service Setup" tone="info" />
            )
          }
        >
          {ownProfile ? (
            <div className="space-y-4">
              <Alert
                type="success"
                showIcon
                icon={<CheckCircleOutlined />}
                className="rounded-lg"
                title={`Professional profile active: ${ownProfile.professionalName}`}
                description={
                  ownClinicDoctorId
                    ? `You are already associated with ${clinicName}. Use the edit screen to update your shared professional details or clinic settings.`
                    : currentRole === "owner"
                      ? `Your professional doctor profile is ready. Select yourself in "Associate Clinic Practitioner" above to configure your consultation fee and duration for ${clinicName}.`
                      : `Your professional doctor profile is ready. Ask your clinic owner to associate your account with ${clinicName} and configure consultation fee and slot duration.`
                }
              />
              <div className="flex flex-wrap gap-2">
                {ownClinicDoctorId ? (
                  <Link
                    href={buildDashboardHref(
                      `/dashboard/doctors/${ownClinicDoctorId}`,
                      clinicId
                    )}
                  >
                    <Button type="primary">View My Clinic Profile</Button>
                  </Link>
                ) : null}
                {ownClinicDoctorId ? (
                  <Link
                    href={buildDashboardHref(
                      `/dashboard/doctors/${ownClinicDoctorId}/edit`,
                      clinicId
                    )}
                  >
                    <Button>Edit Shared Identity</Button>
                  </Link>
                ) : null}
              </div>
            </div>
          ) : (
            <DoctorProfileForm
              mode="create"
              clinicId={clinicId}
              defaultProfessionalName={userFullName}
            />
          )}
        </SectionCard>
      ) : null}
    </div>
  );
}
