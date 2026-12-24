import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { PageHeader } from "@/components/dashboard/ui-primitives";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { ScheduleRateLimitState } from "@/components/schedules/schedule-rate-limit-state";
import {
  SchedulesDirectoryAndWorkspace,
  SchedulesHubEmptyState,
} from "@/components/schedules/schedules-hub-view";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { loadClinicDoctors } from "@/lib/doctors/data";
import { isValidUuid } from "@/lib/rbac/invitations";
import {
  loadClinicDoctorSchedule,
  loadDoctorAvailableSlots,
  loadDoctorScheduleExceptions,
} from "@/lib/schedules/data";
import {
  addClinicCalendarDays,
  getClinicCalendarToday,
} from "@/lib/schedules/validation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Schedules | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function SchedulesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clinicParam = getSingleParam(params.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicPermission(
    "schedules.view",
    "/dashboard/schedules",
    requestedClinicId
  );

  const { supabase, user, memberships, clinic, role } = authResult.context;
  const profile = await loadUserProfileRecord(supabase, user);

  if (!authResult.authorized) {
    return (
      <DashboardShell
        clinicId={clinic.id}
        clinicName={clinic.name}
        clinicSlug={clinic.slug}
        currentRole={role}
        memberships={memberships}
        userFullName={profile.fullName}
        userEmail={user.email ?? null}
        userAvatarUrl={profile.avatarUrl}
      >
        <AccessDeniedState
          embedded
          clinicId={clinic.id}
          clinicName={clinic.name}
          role={role}
          requiredAccessLabel="Clinic Owner, Manager, Receptionist, or Active Associated Doctor"
        />
      </DashboardShell>
    );
  }

  const doctors = await loadClinicDoctors(supabase, clinic.id);
  const eligibleDoctors = doctors.filter((d) => {
    if (role === "owner" || role === "manager") return true;
    if (role === "receptionist") {
      return d.doctorStatus === "active" && d.memberStatus === "active";
    }
    return d.isOwnProfile && d.doctorStatus === "active";
  });

  const selectedDoctor = eligibleDoctors[0] ?? null;

  if (!selectedDoctor) {
    return (
      <DashboardShell
        clinicId={clinic.id}
        clinicName={clinic.name}
        clinicSlug={clinic.slug}
        currentRole={role}
        memberships={memberships}
        userFullName={profile.fullName}
        userEmail={user.email ?? null}
        userAvatarUrl={profile.avatarUrl}
      >
        <SchedulesHubEmptyState
          clinicId={clinic.id}
          clinicName={clinic.name}
          currentRole={role}
          doctors={eligibleDoctors}
        />
      </DashboardShell>
    );
  }

  const clinicTz = clinic.clinic_settings?.timezone ?? "Asia/Kolkata";
  const clinicToday = getClinicCalendarToday(clinicTz);
  const excEndDate = addClinicCalendarDays(clinicToday, 30);
  const slotEndDate = addClinicCalendarDays(clinicToday, 13);

  const [scheduleRes, exceptionsRes, slotsRes] = await Promise.all([
    loadClinicDoctorSchedule(
      supabase,
      clinic.id,
      selectedDoctor.clinicDoctorId
    ),
    loadDoctorScheduleExceptions(
      supabase,
      clinic.id,
      selectedDoctor.clinicDoctorId,
      clinicToday,
      excEndDate,
      clinicTz
    ),
    loadDoctorAvailableSlots(
      supabase,
      clinic.id,
      selectedDoctor.clinicDoctorId,
      clinicToday,
      slotEndDate,
      clinicTz
    ),
  ]);

  if (!scheduleRes.ok) {
    return (
      <DashboardShell
        clinicId={clinic.id}
        clinicName={clinic.name}
        clinicSlug={clinic.slug}
        currentRole={role}
        memberships={memberships}
        userFullName={profile.fullName}
        userEmail={user.email ?? null}
        userAvatarUrl={profile.avatarUrl}
      >
        {scheduleRes.code === "FORBIDDEN" ? (
          <AccessDeniedState
            embedded
            clinicId={clinic.id}
            clinicName={clinic.name}
            role={role}
            description={scheduleRes.message}
            requiredAccessLabel="Authorized clinic schedule access"
          />
        ) : (
          <div className="space-y-4">
            <PageHeader
              title="Doctor Schedules"
              subtitle={`Schedule management for ${clinic.name}.`}
            />
            <ScheduleRateLimitState
              clinicId={clinic.id}
              message={scheduleRes.message}
            />
          </div>
        )}
      </DashboardShell>
    );
  }

  const fallbackExceptions = exceptionsRes.ok
    ? exceptionsRes.data
    : {
        clinicDoctorId: scheduleRes.data.clinicDoctorId,
        clinicId: clinic.id,
        scheduleVersion: scheduleRes.data.scheduleVersion,
        clinicTimezone: scheduleRes.data.clinicTimezone,
        clinicToday: scheduleRes.data.clinicToday,
        startDate: clinicToday,
        endDate: excEndDate,
        exceptions: [],
      };

  return (
    <DashboardShell
      clinicId={clinic.id}
      clinicName={clinic.name}
      clinicSlug={clinic.slug}
      currentRole={role}
      memberships={memberships}
      userFullName={profile.fullName}
      userEmail={user.email ?? null}
      userAvatarUrl={profile.avatarUrl}
    >
      <SchedulesDirectoryAndWorkspace
        clinicId={clinic.id}
        clinicName={clinic.name}
        currentRole={role}
        doctors={eligibleDoctors}
        initialSchedule={scheduleRes.data}
        initialExceptions={fallbackExceptions}
        initialExceptionsError={
          exceptionsRes.ok
            ? null
            : { code: exceptionsRes.code, message: exceptionsRes.message }
        }
        initialSlots={slotsRes.ok ? slotsRes.data : []}
        initialSlotsError={
          slotsRes.ok
            ? null
            : { code: slotsRes.code, message: slotsRes.message }
        }
        initialSlotStartDate={clinicToday}
        initialSlotEndDate={slotEndDate}
      />
    </DashboardShell>
  );
}
