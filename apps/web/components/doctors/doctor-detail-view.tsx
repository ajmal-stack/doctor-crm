"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  EditOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { Alert, Avatar, Button, Modal, Tag, Typography } from "antd";
import {
  PageHeader,
  SectionCard,
  StatusBadge,
  type SemanticTone,
} from "@/components/dashboard/ui-primitives";
import { buildDashboardHref, getInitials } from "@/lib/dashboard/navigation";
import { updateClinicDoctorStatusAction } from "@/lib/doctors/actions";
import type { ClinicDoctorDirectoryItem } from "@/lib/doctors/data";
import {
  formatDoctorFee,
  UNVERIFIED_CREDENTIAL_LABEL,
} from "@/lib/doctors/validation";
import {
  type ClinicDoctorStatus,
  type ClinicRole,
  getClinicDoctorStatusLabel,
  getClinicRoleLabel,
  getMemberStatusLabel,
  hasClinicPermission,
  isPractitionerEligibleRole,
} from "@/lib/rbac/permissions";

const { Paragraph, Text } = Typography;

function getDoctorStatusTone(status: ClinicDoctorStatus): SemanticTone {
  switch (status) {
    case "active":
      return "success";
    case "suspended":
      return "warning";
    case "inactive":
      return "neutral";
  }
}

export function DoctorDetailView({
  clinicId,
  clinicName,
  currentRole,
  doctor,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  doctor: ClinicDoctorDirectoryItem;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirmStatus, setConfirmStatus] =
    useState<ClinicDoctorStatus | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "warning";
    text: string;
  } | null>(null);

  const canConfigure = hasClinicPermission(currentRole, "doctors.configure");
  const canUpdateStatus = hasClinicPermission(
    currentRole,
    "doctors.status.update"
  );
  const canEditOwn = hasClinicPermission(
    currentRole,
    "doctor_profile.edit_own"
  );
  const canOpenEdit = canConfigure || (doctor.isOwnProfile && canEditOwn);
  const canManageSchedule = hasClinicPermission(currentRole, "schedules.manage");
  const canViewSchedule =
    canManageSchedule ||
    (hasClinicPermission(currentRole, "schedules.view") &&
      ((currentRole === "doctor" &&
        doctor.isOwnProfile &&
        doctor.doctorStatus === "active") ||
        (currentRole === "receptionist" &&
          doctor.doctorStatus === "active")));

  const memberEligibleForActivation =
    doctor.memberStatus === "active" &&
    isPractitionerEligibleRole(doctor.memberRole);

  const handleStatusConfirm = () => {
    if (!confirmStatus) {
      return;
    }
    const targetStatus = confirmStatus;
    setFeedback(null);

    startTransition(async () => {
      const result = await updateClinicDoctorStatusAction({
        clinicId,
        clinicDoctorId: doctor.clinicDoctorId,
        newStatus: targetStatus,
      });

      setConfirmStatus(null);
      if (!result.ok) {
        setFeedback({
          type: result.code === "RATE_LIMITED" ? "warning" : "error",
          text:
            result.message ??
            "Unable to update this doctor's clinic association status.",
        });
        return;
      }

      setFeedback({
        type: "success",
        text: result.message ?? "Doctor clinic status updated.",
      });
      router.refresh();
    });
  };

  const modalCopy: Record<
    ClinicDoctorStatus,
    { title: string; description: string; okText: string }
  > = {
    active: {
      title: `Reactivate ${doctor.professionalName}?`,
      description: `This restores active practicing status for ${doctor.professionalName} at ${clinicName} using their preserved clinic association.`,
      okText: "Reactivate Doctor",
    },
    suspended: {
      title: `Suspend ${doctor.professionalName}?`,
      description: `Suspending temporarily pauses clinical availability at ${clinicName} while preserving association settings and history.`,
      okText: "Suspend Doctor",
    },
    inactive: {
      title: `Deactivate ${doctor.professionalName}?`,
      description: `Deactivating marks this clinic association as inactive while preserving full historical records. Only clinic owners can explicitly reactivate it later.`,
      okText: "Deactivate Doctor",
    },
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={doctor.professionalName}
        subtitle={`${doctor.specialization} · ${doctor.qualifications}`}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge
              label={getClinicDoctorStatusLabel(doctor.doctorStatus)}
              tone={getDoctorStatusTone(doctor.doctorStatus)}
            />
            {doctor.isOwnProfile ? (
              <StatusBadge label="Your Profile" tone="info" />
            ) : null}
          </div>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={buildDashboardHref("/dashboard/doctors", clinicId)}>
              <Button icon={<ArrowLeftOutlined />}>All Doctors</Button>
            </Link>
            {canViewSchedule ? (
              <Link
                href={buildDashboardHref(
                  `/dashboard/schedules/${doctor.clinicDoctorId}`,
                  clinicId
                )}
              >
                <Button icon={<ClockCircleOutlined />}>
                  {canManageSchedule ? "Manage Schedule" : "View Schedule"}
                </Button>
              </Link>
            ) : null}
            {canOpenEdit ? (
              <Link
                href={buildDashboardHref(
                  `/dashboard/doctors/${doctor.clinicDoctorId}/edit`,
                  clinicId
                )}
              >
                <Button type="primary" icon={<EditOutlined />}>
                  {canConfigure && !doctor.isOwnProfile
                    ? "Edit Clinic Settings"
                    : "Edit Profile"}
                </Button>
              </Link>
            ) : null}
          </div>
        }
      />

      {feedback ? (
        <Alert
          type={feedback.type}
          showIcon
          icon={feedback.type === "success" ? <CheckCircleOutlined /> : undefined}
          title={feedback.text}
          className="rounded-xl"
        />
      ) : null}

      {doctor.doctorStatus !== "active" ? (
        <Alert
          type={doctor.doctorStatus === "suspended" ? "warning" : "info"}
          showIcon
          className="rounded-xl"
          title={`Association status: ${getClinicDoctorStatusLabel(doctor.doctorStatus)}`}
          description={
            !memberEligibleForActivation
              ? `This user's clinic membership is currently ${getMemberStatusLabel(doctor.memberStatus).toLowerCase()} with role ${getClinicRoleLabel(doctor.memberRole)}. Clinical practice cannot be reactivated until membership is active with an Owner or Doctor role.`
              : "This practitioner is not currently active for clinical workflows at this clinic."
          }
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-5">
        <SectionCard
          title="Shared Professional Identity"
          description="Editable strictly by the practitioner account across clinics."
          className="lg:col-span-3"
          extra={
            doctor.isOwnProfile && canEditOwn ? (
              <Link
                href={buildDashboardHref(
                  `/dashboard/doctors/${doctor.clinicDoctorId}/edit`,
                  clinicId
                )}
              >
                <Button size="small" icon={<EditOutlined />}>
                  Edit My Identity
                </Button>
              </Link>
            ) : undefined
          }
        >
          <div className="space-y-5">
            <div className="flex items-center gap-4">
              <Avatar
                size={64}
                src={doctor.avatarUrl ?? undefined}
                className="shrink-0 bg-[#102b3c] text-lg font-semibold text-white"
              >
                {getInitials(doctor.professionalName)}
              </Avatar>
              <div className="min-w-0">
                <div className="text-base font-semibold text-slate-900">
                  {doctor.professionalName}
                </div>
                <div className="text-sm text-slate-600">
                  {doctor.specialization}
                </div>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  <Tag className="m-0 border-slate-200 bg-slate-100 text-slate-800">
                    {doctor.memberRole === "owner"
                      ? "Practicing Owner"
                      : getClinicRoleLabel(doctor.memberRole)}
                  </Tag>
                  {doctor.yearsOfExperience !== null ? (
                    <Tag className="m-0 border-teal-200 bg-teal-50 text-teal-900">
                      {doctor.yearsOfExperience}{" "}
                      {doctor.yearsOfExperience === 1 ? "yr" : "yrs"} experience
                    </Tag>
                  ) : null}
                </div>
              </div>
            </div>

            <dl className="grid gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium text-slate-500">
                  Qualifications
                </dt>
                <dd className="mt-1 text-sm font-medium text-slate-900">
                  {doctor.qualifications}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">
                  Years of Experience
                </dt>
                <dd className="mt-1 text-sm font-medium text-slate-900">
                  {doctor.yearsOfExperience !== null
                    ? `${doctor.yearsOfExperience} years`
                    : "Not specified"}
                </dd>
              </div>
            </dl>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  <SafetyCertificateOutlined aria-hidden="true" />
                  <span>Medical Registration Credentials</span>
                </div>
                <StatusBadge label={UNVERIFIED_CREDENTIAL_LABEL} tone="warning" />
              </div>

              {doctor.registrationNumber && doctor.registrationCouncil ? (
                <div className="mt-2.5 grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <Text type="secondary" className="block text-xs">
                      Registration Number
                    </Text>
                    <Text strong className="text-slate-900">
                      {doctor.registrationNumber}
                    </Text>
                  </div>
                  <div>
                    <Text type="secondary" className="block text-xs">
                      Medical Council
                    </Text>
                    <Text strong className="text-slate-900">
                      {doctor.registrationCouncil}
                    </Text>
                  </div>
                </div>
              ) : (
                <Text type="secondary" className="mt-2 block text-sm">
                  No registration number or medical council provided.
                </Text>
              )}
              <Text type="secondary" className="mt-2 block text-xs">
                Entered by the practitioner. Doctor CRM has not verified these
                credentials against an official medical council registry.
              </Text>
            </div>

            <div>
              <Text type="secondary" className="block text-xs font-medium">
                Clinical Biography
              </Text>
              <Paragraph className="!mb-0 mt-1 whitespace-pre-line text-sm text-slate-800">
                {doctor.bio ?? "No biography added yet."}
              </Paragraph>
            </div>
          </div>
        </SectionCard>

        <div className="space-y-6 lg:col-span-2">
          <SectionCard
            title="Clinic Practice Settings"
            description={`Operational parameters specific to ${clinicName}.`}
            extra={
              canConfigure ? (
                <Link
                  href={buildDashboardHref(
                    `/dashboard/doctors/${doctor.clinicDoctorId}/edit`,
                    clinicId
                  )}
                >
                  <Button size="small" icon={<EditOutlined />}>
                    Configure
                  </Button>
                </Link>
              ) : undefined
            }
          >
            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <dt className="text-slate-600">Consultation Fee</dt>
                <dd className="font-semibold text-slate-900">
                  {formatDoctorFee(doctor.consultationFee, doctor.currency)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <dt className="text-slate-600">Slot Duration</dt>
                <dd className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
                  <ClockCircleOutlined className="text-slate-400" />
                  <span>{doctor.appointmentDuration} minutes</span>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <dt className="text-slate-600">Online Booking</dt>
                <dd>
                  <Tag
                    color={doctor.onlineBookingEnabled ? "green" : "default"}
                    className="m-0"
                  >
                    {doctor.onlineBookingEnabled ? "Doctor Enabled" : "Off"}
                  </Tag>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <dt className="text-slate-600">Clinic Membership</dt>
                <dd>
                  <StatusBadge
                    label={`${getClinicRoleLabel(doctor.memberRole)} · ${getMemberStatusLabel(doctor.memberStatus)}`}
                    tone={
                      doctor.memberStatus === "active" ? "info" : "warning"
                    }
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-600">Association Status</dt>
                <dd>
                  <StatusBadge
                    label={getClinicDoctorStatusLabel(doctor.doctorStatus)}
                    tone={getDoctorStatusTone(doctor.doctorStatus)}
                  />
                </dd>
              </div>
            </dl>
          </SectionCard>

          {canUpdateStatus ? (
            <SectionCard
              title="Practitioner Status Controls"
              description="Suspend or deactivate this clinic doctor association while preserving records."
            >
              <div className="space-y-3">
                {doctor.doctorStatus !== "active" ? (
                  <Button
                    type="primary"
                    block
                    icon={<PlayCircleOutlined />}
                    disabled={!memberEligibleForActivation || isPending}
                    onClick={() => setConfirmStatus("active")}
                  >
                    Reactivate Doctor Association
                  </Button>
                ) : null}

                {doctor.doctorStatus === "active" ? (
                  <Button
                    block
                    icon={<PauseCircleOutlined />}
                    disabled={isPending}
                    onClick={() => setConfirmStatus("suspended")}
                  >
                    Suspend Doctor Association
                  </Button>
                ) : null}

                {doctor.doctorStatus !== "inactive" ? (
                  <Button
                    danger
                    block
                    icon={<StopOutlined />}
                    disabled={isPending}
                    onClick={() => setConfirmStatus("inactive")}
                  >
                    Deactivate Doctor Association
                  </Button>
                ) : null}

                {doctor.doctorStatus !== "active" &&
                !memberEligibleForActivation ? (
                  <Text type="secondary" className="block text-xs">
                    Reactivation requires an active Owner or Doctor clinic
                    membership in Staff Management.
                  </Text>
                ) : null}
              </div>
            </SectionCard>
          ) : null}
        </div>
      </div>

      <Modal
        open={confirmStatus !== null}
        title={confirmStatus ? modalCopy[confirmStatus].title : ""}
        onOk={handleStatusConfirm}
        onCancel={() => {
          if (!isPending) {
            setConfirmStatus(null);
          }
        }}
        okText={confirmStatus ? modalCopy[confirmStatus].okText : "Confirm"}
        okButtonProps={{
          danger: confirmStatus === "inactive",
          loading: isPending,
        }}
        cancelButtonProps={{ disabled: isPending }}
      >
        <Paragraph className="!mb-0 text-sm text-slate-700">
          {confirmStatus ? modalCopy[confirmStatus].description : ""}
        </Paragraph>
      </Modal>
    </div>
  );
}
