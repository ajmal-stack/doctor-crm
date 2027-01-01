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
  requiredAnyPermission?: readonly ClinicPermission[];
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
      {
        key: "appointments",
        label: "Appointments",
        href: "/dashboard/appointments",
        icon: "appointments",
        requiredAnyPermission: ["appointments.view", "appointments.view_own"],
      },
      {
        key: "queue",
        label: "Live Queue",
        href: "/dashboard/queue",
        icon: "queue",
        requiredAnyPermission: ["queues.view", "queues.view_own"],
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
  const hashIndex = basePath.indexOf("#");
  const hash = hashIndex >= 0 ? basePath.slice(hashIndex) : "";
  const pathAndQuery = hashIndex >= 0 ? basePath.slice(0, hashIndex) : basePath;
  const queryIndex = pathAndQuery.indexOf("?");
  const pathname =
    queryIndex >= 0 ? pathAndQuery.slice(0, queryIndex) : pathAndQuery;
  const params = new URLSearchParams(
    queryIndex >= 0 ? pathAndQuery.slice(queryIndex + 1) : ""
  );
  params.set("clinic", clinicId);
  const qs = params.toString();
  return `${pathname}${qs ? `?${qs}` : ""}${hash}`;
}

export function getAuthorizedNavGroups(role: ClinicRole): DashboardNavGroup[] {
  const groups: DashboardNavGroup[] = [];

  for (const group of RAW_NAV_GROUPS) {
    const visibleItems = group.items.filter(
      (item) =>
        (!item.requiredPermission ||
          hasClinicPermission(role, item.requiredPermission)) &&
        (!item.requiredAnyPermission ||
          item.requiredAnyPermission.some((perm) =>
            hasClinicPermission(role, perm)
          ))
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
    pathname === "/dashboard/queue" ||
    pathname.startsWith("/dashboard/queue/")
  ) {
    return "queue";
  }
  if (
    pathname === "/dashboard/appointments" ||
    pathname.startsWith("/dashboard/appointments/") ||
    pathname === "/dashboard/visits" ||
    pathname.startsWith("/dashboard/visits/")
  ) {
    return "appointments";
  }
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
    case "appointments": {
      const appointmentsRoot: BreadcrumbSegment = {
        label: "Appointments",
        href:
          pathname === "/dashboard/appointments"
            ? undefined
            : buildDashboardHref("/dashboard/appointments", clinicId),
      };
      if (pathname === "/dashboard/appointments/new") {
        return [workspaceRoot, appointmentsRoot, { label: "Book Appointment" }];
      }
      if (/^\/dashboard\/visits\/[^/]+\/prescription$/.test(pathname)) {
        const parts = pathname.split("/");
        const visitId = parts[3] ?? "";
        return [
          workspaceRoot,
          appointmentsRoot,
          {
            label: "Consultation Record",
            href: buildDashboardHref(`/dashboard/visits/${visitId}`, clinicId),
          },
          { label: "Printable Prescription" },
        ];
      }
      if (pathname.startsWith("/dashboard/visits/")) {
        return [workspaceRoot, appointmentsRoot, { label: "Clinical Consultation" }];
      }
      if (pathname !== "/dashboard/appointments") {
        return [workspaceRoot, appointmentsRoot, { label: "Appointment Details" }];
      }
      return [workspaceRoot, { label: "Appointments" }];
    }
    case "queue": {
      const queueRoot: BreadcrumbSegment = {
        label: "Live Queue",
        href:
          pathname === "/dashboard/queue"
            ? undefined
            : buildDashboardHref("/dashboard/queue", clinicId),
      };
      if (/^\/dashboard\/queue\/tokens\/[^/]+\/slip$/.test(pathname)) {
        return [workspaceRoot, queueRoot, { label: "Printable Token Slip" }];
      }
      if (pathname !== "/dashboard/queue") {
        return [workspaceRoot, queueRoot, { label: "Queue Details" }];
      }
      return [workspaceRoot, { label: "Live Queue" }];
    }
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
