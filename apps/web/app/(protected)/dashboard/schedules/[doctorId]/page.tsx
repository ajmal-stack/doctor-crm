import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { DoctorScheduleWorkspace } from "@/components/schedules/doctor-schedule-workspace";
import { ScheduleNotFoundState } from "@/components/schedules/schedule-not-found-state";
import { ScheduleRateLimitState } from "@/components/schedules/schedule-rate-limit-state";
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
  title: "Doctor Schedule | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function DoctorScheduleDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ doctorId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ doctorId }, sp] = await Promise.all([params, searchParams]);
  const clinicParam = getSingleParam(sp.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicPermission(
    "schedules.view",
    `/dashboard/schedules/${doctorId}`,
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

  if (!isValidUuid(doctorId)) {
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
        <ScheduleNotFoundState clinicId={clinic.id} clinicName={clinic.name} />
      </DashboardShell>
    );
  }

  const clinicTz = clinic.clinic_settings?.timezone ?? "Asia/Kolkata";
  const clinicToday = getClinicCalendarToday(clinicTz);
  const excEndDate = addClinicCalendarDays(clinicToday, 30);
  const slotEndDate = addClinicCalendarDays(clinicToday, 13);

  const [doctors, scheduleRes, exceptionsRes, slotsRes] = await Promise.all([
    loadClinicDoctors(supabase, clinic.id),
    loadClinicDoctorSchedule(supabase, clinic.id, doctorId),
    loadDoctorScheduleExceptions(
      supabase,
      clinic.id,
      doctorId,
      clinicToday,
      excEndDate,
      clinicTz
    ),
    loadDoctorAvailableSlots(
      supabase,
      clinic.id,
      doctorId,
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
        ) : scheduleRes.code === "RATE_LIMITED" ? (
          <ScheduleRateLimitState
            clinicId={clinic.id}
            message={scheduleRes.message}
          />
        ) : (
          <ScheduleNotFoundState
            clinicId={clinic.id}
            clinicName={clinic.name}
          />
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
      <DoctorScheduleWorkspace
        key={`${clinic.id}:${scheduleRes.data.clinicDoctorId}`}
        clinicId={clinic.id}
        clinicName={clinic.name}
        currentRole={role}
        doctors={doctors}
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
