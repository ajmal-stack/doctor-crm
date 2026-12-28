import type { Metadata } from "next";
import { ClinicDetailsView } from "@/components/dashboard/clinic-details-view";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { loadOnlineBookingLaunchStatus } from "@/lib/online-booking/data";
import { isValidUuid } from "@/lib/rbac/invitations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Clinic Details | Doctor CRM",
};

interface ClinicDetailsPageProps {
  searchParams?: Promise<{ clinic?: string | string[] }>;
}

export default async function ClinicDetailsPage({
  searchParams,
}: ClinicDetailsPageProps) {
  const resolvedParams = searchParams ? await searchParams : undefined;
  const rawClinicId = Array.isArray(resolvedParams?.clinic)
    ? resolvedParams.clinic[0]
    : resolvedParams?.clinic;
  const requestedClinicId =
    rawClinicId && isValidUuid(rawClinicId) ? rawClinicId : null;

  const access = await authorizeClinicPermission(
    "clinic.view",
    "/dashboard/clinic",
    requestedClinicId
  );

  const { supabase, user, memberships, clinic, role } = access.context;
  const [profile, globalLaunchEnabled] = await Promise.all([
    loadUserProfileRecord(supabase, user),
    loadOnlineBookingLaunchStatus(supabase),
  ]);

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
      {access.authorized ? (
        <ClinicDetailsView
          clinic={clinic}
          role={role}
          globalLaunchEnabled={globalLaunchEnabled}
        />
      ) : (
        <AccessDeniedState
          embedded
          clinicId={clinic.id}
          clinicName={clinic.name}
          role={role}
          title="Clinic Details Restricted"
          description="Your current clinic role does not include permission to inspect clinic details."
        />
      )}
    </DashboardShell>
  );
}
