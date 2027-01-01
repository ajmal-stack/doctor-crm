import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { ErrorState } from "@/components/dashboard/ui-primitives";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { ClinicalUnavailableState } from "@/components/visits/clinical-unavailable-state";
import { PrintablePrescriptionView } from "@/components/visits/printable-prescription-view";
import { requireActiveClinicMembership } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { isValidUuid } from "@/lib/rbac/invitations";
import { hasPractitionerClinicalCapability } from "@/lib/rbac/permissions";
import {
  loadActivePractitionerEligibility,
  loadClinicClinicalConsultationEnabled,
  loadPatientVisitDetails,
  loadVisitPrescriptionDetails,
} from "@/lib/visits/data";
import { evaluateClinicalFeatureVisibility } from "@/lib/visits/validation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Printable Prescription | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function VisitPrescriptionPrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ visitId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ visitId }, sp] = await Promise.all([params, searchParams]);
  const clinicParam = getSingleParam(sp.clinic);
  const rxParam = getSingleParam(sp.prescriptionId);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const { supabase, user, memberships, clinic, role } =
    await requireActiveClinicMembership(
      `/dashboard/visits/${visitId}/prescription`,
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
          title="Printable Prescriptions Unavailable"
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
          title="Prescription record not found"
          description="The requested consultation link is invalid."
          backHref={buildDashboardHref("/dashboard/appointments", clinic.id)}
        />
      </DashboardShell>
    );
  }

  let targetRxId: string | null = isValidUuid(rxParam) ? rxParam : null;
  if (!targetRxId) {
    const visitRes = await loadPatientVisitDetails(supabase, {
      clinicId: clinic.id,
      visitId,
    });
    if (visitRes.ok) {
      const issued =
        visitRes.data.prescriptions.find((p) => p.status === "issued") ??
        visitRes.data.prescriptions.find((p) => p.status === "superseded") ??
        null;
      targetRxId = issued?.id ?? null;
    } else if (visitRes.code === "FEATURE_DISABLED") {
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
            title="Printable Prescriptions Unavailable"
            backHref={buildDashboardHref("/dashboard/appointments", clinic.id)}
          />
        </DashboardShell>
      );
    } else if (
      visitRes.code === "FORBIDDEN" ||
      visitRes.code === "UNAUTHENTICATED"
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
            description={visitRes.message}
            requiredAccessLabel="Authorized Care-Relationship Practitioner"
          />
        </DashboardShell>
      );
    }
  }

  if (!targetRxId) {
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
          title="No issued prescription found"
          description="Prescriptions can only be printed after the consultation is finalized and an RX code is allocated."
          backHref={buildDashboardHref(`/dashboard/visits/${visitId}`, clinic.id)}
        />
      </DashboardShell>
    );
  }

  const rxResult = await loadVisitPrescriptionDetails(
    supabase,
    clinic.id,
    targetRxId
  );

  if (!rxResult.ok) {
    if (rxResult.code === "FEATURE_DISABLED") {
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
            title="Printable Prescriptions Unavailable"
            backHref={buildDashboardHref("/dashboard/appointments", clinic.id)}
          />
        </DashboardShell>
      );
    }

    if (
      rxResult.code === "FORBIDDEN" ||
      rxResult.code === "UNAUTHENTICATED"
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
            description={rxResult.message}
            requiredAccessLabel="Authorized Care-Relationship Practitioner"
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
          title="Unable to load printable prescription"
          description={rxResult.message}
          backHref={buildDashboardHref(`/dashboard/visits/${visitId}`, clinic.id)}
        />
      </DashboardShell>
    );
  }

  if (rxResult.data.visitId !== visitId) {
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
          title="Prescription does not belong to this consultation"
          description="Open the printable prescription directly from the matching consultation record."
          backHref={buildDashboardHref(`/dashboard/visits/${visitId}`, clinic.id)}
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
      <PrintablePrescriptionView
        clinicId={clinic.id}
        prescription={rxResult.data}
      />
    </DashboardShell>
  );
}
