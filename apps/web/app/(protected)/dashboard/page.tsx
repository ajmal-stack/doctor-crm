import type { Metadata } from "next";
import { DashboardPlaceholder } from "@/components/auth/dashboard-placeholder";
import { requireActiveClinicMembership } from "@/lib/auth/guards";
import { isValidUuid } from "@/lib/rbac/invitations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Dashboard | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clinicParam = getSingleParam(params.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const { supabase, user, memberships, clinic, role } =
    await requireActiveClinicMembership("/dashboard", requestedClinicId);

  const justCreated = getSingleParam(params.created) === "1";
  const joinedSlug = getSingleParam(params.joined) ?? null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", user.id)
    .maybeSingle();

  const fallbackName =
    typeof user.user_metadata?.full_name === "string"
      ? user.user_metadata.full_name
      : "";

  return (
    <DashboardPlaceholder
      fullName={profile?.full_name || fallbackName}
      email={user.email ?? ""}
      memberships={memberships}
      selectedClinicId={clinic.id}
      currentRole={role}
      justCreated={justCreated}
      joinedSlug={joinedSlug}
    />
  );
}
