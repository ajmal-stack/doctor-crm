import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { DoctorEditView } from "@/components/doctors/doctor-edit-view";
import { DoctorNotFoundState } from "@/components/doctors/doctor-not-found-state";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import {
  loadClinicDoctorDetails,
  loadOwnDoctorProfile,
} from "@/lib/doctors/data";
import { isValidUuid } from "@/lib/rbac/invitations";
import { hasClinicPermission } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Edit Doctor Profile | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function EditDoctorPage({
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
    `/dashboard/doctors/${doctorId}/edit`,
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
          requiredAccessLabel="Clinic Owner or own practicing clinician"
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

  const canConfigure = hasClinicPermission(role, "doctors.configure");
  const canEditOwn =
    doctor.isOwnProfile && hasClinicPermission(role, "doctor_profile.edit_own");

  if (!canConfigure && !canEditOwn) {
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
          role={currentRoleFallback(role)}
          requiredAccessLabel="Clinic Owner (clinic practice configuration) or the practitioner themselves (own shared professional identity)"
        />
      </DashboardShell>
    );
  }

  const ownProfile = canEditOwn ? await loadOwnDoctorProfile(supabase) : null;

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
      <DoctorEditView
        clinicId={clinic.id}
        clinicName={clinic.name}
        currentRole={role}
        doctor={doctor}
        ownProfile={ownProfile}
      />
    </DashboardShell>
  );
}

function currentRoleFallback<T>(value: T): T {
  return value;
}
