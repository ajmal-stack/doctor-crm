import {
  type ClinicPermission,
  type ClinicRole,
  hasClinicPermission,
} from "@/lib/rbac/permissions";

export type DashboardNavIconKey =
  | "overview"
  | "staff"
  | "appointments"
  | "patients"
  | "doctors"
  | "schedules"
  | "queue"
  | "devices"
  | "reports"
  | "billing"
  | "clinic"
  | "profile";

export interface DashboardNavItem {
  key: string;
  label: string;
  icon: DashboardNavIconKey;
  href?: string;
  disabled?: boolean;
  comingSoon?: boolean;
  requiredPermission?: ClinicPermission;
  description?: string;
}

export interface DashboardNavGroup {
  id: "workspace" | "clinical-future" | "management-future" | "preferences";
  label: string;
  items: DashboardNavItem[];
}

export interface BreadcrumbSegment {
  label: string;
  href?: string;
}

const RAW_NAV_GROUPS: readonly DashboardNavGroup[] = [
  {
    id: "workspace",
    label: "Workspace",
    items: [
      {
        key: "overview",
        label: "Overview",
        href: "/dashboard",
        icon: "overview",
        requiredPermission: "clinic.view",
      },
      {
        key: "doctors",
        label: "Doctors",
        href: "/dashboard/doctors",
        icon: "doctors",
        requiredPermission: "doctors.view",
      },
      {
        key: "patients",
        label: "Patients",
        href: "/dashboard/patients",
        icon: "patients",
        requiredPermission: "patients.view",
      },
      {
        key: "schedules",
        label: "Schedules",
        href: "/dashboard/schedules",
        icon: "schedules",
        requiredPermission: "schedules.view",
      },
      {
        key: "staff",
        label: "Staff Management",
        href: "/dashboard/staff",
        icon: "staff",
        requiredPermission: "staff.view",
      },
    ],
  },
  {
    id: "clinical-future",
    label: "Clinical Modules — Future",
    items: [
      {
        key: "appointments",
        label: "Appointments",
        icon: "appointments",
        disabled: true,
        comingSoon: true,
        requiredPermission: "appointments.view",
        description: "Patient appointment booking and slot scheduling.",
      },
      {
        key: "queue",
        label: "Live Queue",
        icon: "queue",
        disabled: true,
        comingSoon: true,
        requiredPermission: "queues.manage",
        description: "Token flow, check-ins, and consultation room status.",
      },
    ],
  },
  {
    id: "management-future",
    label: "Management — Future",
    items: [
      {
        key: "devices",
        label: "Display Devices",
        icon: "devices",
        disabled: true,
        comingSoon: true,
        requiredPermission: "staff.view",
        description: "Waiting-area TV token boards and device pairing.",
      },
      {
        key: "reports",
        label: "Reports",
        icon: "reports",
        disabled: true,
        comingSoon: true,
        requiredPermission: "staff.view",
        description: "Operational analytics, utilization, and clinic exports.",
      },
      {
        key: "billing",
        label: "Billing and Subscription",
        icon: "billing",
        disabled: true,
        comingSoon: true,
        requiredPermission: "subscription.manage",
        description: "SaaS plan tiers, clinic quotas, and invoice history.",
      },
    ],
  },
  {
    id: "preferences",
    label: "Preferences",
    items: [
      {
        key: "clinic",
        label: "Clinic Details",
        href: "/dashboard/clinic",
        icon: "clinic",
        requiredPermission: "clinic.view",
      },
      {
        key: "profile",
        label: "My Profile",
        href: "/dashboard/profile",
        icon: "profile",
        requiredPermission: "staff.self.view",
      },
    ],
  },
];

export function buildDashboardHref(basePath: string, clinicId: string): string {
  if (!clinicId) {
    return basePath;
  }
  return `${basePath}?clinic=${encodeURIComponent(clinicId)}`;
}

export function getAuthorizedNavGroups(role: ClinicRole): DashboardNavGroup[] {
  const groups: DashboardNavGroup[] = [];

  for (const group of RAW_NAV_GROUPS) {
    const visibleItems = group.items.filter(
      (item) =>
        !item.requiredPermission ||
        hasClinicPermission(role, item.requiredPermission)
    );

    if (visibleItems.length > 0) {
      groups.push({
        ...group,
        items: visibleItems,
      });
    }
  }

  return groups;
}

export function getFutureClinicalModulesForRole(
  role: ClinicRole
): DashboardNavItem[] {
  const groups = getAuthorizedNavGroups(role);
  const clinical = groups.find((g) => g.id === "clinical-future");
  return clinical?.items ?? [];
}

export function getActiveNavKey(pathname: string): string {
  if (
    pathname === "/dashboard/patients" ||
    pathname.startsWith("/dashboard/patients/")
  ) {
    return "patients";
  }
  if (
    pathname === "/dashboard/schedules" ||
    pathname.startsWith("/dashboard/schedules/")
  ) {
    return "schedules";
  }
  if (
    pathname === "/dashboard/doctors" ||
    pathname.startsWith("/dashboard/doctors/")
  ) {
    return "doctors";
  }
  if (pathname === "/dashboard/staff" || pathname.startsWith("/dashboard/staff/")) {
    return "staff";
  }
  if (
    pathname === "/dashboard/clinic" ||
    pathname.startsWith("/dashboard/clinic/")
  ) {
    return "clinic";
  }
  if (
    pathname === "/dashboard/profile" ||
    pathname.startsWith("/dashboard/profile/")
  ) {
    return "profile";
  }
  return "overview";
}

export function getDashboardBreadcrumbs(
  pathname: string,
  clinicId: string
): BreadcrumbSegment[] {
  const workspaceRoot: BreadcrumbSegment = {
    label: "Workspace",
    href: buildDashboardHref("/dashboard", clinicId),
  };

  const activeKey = getActiveNavKey(pathname);
  switch (activeKey) {
    case "patients": {
      const patientsRoot: BreadcrumbSegment = {
        label: "Patients",
        href:
          pathname === "/dashboard/patients"
            ? undefined
            : buildDashboardHref("/dashboard/patients", clinicId),
      };
      if (pathname === "/dashboard/patients/new") {
        return [workspaceRoot, patientsRoot, { label: "Register Patient" }];
      }
      if (/^\/dashboard\/patients\/[^/]+\/edit$/.test(pathname)) {
        const parts = pathname.split("/");
        const patientId = parts[3] ?? "";
        return [
          workspaceRoot,
          patientsRoot,
          {
            label: "Patient Record",
            href: buildDashboardHref(`/dashboard/patients/${patientId}`, clinicId),
          },
          { label: "Edit" },
        ];
      }
      if (pathname !== "/dashboard/patients") {
        return [workspaceRoot, patientsRoot, { label: "Patient Record" }];
      }
      return [workspaceRoot, { label: "Patients" }];
    }
    case "doctors": {
      const doctorsRoot: BreadcrumbSegment = {
        label: "Doctors",
        href:
          pathname === "/dashboard/doctors"
            ? undefined
            : buildDashboardHref("/dashboard/doctors", clinicId),
      };
      if (pathname === "/dashboard/doctors/new") {
        return [workspaceRoot, doctorsRoot, { label: "Add or Associate Doctor" }];
      }
      if (/^\/dashboard\/doctors\/[^/]+\/edit$/.test(pathname)) {
        const parts = pathname.split("/");
        const doctorId = parts[3] ?? "";
        return [
          workspaceRoot,
          doctorsRoot,
          {
            label: "Doctor Profile",
            href: buildDashboardHref(`/dashboard/doctors/${doctorId}`, clinicId),
          },
          { label: "Edit" },
        ];
      }
      if (pathname !== "/dashboard/doctors") {
        return [workspaceRoot, doctorsRoot, { label: "Doctor Profile" }];
      }
      return [workspaceRoot, { label: "Doctors" }];
    }
    case "schedules": {
      const schedulesRoot: BreadcrumbSegment = {
        label: "Schedules",
        href:
          pathname === "/dashboard/schedules"
            ? undefined
            : buildDashboardHref("/dashboard/schedules", clinicId),
      };
      if (pathname.startsWith("/dashboard/schedules/")) {
        return [workspaceRoot, schedulesRoot, { label: "Doctor Schedule" }];
      }
      return [workspaceRoot, { label: "Schedules" }];
    }
    case "staff":
      return [workspaceRoot, { label: "Staff Management" }];
    case "clinic":
      return [workspaceRoot, { label: "Preferences" }, { label: "Clinic Details" }];
    case "profile":
      return [workspaceRoot, { label: "Preferences" }, { label: "My Profile" }];
    default:
      return [workspaceRoot, { label: "Overview" }];
  }
}

export function getInitials(name: string | null | undefined, fallback = "DC"): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed) {
    return fallback;
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  const firstPart = parts[0] ?? "";
  const lastPart = parts[parts.length - 1] ?? "";
  if (parts.length <= 1) {
    return firstPart.slice(0, 2).toUpperCase() || fallback;
  }
  return `${firstPart.charAt(0)}${lastPart.charAt(0)}`.toUpperCase() || fallback;
}
