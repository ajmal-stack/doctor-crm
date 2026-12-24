import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { PatientsDirectoryView } from "@/components/patients/patients-directory-view";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import {
  checkClinicDoctorPatientEligibility,
  loadClinicPatientsPage,
} from "@/lib/patients/data";
import { PATIENT_PAGE_SIZE_DEFAULT } from "@/lib/patients/validation";
import { isValidUuid } from "@/lib/rbac/invitations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Patients | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function PatientsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clinicParam = getSingleParam(params.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicPermission(
    "patients.view",
    "/dashboard/patients",
    requestedClinicId
  );

  const { supabase, user, memberships, clinic, role } = authResult.context;
  const profile = await loadUserProfileRecord(supabase, user);

  const isDoctorEligible = authResult.authorized
    ? await checkClinicDoctorPatientEligibility(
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

  const pageResult = await loadClinicPatientsPage(supabase, {
    clinicId: clinic.id,
    statusFilter: "active",
    pageSize: PATIENT_PAGE_SIZE_DEFAULT,
  });

  if (!pageResult.ok && pageResult.code === "FORBIDDEN") {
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
          description={pageResult.message}
          requiredAccessLabel="Active clinic membership with patient access"
        />
      </DashboardShell>
    );
  }

  const clinicTimezone = clinic.clinic_settings?.timezone ?? "Asia/Kolkata";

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
      <PatientsDirectoryView
        key={clinic.id}
        clinicId={clinic.id}
        clinicName={clinic.name}
        clinicTimezone={clinicTimezone}
        currentRole={role}
        initialRows={pageResult.ok ? pageResult.data.rows : []}
        initialHasMore={pageResult.ok ? pageResult.data.hasMore : false}
        initialNextCursor={pageResult.ok ? pageResult.data.nextCursor : null}
        initialError={
          !pageResult.ok
            ? { code: pageResult.code, message: pageResult.message }
            : null
        }
      />
    </DashboardShell>
  );
}
