import type { Metadata } from "next";
import { OnboardingPlaceholder } from "@/components/auth/onboarding-placeholder";
import { requireNoClinicMembership } from "@/lib/auth/guards";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Clinic Onboarding | Doctor CRM",
};

export default async function OnboardingPage() {
  const { supabase, user } = await requireNoClinicMembership();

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
    <OnboardingPlaceholder
      fullName={profile?.full_name || fallbackName}
      email={user.email ?? ""}
    />
  );
}
