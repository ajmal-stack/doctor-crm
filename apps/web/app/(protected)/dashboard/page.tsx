import type { Metadata } from "next";
import { DashboardPlaceholder } from "@/components/auth/dashboard-placeholder";
import { requireClinicMembership } from "@/lib/auth/guards";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Dashboard | Doctor CRM",
};

export default async function DashboardPage() {
  const { supabase, user, memberships } = await requireClinicMembership();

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
    />
  );
}
