import type { Metadata } from "next";
import { redirect } from "next/navigation";
import {
  AcceptInvitationCard,
  type InvitationViewState,
} from "@/components/rbac/accept-invitation-card";
import {
  getCurrentUser,
  getPendingInviteHashFromCookie,
} from "@/lib/auth/guards";
import type { ClinicRole } from "@/lib/rbac/permissions";
import { isRateLimitedError } from "@/lib/supabase/rpc-envelope";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Accept Clinic Invitation | Doctor CRM",
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

const VALID_STATES = new Set<InvitationViewState>([
  "valid",
  "email_mismatch",
  "expired",
  "revoked",
  "accepted",
  "invalid",
  "already_member",
  "restricted_member",
  "clinic_unavailable",
  "rate_limited",
]);

export default async function AcceptInvitationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const statusParam = getSingleParam(params.status);
  const tokenHash = await getPendingInviteHashFromCookie();
  const { supabase, user } = await getCurrentUser();

  if (statusParam === "invalid") {
    return (
      <AcceptInvitationCard
        state={user ? "invalid" : "unauthenticated"}
        signedInEmail={user?.email ?? null}
        hasTokenContext={false}
      />
    );
  }

  if (!user) {
    return (
      <AcceptInvitationCard
        state="unauthenticated"
        hasTokenContext={Boolean(tokenHash)}
      />
    );
  }

  if (!user.email_confirmed_at) {
    redirect(
      `/verify-email?email=${encodeURIComponent(user.email ?? "")}&next=%2Finvite%2Faccept`
    );
  }

  if (!tokenHash) {
    return (
      <AcceptInvitationCard
        state="missing_context"
        signedInEmail={user.email ?? null}
        hasTokenContext={false}
      />
    );
  }

  const { data, error } = await supabase.rpc("inspect_clinic_invitation", {
    p_token_hash: tokenHash,
  });

  if (error && isRateLimitedError(error)) {
    return (
      <AcceptInvitationCard
        state="rate_limited"
        signedInEmail={user.email ?? null}
        hasTokenContext
      />
    );
  }

  const inspected = data?.[0];
  if (error || !inspected) {
    return (
      <AcceptInvitationCard
        state="invalid"
        signedInEmail={user.email ?? null}
        hasTokenContext
      />
    );
  }
  const resolvedState: InvitationViewState = VALID_STATES.has(
    inspected.invitation_state as InvitationViewState
  )
    ? (inspected.invitation_state as InvitationViewState)
    : "invalid";

  return (
    <AcceptInvitationCard
      state={resolvedState}
      signedInEmail={user.email ?? null}
      clinicName={inspected.clinic_name}
      clinicSlug={inspected.clinic_slug}
      role={inspected.role as ClinicRole | null}
      expiresAt={inspected.expires_at}
      hasTokenContext
    />
  );
}
