import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { OverviewView } from "@/components/dashboard/overview-view";
import { requireActiveClinicMembership } from "@/lib/auth/guards";
import {
  buildClinicSetupProgress,
  loadAuthorizedOverviewMetrics,
  loadUserProfileRecord,
} from "@/lib/dashboard/data";
import { isValidUuid } from "@/lib/rbac/invitations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Overview | Doctor CRM",
};

interface DashboardPageProps {
  searchParams?: Promise<{ clinic?: string | string[] }>;
}

export default async function DashboardPage({
  searchParams,
}: DashboardPageProps) {
  const resolvedParams = searchParams ? await searchParams : undefined;
  const rawClinicId = Array.isArray(resolvedParams?.clinic)
    ? resolvedParams.clinic[0]
    : resolvedParams?.clinic;
  const requestedClinicId =
    rawClinicId && isValidUuid(rawClinicId) ? rawClinicId : null;

  const { supabase, user, memberships, membership, clinic, role } =
    await requireActiveClinicMembership("/dashboard", requestedClinicId);

  const [profile, metrics] = await Promise.all([
    loadUserProfileRecord(supabase, user),
    loadAuthorizedOverviewMetrics(supabase, clinic.id, role),
  ]);

  const setupProgress = buildClinicSetupProgress(clinic);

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
      <OverviewView
        profile={profile}
        clinic={clinic}
        role={role}
        membershipStatus={membership.status}
        metrics={metrics}
        setupProgress={setupProgress}
      />
    </DashboardShell>
  );
}
