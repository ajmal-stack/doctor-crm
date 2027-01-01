import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { ErrorState } from "@/components/dashboard/ui-primitives";
import { PrintableTokenSlipView } from "@/components/queue/printable-token-slip-view";
import { QueueUnavailableState } from "@/components/queue/queue-unavailable-state";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import {
  loadClinicQueueOperationsEnabled,
  loadQueueTokenSlip,
} from "@/lib/queue/data";
import { evaluateQueueFeatureVisibility } from "@/lib/queue/validation";
import { isValidUuid } from "@/lib/rbac/invitations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Printable Queue Token Slip | Doctor CRM",
  robots: { index: false, follow: false },
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function QueueTokenSlipPrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ tokenId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ tokenId }, sp] = await Promise.all([params, searchParams]);
  const clinicParam = getSingleParam(sp.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicPermission(
    "queues.slip.print",
    `/dashboard/queue/tokens/${tokenId}/slip`,
    requestedClinicId
  );

  const { supabase, user, memberships, clinic, role } = authResult.context;
  const [profile, queueEnabled] = await Promise.all([
    loadUserProfileRecord(supabase, user),
    authResult.authorized
      ? loadClinicQueueOperationsEnabled(supabase, clinic.id)
      : Promise.resolve(false),
  ]);

  const visibility = evaluateQueueFeatureVisibility({
    hasQueuePermission: authResult.authorized,
    queueOperationsEnabled: queueEnabled,
  });

  if (visibility.accessMode === "denied") {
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
          requiredAccessLabel="Clinic Owner, Manager, or Receptionist"
        />
      </DashboardShell>
    );
  }

  if (visibility.accessMode === "feature_disabled") {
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
        <QueueUnavailableState
          clinicId={clinic.id}
          clinicName={clinic.name}
          backHref={buildDashboardHref("/dashboard/appointments", clinic.id)}
          backLabel="Return to Appointments"
        />
      </DashboardShell>
    );
  }

  if (!isValidUuid(tokenId)) {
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
          title="Token slip not found"
          description="The requested queue token identifier is invalid."
          backHref={buildDashboardHref("/dashboard/queue", clinic.id)}
        />
      </DashboardShell>
    );
  }

  const slipRes = await loadQueueTokenSlip(supabase, {
    clinicId: clinic.id,
    queueTokenId: tokenId,
  });

  if (!slipRes.ok) {
    if (slipRes.code === "FEATURE_DISABLED") {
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
          <QueueUnavailableState
            clinicId={clinic.id}
            clinicName={clinic.name}
            backHref={buildDashboardHref("/dashboard/appointments", clinic.id)}
          />
        </DashboardShell>
      );
    }

    if (slipRes.code === "FORBIDDEN") {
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
            description={slipRes.message}
            requiredAccessLabel="Clinic Owner, Manager, or Receptionist"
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
          title="Queue token slip unavailable"
          description={slipRes.message}
          backHref={buildDashboardHref("/dashboard/queue", clinic.id)}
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
      <PrintableTokenSlipView clinicId={clinic.id} slip={slipRes.data} />
    </DashboardShell>
  );
}
