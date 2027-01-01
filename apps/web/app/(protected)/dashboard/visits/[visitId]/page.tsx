import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { ErrorState } from "@/components/dashboard/ui-primitives";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { ClinicalUnavailableState } from "@/components/visits/clinical-unavailable-state";
import { ConsultationWorkspaceView } from "@/components/visits/consultation-workspace-view";
import { requireActiveClinicMembership } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { isValidUuid } from "@/lib/rbac/invitations";
import { hasPractitionerClinicalCapability } from "@/lib/rbac/permissions";
import {
  loadActivePractitionerEligibility,
  loadClinicClinicalConsultationEnabled,
  loadPatientVisitDetails,
  loadPatientVisitHistoryPage,
} from "@/lib/visits/data";
import { evaluateClinicalFeatureVisibility } from "@/lib/visits/validation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Clinical Consultation | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function ClinicalVisitPage({
  params,
  searchParams,
}: {
  params: Promise<{ visitId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ visitId }, sp] = await Promise.all([params, searchParams]);
  const clinicParam = getSingleParam(sp.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const { supabase, user, memberships, clinic, role } =
    await requireActiveClinicMembership(
      `/dashboard/visits/${visitId}`,
      requestedClinicId
    );

  const [profile, practitioner, clinicalEnabled] = await Promise.all([
    loadUserProfileRecord(supabase, user),
    loadActivePractitionerEligibility(supabase, clinic.id, user.id, role),
    loadClinicClinicalConsultationEnabled(supabase, clinic.id),
  ]);

  const gateVisibility = evaluateClinicalFeatureVisibility({
    hasPractitionerCapability: hasPractitionerClinicalCapability(
      role,
      practitioner.eligible,
      "visits.view_care_history"
    ),
    clinicalConsultationsEnabled: clinicalEnabled,
  });

  if (gateVisibility.accessMode === "denied") {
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
          requiredAccessLabel="Active Clinic Doctor or Practicing Owner with Care Relationship"
        />
      </DashboardShell>
    );
  }

  if (gateVisibility.showDisabledNotice || !gateVisibility.allowClinicalFetch) {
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
        <ClinicalUnavailableState
          clinicId={clinic.id}
          clinicName={clinic.name}
          backHref={buildDashboardHref("/dashboard/appointments", clinic.id)}
        />
      </DashboardShell>
    );
  }

  if (!isValidUuid(visitId)) {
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
          title="Consultation record not found"
          description="The requested consultation link is invalid or unavailable in this clinic."
          backHref={buildDashboardHref("/dashboard/appointments", clinic.id)}
        />
      </DashboardShell>
    );
  }

  const visitResult = await loadPatientVisitDetails(supabase, {
    clinicId: clinic.id,
    visitId,
  });

  if (!visitResult.ok) {
    if (visitResult.code === "FEATURE_DISABLED") {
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
          <ClinicalUnavailableState
            clinicId={clinic.id}
            clinicName={clinic.name}
            backHref={buildDashboardHref("/dashboard/appointments", clinic.id)}
          />
        </DashboardShell>
      );
    }

    if (
      visitResult.code === "FORBIDDEN" ||
      visitResult.code === "UNAUTHENTICATED"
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
            description={visitResult.message}
            requiredAccessLabel="Assigned Treating Practitioner or Authorized Care-Relationship Doctor"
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
            visitResult.code === "RATE_LIMITED"
              ? "Too many clinical workspace requests"
              : "Unable to load consultation record"
          }
          description={visitResult.message}
          backHref={buildDashboardHref("/dashboard/appointments", clinic.id)}
        />
      </DashboardShell>
    );
  }

  const historyResult = await loadPatientVisitHistoryPage(supabase, {
    clinicId: clinic.id,
    patientId: visitResult.data.patient.id,
    limit: 10,
  });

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
      <ConsultationWorkspaceView
        key={`${clinic.id}:${visitResult.data.visit.id}`}
        clinicId={clinic.id}
        clinicName={clinic.name}
        currentRole={role}
        bundle={visitResult.data}
        historyRows={historyResult.ok ? historyResult.data.rows : []}
        historyHasMore={
          historyResult.ok ? historyResult.data.hasMore : false
        }
        historyNextCursor={
          historyResult.ok ? historyResult.data.nextCursor : null
        }
        historyError={
          historyResult.ok
            ? null
            : { code: historyResult.code, message: historyResult.message }
        }
      />
    </DashboardShell>
  );
}
