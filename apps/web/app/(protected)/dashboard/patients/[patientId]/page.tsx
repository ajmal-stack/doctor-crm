import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { ErrorState } from "@/components/dashboard/ui-primitives";
import { PatientDetailView } from "@/components/patients/patient-detail-view";
import { PatientNotFoundState } from "@/components/patients/patient-not-found-state";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import {
  checkClinicDoctorPatientEligibility,
  loadClinicPatientDetails,
} from "@/lib/patients/data";
import { isValidUuid } from "@/lib/rbac/invitations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Patient Record | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function PatientDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ patientId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ patientId }, sp] = await Promise.all([params, searchParams]);
  const clinicParam = getSingleParam(sp.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicPermission(
    "patients.view",
    `/dashboard/patients/${patientId}`,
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

  if (!isValidUuid(patientId)) {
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
        <PatientNotFoundState clinicId={clinic.id} clinicName={clinic.name} />
      </DashboardShell>
    );
  }

  const detailResult = await loadClinicPatientDetails(
    supabase,
    clinic.id,
    patientId
  );

  if (!detailResult.ok) {
    if (detailResult.code === "FORBIDDEN") {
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
            description={detailResult.message}
            requiredAccessLabel="Authorized clinic membership with patient access"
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
          title={
            detailResult.code === "RATE_LIMITED"
              ? "Too many patient detail requests"
              : "Unable to load patient record"
          }
          description={detailResult.message}
          backHref={buildDashboardHref("/dashboard/patients", clinic.id)}
        />
      </DashboardShell>
    );
  }

  if (!detailResult.data) {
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
        <PatientNotFoundState clinicId={clinic.id} clinicName={clinic.name} />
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
      <PatientDetailView
        clinicId={clinic.id}
        clinicName={clinic.name}
        currentRole={role}
        patient={detailResult.data}
      />
    </DashboardShell>
  );
}
