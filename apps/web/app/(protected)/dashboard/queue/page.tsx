import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { ErrorState } from "@/components/dashboard/ui-primitives";
import { QueueUnavailableState } from "@/components/queue/queue-unavailable-state";
import { QueueWorkspaceView } from "@/components/queue/queue-workspace-view";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { checkClinicDoctorAppointmentEligibility } from "@/lib/appointments/data";
import { authorizeClinicAnyPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import {
  loadClinicQueueBoard,
  loadClinicQueueOperationsEnabled,
} from "@/lib/queue/data";
import { evaluateQueueFeatureVisibility } from "@/lib/queue/validation";
import { isValidUuid } from "@/lib/rbac/invitations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Live Queue & Check-In | Doctor CRM",
  robots: { index: false, follow: false },
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function QueueWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clinicParam = getSingleParam(params.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicAnyPermission(
    ["queues.view", "queues.view_own"],
    "/dashboard/queue",
    requestedClinicId
  );

  const { supabase, user, memberships, clinic, role } = authResult.context;
  const profile = await loadUserProfileRecord(supabase, user);

  const [isDoctorEligible, queueEnabled] = await Promise.all([
    authResult.authorized
      ? checkClinicDoctorAppointmentEligibility(
          supabase,
          clinic.id,
          user.id,
          role
        )
      : Promise.resolve(false),
    authResult.authorized
      ? loadClinicQueueOperationsEnabled(supabase, clinic.id)
      : Promise.resolve(false),
  ]);

  const visibility = evaluateQueueFeatureVisibility({
    hasQueuePermission: authResult.authorized && isDoctorEligible,
    queueOperationsEnabled: queueEnabled,
  });

  if (visibility.accessMode === "denied") {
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

  if (visibility.accessMode === "feature_disabled") {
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
        <QueueUnavailableState clinicId={clinic.id} clinicName={clinic.name} />
      </DashboardShell>
    );
  }

  const boardRes = await loadClinicQueueBoard(supabase, {
    clinicId: clinic.id,
  });

  if (!boardRes.ok) {
    if (boardRes.code === "FEATURE_DISABLED") {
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
          <QueueUnavailableState
            clinicId={clinic.id}
            clinicName={clinic.name}
          />
        </DashboardShell>
      );
    }

    if (boardRes.code === "FORBIDDEN") {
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
            description={boardRes.message}
            requiredAccessLabel="Authorized clinic queue viewer"
          />
        </DashboardShell>
      );
    }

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
        <ErrorState
          title="Unable to load clinic queue board"
          description={boardRes.message}
          backHref={buildDashboardHref("/dashboard", clinic.id)}
        />
      </DashboardShell>
    );
  }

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
      <QueueWorkspaceView
        key={clinic.id}
        clinicId={clinic.id}
        clinicName={clinic.name}
        currentRole={role}
        initialBoard={boardRes.data}
      />
    </DashboardShell>
  );
}
