import type { Tables } from "@doctor-crm/database";

export type ClinicSettingsSummary = Pick<
  Tables<"clinic_settings">,
  | "clinic_id"
  | "timezone"
  | "currency"
  | "appointment_duration"
  | "online_booking_enabled"
  | "online_booking_min_lead_minutes"
  | "online_booking_max_days"
  | "online_booking_max_active_per_user"
  | "online_booking_verification_mode"
  | "public_booking_display_address"
  | "public_booking_contact_phone"
  | "allow_patient_self_cancellation"
  | "allow_patient_self_rescheduling"
  | "patient_cancellation_cutoff_minutes"
  | "patient_reschedule_cutoff_minutes"
  | "max_patient_reschedules_per_appointment"
  | "policy_version"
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
  status: "active" | "restricted" | "none" | "patient_only";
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
