import type { Database, Tables } from "@doctor-crm/database";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { sanitizeRedirectPath } from "./redirects";

export const RECOVERY_FLOW_COOKIE = "dc_recovery_flow";

export type ClinicSettingsSummary = Pick<
  Tables<"clinic_settings">,
  | "clinic_id"
  | "timezone"
  | "currency"
  | "appointment_duration"
  | "online_booking_enabled"
>;

export type ClinicSummary = Pick<
  Tables<"clinics">,
  | "id"
  | "name"
  | "slug"
  | "status"
  | "phone"
  | "email"
  | "address"
  | "city"
  | "state"
  | "pincode"
  | "created_by"
  | "onboarding_idempotency_key"
> & {
  clinic_settings: ClinicSettingsSummary | null;
};

export type ClinicMembershipSummary = Pick<
  Tables<"clinic_members">,
  "id" | "clinic_id" | "role" | "status"
> & {
  clinics: ClinicSummary | null;
};

export interface ClinicAccessState {
  status: "active" | "restricted" | "none";
  activeMemberships: ClinicMembershipSummary[];
  restrictedMemberships: ClinicMembershipSummary[];
}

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

function normalizeMembershipRow(row: {
  id: string;
  clinic_id: string;
  role: Tables<"clinic_members">["role"];
  status: Tables<"clinic_members">["status"];
  clinics:
    | (Omit<ClinicSummary, "clinic_settings"> & {
        clinic_settings?: ClinicSettingsSummary | ClinicSettingsSummary[] | null;
      })
    | null;
}): ClinicMembershipSummary {
  if (!row.clinics) {
    return {
      id: row.id,
      clinic_id: row.clinic_id,
      role: row.role,
      status: row.status,
      clinics: null,
    };
  }

  const rawSettings = row.clinics.clinic_settings;
  const normalizedSettings = Array.isArray(rawSettings)
    ? (rawSettings[0] ?? null)
    : (rawSettings ?? null);

  return {
    id: row.id,
    clinic_id: row.clinic_id,
    role: row.role,
    status: row.status,
    clinics: {
      ...row.clinics,
      clinic_settings: normalizedSettings,
    },
  };
}

export async function getClinicAccessState(
  supabase: SupabaseClient<Database>,
  userId: string
): Promise<ClinicAccessState> {
  const { data, error } = await supabase
    .from("clinic_members")
    .select(
      "id, clinic_id, role, status, clinics(id, name, slug, status, phone, email, address, city, state, pincode, created_by, onboarding_idempotency_key, clinic_settings(clinic_id, timezone, currency, appointment_duration, online_booking_enabled))"
    )
    .eq("user_id", userId);

  if (error || !data) {
    return {
      status: "none",
      activeMemberships: [],
      restrictedMemberships: [],
    };
  }

  const normalized = data.map((row) =>
    normalizeMembershipRow(
      row as Parameters<typeof normalizeMembershipRow>[0]
    )
  );

  const activeMemberships = normalized.filter(
    (membership) =>
      membership.status === "active" &&
      membership.clinics?.status === "active"
  );

  const restrictedMemberships = normalized.filter(
    (membership) =>
      membership.status === "inactive" ||
      membership.status === "suspended" ||
      (membership.status === "active" &&
        membership.clinics !== null &&
        membership.clinics.status !== "active")
  );

  if (activeMemberships.length > 0) {
    return {
      status: "active",
      activeMemberships,
      restrictedMemberships,
    };
  }

  if (restrictedMemberships.length > 0) {
    return {
      status: "restricted",
      activeMemberships: [],
      restrictedMemberships,
    };
  }

  return {
    status: "none",
    activeMemberships: [],
    restrictedMemberships: [],
  };
}

export async function getActiveClinicMemberships(
  supabase: SupabaseClient<Database>,
  userId: string
): Promise<ClinicMembershipSummary[]> {
  const accessState = await getClinicAccessState(supabase, userId);
  return accessState.activeMemberships;
}

export async function resolvePostAuthPath(
  supabase: SupabaseClient<Database>,
  userId: string,
  preferredNext?: string | null
): Promise<string> {
  const accessState = await getClinicAccessState(supabase, userId);
  const defaultDestination =
    accessState.status === "active" ? "/dashboard" : "/onboarding";

  if (!preferredNext) {
    return defaultDestination;
  }

  const safeNext = sanitizeRedirectPath(preferredNext, defaultDestination);

  if (safeNext === "/post-auth") {
    return defaultDestination;
  }

  if (safeNext.startsWith("/dashboard") && accessState.status !== "active") {
    return "/onboarding";
  }

  if (safeNext.startsWith("/onboarding") && accessState.status === "active") {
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
  const accessState = await getClinicAccessState(supabase, user.id);

  if (accessState.status !== "active") {
    redirect("/onboarding");
  }

  return { supabase, user, memberships: accessState.activeMemberships };
}

/**
 * Protects clinic onboarding. Redirects users with active clinic membership to /dashboard,
 * and exposes non-active memberships so suspended/inactive users cannot bypass restrictions.
 */
export async function requireNoClinicMembership() {
  const { supabase, user } = await requireAuthenticatedUser("/onboarding");
  const accessState = await getClinicAccessState(supabase, user.id);

  if (accessState.status === "active") {
    redirect("/dashboard");
  }

  return {
    supabase,
    user,
    restrictedMemberships: accessState.restrictedMemberships,
  };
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
