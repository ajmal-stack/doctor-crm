"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  getCurrentUser,
  getPendingInviteHashFromCookie,
  INVITE_CONTEXT_COOKIE,
  requireActiveClinicMembership,
} from "@/lib/auth/guards";
import { getRequestOrigin } from "@/lib/auth/origin";
import {
  isRateLimitedError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import {
  buildInvitationAcceptUrl,
  generateRawInvitationToken,
  getConfiguredInvitationExpiryHours,
  hashInvitationToken,
  isValidUuid,
  validateStaffInvitationInput,
} from "./invitations";
import {
  type ClinicMemberStatus,
  type ClinicRole,
  hasClinicPermission,
  isInvitableClinicRole,
} from "./permissions";

export interface RbacActionResult<T = undefined> {
  ok: boolean;
  code?:
    | "UNAUTHENTICATED"
    | "FORBIDDEN"
    | "VALIDATION_ERROR"
    | "CONFLICT"
    | "INVALID_STATE"
    | "RESTRICTED_MEMBERSHIP"
    | "RATE_LIMITED"
    | "FAILED";
  message?: string;
  retryAfterSeconds?: number;
  fieldErrors?: Record<string, string>;
  data?: T;
}

export interface CreatedInviteSummary {
  id: string;
  clinicId: string;
  email: string;
  role: ClinicRole;
  status: string;
  expiresAt: string;
  createdAt: string;
  inviteUrl: string;
}

const WHITELISTED_PG_MESSAGES: Array<{
  pattern: string;
  code: RbacActionResult["code"];
  message: string;
}> = [
  {
    pattern: "your signed-in email address does not match this invitation",
    code: "FORBIDDEN",
    message:
      "Your signed-in email address does not match this invitation.",
  },
  {
    pattern: "invitation has been revoked",
    code: "INVALID_STATE",
    message: "This invitation has been revoked.",
  },
  {
    pattern: "invitation has already been accepted",
    code: "INVALID_STATE",
    message: "This invitation has already been accepted.",
  },
  {
    pattern: "invitation has expired",
    code: "INVALID_STATE",
    message:
      "This invitation has expired. Ask your clinic owner for a new invitation link.",
  },
  {
    pattern: "inviting clinic owner is not active",
    code: "FORBIDDEN",
    message:
      "This invitation is no longer valid because the inviting clinic owner is not active.",
  },
  {
    pattern: "only active clinic owners",
    code: "FORBIDDEN",
    message: "Only active clinic owners can perform this action.",
  },
  {
    pattern: "clinic is not currently active",
    code: "FORBIDDEN",
    message: "This clinic is not currently active.",
  },
  {
    pattern: "clinic is unavailable",
    code: "FORBIDDEN",
    message: "This clinic is unavailable for this operation.",
  },
  {
    pattern: "verified email is required",
    code: "FORBIDDEN",
    message: "A verified email address is required to perform this action.",
  },
  {
    pattern: "cannot change your own clinic role",
    code: "FORBIDDEN",
    message: "You cannot change your own clinic role.",
  },
  {
    pattern: "cannot change your own clinic membership status",
    code: "FORBIDDEN",
    message: "You cannot change your own clinic membership status.",
  },
  {
    pattern: "clinic owner roles cannot be modified",
    code: "FORBIDDEN",
    message:
      "Clinic owner roles cannot be modified through staff management.",
  },
  {
    pattern: "clinic owner memberships cannot be modified",
    code: "FORBIDDEN",
    message:
      "Clinic owner memberships cannot be modified or removed through staff management.",
  },
  {
    pattern: "only active staff memberships can have their role updated",
    code: "INVALID_STATE",
    message: "Only active staff memberships can have their role updated.",
  },
  {
    pattern: "already holds the selected role",
    code: "VALIDATION_ERROR",
    message: "This staff member already holds the selected role.",
  },
  {
    pattern: "already has the selected membership status",
    code: "VALIDATION_ERROR",
    message: "This staff member already has the selected membership status.",
  },
  {
    pattern: "must retain at least one active owner",
    code: "INVALID_STATE",
    message: "A clinic must retain at least one active owner.",
  },
  {
    pattern: "only pending invitations can be revoked",
    code: "INVALID_STATE",
    message: "Only pending invitations can be revoked.",
  },
  {
    pattern: "only pending invitations can be regenerated",
    code: "INVALID_STATE",
    message: "Only pending invitations can be regenerated.",
  },
  {
    pattern: "already has a membership record",
    code: "CONFLICT",
    message: "This user already has a membership record in this clinic.",
  },
  {
    pattern: "staff membership not found",
    code: "FORBIDDEN",
    message: "The selected staff membership could not be accessed.",
  },
  {
    pattern: "invitation not found",
    code: "FORBIDDEN",
    message: "The selected invitation could not be accessed.",
  },
];

function mapPgError(
  error: {
    status?: number;
    code?: string;
    message?: string;
    details?: string;
    retryAfterSeconds?: number;
  },
  fallbackMessage: string
): RbacActionResult<never> {
  const text = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();

  if (isRateLimitedError(error)) {
    const waitSuffix = error.retryAfterSeconds
      ? ` Wait about ${error.retryAfterSeconds} seconds before trying again.`
      : " Please wait a moment before trying again.";
    return {
      ok: false,
      code: "RATE_LIMITED",
      retryAfterSeconds: error.retryAfterSeconds,
      message: `Too many requests.${waitSuffix}`,
    };
  }

  if (
    error.code === "RESTRICTED_MEMBERSHIP" ||
    text.includes("suspended membership") ||
    text.includes("inactive membership") ||
    text.includes("deactivated memberships")
  ) {
    if (text.includes("suspended")) {
      return {
        ok: false,
        code: "RESTRICTED_MEMBERSHIP",
        message:
          "This user has a suspended membership in this clinic and cannot be reactivated through an invitation.",
      };
    }
    return {
      ok: false,
      code: "RESTRICTED_MEMBERSHIP",
      message:
        "This user holds an inactive membership record in this clinic and cannot be invited automatically.",
    };
  }

  if (
    error.code === "CONFLICT" ||
    error.code === "23505" ||
    text.includes("already exists") ||
    text.includes("already belongs") ||
    text.includes("already an active member")
  ) {
    return {
      ok: false,
      code: "CONFLICT",
      message:
        "An active membership or pending invitation already exists for this email in the clinic.",
    };
  }

  for (const entry of WHITELISTED_PG_MESSAGES) {
    if (text.includes(entry.pattern)) {
      return {
        ok: false,
        code: entry.code,
        message: entry.message,
      };
    }
  }

  if (error.code === "FORBIDDEN" || error.code === "42501") {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "You are not authorized to perform this operation.",
    };
  }

  if (
    error.code === "VALIDATION_ERROR" ||
    error.code === "22023" ||
    error.code === "23514"
  ) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Please verify the submitted values and retry.",
    };
  }

  if (
    error.code === "INVALID_STATE" ||
    error.code === "P0001" ||
    error.code === "P0002"
  ) {
    return {
      ok: false,
      code: "INVALID_STATE",
      message: "The requested operation is not valid for the current state.",
    };
  }

  return {
    ok: false,
    code: "FAILED",
    message: fallbackMessage,
  };
}

export async function inviteStaffAction(input: {
  clinicId: string;
  email: string;
  role: string;
}): Promise<RbacActionResult<CreatedInviteSummary>> {
  const validation = validateStaffInvitationInput(input);
  if (!validation.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      fieldErrors: validation.fieldErrors,
      message: validation.message,
    };
  }

  const context = await requireActiveClinicMembership(
    "/dashboard/staff",
    validation.data.clinicId
  );

  if (!hasClinicPermission(context.role, "staff.invite")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Only active clinic owners can invite staff members.",
    };
  }

  const rawToken = generateRawInvitationToken();
  const tokenHash = hashInvitationToken(rawToken);
  if (!tokenHash) {
    return {
      ok: false,
      code: "FAILED",
      message: "Unable to generate a secure invitation token.",
    };
  }

  const expiryHours = getConfiguredInvitationExpiryHours();
  const { data: rpcData, error: rpcError } = await context.supabase.rpc(
    "create_clinic_invitation",
    {
      p_clinic_id: context.clinic.id,
      p_email: validation.data.email,
      p_role: validation.data.role,
      p_token_hash: tokenHash,
      p_expires_in_hours: expiryHours,
    }
  );

  const parsed = parseRpcEnvelope<{
    id: string;
    clinic_id: string;
    email: string;
    role: ClinicRole;
    status: string;
    expires_at: string;
    created_at: string;
  }>(rpcData, rpcError);

  if (!parsed.ok) {
    return mapPgError(
      parsed,
      "Could not create the invitation right now. Please try again."
    );
  }
  const row = parsed.data;

  const origin = await getRequestOrigin();
  const inviteUrl = buildInvitationAcceptUrl(origin, rawToken);

  revalidatePath("/dashboard/staff");

  return {
    ok: true,
    message: `Invitation created for ${row.email}. Share the secure invitation link directly.`,
    data: {
      id: row.id,
      clinicId: row.clinic_id,
      email: row.email,
      role: row.role,
      status: row.status,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      inviteUrl,
    },
  };
}

export async function revokeInvitationAction(input: {
  clinicId: string;
  invitationId: string;
}): Promise<RbacActionResult<{ id: string }>> {
  if (!isValidUuid(input.clinicId) || !isValidUuid(input.invitationId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid invitation reference.",
    };
  }

  const context = await requireActiveClinicMembership(
    "/dashboard/staff",
    input.clinicId
  );

  if (!hasClinicPermission(context.role, "staff.invitation.revoke")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Only active clinic owners can revoke invitations.",
    };
  }

  const { data: rpcData, error: rpcError } = await context.supabase.rpc(
    "revoke_clinic_invitation",
    {
      p_invitation_id: input.invitationId,
    }
  );

  const parsed = parseRpcEnvelope<{
    id: string;
    clinic_id: string;
    email: string;
    role: ClinicRole;
    status: string;
    revoked_at: string;
  }>(rpcData, rpcError);

  if (!parsed.ok) {
    return mapPgError(
      parsed,
      "Could not revoke the invitation right now."
    );
  }
  const row = parsed.data;

  if (row.clinic_id !== context.clinic.id) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Invitation does not belong to the selected clinic.",
    };
  }

  revalidatePath("/dashboard/staff");

  return {
    ok: true,
    message: `Invitation for ${row.email} has been revoked.`,
    data: { id: row.id },
  };
}

export async function regenerateInvitationAction(input: {
  clinicId: string;
  invitationId: string;
}): Promise<RbacActionResult<CreatedInviteSummary>> {
  if (!isValidUuid(input.clinicId) || !isValidUuid(input.invitationId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid invitation reference.",
    };
  }

  const context = await requireActiveClinicMembership(
    "/dashboard/staff",
    input.clinicId
  );

  if (!hasClinicPermission(context.role, "staff.invitation.regenerate")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Only active clinic owners can regenerate invitations.",
    };
  }

  const rawToken = generateRawInvitationToken();
  const newTokenHash = hashInvitationToken(rawToken);
  if (!newTokenHash) {
    return {
      ok: false,
      code: "FAILED",
      message: "Unable to generate a replacement invitation token.",
    };
  }

  const expiryHours = getConfiguredInvitationExpiryHours();
  const { data: rpcData, error: rpcError } = await context.supabase.rpc(
    "regenerate_clinic_invitation",
    {
      p_invitation_id: input.invitationId,
      p_new_token_hash: newTokenHash,
      p_expires_in_hours: expiryHours,
    }
  );

  const parsed = parseRpcEnvelope<{
    id: string;
    clinic_id: string;
    email: string;
    role: ClinicRole;
    status: string;
    expires_at: string;
    created_at: string;
  }>(rpcData, rpcError);

  if (!parsed.ok) {
    return mapPgError(
      parsed,
      "Could not regenerate the invitation right now."
    );
  }
  const row = parsed.data;

  const origin = await getRequestOrigin();
  const inviteUrl = buildInvitationAcceptUrl(origin, rawToken);

  revalidatePath("/dashboard/staff");

  return {
    ok: true,
    message: `Previous link invalidated and new invitation generated for ${row.email}.`,
    data: {
      id: row.id,
      clinicId: row.clinic_id,
      email: row.email,
      role: row.role,
      status: row.status,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      inviteUrl,
    },
  };
}

export async function updateMemberRoleAction(input: {
  clinicId: string;
  membershipId: string;
  newRole: string;
}): Promise<RbacActionResult<{ id: string; role: ClinicRole }>> {
  if (
    !isValidUuid(input.clinicId) ||
    !isValidUuid(input.membershipId) ||
    !isInvitableClinicRole(input.newRole)
  ) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Select a valid staff member and assignable role.",
    };
  }

  const context = await requireActiveClinicMembership(
    "/dashboard/staff",
    input.clinicId
  );

  if (!hasClinicPermission(context.role, "staff.role.update")) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Only active clinic owners can update staff roles.",
    };
  }

  const { data: rpcData, error: rpcError } = await context.supabase.rpc(
    "update_clinic_member_role",
    {
      p_membership_id: input.membershipId,
      p_new_role: input.newRole,
    }
  );

  const parsed = parseRpcEnvelope<{
    id: string;
    clinic_id: string;
    user_id: string;
    role: ClinicRole;
    status: ClinicMemberStatus;
    updated_at: string;
  }>(rpcData, rpcError);

  if (!parsed.ok) {
    return mapPgError(parsed, "Could not update the staff role.");
  }
  const row = parsed.data;

  revalidatePath("/dashboard/staff");

  return {
    ok: true,
    message: `Role updated to ${row.role}.`,
    data: { id: row.id, role: row.role },
  };
}

export async function updateMemberStatusAction(input: {
  clinicId: string;
  membershipId: string;
  newStatus: ClinicMemberStatus;
}): Promise<RbacActionResult<{ id: string; status: ClinicMemberStatus }>> {
  if (
    !isValidUuid(input.clinicId) ||
    !isValidUuid(input.membershipId) ||
    !["active", "suspended", "inactive"].includes(input.newStatus)
  ) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Invalid membership status transition request.",
    };
  }

  const context = await requireActiveClinicMembership(
    "/dashboard/staff",
    input.clinicId
  );

  const requiredPermission =
    input.newStatus === "suspended"
      ? "staff.suspend"
      : input.newStatus === "active"
        ? "staff.reactivate"
        : "staff.deactivate";

  if (!hasClinicPermission(context.role, requiredPermission)) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "Only active clinic owners can change staff membership status.",
    };
  }

  const { data: rpcData, error: rpcError } = await context.supabase.rpc(
    "update_clinic_member_status",
    {
      p_membership_id: input.membershipId,
      p_new_status: input.newStatus,
    }
  );

  const parsed = parseRpcEnvelope<{
    id: string;
    clinic_id: string;
    user_id: string;
    role: ClinicRole;
    status: ClinicMemberStatus;
    updated_at: string;
  }>(rpcData, rpcError);

  if (!parsed.ok) {
    return mapPgError(parsed, "Could not update membership status.");
  }
  const row = parsed.data;

  revalidatePath("/dashboard/staff");

  const statusText =
    row.status === "suspended"
      ? "Staff member suspended."
      : row.status === "active"
        ? "Staff member reactivated."
        : "Staff membership deactivated.";

  return {
    ok: true,
    message: statusText,
    data: { id: row.id, status: row.status },
  };
}

export async function acceptPendingInvitationAction(): Promise<RbacActionResult> {
  const { supabase, user } = await getCurrentUser();

  if (!user) {
    redirect("/login?next=/invite/accept");
  }

  if (!user.email_confirmed_at) {
    redirect("/verify-email?next=%2Finvite%2Faccept");
  }

  const tokenHash = await getPendingInviteHashFromCookie();
  if (!tokenHash) {
    return {
      ok: false,
      code: "INVALID_STATE",
      message:
        "No active invitation context was found in this browser session. Reopen your original invitation link to continue.",
    };
  }

  const { data: rpcData, error: rpcError } = await supabase.rpc(
    "accept_clinic_invitation",
    {
      p_token_hash: tokenHash,
    }
  );

  const parsed = parseRpcEnvelope<{
    membership_id: string;
    clinic_id: string;
    clinic_name: string;
    clinic_slug: string;
    role: ClinicRole;
    status: ClinicMemberStatus;
  }>(rpcData, rpcError);

  if (!parsed.ok) {
    const mapped = mapPgError(
      parsed,
      "Unable to accept this invitation right now."
    );
    if (mapped.code !== "RATE_LIMITED") {
      const errText = `${parsed.message ?? ""} ${parsed.details ?? ""}`.toLowerCase();
      const shouldClearCookie =
        errText.includes("revoked") ||
        errText.includes("expired") ||
        errText.includes("already been accepted") ||
        errText.includes("invalid") ||
        errText.includes("suspended") ||
        errText.includes("deactivated");

      if (shouldClearCookie) {
        const cookieStore = await cookies();
        cookieStore.delete(INVITE_CONTEXT_COOKIE);
      }
    }

    return mapped;
  }

  const accepted = parsed.data;

  const cookieStore = await cookies();
  cookieStore.delete(INVITE_CONTEXT_COOKIE);

  revalidatePath("/", "layout");
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/staff");
  revalidatePath("/onboarding");

  redirect(
    `/dashboard?joined=${encodeURIComponent(accepted.clinic_slug)}&clinic=${encodeURIComponent(accepted.clinic_id)}`
  );
}

export async function clearPendingInvitationAction() {
  const cookieStore = await cookies();
  cookieStore.delete(INVITE_CONTEXT_COOKIE);
  redirect("/post-auth");
}
