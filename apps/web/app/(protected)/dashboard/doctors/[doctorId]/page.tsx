import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { DoctorDetailView } from "@/components/doctors/doctor-detail-view";
import { DoctorNotFoundState } from "@/components/doctors/doctor-not-found-state";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { loadClinicDoctorDetails } from "@/lib/doctors/data";
import { isValidUuid } from "@/lib/rbac/invitations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Doctor Profile | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function DoctorDetailPage({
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
    "doctors.view",
    `/dashboard/doctors/${doctorId}`,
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

  const doctor = await loadClinicDoctorDetails(supabase, clinic.id, doctorId);

  if (!doctor) {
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
        <DoctorNotFoundState clinicId={clinic.id} clinicName={clinic.name} />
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
      <DoctorDetailView
        clinicId={clinic.id}
        clinicName={clinic.name}
        currentRole={role}
        doctor={doctor}
      />
    </DashboardShell>
  );
}
