"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  EditOutlined,
  EyeOutlined,
  MedicineBoxOutlined,
  PlusOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Avatar,
  Button,
  Empty,
  Input,
  Select,
  Table,
  Tag,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  PageHeader,
  SectionCard,
  StatusBadge,
  type SemanticTone,
} from "@/components/dashboard/ui-primitives";
import { buildDashboardHref, getInitials } from "@/lib/dashboard/navigation";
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
  hasClinicPermission,
} from "@/lib/rbac/permissions";

const { Text } = Typography;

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

export function DoctorsDirectoryView({
  clinicId,
  clinicName,
  currentRole,
  doctors,
  hasOwnDoctorProfile,
  ownClinicDoctorId,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  doctors: ClinicDoctorDirectoryItem[];
  hasOwnDoctorProfile: boolean;
  ownClinicDoctorId: string | null;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | ClinicDoctorStatus>(
    "all"
  );

  const canAssociate = hasClinicPermission(currentRole, "doctors.associate");
  const canConfigure = hasClinicPermission(currentRole, "doctors.configure");
  const canCreateSelf = hasClinicPermission(
    currentRole,
    "doctor_profile.create_self"
  );
  const canEditOwn = hasClinicPermission(
    currentRole,
    "doctor_profile.edit_own"
  );
  const canViewHistory = hasClinicPermission(
    currentRole,
    "doctors.history.view"
  );

  const filteredDoctors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return doctors.filter((doc) => {
      if (canViewHistory && statusFilter !== "all" && doc.doctorStatus !== statusFilter) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        doc.professionalName.toLowerCase().includes(q) ||
        doc.specialization.toLowerCase().includes(q) ||
        doc.qualifications.toLowerCase().includes(q) ||
        (doc.registrationCouncil ?? "").toLowerCase().includes(q)
      );
    });
  }, [canViewHistory, doctors, searchQuery, statusFilter]);

  const primaryAction = useMemo(() => {
    if (canAssociate) {
      return {
        label: hasOwnDoctorProfile
          ? "Associate Doctor"
          : "Add or Associate Doctor",
        href: buildDashboardHref("/dashboard/doctors/new", clinicId),
        isEdit: false,
      };
    }
    if (canCreateSelf && !hasOwnDoctorProfile) {
      return {
        label: "Create My Doctor Profile",
        href: buildDashboardHref("/dashboard/doctors/new", clinicId),
        isEdit: false,
      };
    }
    if (canEditOwn && ownClinicDoctorId) {
      return {
        label: "Edit My Profile",
        href: buildDashboardHref(
          `/dashboard/doctors/${ownClinicDoctorId}/edit`,
          clinicId
        ),
        isEdit: true,
      };
    }
    return null;
  }, [
    canAssociate,
    canCreateSelf,
    canEditOwn,
    clinicId,
    hasOwnDoctorProfile,
    ownClinicDoctorId,
  ]);

  const columns: ColumnsType<ClinicDoctorDirectoryItem> = [
    {
      title: "Practitioner",
      key: "practitioner",
      render: (_, doc) => (
        <div className="flex items-start gap-3">
          <Avatar
            size={40}
            src={doc.avatarUrl ?? undefined}
            className="shrink-0 bg-[#102b3c] text-sm font-semibold text-white"
          >
            {getInitials(doc.professionalName)}
          </Avatar>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-slate-900">
                {doc.professionalName}
              </span>
              {doc.isOwnProfile ? (
                <Tag className="m-0 border-teal-300 bg-teal-50 text-teal-900">
                  You
                </Tag>
              ) : null}
              <Tag className="m-0 border-slate-200 bg-slate-100 text-slate-700">
                {doc.memberRole === "owner"
                  ? "Practicing Owner"
                  : getClinicRoleLabel(doc.memberRole)}
              </Tag>
            </div>
            <div className="mt-0.5 text-xs text-slate-600">
              {doc.qualifications}
            </div>
          </div>
        </div>
      ),
    },
    {
      title: "Specialization & Registration",
      key: "specialization",
      render: (_, doc) => (
        <div className="space-y-1">
          <div className="text-sm font-medium text-slate-900">
            {doc.specialization}
          </div>
          {doc.yearsOfExperience !== null ? (
            <div className="text-xs text-slate-600">
              {doc.yearsOfExperience}{" "}
              {doc.yearsOfExperience === 1 ? "year" : "years"} experience
            </div>
          ) : null}
          {doc.registrationNumber && doc.registrationCouncil ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs text-slate-600">
              <span>
                {doc.registrationNumber} · {doc.registrationCouncil}
              </span>
              <StatusBadge
                label={UNVERIFIED_CREDENTIAL_LABEL}
                tone="warning"
              />
            </div>
          ) : (
            <div className="text-xs text-slate-500">
              Registration details not provided
            </div>
          )}
        </div>
      ),
    },
    {
      title: "Clinic Practice",
      key: "practice",
      render: (_, doc) => (
        <div className="space-y-0.5 text-sm">
          <div className="font-semibold text-slate-900">
            {formatDoctorFee(doc.consultationFee, doc.currency)}
          </div>
          <div className="text-xs text-slate-600">
            {doc.appointmentDuration} min slot ·{" "}
            {doc.onlineBookingEnabled ? "Online booking on" : "Online booking off"}
          </div>
        </div>
      ),
    },
    {
      title: "Status",
      key: "status",
      render: (_, doc) => (
        <div className="space-y-1">
          <StatusBadge
            label={getClinicDoctorStatusLabel(doc.doctorStatus)}
            tone={getDoctorStatusTone(doc.doctorStatus)}
          />
          {doc.memberStatus !== "active" ? (
            <div className="text-xs text-amber-800">
              Membership: {doc.memberStatus}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      title: "Actions",
      key: "actions",
      align: "right",
      render: (_, doc) => {
        const canEditThis =
          canConfigure || (doc.isOwnProfile && canEditOwn);
        return (
          <div className="flex flex-wrap justify-end gap-2">
            <Link
              href={buildDashboardHref(
                `/dashboard/doctors/${doc.clinicDoctorId}`,
                clinicId
              )}
            >
              <Button size="small" icon={<EyeOutlined />}>
                View
              </Button>
            </Link>
            {canEditThis ? (
              <Link
                href={buildDashboardHref(
                  `/dashboard/doctors/${doc.clinicDoctorId}/edit`,
                  clinicId
                )}
              >
                <Button size="small" icon={<EditOutlined />}>
                  Edit
                </Button>
              </Link>
            ) : null}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Doctors"
        subtitle={`Practitioner profiles and clinic-specific consultation settings for ${clinicName}.`}
        badge={
          <StatusBadge
            label={`${doctors.length} ${doctors.length === 1 ? "Doctor" : "Doctors"}`}
            tone="info"
          />
        }
        actions={
          primaryAction ? (
            <Link href={primaryAction.href}>
              <Button
                type="primary"
                size="large"
                icon={primaryAction.isEdit ? <EditOutlined /> : <PlusOutlined />}
              >
                {primaryAction.label}
              </Button>
            </Link>
          ) : null
        }
      />

      {canCreateSelf && !hasOwnDoctorProfile ? (
        <Alert
          type="info"
          showIcon
          icon={<SafetyCertificateOutlined />}
          className="rounded-xl"
          title="Complete your self-service doctor profile"
          description={
            currentRole === "owner"
              ? "Your Clinic Owner membership is eligible to practice as a doctor. Create your professional doctor profile first, then associate yourself with this clinic."
              : "Your Doctor membership is eligible to practice. Create your professional doctor profile so your clinic owner can associate your consultation fee and slot settings with this clinic."
          }
          action={
            <Link href={buildDashboardHref("/dashboard/doctors/new", clinicId)}>
              <Button type="primary" size="small">
                Create My Doctor Profile
              </Button>
            </Link>
          }
        />
      ) : null}

      <SectionCard
        title="Clinic Doctor Directory"
        description={
          canViewHistory
            ? "Showing all clinic doctor associations scoped to this clinic. Medical registration details remain self-reported."
            : "Showing active practitioners associated with this clinic. Medical registration details remain self-reported."
        }
        extra={
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              id="doctors-search-input"
              aria-label="Search doctors by name, specialization, or qualifications"
              prefix={<SearchOutlined className="text-slate-400" />}
              placeholder="Search name, specialty, degree..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              allowClear
              className="w-full sm:w-64"
            />
            {canViewHistory ? (
              <Select
                id="doctors-status-filter"
                aria-label="Filter doctors by association status"
                value={statusFilter}
                onChange={(val) => setStatusFilter(val)}
                className="w-full sm:w-40"
                options={[
                  { value: "all", label: "All statuses" },
                  { value: "active", label: "Active" },
                  { value: "suspended", label: "Suspended" },
                  { value: "inactive", label: "Inactive" },
                ]}
              />
            ) : null}
          </div>
        }
      >
        {filteredDoctors.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div className="space-y-1">
                <Text strong className="block text-slate-800">
                  {doctors.length === 0
                    ? "No doctors are associated with this clinic yet"
                    : "No doctors match your current search or filter"}
                </Text>
                <Text type="secondary" className="block text-sm">
                  {doctors.length === 0
                    ? canAssociate
                      ? "Practitioners must create their own professional profile before you associate them with clinic fees and slot durations."
                      : "Clinic owners associate verified practitioners once their professional profiles are created."
                    : "Try clearing the search box or switching the status filter."}
                </Text>
              </div>
            }
          >
            {doctors.length === 0 && primaryAction ? (
              <Link href={primaryAction.href}>
                <Button type="primary" icon={<MedicineBoxOutlined />}>
                  {primaryAction.label}
                </Button>
              </Link>
            ) : null}
          </Empty>
        ) : (
          <>
            <div className="hidden md:block">
              <Table
                rowKey="clinicDoctorId"
                columns={columns}
                dataSource={filteredDoctors}
                pagination={
                  filteredDoctors.length > 10 ? { pageSize: 10 } : false
                }
              />
            </div>

            <div className="space-y-3 md:hidden">
              {filteredDoctors.map((doc) => {
                const canEditThis =
                  canConfigure || (doc.isOwnProfile && canEditOwn);
                return (
                  <div
                    key={doc.clinicDoctorId}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Avatar
                          size={40}
                          src={doc.avatarUrl ?? undefined}
                          className="shrink-0 bg-[#102b3c] text-sm font-semibold text-white"
                        >
                          {getInitials(doc.professionalName)}
                        </Avatar>
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-slate-900">
                            {doc.professionalName}
                          </div>
                          <div className="truncate text-xs text-slate-600">
                            {doc.specialization}
                          </div>
                        </div>
                      </div>
                      <StatusBadge
                        label={getClinicDoctorStatusLabel(doc.doctorStatus)}
                        tone={getDoctorStatusTone(doc.doctorStatus)}
                      />
                    </div>

                    <div className="mt-3 space-y-1.5 text-xs text-slate-600">
                      <div>
                        <strong className="text-slate-800">Qualifications:</strong>{" "}
                        {doc.qualifications}
                      </div>
                      <div>
                        <strong className="text-slate-800">Consultation:</strong>{" "}
                        {formatDoctorFee(doc.consultationFee, doc.currency)} ·{" "}
                        {doc.appointmentDuration} min
                      </div>
                      {doc.registrationNumber && doc.registrationCouncil ? (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <span>
                            {doc.registrationNumber} · {doc.registrationCouncil}
                          </span>
                          <StatusBadge
                            label={UNVERIFIED_CREDENTIAL_LABEL}
                            tone="warning"
                          />
                        </div>
                      ) : null}
                    </div>

                    <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-200/80 pt-3">
                      <Link
                        href={buildDashboardHref(
                          `/dashboard/doctors/${doc.clinicDoctorId}`,
                          clinicId
                        )}
                        className="flex-1"
                      >
                        <Button block size="small" icon={<EyeOutlined />}>
                          View Profile
                        </Button>
                      </Link>
                      {canEditThis ? (
                        <Link
                          href={buildDashboardHref(
                            `/dashboard/doctors/${doc.clinicDoctorId}/edit`,
                            clinicId
                          )}
                          className="flex-1"
                        >
                          <Button block size="small" icon={<EditOutlined />}>
                            Edit
                          </Button>
                        </Link>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </SectionCard>
    </div>
  );
}
