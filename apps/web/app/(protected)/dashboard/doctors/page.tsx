import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { DoctorsDirectoryView } from "@/components/doctors/doctors-directory-view";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { loadClinicDoctors, loadOwnDoctorProfile } from "@/lib/doctors/data";
import { isValidUuid } from "@/lib/rbac/invitations";
import { hasClinicPermission } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Doctors | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function DoctorsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clinicParam = getSingleParam(params.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicPermission(
    "doctors.view",
    "/dashboard/doctors",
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
          requiredAccessLabel="Active clinic membership"
        />
      </DashboardShell>
    );
  }

  const canCreateSelf = hasClinicPermission(role, "doctor_profile.create_self");
  const [doctors, ownProfile] = await Promise.all([
    loadClinicDoctors(supabase, clinic.id),
    canCreateSelf ? loadOwnDoctorProfile(supabase) : Promise.resolve(null),
  ]);

  const ownClinicDoctorId =
    doctors.find((doc) => doc.isOwnProfile)?.clinicDoctorId ?? null;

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
      <DoctorsDirectoryView
        key={clinic.id}
        clinicId={clinic.id}
        clinicName={clinic.name}
        currentRole={role}
        doctors={doctors}
        hasOwnDoctorProfile={ownProfile !== null}
        ownClinicDoctorId={ownClinicDoctorId}
      />
    </DashboardShell>
  );
}
