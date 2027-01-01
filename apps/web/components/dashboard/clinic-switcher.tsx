"use client";

import React from "react";
import { useRouter } from "next/navigation";
import {
  BankOutlined,
  CheckOutlined,
  SwapOutlined,
} from "@ant-design/icons";
import { Button, Dropdown, type MenuProps } from "antd";
import { useUnsavedNavigation } from "@/components/navigation/unsaved-navigation-guard";
import type { ClinicMembershipSummary } from "@/lib/auth/clinic-context";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import {
  type ClinicRole,
  getClinicRoleLabel,
  hasAnyClinicPermission,
  hasClinicPermission,
} from "@/lib/rbac/permissions";

export function ClinicSwitcher({
  currentClinicId,
  currentClinicName,
  currentRole,
  memberships,
  currentPath,
}: {
  currentClinicId: string;
  currentClinicName: string;
  currentRole: ClinicRole;
  memberships: ClinicMembershipSummary[];
  currentPath: string;
}) {
  const router = useRouter();
  const { requestNavigation } = useUnsavedNavigation();
  const hasMultipleClinics = memberships.length > 1;

  if (!hasMultipleClinics) {
    return (
      <div
        className="flex min-w-0 max-w-[190px] items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 sm:max-w-[280px] sm:px-3"
        aria-label={`Active clinic: ${currentClinicName}`}
      >
        <BankOutlined className="shrink-0 text-sm text-teal-700" aria-hidden="true" />
        <span className="truncate text-xs font-semibold text-slate-900 sm:text-sm">
          {currentClinicName}
        </span>
        <span className="hidden shrink-0 rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-900 sm:inline-flex">
          {getClinicRoleLabel(currentRole)}
        </span>
      </div>
    );
  }

  const menuItems: MenuProps["items"] = memberships.map((membership) => {
    const clinicName = membership.clinics?.name ?? "Clinic Workspace";
    const isCurrent = membership.clinic_id === currentClinicId;

    return {
      key: membership.clinic_id,
      label: (
        <div className="flex min-w-[210px] items-center justify-between gap-3 py-0.5">
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-slate-900">
              {clinicName}
            </div>
            <div className="text-xs text-slate-500">
              {getClinicRoleLabel(membership.role)}
            </div>
          </div>
          {isCurrent ? (
            <CheckOutlined className="shrink-0 text-teal-700" />
          ) : null}
        </div>
      ),
      onClick: () => {
        if (isCurrent) {
          return;
        }
        const canAccessStaffOnTarget = hasClinicPermission(
          membership.role,
          "staff.view"
        );
        const canViewAppointmentsOnTarget =
          hasClinicPermission(membership.role, "appointments.view") ||
          hasClinicPermission(membership.role, "appointments.view_own");
        const canCreateAppointmentOnTarget = hasClinicPermission(
          membership.role,
          "appointments.create"
        );
        const canViewPatientsOnTarget = hasClinicPermission(
          membership.role,
          "patients.view"
        );
        const canViewDoctorsOnTarget = hasClinicPermission(
          membership.role,
          "doctors.view"
        );
        const canViewSchedulesOnTarget = hasClinicPermission(
          membership.role,
          "schedules.view"
        );
        const canViewQueuesOnTarget = hasAnyClinicPermission(membership.role, [
          "queues.view",
          "queues.view_own",
        ]);

        let destinationPath = currentPath;
        if (currentPath.startsWith("/dashboard/staff") && !canAccessStaffOnTarget) {
          destinationPath = "/dashboard";
        } else if (currentPath.startsWith("/dashboard/queue")) {
          destinationPath = canViewQueuesOnTarget
            ? "/dashboard/queue"
            : "/dashboard";
        } else if (currentPath.startsWith("/dashboard/appointments/new")) {
          if (canCreateAppointmentOnTarget) {
            destinationPath = "/dashboard/appointments/new";
          } else if (canViewAppointmentsOnTarget) {
            destinationPath = "/dashboard/appointments";
          } else {
            destinationPath = "/dashboard";
          }
        } else if (currentPath.startsWith("/dashboard/appointments")) {
          destinationPath = canViewAppointmentsOnTarget
            ? "/dashboard/appointments"
            : "/dashboard";
        } else if (currentPath.startsWith("/dashboard/patients/")) {
          destinationPath = canViewPatientsOnTarget
            ? "/dashboard/patients"
            : "/dashboard";
        } else if (currentPath.startsWith("/dashboard/doctors/")) {
          destinationPath = canViewDoctorsOnTarget
            ? "/dashboard/doctors"
            : "/dashboard";
        } else if (currentPath.startsWith("/dashboard/schedules/")) {
          destinationPath = canViewSchedulesOnTarget
            ? "/dashboard/schedules"
            : "/dashboard";
        } else if (currentPath.startsWith("/dashboard/visits/")) {
          destinationPath = canViewAppointmentsOnTarget
            ? "/dashboard/appointments"
            : "/dashboard";
        }

        const targetHref = buildDashboardHref(
          destinationPath,
          membership.clinic_id
        );
        requestNavigation(
          () => {
            router.push(targetHref);
            router.refresh();
          },
          {
            title: "Unsaved Changes Before Switching Clinics",
            message: `You have unsaved changes in the current workspace. Switching to ${clinicName} will discard them.`,
          }
        );
      },
    };
  });

  return (
    <Dropdown
      menu={{ items: menuItems, selectable: true, selectedKeys: [currentClinicId] }}
      trigger={["click"]}
      placement="bottomRight"
    >
      <Button
        type="default"
        size="middle"
        className="flex !h-9 max-w-[195px] items-center gap-2 !border-slate-200 !bg-slate-50 !px-2.5 hover:!border-teal-600/50 hover:!bg-white sm:max-w-[280px] sm:!px-3"
        aria-label="Switch clinic workspace"
      >
        <BankOutlined className="shrink-0 text-teal-700" />
        <span className="truncate text-xs font-semibold text-slate-900 sm:text-sm">
          {currentClinicName}
        </span>
        <span className="hidden shrink-0 rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-900 md:inline-flex">
          {getClinicRoleLabel(currentRole)}
        </span>
        <SwapOutlined className="shrink-0 text-xs text-slate-500" />
      </Button>
    </Dropdown>
  );
}
