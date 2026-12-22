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
    | "FAILED";
  message?: string;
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

function mapPgError(
  error: { code?: string; message?: string; details?: string },
  fallbackMessage: string
): RbacActionResult<never> {
  const text = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();

  if (text.includes("suspended membership")) {
    return {
      ok: false,
      code: "RESTRICTED_MEMBERSHIP",
      message:
        "This user has a suspended membership in this clinic and cannot be reactivated through an invitation.",
    };
  }

  if (text.includes("inactive membership") || text.includes("deactivated memberships")) {
    return {
      ok: false,
      code: "RESTRICTED_MEMBERSHIP",
      message:
        "This user holds an inactive membership record in this clinic and cannot be invited automatically.",
    };
  }

  if (error.code === "23505" || text.includes("already exists") || text.includes("already belongs")) {
    return {
      ok: false,
      code: "CONFLICT",
      message:
        "An active membership or pending invitation already exists for this email in the clinic.",
    };
  }

  if (error.code === "42501") {
    return {
      ok: false,
      code: "FORBIDDEN",
      message:
        error.message || "You are not authorized to perform this operation.",
    };
  }

  if (error.code === "22023" || error.code === "23514") {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: error.message || "Please verify the submitted values and retry.",
    };
  }

  if (error.code === "P0001" || error.code === "P0002") {
    return {
      ok: false,
      code: "INVALID_STATE",
      message:
        error.message || "The requested operation is not valid for the current state.",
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
  const { data, error } = await context.supabase.rpc(
    "create_clinic_invitation",
    {
      p_clinic_id: context.clinic.id,
      p_email: validation.data.email,
      p_role: validation.data.role,
      p_token_hash: tokenHash,
      p_expires_in_hours: expiryHours,
    }
  );

  const row = data?.[0];
  if (error || !row) {
    return mapPgError(
      error ?? {},
      "Could not create the invitation right now. Please try again."
    );
  }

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

  const { data, error } = await context.supabase.rpc(
    "revoke_clinic_invitation",
    {
      p_invitation_id: input.invitationId,
    }
  );

  const row = data?.[0];
  if (error || !row) {
    return mapPgError(
      error ?? {},
      "Could not revoke the invitation right now."
    );
  }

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
  const { data, error } = await context.supabase.rpc(
    "regenerate_clinic_invitation",
    {
      p_invitation_id: input.invitationId,
      p_new_token_hash: newTokenHash,
      p_expires_in_hours: expiryHours,
    }
  );

  const row = data?.[0];
  if (error || !row) {
    return mapPgError(
      error ?? {},
      "Could not regenerate the invitation right now."
    );
  }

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

  const { data, error } = await context.supabase.rpc(
    "update_clinic_member_role",
    {
      p_membership_id: input.membershipId,
      p_new_role: input.newRole,
    }
  );

  const row = data?.[0];
  if (error || !row) {
    return mapPgError(error ?? {}, "Could not update the staff role.");
  }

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

  const { data, error } = await context.supabase.rpc(
    "update_clinic_member_status",
    {
      p_membership_id: input.membershipId,
      p_new_status: input.newStatus,
    }
  );

  const row = data?.[0];
  if (error || !row) {
    return mapPgError(error ?? {}, "Could not update membership status.");
  }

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

  const { data, error } = await supabase.rpc("accept_clinic_invitation", {
    p_token_hash: tokenHash,
  });

  const accepted = data?.[0];
  if (error || !accepted) {
    const errText = `${error?.message ?? ""} ${error?.details ?? ""}`.toLowerCase();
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

    return mapPgError(
      error ?? {},
      "Unable to accept this invitation right now."
    );
  }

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
