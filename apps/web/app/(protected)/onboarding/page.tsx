import type { Metadata } from "next";
import { ClinicOnboardingWizard } from "@/components/onboarding/clinic-onboarding-wizard";
import { MembershipRestrictedState } from "@/components/onboarding/membership-restricted-state";
import { PatientPortalIsolationNotice } from "@/components/online-booking/patient-portal-isolation-notice";
import { requireNoClinicMembership } from "@/lib/auth/guards";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Clinic Onboarding | Doctor CRM",
};

export default async function OnboardingPage() {
  const { supabase, user, restrictedMemberships, isPatientOnly } =
    await requireNoClinicMembership();

  if (isPatientOnly) {
    return <PatientPortalIsolationNotice email={user.email ?? ""} />;
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", user.id)
    .maybeSingle();

  const fallbackName =
    typeof user.user_metadata?.full_name === "string"
      ? user.user_metadata.full_name
      : "";
  const fullName = profile?.full_name || fallbackName;
  const email = user.email ?? "";

  if (restrictedMemberships.length > 0) {
    return (
      <MembershipRestrictedState
        fullName={fullName}
        email={email}
        restrictedMemberships={restrictedMemberships}
      />
    );
  }

  return <ClinicOnboardingWizard ownerName={fullName} ownerEmail={email} />;
}
