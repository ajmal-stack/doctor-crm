import type { Database, Tables } from "@doctor-crm/database";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  type ClinicPermission,
  type ClinicRole,
  hasAnyClinicPermission,
  hasClinicPermission,
} from "@/lib/rbac/permissions";
import { createClient } from "@/lib/supabase/server";
import {
  type ClinicAccessState,
  type ClinicMembershipSummary,
  type ClinicSettingsSummary,
  type ClinicSummary,
  selectActiveMembership,
} from "./clinic-context";
import { sanitizeRedirectPath } from "./redirects";

export type {
  ClinicAccessState,
  ClinicMembershipSummary,
  ClinicSettingsSummary,
  ClinicSummary,
};
export { selectActiveMembership };

export const RECOVERY_FLOW_COOKIE = "dc_recovery_flow";
export const INVITE_CONTEXT_COOKIE = "dc_pending_invite";

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export interface RecoverySessionState {
  isRecovery: boolean;
  isOrdinaryAuthenticatedSession: boolean;
  user: User | null;
  supabase: SupabaseClient<Database>;
}

export interface ActiveClinicContext {
  supabase: SupabaseClient<Database>;
  user: User;
  memberships: ClinicMembershipSummary[];
  membership: ClinicMembershipSummary;
  clinic: ClinicSummary;
  role: ClinicRole;
}

export interface ClinicAccessContext {
  supabase: SupabaseClient<Database>;
  user: User;
  accessState: ClinicAccessState;
  membership: ClinicMembershipSummary | null;
  clinic: ClinicSummary | null;
  role: ClinicRole | null;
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

export async function getCurrentUser() {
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

export const getAuthenticatedSessionUser = getCurrentUser;

export async function getPendingInviteHashFromCookie(): Promise<string | null> {
  const cookieStore = await cookies();
  const value = cookieStore.get(INVITE_CONTEXT_COOKIE)?.value?.trim().toLowerCase();
  if (!value || !SHA256_HEX_PATTERN.test(value)) {
    return null;
  }
  return value;
}

/**
 * Distinguishes a genuine password recovery session (established via /auth/confirm
 * with type=recovery or /auth/callback with PKCE redirectType=recovery) from an
 * ordinary password-authenticated session.
 */
export async function getRecoverySessionState(): Promise<RecoverySessionState> {
  const { supabase, user } = await getCurrentUser();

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
      "id, clinic_id, role, status, clinics(id, name, slug, status, phone, email, address, city, state, pincode, created_by, onboarding_idempotency_key, clinic_settings(clinic_id, timezone, currency, appointment_duration, online_booking_enabled, online_booking_min_lead_minutes, online_booking_max_days, online_booking_max_active_per_user, online_booking_verification_mode, public_booking_display_address, public_booking_contact_phone, allow_patient_self_cancellation, allow_patient_self_rescheduling, patient_cancellation_cutoff_minutes, patient_reschedule_cutoff_minutes, max_patient_reschedules_per_appointment, policy_version))"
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
      membership.clinics !== null &&
      membership.clinics.status === "active"
  );

  // If a membership row has status='active' but the related clinic is null (blocked by
  // RLS because clinics.status <> 'active') or non-active, treat it as restricted access
  // rather than onboarding eligibility.
  const restrictedMemberships = normalized.filter(
    (membership) =>
      membership.status === "inactive" ||
      membership.status === "suspended" ||
      (membership.status === "active" &&
        (membership.clinics === null ||
          membership.clinics.status !== "active"))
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

  const { data: portalRows } = await supabase.rpc("get_account_portal_status");
  const portalRow =
    Array.isArray(portalRows) && portalRows.length > 0 ? portalRows[0] : null;
  if (portalRow?.is_patient_only || portalRow?.account_type === "patient_only") {
    return {
      status: "patient_only",
      activeMemberships: [],
      restrictedMemberships: [],
    };
  }

  return {
    status: "none",
    activeMemberships: [],
    restrictedMemberships: [],
  };
}

export async function getClinicMembership(
  supabase: SupabaseClient<Database>,
  userId: string,
  clinicId?: string | null
): Promise<ClinicMembershipSummary | null> {
  const accessState = await getClinicAccessState(supabase, userId);
  return selectActiveMembership(accessState.activeMemberships, clinicId);
}

export async function getClinicAccessContext(
  clinicId?: string | null
): Promise<ClinicAccessContext | null> {
  const { supabase, user } = await getCurrentUser();
  if (!user || !user.email_confirmed_at) {
    return null;
  }

  const accessState = await getClinicAccessState(supabase, user.id);
  const membership = selectActiveMembership(
    accessState.activeMemberships,
    clinicId
  );

  return {
    supabase,
    user,
    accessState,
    membership,
    clinic: membership?.clinics ?? null,
    role: membership?.role ?? null,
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
  preferredNext?: string | null,
  preloadedAccessState?: ClinicAccessState
): Promise<string> {
  const safeNext = preferredNext
    ? sanitizeRedirectPath(preferredNext, "/post-auth")
    : null;

  if (safeNext && safeNext.startsWith("/invite/accept")) {
    return "/invite/accept";
  }

  const pendingInviteHash = await getPendingInviteHashFromCookie();
  if (!safeNext && pendingInviteHash) {
    return "/invite/accept";
  }

  const accessState =
    preloadedAccessState ?? (await getClinicAccessState(supabase, userId));

  if (accessState.status === "patient_only") {
    if (safeNext && safeNext.startsWith("/book/")) {
      return safeNext;
    }
    return "/post-auth?portal=patient";
  }

  const defaultDestination =
    accessState.status === "active" ? "/dashboard" : "/onboarding";

  if (!safeNext || safeNext === "/post-auth") {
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
  const { supabase, user } = await getCurrentUser();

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
export async function requireActiveClinicMembership(
  nextPath = "/dashboard",
  clinicId?: string | null
): Promise<ActiveClinicContext> {
  const { supabase, user } = await requireAuthenticatedUser(nextPath);
  const accessState = await getClinicAccessState(supabase, user.id);

  if (accessState.status === "patient_only") {
    redirect("/post-auth?portal=patient");
  }

  if (accessState.status !== "active") {
    redirect("/onboarding");
  }

  const membership = selectActiveMembership(
    accessState.activeMemberships,
    clinicId
  );

  if (!membership || !membership.clinics) {
    redirect("/dashboard");
  }

  return {
    supabase,
    user,
    memberships: accessState.activeMemberships,
    membership,
    clinic: membership.clinics,
    role: membership.role,
  };
}

export const requireClinicMembership = requireActiveClinicMembership;

/**
 * Enforces an explicit clinic permission on server-rendered pages and actions.
 * Returns null when the caller lacks permission (allowing pages to render a clean 403 state).
 */
export async function authorizeClinicPermission(
  permission: ClinicPermission,
  nextPath = "/dashboard",
  clinicId?: string | null
): Promise<
  | { authorized: true; context: ActiveClinicContext }
  | { authorized: false; context: ActiveClinicContext }
> {
  const context = await requireActiveClinicMembership(nextPath, clinicId);
  if (!hasClinicPermission(context.role, permission)) {
    return { authorized: false, context };
  }
  return { authorized: true, context };
}

export async function authorizeClinicAnyPermission(
  permissions: readonly ClinicPermission[],
  nextPath = "/dashboard",
  clinicId?: string | null
): Promise<
  | { authorized: true; context: ActiveClinicContext }
  | { authorized: false; context: ActiveClinicContext }
> {
  const context = await requireActiveClinicMembership(nextPath, clinicId);
  if (!hasAnyClinicPermission(context.role, permissions)) {
    return { authorized: false, context };
  }
  return { authorized: true, context };
}

export async function requireClinicPermission(
  permission: ClinicPermission,
  nextPath = "/dashboard",
  clinicId?: string | null
): Promise<ActiveClinicContext> {
  const result = await authorizeClinicPermission(permission, nextPath, clinicId);
  if (!result.authorized) {
    redirect("/dashboard");
  }
  return result.context;
}

export async function requirePlatformAdmin() {
  const { supabase, user } = await requireAuthenticatedUser("/post-auth");
  const { data, error } = await supabase
    .from("platform_admins")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (error || !data) {
    redirect("/post-auth");
  }

  return { supabase, user };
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
    isPatientOnly: accessState.status === "patient_only",
  };
}

/**
 * Redirects already-authenticated users away from guest-only auth routes.
 */
export async function redirectIfAuthenticated(preferredNext?: string | null) {
  const { supabase, user } = await getCurrentUser();

  if (!user || !user.email_confirmed_at) {
    return;
  }

  const destination = await resolvePostAuthPath(
    supabase,
    user.id,
    preferredNext
  );
  redirect(destination);
}
