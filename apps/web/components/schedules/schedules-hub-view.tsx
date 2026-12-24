"use client";

import React from "react";
import {
  ClockCircleOutlined,
  MedicineBoxOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { Button, Card, Empty, Tag } from "antd";
import {
  PageHeader,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import { GuardedLink } from "@/components/navigation/unsaved-navigation-guard";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import type { ClinicDoctorDirectoryItem } from "@/lib/doctors/data";
import {
  type ClinicRole,
  getClinicDoctorStatusLabel,
  hasClinicPermission,
} from "@/lib/rbac/permissions";
import type {
  AvailableSlotItem,
  ClinicDoctorScheduleData,
  DoctorScheduleExceptionsData,
} from "@/lib/schedules/data";
import { DoctorScheduleWorkspace } from "./doctor-schedule-workspace";

export function SchedulesHubEmptyState({
  clinicId,
  clinicName,
  currentRole,
  doctors,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  doctors: ClinicDoctorDirectoryItem[];
}) {
  const canCreateOwnProfile = hasClinicPermission(
    currentRole,
    "doctor_profile.create_self"
  );
  const canAssociateDoctor = hasClinicPermission(
    currentRole,
    "doctors.associate"
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Doctor Schedules"
        subtitle={`Configure recurring consultation timings, leave overrides, and slot previews for ${clinicName}.`}
      />

      <Card className="rounded-xl border border-slate-200 bg-white shadow-xs">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            currentRole === "doctor"
              ? "You need an active clinic doctor association before viewing your schedule."
              : "No clinic doctors are available for scheduling yet."
          }
        >
          <div className="flex flex-wrap justify-center gap-2.5">
            {canCreateOwnProfile || canAssociateDoctor ? (
              <GuardedLink
                href={buildDashboardHref("/dashboard/doctors/new", clinicId)}
              >
                <Button type="primary" icon={<PlusOutlined />}>
                  Set Up Clinic Doctor
                </Button>
              </GuardedLink>
            ) : null}
            <GuardedLink href={buildDashboardHref("/dashboard/doctors", clinicId)}>
              <Button icon={<MedicineBoxOutlined />}>View Doctors</Button>
            </GuardedLink>
          </div>
        </Empty>
      </Card>

      {doctors.length > 0 ? null : null}
    </div>
  );
}

export function SchedulesDirectoryAndWorkspace({
  clinicId,
  clinicName,
  currentRole,
  doctors,
  initialSchedule,
  initialExceptions,
  initialExceptionsError,
  initialSlots,
  initialSlotsError,
  initialSlotStartDate,
  initialSlotEndDate,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  doctors: ClinicDoctorDirectoryItem[];
  initialSchedule: ClinicDoctorScheduleData;
  initialExceptions: DoctorScheduleExceptionsData;
  initialExceptionsError: { code?: string; message: string } | null;
  initialSlots: AvailableSlotItem[];
  initialSlotsError: { code?: string; message: string } | null;
  initialSlotStartDate: string;
  initialSlotEndDate: string;
}) {
  const showDoctorDirectory =
    doctors.length > 1 &&
    currentRole !== "doctor";

  return (
    <div className="space-y-5">
      {showDoctorDirectory ? (
        <Card
          className="rounded-xl border border-slate-200 bg-white shadow-xs"
          styles={{ body: { padding: "16px" } }}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-slate-900">
              Clinic Doctors ({doctors.length})
            </span>
            <GuardedLink href={buildDashboardHref("/dashboard/doctors", clinicId)}>
              <Button size="small" icon={<MedicineBoxOutlined />}>
                Doctor Directory
              </Button>
            </GuardedLink>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {doctors.map((doc) => {
              const isSelected =
                doc.clinicDoctorId === initialSchedule.clinicDoctorId;
              return (
                <GuardedLink
                  key={doc.clinicDoctorId}
                  href={buildDashboardHref(
                    `/dashboard/schedules/${doc.clinicDoctorId}`,
                    clinicId
                  )}
                  className={`flex items-center justify-between gap-2 rounded-lg border p-3 transition-colors ${
                    isSelected
                      ? "border-teal-700 bg-teal-50/40"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-900">
                      {doc.professionalName}
                    </div>
                    <div className="truncate text-xs text-slate-500">
                      {doc.specialization} · {doc.appointmentDuration}m
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <StatusBadge
                      label={getClinicDoctorStatusLabel(doc.doctorStatus)}
                      tone={
                        doc.doctorStatus === "active"
                          ? "success"
                          : doc.doctorStatus === "suspended"
                            ? "warning"
                            : "neutral"
                      }
                    />
                    <Tag className="m-0 rounded-md" icon={<ClockCircleOutlined />}>
                      v{doc.scheduleVersion}
                    </Tag>
                  </div>
                </GuardedLink>
              );
            })}
          </div>
        </Card>
      ) : null}

      <DoctorScheduleWorkspace
        key={`${clinicId}:${initialSchedule.clinicDoctorId}`}
        clinicId={clinicId}
        clinicName={clinicName}
        currentRole={currentRole}
        doctors={doctors}
        initialSchedule={initialSchedule}
        initialExceptions={initialExceptions}
        initialExceptionsError={initialExceptionsError}
        initialSlots={initialSlots}
        initialSlotsError={initialSlotsError}
        initialSlotStartDate={initialSlotStartDate}
        initialSlotEndDate={initialSlotEndDate}
      />
    </div>
  );
}
