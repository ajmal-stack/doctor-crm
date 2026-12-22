import type { Database, Tables } from "@doctor-crm/database";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { sanitizeRedirectPath } from "./redirects";

export const RECOVERY_FLOW_COOKIE = "dc_recovery_flow";

export type ClinicMembershipSummary = Pick<
  Tables<"clinic_members">,
  "id" | "clinic_id" | "role" | "status"
> & {
  clinics: Pick<Tables<"clinics">, "id" | "name" | "slug" | "status"> | null;
};

export interface RecoverySessionState {
  isRecovery: boolean;
  isOrdinaryAuthenticatedSession: boolean;
  user: User | null;
  supabase: SupabaseClient<Database>;
}

function extractAmrMethods(amr: unknown): string[] {
  if (!Array.isArray(amr)) {
    return [];
  }
  return amr
    .map((entry) => {
      if (typeof entry === "string") return entry;
      if (
        entry &&
        typeof entry === "object" &&
        "method" in entry &&
        typeof (entry as { method?: unknown }).method === "string"
      ) {
        return (entry as { method: string }).method;
      }
      return null;
    })
    .filter((method): method is string => Boolean(method));
}

export async function getAuthenticatedSessionUser() {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return { supabase, user: null };
  }

  return { supabase, user };
}

/**
 * Distinguishes a genuine password recovery session (established via /auth/confirm
 * with type=recovery or /auth/callback with PKCE redirectType=recovery) from an
 * ordinary password-authenticated session.
 */
export async function getRecoverySessionState(): Promise<RecoverySessionState> {
  const { supabase, user } = await getAuthenticatedSessionUser();

  if (!user) {
    return {
      isRecovery: false,
      isOrdinaryAuthenticatedSession: false,
      user: null,
      supabase,
    };
  }

  const cookieStore = await cookies();
  const recoveryMarker = cookieStore.get(RECOVERY_FLOW_COOKIE)?.value;
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims as
    | { session_id?: string; amr?: unknown }
    | undefined;

  const amrMethods = extractAmrMethods(claims?.amr);
  const usedPasswordLogin = amrMethods.includes("password");
  const usedRecoveryOrOtp =
    amrMethods.includes("recovery") || amrMethods.includes("otp");

  const expectedMarker = claims?.session_id
    ? `${user.id}:${claims.session_id}`
    : user.id;

  const hasMatchingMarker =
    Boolean(recoveryMarker) && recoveryMarker === expectedMarker;

  const isRecovery =
    hasMatchingMarker &&
    !usedPasswordLogin &&
    (amrMethods.length === 0 || usedRecoveryOrOtp);

  return {
    isRecovery,
    isOrdinaryAuthenticatedSession: !isRecovery,
    user,
    supabase,
  };
}

export async function getActiveClinicMemberships(
  supabase: SupabaseClient<Database>,
  userId: string
): Promise<ClinicMembershipSummary[]> {
  const { data, error } = await supabase
    .from("clinic_members")
    .select("id, clinic_id, role, status, clinics(id, name, slug, status)")
    .eq("user_id", userId)
    .eq("status", "active");

  if (error || !data) {
    return [];
  }

  return data as ClinicMembershipSummary[];
}

export async function resolvePostAuthPath(
  supabase: SupabaseClient<Database>,
  userId: string,
  preferredNext?: string | null
): Promise<string> {
  const memberships = await getActiveClinicMemberships(supabase, userId);
  const defaultDestination =
    memberships.length > 0 ? "/dashboard" : "/onboarding";

  if (!preferredNext) {
    return defaultDestination;
  }

  const safeNext = sanitizeRedirectPath(preferredNext, defaultDestination);

  if (safeNext === "/post-auth") {
    return defaultDestination;
  }

  if (safeNext.startsWith("/dashboard") && memberships.length === 0) {
    return "/onboarding";
  }

  if (safeNext.startsWith("/onboarding") && memberships.length > 0) {
    return "/dashboard";
  }

  return safeNext;
}

/**
 * Protects server pages that require an authenticated, email-verified user.
 */
export async function requireAuthenticatedUser(nextPath?: string): Promise<{
  supabase: SupabaseClient<Database>;
  user: User;
}> {
  const { supabase, user } = await getAuthenticatedSessionUser();

  if (!user) {
    const loginUrl = nextPath
      ? `/login?next=${encodeURIComponent(sanitizeRedirectPath(nextPath, "/dashboard"))}`
      : "/login";
    redirect(loginUrl);
  }

  if (!user.email_confirmed_at) {
    redirect("/verify-email");
  }

  return { supabase, user };
}

/**
 * Protects clinic workspace routes. Redirects users without active clinic membership to /onboarding.
 */
export async function requireClinicMembership(nextPath = "/dashboard") {
  const { supabase, user } = await requireAuthenticatedUser(nextPath);
  const memberships = await getActiveClinicMemberships(supabase, user.id);

  if (memberships.length === 0) {
    redirect("/onboarding");
  }

  return { supabase, user, memberships };
}

/**
 * Protects the onboarding placeholder route. Redirects users with active clinic membership to /dashboard.
 */
export async function requireNoClinicMembership() {
  const { supabase, user } = await requireAuthenticatedUser("/onboarding");
  const memberships = await getActiveClinicMemberships(supabase, user.id);

  if (memberships.length > 0) {
    redirect("/dashboard");
  }

  return { supabase, user };
}

/**
 * Redirects already-authenticated users away from guest-only auth routes.
 */
export async function redirectIfAuthenticated() {
  const { supabase, user } = await getAuthenticatedSessionUser();

  if (!user || !user.email_confirmed_at) {
    return;
  }

  const destination = await resolvePostAuthPath(supabase, user.id);
  redirect(destination);
}
