import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { DoctorNewView } from "@/components/doctors/doctor-new-view";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import {
  loadAssociableClinicDoctors,
  loadClinicDoctors,
  loadOwnDoctorProfile,
} from "@/lib/doctors/data";
import { isValidUuid } from "@/lib/rbac/invitations";
import { hasClinicPermission } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Add or Associate Doctor | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function NewDoctorPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clinicParam = getSingleParam(params.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicPermission(
    "doctors.view",
    "/dashboard/doctors/new",
    requestedClinicId
  );

  const { supabase, user, memberships, clinic, role } = authResult.context;
  const profile = await loadUserProfileRecord(supabase, user);

  const canAssociate = hasClinicPermission(role, "doctors.associate");
  const canCreateSelf = hasClinicPermission(role, "doctor_profile.create_self");

  if (!authResult.authorized || (!canAssociate && !canCreateSelf)) {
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
          requiredAccessLabel="Clinic Owner (associate practitioners) or Practicing Owner / Doctor (self-service profile creation)"
        />
      </DashboardShell>
    );
  }

  const [ownProfile, associableDoctors, clinicDoctors] = await Promise.all([
    canCreateSelf ? loadOwnDoctorProfile(supabase) : Promise.resolve(null),
    canAssociate
      ? loadAssociableClinicDoctors(supabase, clinic.id)
      : Promise.resolve([]),
    loadClinicDoctors(supabase, clinic.id),
  ]);

  const ownClinicDoctorId =
    clinicDoctors.find((doc) => doc.isOwnProfile)?.clinicDoctorId ?? null;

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
      <DoctorNewView
        clinicId={clinic.id}
        clinicName={clinic.name}
        currency={clinic.clinic_settings?.currency ?? "INR"}
        defaultAppointmentDuration={
          clinic.clinic_settings?.appointment_duration ?? 15
        }
        currentRole={role}
        userFullName={profile.fullName}
        ownProfile={ownProfile}
        ownClinicDoctorId={ownClinicDoctorId}
        associableDoctors={associableDoctors}
      />
    </DashboardShell>
  );
}
