import type { Metadata } from "next";
import { AppointmentsDirectoryView } from "@/components/appointments/appointments-directory-view";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import {
  checkClinicDoctorAppointmentEligibility,
  loadClinicAppointmentsPage,
  loadClinicAppointmentSummary,
} from "@/lib/appointments/data";
import { APPOINTMENT_PAGE_SIZE_DEFAULT } from "@/lib/appointments/validation";
import { authorizeClinicAnyPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { loadClinicDoctors } from "@/lib/doctors/data";
import { isValidUuid } from "@/lib/rbac/invitations";
import {
  hasAnyClinicPermission,
  hasClinicPermission,
} from "@/lib/rbac/permissions";
import {
  type DirectoryAppointmentQueueStub,
  loadClinicAppointmentQueueStubs,
  loadClinicQueueOperationsEnabled,
} from "@/lib/queue/data";
import { getClinicCalendarToday } from "@/lib/schedules/validation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Appointments | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function AppointmentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clinicParam = getSingleParam(params.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicAnyPermission(
    ["appointments.view", "appointments.view_own"],
    "/dashboard/appointments",
    requestedClinicId
  );

  const { supabase, user, memberships, clinic, role } = authResult.context;
  const profile = await loadUserProfileRecord(supabase, user);

  const isDoctorEligible = authResult.authorized
    ? await checkClinicDoctorAppointmentEligibility(
        supabase,
        clinic.id,
        user.id,
        role
      )
    : false;

  if (!authResult.authorized || !isDoctorEligible) {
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
          requiredAccessLabel="Clinic Owner, Manager, Receptionist, or Active Clinic Practitioner (Doctor role)"
        />
      </DashboardShell>
    );
  }

  const canViewAll = hasClinicPermission(role, "appointments.view");
  const canViewQueue = hasAnyClinicPermission(role, [
    "queues.view",
    "queues.view_own",
  ]);
  const clinicTimezone = clinic.clinic_settings?.timezone ?? "Asia/Kolkata";
  const clinicTodayFallback = getClinicCalendarToday(clinicTimezone);

  const [summaryResult, listResult, doctors, queueOperationsEnabled] =
    await Promise.all([
      loadClinicAppointmentSummary(supabase, clinic.id),
      loadClinicAppointmentsPage(supabase, {
        clinicId: clinic.id,
        pageSize: APPOINTMENT_PAGE_SIZE_DEFAULT,
      }),
      canViewAll ? loadClinicDoctors(supabase, clinic.id) : Promise.resolve([]),
      canViewQueue
        ? loadClinicQueueOperationsEnabled(supabase, clinic.id)
        : Promise.resolve(false),
    ]);

  let initialQueueStubs: Record<string, DirectoryAppointmentQueueStub> = {};
  if (
    canViewQueue &&
    queueOperationsEnabled &&
    listResult.ok &&
    listResult.data.rows.length > 0
  ) {
    const stubRes = await loadClinicAppointmentQueueStubs(
      supabase,
      clinic.id,
      listResult.data.rows.map((r) => r.id)
    );
    if (stubRes.ok) {
      initialQueueStubs = stubRes.data;
    }
  }

  if (
    (!listResult.ok && listResult.code === "FORBIDDEN") ||
    (!summaryResult.ok && summaryResult.code === "FORBIDDEN")
  ) {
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
          description={
            !listResult.ok
              ? listResult.message
              : !summaryResult.ok
                ? summaryResult.message
                : "Access restricted."
          }
          requiredAccessLabel="Active clinic membership with appointment access"
        />
      </DashboardShell>
    );
  }

  const clinicToday = summaryResult.ok
    ? summaryResult.data.clinicToday
    : clinicTodayFallback;
  const resolvedTz = summaryResult.ok
    ? summaryResult.data.clinicTimezone
    : clinicTimezone;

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
      <AppointmentsDirectoryView
        key={clinic.id}
        clinicId={clinic.id}
        clinicName={clinic.name}
        clinicTimezone={resolvedTz}
        clinicToday={clinicToday}
        currentRole={role}
        doctors={doctors}
        initialSummary={summaryResult.ok ? summaryResult.data : null}
        initialRows={listResult.ok ? listResult.data.rows : []}
        initialHasMore={listResult.ok ? listResult.data.hasMore : false}
        initialNextCursor={listResult.ok ? listResult.data.nextCursor : null}
        initialQueueStubs={initialQueueStubs}
        queueOperationsEnabled={queueOperationsEnabled}
        initialError={
          !listResult.ok
            ? { code: listResult.code, message: listResult.message }
            : !summaryResult.ok
              ? { code: summaryResult.code, message: summaryResult.message }
              : null
        }
      />
    </DashboardShell>
  );
}

