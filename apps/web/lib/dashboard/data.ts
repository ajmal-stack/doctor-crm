import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "@doctor-crm/database";
import type { ClinicSummary } from "@/lib/auth/clinic-context";
import {
  type ClinicRole,
  hasAnyClinicPermission,
  hasClinicPermission,
} from "@/lib/rbac/permissions";

export interface UserProfileRecord {
  id: string;
  fullName: string;
  phone: string | null;
  avatarUrl: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface OverviewMetrics {
  activeStaffCount: number | null;
  pendingInvitationsCount: number | null;
  appointmentsTodayCount: number | null;
  appointmentsScheduledTodayCount: number | null;
  appointmentsCheckedInTodayCount: number | null;
  appointmentsInProgressTodayCount: number | null;
  appointmentsCompletedTodayCount: number | null;
  appointmentsCancelledTodayCount: number | null;
  appointmentsNoShowTodayCount: number | null;
  appointmentsUpcoming7DaysCount: number | null;
  appointmentsScope: "clinic" | "own" | null;
}

export interface SetupChecklistItem {
  key: string;
  label: string;
  completed: boolean;
  detail: string;
}

export interface SetupProgressSummary {
  items: SetupChecklistItem[];
  completedCount: number;
  totalCount: number;
  percentage: number;
}

export async function loadUserProfileRecord(
  supabase: SupabaseClient<Database>,
  user: User
): Promise<UserProfileRecord> {
  const { data: profile } = await supabase
    .from("profiles")
    .select("id, full_name, phone, avatar_url, created_at, updated_at")
    .eq("id", user.id)
    .maybeSingle();

  const metadataName =
    typeof user.user_metadata?.full_name === "string"
      ? user.user_metadata.full_name.trim()
      : "";

  const fallbackName =
    metadataName || user.email?.split("@")[0] || "Account Member";

  return {
    id: user.id,
    fullName: profile?.full_name?.trim() || fallbackName,
    phone: profile?.phone ?? null,
    avatarUrl: profile?.avatar_url ?? null,
    createdAt: profile?.created_at ?? null,
    updatedAt: profile?.updated_at ?? null,
  };
}

export async function loadAuthorizedOverviewMetrics(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  role: ClinicRole
): Promise<OverviewMetrics> {
  const canViewStaff = hasClinicPermission(role, "staff.view");
  const canViewInvitations = hasClinicPermission(role, "staff.invitation.view");
  const canViewAppointments = hasAnyClinicPermission(role, [
    "appointments.view",
    "appointments.view_own",
  ]);

  const [staffResult, invitesResult, appointmentsResult] = await Promise.all([
    canViewStaff
      ? supabase
          .from("clinic_members")
          .select("id", { count: "exact", head: true })
          .eq("clinic_id", clinicId)
          .eq("status", "active")
      : Promise.resolve({ count: null, error: null }),
    canViewInvitations
      ? supabase
          .from("clinic_invitations")
          .select("id", { count: "exact", head: true })
          .eq("clinic_id", clinicId)
          .eq("status", "pending")
          .gt("expires_at", new Date().toISOString())
      : Promise.resolve({ count: null, error: null }),
    canViewAppointments
      ? supabase.rpc("get_clinic_appointment_operational_summary_v2", {
          p_clinic_id: clinicId,
        })
      : Promise.resolve({ data: null, error: null }),
  ]);

  const summaryRow =
    canViewAppointments &&
    !appointmentsResult.error &&
    Array.isArray(appointmentsResult.data) &&
    appointmentsResult.data.length > 0
      ? appointmentsResult.data[0]
      : null;

  return {
    activeStaffCount:
      canViewStaff && !staffResult.error && typeof staffResult.count === "number"
        ? staffResult.count
        : null,
    pendingInvitationsCount:
      canViewInvitations &&
      !invitesResult.error &&
      typeof invitesResult.count === "number"
        ? invitesResult.count
        : null,
    appointmentsTodayCount: summaryRow ? summaryRow.today_total : null,
    appointmentsScheduledTodayCount: summaryRow
      ? summaryRow.today_scheduled
      : null,
    appointmentsCheckedInTodayCount: summaryRow
      ? summaryRow.today_checked_in
      : null,
    appointmentsInProgressTodayCount: summaryRow
      ? summaryRow.today_in_progress
      : null,
    appointmentsCompletedTodayCount: summaryRow
      ? summaryRow.today_completed
      : null,
    appointmentsCancelledTodayCount: summaryRow
      ? summaryRow.today_cancelled
      : null,
    appointmentsNoShowTodayCount: summaryRow
      ? summaryRow.today_no_show
      : null,
    appointmentsUpcoming7DaysCount: summaryRow
      ? summaryRow.upcoming_7_days_scheduled
      : null,
    appointmentsScope:
      summaryRow?.scope === "own"
        ? "own"
        : summaryRow?.scope === "clinic"
          ? "clinic"
          : null,
  };
}

export function buildClinicSetupProgress(
  clinic: ClinicSummary
): SetupProgressSummary {
  const hasAddress = Boolean(
    clinic.address?.trim() ||
      clinic.city?.trim() ||
      clinic.state?.trim() ||
      clinic.pincode?.trim()
  );

  const settings = clinic.clinic_settings;
  const hasSettings = Boolean(
    settings &&
      settings.appointment_duration > 0 &&
      settings.timezone &&
      settings.currency
  );

  const items: SetupChecklistItem[] = [
    {
      key: "workspace",
      label: "Clinic workspace identity",
      completed: Boolean(clinic.name && clinic.slug),
      detail: `/${clinic.slug} registered`,
    },
    {
      key: "contact",
      label: "Primary contact phone",
      completed: Boolean(clinic.phone?.trim()),
      detail: clinic.phone?.trim()
        ? "Verified clinic contact recorded"
        : "Not added during onboarding",
    },
    {
      key: "location",
      label: "Clinic address & location",
      completed: hasAddress,
      detail: hasAddress
        ? [clinic.city, clinic.state].filter(Boolean).join(", ") ||
          "Address configured"
        : "Optional location details not yet added",
    },
    {
      key: "preferences",
      label: "Scheduling & locale defaults",
      completed: hasSettings,
      detail: settings
        ? `${settings.appointment_duration} min slots · ${settings.timezone} · ${settings.currency}`
        : "Default clinic preferences pending",
    },
  ];

  const completedCount = items.filter((item) => item.completed).length;
  const totalCount = items.length;
  const percentage = Math.round((completedCount / totalCount) * 100);

  return {
    items,
    completedCount,
    totalCount,
    percentage,
  };
}
