import type { Tables } from "@doctor-crm/database";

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

export function selectActiveMembership(
  memberships: ClinicMembershipSummary[],
  clinicId?: string | null
): ClinicMembershipSummary | null {
  if (memberships.length === 0) {
    return null;
  }
  if (!clinicId) {
    return memberships[0] ?? null;
  }
  return memberships.find((m) => m.clinic_id === clinicId) ?? null;
}
