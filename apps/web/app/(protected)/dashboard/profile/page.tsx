import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { MyProfileView } from "@/components/dashboard/my-profile-view";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { isValidUuid } from "@/lib/rbac/invitations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "My Profile | Doctor CRM",
};

interface ProfilePageProps {
  searchParams?: Promise<{ clinic?: string | string[] }>;
}

export default async function MyProfilePage({ searchParams }: ProfilePageProps) {
  const resolvedParams = searchParams ? await searchParams : undefined;
  const rawClinicId = Array.isArray(resolvedParams?.clinic)
    ? resolvedParams.clinic[0]
    : resolvedParams?.clinic;
  const requestedClinicId =
    rawClinicId && isValidUuid(rawClinicId) ? rawClinicId : null;

  const access = await authorizeClinicPermission(
    "staff.self.view",
    "/dashboard/profile",
    requestedClinicId
  );

  const { supabase, user, memberships, membership, clinic, role } =
    access.context;
  const profile = await loadUserProfileRecord(supabase, user);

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
        <MyProfileView
          profile={profile}
          email={user.email ?? null}
          emailVerified={Boolean(user.email_confirmed_at)}
          currentClinicId={clinic.id}
          currentClinicName={clinic.name}
          currentRole={role}
          membershipStatus={membership.status}
          memberships={memberships}
        />
      ) : (
        <AccessDeniedState
          embedded
          clinicId={clinic.id}
          clinicName={clinic.name}
          role={role}
          title="Profile Access Restricted"
          description="Your current membership state does not permit viewing profile settings."
        />
      )}
    </DashboardShell>
  );
}
