"use client";

import React from "react";
import Link from "next/link";
import {
  ApartmentOutlined,
  BankOutlined,
  CalendarOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  IdcardOutlined,
  MailOutlined,
  MedicineBoxOutlined,
  SafetyCertificateOutlined,
  SolutionOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Button, Progress, Tag, Typography } from "antd";
import type { ClinicSummary } from "@/lib/auth/clinic-context";
import type {
  OverviewMetrics,
  SetupProgressSummary,
  UserProfileRecord,
} from "@/lib/dashboard/data";
import {
  buildDashboardHref,
  type DashboardNavIconKey,
  getFutureClinicalModulesForRole,
} from "@/lib/dashboard/navigation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import {
  type ClinicMemberStatus,
  type ClinicRole,
  getClinicRoleDescription,
  getClinicRoleLabel,
  getMemberStatusLabel,
  hasAnyClinicPermission,
  hasClinicPermission,
} from "@/lib/rbac/permissions";
import {
  ComingSoonCard,
  PageHeader,
  QuickActionCard,
  SectionCard,
  StatCard,
  StatusBadge,
} from "./ui-primitives";

const { Text } = Typography;

function renderFutureIcon(icon: DashboardNavIconKey): React.ReactNode {
  switch (icon) {
    case "appointments":
      return <CalendarOutlined />;
    case "patients":
      return <SolutionOutlined />;
    case "doctors":
      return <MedicineBoxOutlined />;
    case "schedules":
      return <ClockCircleOutlined />;
    case "queue":
      return <ApartmentOutlined />;
    default:
      return <IdcardOutlined />;
  }
}

export function OverviewView({
  profile,
  clinic,
  role,
  membershipStatus,
  metrics,
  setupProgress,
}: {
  profile: UserProfileRecord;
  clinic: ClinicSummary;
  role: ClinicRole;
  membershipStatus: ClinicMemberStatus;
  metrics: OverviewMetrics;
  setupProgress: SetupProgressSummary;
}) {
  const canViewStaff = hasClinicPermission(role, "staff.view");
  const canViewInvitations = hasClinicPermission(role, "staff.invitation.view");
  const futureClinicalModules = getFutureClinicalModulesForRole(role);

  const settings = clinic.clinic_settings;
  const durationLabel = `${settings?.appointment_duration ?? 15} min`;
  const localeHint = `${settings?.timezone ?? "Asia/Kolkata"} · ${settings?.currency ?? "INR"}`;

  const clinicStatusTone =
    clinic.status === "active"
      ? "success"
      : clinic.status === "suspended"
        ? "error"
        : "warning";

  const clinicStatusLabel =
    clinic.status.charAt(0).toUpperCase() + clinic.status.slice(1);

  const roleSummary =
    role === "owner"
      ? "Full clinic administration, staff invitations, and workspace oversight."
      : getClinicRoleDescription(role);

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Welcome back, ${profile.fullName}`}
        subtitle={`${clinic.name} (/${clinic.slug}) · ${roleSummary}`}
        badge={
          <StatusBadge
            label={getClinicRoleLabel(role)}
            tone="info"
          />
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {hasClinicPermission(role, "appointments.create") ? (
              <Link href={buildDashboardHref("/dashboard/appointments/new", clinic.id)}>
                <Button type="primary" icon={<CalendarOutlined />}>
                  Book Appointment
                </Button>
              </Link>
            ) : null}
            {canViewStaff ? (
              <Link href={buildDashboardHref("/dashboard/staff", clinic.id)}>
                <Button
                  type={
                    hasClinicPermission(role, "appointments.create")
                      ? "default"
                      : "primary"
                  }
                  icon={<TeamOutlined />}
                >
                  {hasClinicPermission(role, "staff.invite")
                    ? "Manage Staff"
                    : "View Staff Directory"}
                </Button>
              </Link>
            ) : (
              <Link href={buildDashboardHref("/dashboard/clinic", clinic.id)}>
                <Button type="default" icon={<BankOutlined />}>
                  View Clinic Details
                </Button>
              </Link>
            )}
          </div>
        }
      />

      <section aria-label="Workspace summary metrics">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {metrics.appointmentsTodayCount !== null ? (
            <StatCard
              label={
                metrics.appointmentsScope === "own"
                  ? "My Appointments Today"
                  : "Today's Appointments"
              }
              value={metrics.appointmentsTodayCount}
              hint={
                metrics.appointmentsScheduledTodayCount !== null
                  ? `Scheduled ${metrics.appointmentsScheduledTodayCount} · Checked In ${metrics.appointmentsCheckedInTodayCount ?? 0} · In Progress ${metrics.appointmentsInProgressTodayCount ?? 0} · Completed ${metrics.appointmentsCompletedTodayCount ?? 0} · Cancelled ${metrics.appointmentsCancelledTodayCount ?? 0} · No Show ${metrics.appointmentsNoShowTodayCount ?? 0}`
                  : metrics.appointmentsUpcoming7DaysCount !== null
                    ? `${metrics.appointmentsUpcoming7DaysCount} scheduled next 7 days`
                    : "View appointment schedule"
              }
              icon={<CalendarOutlined />}
              tone="teal"
              href={buildDashboardHref("/dashboard/appointments", clinic.id)}
            />
          ) : (
            <StatCard
              label="Your Role"
              value={getClinicRoleLabel(role)}
              hint={`Membership: ${getMemberStatusLabel(membershipStatus)}`}
              icon={<IdcardOutlined />}
              tone="navy"
            />
          )}

          <StatCard
            label="Clinic Status"
            value={clinicStatusLabel}
            hint={`/${clinic.slug} · Role: ${getClinicRoleLabel(role)}`}
            icon={<SafetyCertificateOutlined />}
            tone="navy"
            href={buildDashboardHref("/dashboard/clinic", clinic.id)}
          />

          {canViewStaff && metrics.activeStaffCount !== null ? (
            <StatCard
              label="Active Staff"
              value={metrics.activeStaffCount}
              hint="Authorized active clinic members"
              icon={<TeamOutlined />}
              tone="teal"
              href={buildDashboardHref("/dashboard/staff", clinic.id)}
            />
          ) : metrics.appointmentsUpcoming7DaysCount !== null ? (
            <StatCard
              label={
                metrics.appointmentsScope === "own"
                  ? "My Upcoming (7 Days)"
                  : "Upcoming (7 Days)"
              }
              value={metrics.appointmentsUpcoming7DaysCount}
              hint="Scheduled clinic consultations"
              icon={<CalendarOutlined />}
              tone="slate"
              href={buildDashboardHref("/dashboard/appointments", clinic.id)}
            />
          ) : (
            <StatCard
              label="Default Slot Duration"
              value={durationLabel}
              hint={localeHint}
              icon={<ClockCircleOutlined />}
              tone="slate"
              href={buildDashboardHref("/dashboard/clinic", clinic.id)}
            />
          )}

          {canViewInvitations && metrics.pendingInvitationsCount !== null ? (
            <StatCard
              label="Pending Invitations"
              value={metrics.pendingInvitationsCount}
              hint={
                metrics.pendingInvitationsCount === 1
                  ? "1 active invite awaiting acceptance"
                  : "Active invites awaiting acceptance"
              }
              icon={<MailOutlined />}
              tone={metrics.pendingInvitationsCount > 0 ? "amber" : "slate"}
              href={buildDashboardHref("/dashboard/staff", clinic.id)}
            />
          ) : (
            <StatCard
              label="Default Slot Duration"
              value={durationLabel}
              hint={localeHint}
              icon={<ClockCircleOutlined />}
              tone="slate"
              href={buildDashboardHref("/dashboard/clinic", clinic.id)}
            />
          )}
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-5">
        <SectionCard
          title="Clinic Setup Summary"
          description="Factual workspace configuration recorded during onboarding."
          className="lg:col-span-3"
          extra={
            <StatusBadge
              label={`${setupProgress.completedCount}/${setupProgress.totalCount} Complete`}
              tone={setupProgress.percentage === 100 ? "success" : "info"}
            />
          }
        >
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span>Workspace foundation readiness</span>
                <span className="font-semibold text-slate-900">
                  {setupProgress.percentage}%
                </span>
              </div>
              <Progress
                percent={setupProgress.percentage}
                showInfo={false}
                strokeColor="#0f766e"
                railColor="#e2e8f0"
                size="small"
                aria-label="Clinic workspace setup readiness"
              />
            </div>

            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-slate-50/50">
              {setupProgress.items.map((item) => (
                <li
                  key={item.key}
                  className="flex items-start justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <CheckCircleFilled
                      className={`mt-0.5 shrink-0 text-sm ${
                        item.completed ? "text-emerald-700" : "text-slate-300"
                      }`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900">
                        {item.label}
                      </div>
                      <div className="text-xs text-slate-600">{item.detail}</div>
                    </div>
                  </div>
                  <Tag
                    className={`m-0 shrink-0 ${
                      item.completed
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : "border-slate-200 bg-white text-slate-600"
                    }`}
                  >
                    {item.completed ? "Recorded" : "Optional"}
                  </Tag>
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-600">
              <span>
                <strong className="text-slate-900">Status:</strong>{" "}
                <StatusBadge label={clinicStatusLabel} tone={clinicStatusTone} />
              </span>
              {clinic.phone ? (
                <span>
                  <strong className="text-slate-900">Phone:</strong>{" "}
                  {formatIndianPhoneForDisplay(clinic.phone)}
                </span>
              ) : null}
              <span>
                <strong className="text-slate-900">Defaults:</strong>{" "}
                {durationLabel} · {localeHint}
              </span>
            </div>
          </div>
        </SectionCard>

        <SectionCard
          title="Quick Actions"
          description="Navigate directly to modules authorized for your role."
          className="lg:col-span-2"
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
            {hasClinicPermission(role, "appointments.view") ||
            hasClinicPermission(role, "appointments.view_own") ? (
              <QuickActionCard
                title="Appointments"
                description={
                  hasClinicPermission(role, "appointments.create")
                    ? "View scheduled visits and book confirmed consultation slots."
                    : "Review your upcoming booked consultation appointments."
                }
                href={buildDashboardHref("/dashboard/appointments", clinic.id)}
                icon={<CalendarOutlined />}
                actionLabel={
                  hasClinicPermission(role, "appointments.create")
                    ? "Open appointments"
                    : "View my schedule"
                }
              />
            ) : null}

            {hasAnyClinicPermission(role, ["queues.view", "queues.view_own"]) ? (
              <QuickActionCard
                title="Live Queue"
                description={
                  hasClinicPermission(role, "queues.checkin")
                    ? "Check in arriving patients, issue tokens, print slips, and track waiting queues."
                    : "Monitor patients waiting in your doctor queue today."
                }
                href={buildDashboardHref("/dashboard/queue", clinic.id)}
                icon={<ApartmentOutlined />}
                actionLabel={
                  hasClinicPermission(role, "queues.checkin")
                    ? "Open live queue"
                    : "View my queue"
                }
              />
            ) : null}

            {hasClinicPermission(role, "patients.view") ? (
              <QuickActionCard
                title="Patients"
                description={
                  hasClinicPermission(role, "patients.register")
                    ? "Register walk-in patients, search records, and review duplicates."
                    : "Search active clinic patients and demographic records."
                }
                href={buildDashboardHref("/dashboard/patients", clinic.id)}
                icon={<SolutionOutlined />}
                actionLabel="Open patients"
              />
            ) : null}

            {hasClinicPermission(role, "doctors.view") ? (
              <QuickActionCard
                title="Doctors Directory"
                description={
                  hasClinicPermission(role, "doctors.associate")
                    ? "View practitioners, set consultation fees, and manage doctor status."
                    : hasClinicPermission(role, "doctor_profile.create_self")
                      ? "View clinic doctors or manage your professional doctor profile."
                      : "Browse active clinic doctors, specialties, and consultation fees."
                }
                href={buildDashboardHref("/dashboard/doctors", clinic.id)}
                icon={<MedicineBoxOutlined />}
                actionLabel="Open doctors"
              />
            ) : null}

            {hasClinicPermission(role, "schedules.view") ? (
              <QuickActionCard
                title="Doctor Schedules"
                description={
                  hasClinicPermission(role, "schedules.manage")
                    ? "Configure recurring OPD hours, date leave overrides, and slot availability."
                    : "View recurring doctor schedules, leave overrides, and open consultation slots."
                }
                href={buildDashboardHref("/dashboard/schedules", clinic.id)}
                icon={<ClockCircleOutlined />}
                actionLabel={
                  hasClinicPermission(role, "schedules.manage")
                    ? "Manage schedules"
                    : "View schedules"
                }
              />
            ) : null}

            {canViewStaff ? (
              <QuickActionCard
                title="Staff Management"
                description={
                  hasClinicPermission(role, "staff.invite")
                    ? "Invite clinic staff, review pending invites, and manage member access."
                    : "Browse the clinic team directory and view active staff roles."
                }
                href={buildDashboardHref("/dashboard/staff", clinic.id)}
                icon={<TeamOutlined />}
                actionLabel={
                  hasClinicPermission(role, "staff.invite")
                    ? "Open staff management"
                    : "Open staff directory"
                }
              />
            ) : null}

            <QuickActionCard
              title="Clinic Details"
              description="Review workspace identity, clinic address, and scheduling defaults."
              href={buildDashboardHref("/dashboard/clinic", clinic.id)}
              icon={<BankOutlined />}
              actionLabel="View clinic record"
            />

            <QuickActionCard
              title="My Profile"
              description="Review your verified account email and update your profile details."
              href={buildDashboardHref("/dashboard/profile", clinic.id)}
              icon={<UserOutlined />}
              actionLabel="Manage profile"
            />
          </div>
        </SectionCard>
      </div>

      {futureClinicalModules.length > 0 ? (
        <SectionCard
          title="Clinical Modules Roadmap"
          description="Upcoming operational modules for single-doctor and multi-doctor practices. Not yet active in this workspace."
          extra={<StatusBadge label="Coming Soon" tone="neutral" />}
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {futureClinicalModules.map((moduleItem) => (
              <ComingSoonCard
                key={moduleItem.key}
                title={moduleItem.label}
                description={
                  moduleItem.description ??
                  "Planned operational module for upcoming clinical phases."
                }
                icon={renderFutureIcon(moduleItem.icon)}
              />
            ))}
          </div>
          <div className="mt-3">
            <Text type="secondary" className="text-xs">
              Module access remains protected by role-based and resource-level
              authorization once clinical workflows launch.
            </Text>
          </div>
        </SectionCard>
      ) : null}
    </div>
  );
}
