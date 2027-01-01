import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import {
  type PendingInvitationRow,
  StaffManagementView,
  type StaffDirectoryRow,
} from "@/components/rbac/staff-management-view";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import {
  getConfiguredInvitationExpiryHours,
  isValidUuid,
} from "@/lib/rbac/invitations";
import { hasClinicPermission } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Staff Management | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function StaffManagementPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clinicParam = getSingleParam(params.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicPermission(
    "staff.view",
    "/dashboard/staff",
    requestedClinicId
  );

  const { supabase, user, memberships, clinic, role } = authResult.context;
  const profile = await loadUserProfileRecord(supabase, user);

  if (!authResult.authorized) {
    return (
      <DashboardShell
        clinicId={clinic.id}
        clinicName={clinic.name}
        clinicSlug={clinic.slug}
        currentRole={role}
        memberships={memberships}
        userFullName={profile.fullName}
        userEmail={user.email ?? null}
        userAvatarUrl={profile.avatarUrl}
      >
        <AccessDeniedState
          embedded
          clinicId={clinic.id}
          clinicName={clinic.name}
          role={role}
          requiredAccessLabel="Clinic Owner (full management) or Clinic Manager (read-only directory)"
        />
      </DashboardShell>
    );
  }

  const { data: directoryRows } = await supabase.rpc(
    "get_clinic_staff_directory",
    {
      p_clinic_id: clinic.id,
    }
  );

  const directory: StaffDirectoryRow[] = (directoryRows ?? []).map((row) => ({
    membershipId: row.membership_id,
    clinicId: row.clinic_id,
    userId: row.user_id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    avatarUrl: row.avatar_url,
    role: row.role,
    status: row.status,
    joinedAt: row.joined_at,
    updatedAt: row.updated_at,
  }));

  let invitations: PendingInvitationRow[] = [];
  if (hasClinicPermission(role, "staff.invitation.view")) {
    const { data: inviteRows } = await supabase
      .from("clinic_invitations")
      .select(
        "id, clinic_id, email, role, status, expires_at, created_at, revoked_at, accepted_at"
      )
      .eq("clinic_id", clinic.id)
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    invitations = (inviteRows ?? []).map((row) => ({
      id: row.id,
      clinicId: row.clinic_id,
      email: row.email,
      role: row.role,
      status: row.status,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
      acceptedAt: row.accepted_at,
    }));
  }

  return (
    <DashboardShell
      clinicId={clinic.id}
      clinicName={clinic.name}
      clinicSlug={clinic.slug}
      currentRole={role}
      memberships={memberships}
      userFullName={profile.fullName}
      userEmail={user.email ?? null}
      userAvatarUrl={profile.avatarUrl}
    >
      <StaffManagementView
        key={clinic.id}
        clinic={clinic}
        currentUserId={user.id}
        currentRole={role}
        directory={directory}
        invitations={invitations}
        defaultExpiryHours={getConfiguredInvitationExpiryHours()}
      />
    </DashboardShell>
  );
}
