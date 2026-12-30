import type { Enums } from "@doctor-crm/database";

export type ClinicRole = Enums<"clinic_role">;
export type ClinicMemberStatus = Enums<"clinic_member_status">;
export type ClinicDoctorStatus = Enums<"clinic_doctor_status">;
export type InvitationStatus = Enums<"invitation_status">;
export type PatientStatus = Enums<"patient_status">;
export type PatientGender = Enums<"patient_gender">;
export type PatientContactRelation = Enums<"patient_contact_relation">;
export type AppointmentStatus = Enums<"appointment_status">;
export type AppointmentBookingSource = Enums<"appointment_booking_source">;
export type OnlineVerificationMode = Enums<"online_verification_mode">;
export type PatientAccountLinkStatus = Enums<"patient_account_link_status">;
export type PatientAccountLinkRelation = Enums<"patient_account_link_relation">;
export type InvitableClinicRole = "manager" | "doctor" | "receptionist";

export const CLINIC_ROLES: readonly ClinicRole[] = [
  "owner",
  "manager",
  "doctor",
  "receptionist",
] as const;

export const INVITABLE_CLINIC_ROLES: readonly InvitableClinicRole[] = [
  "manager",
  "doctor",
  "receptionist",
] as const;

export const CLINIC_PERMISSIONS = [
  "clinic.view",
  "clinic.settings.update",
  "staff.view",
  "staff.self.view",
  "staff.invite",
  "staff.invitation.view",
  "staff.invitation.revoke",
  "staff.invitation.regenerate",
  "staff.role.update",
  "staff.suspend",
  "staff.reactivate",
  "staff.deactivate",
  "audit.view",
  "subscription.manage",
  "doctors.view",
  "doctors.history.view",
  "doctor_profile.create_self",
  "doctor_profile.edit_own",
  "doctors.associate",
  "doctors.configure",
  "doctors.status.update",
  "appointments.view",
  "appointments.view_own",
  "appointments.create",
  "appointments.cancel",
  "appointments.reschedule",
  "appointments.history.view",
  "appointments.contact.view",
  "patients.view",
  "patients.contact.view",
  "patients.register",
  "patients.edit",
  "patients.archive",
  "patients.restore",
  "patients.history.view",
  "clinical_records.access",
  "schedules.view",
  "schedules.slots.view",
  "schedules.manage",
  "schedules.exceptions.manage",
  "queues.manage",
] as const;

export type ClinicPermission = (typeof CLINIC_PERMISSIONS)[number];

export const PLATFORM_PERMISSIONS = [
  "platform.clinics.view",
  "platform.audit.view",
] as const;

export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

/**
 * Deny-by-default centralized clinic role -> permission matrix.
 * Keep in sync with PostgreSQL RLS policies and private SECURITY DEFINER RPCs.
 */
const ROLE_PERMISSION_MATRIX: Readonly<
  Record<ClinicRole, ReadonlySet<ClinicPermission>>
> = {
  owner: new Set<ClinicPermission>([
    "clinic.view",
    "clinic.settings.update",
    "staff.view",
    "staff.self.view",
    "staff.invite",
    "staff.invitation.view",
    "staff.invitation.revoke",
    "staff.invitation.regenerate",
    "staff.role.update",
    "staff.suspend",
    "staff.reactivate",
    "staff.deactivate",
    "audit.view",
    "subscription.manage",
    "doctors.view",
    "doctors.history.view",
    "doctor_profile.create_self",
    "doctor_profile.edit_own",
    "doctors.associate",
    "doctors.configure",
    "doctors.status.update",
    "appointments.view",
    "appointments.create",
    "appointments.cancel",
    "appointments.reschedule",
    "appointments.history.view",
    "appointments.contact.view",
    "patients.view",
    "patients.contact.view",
    "patients.register",
    "patients.edit",
    "patients.archive",
    "patients.restore",
    "patients.history.view",
    // Clinical records require a separate linked clinical profile in future phases;
    // clinic ownership alone does not grant unrestricted clinical record access.
    "schedules.view",
    "schedules.slots.view",
    "schedules.manage",
    "schedules.exceptions.manage",
    "queues.manage",
  ]),
  manager: new Set<ClinicPermission>([
    "clinic.view",
    "staff.view",
    "staff.self.view",
    "doctors.view",
    "doctors.history.view",
    "appointments.view",
    "appointments.create",
    "appointments.cancel",
    "appointments.reschedule",
    "appointments.history.view",
    "appointments.contact.view",
    "patients.view",
    "patients.contact.view",
    "patients.register",
    "patients.edit",
    "patients.archive",
    "patients.restore",
    "patients.history.view",
    "schedules.view",
    "schedules.slots.view",
    "schedules.manage",
    "schedules.exceptions.manage",
    "queues.manage",
  ]),
  doctor: new Set<ClinicPermission>([
    "clinic.view",
    "staff.self.view",
    "doctors.view",
    "doctor_profile.create_self",
    "doctor_profile.edit_own",
    "appointments.view_own",
    "appointments.history.view",
    "patients.view",
    "clinical_records.access",
    "schedules.view",
    "schedules.slots.view",
    "queues.manage",
  ]),
  receptionist: new Set<ClinicPermission>([
    "clinic.view",
    "staff.self.view",
    "doctors.view",
    "appointments.view",
    "appointments.create",
    "appointments.cancel",
    "appointments.reschedule",
    "appointments.history.view",
    "appointments.contact.view",
    "patients.view",
    "patients.contact.view",
    "patients.register",
    "patients.edit",
    "schedules.view",
    "schedules.slots.view",
    "queues.manage",
  ]),
};

/**
 * Platform administrators are authorized separately via public.platform_admins
 * and explicitly do not receive ordinary clinic modification or patient record access.
 */
const PLATFORM_ADMIN_PERMISSION_SET: ReadonlySet<PlatformPermission> =
  new Set<PlatformPermission>([
    "platform.clinics.view",
    "platform.audit.view",
  ]);

export function hasClinicPermission(
  role: ClinicRole | null | undefined,
  permission: ClinicPermission
): boolean {
  if (!role || !(role in ROLE_PERMISSION_MATRIX)) {
    return false;
  }
  return ROLE_PERMISSION_MATRIX[role].has(permission);
}

export function hasAnyClinicPermission(
  role: ClinicRole | null | undefined,
  permissions: readonly ClinicPermission[]
): boolean {
  return permissions.some((permission) => hasClinicPermission(role, permission));
}

export function getPermissionsForClinicRole(
  role: ClinicRole
): readonly ClinicPermission[] {
  return Array.from(ROLE_PERMISSION_MATRIX[role] ?? []);
}

export function hasPlatformPermission(
  isPlatformAdmin: boolean,
  permission: PlatformPermission
): boolean {
  return isPlatformAdmin && PLATFORM_ADMIN_PERMISSION_SET.has(permission);
}

export function isInvitableClinicRole(
  value: unknown
): value is InvitableClinicRole {
  return (
    typeof value === "string" &&
    (INVITABLE_CLINIC_ROLES as readonly string[]).includes(value)
  );
}

export function isValidClinicRole(value: unknown): value is ClinicRole {
  return (
    typeof value === "string" &&
    (CLINIC_ROLES as readonly string[]).includes(value)
  );
}

export function getClinicRoleLabel(role: ClinicRole): string {
  switch (role) {
    case "owner":
      return "Owner";
    case "manager":
      return "Manager";
    case "doctor":
      return "Doctor";
    case "receptionist":
      return "Receptionist";
  }
}

export function getClinicRoleDescription(role: InvitableClinicRole): string {
  switch (role) {
    case "manager":
      return "Read-only clinic operations & staff directory access; no owner controls.";
    case "doctor":
      return "Practicing clinician workspace access for assigned clinical workflows.";
    case "receptionist":
      return "Front-desk scheduling, booking, and queue operations; no clinical or staff admin access.";
  }
}

export function getMemberStatusLabel(status: ClinicMemberStatus): string {
  switch (status) {
    case "active":
      return "Active";
    case "suspended":
      return "Suspended";
    case "inactive":
      return "Inactive";
  }
}

export function getClinicDoctorStatusLabel(status: ClinicDoctorStatus): string {
  switch (status) {
    case "active":
      return "Active";
    case "suspended":
      return "Suspended";
    case "inactive":
      return "Inactive";
  }
}

export function isPractitionerEligibleRole(role: ClinicRole): boolean {
  return role === "owner" || role === "doctor";
}

export function getPatientStatusLabel(status: PatientStatus): string {
  return status === "archived" ? "Archived" : "Active";
}

export function getPatientGenderLabel(
  gender: PatientGender | null | undefined
): string {
  switch (gender) {
    case "male":
      return "Male";
    case "female":
      return "Female";
    case "other":
      return "Other";
    case "prefer_not_to_say":
      return "Prefer not to say";
    default:
      return "Not specified";
  }
}

export function getPatientContactRelationLabel(
  relation: PatientContactRelation | null | undefined
): string {
  switch (relation) {
    case "parent":
      return "Parent";
    case "spouse":
      return "Spouse";
    case "child":
      return "Child";
    case "sibling":
      return "Sibling";
    case "guardian":
      return "Guardian";
    case "other":
      return "Other";
    default:
      return "Not specified";
  }
}

export function getPatientAccountLinkRelationLabel(
  relation: PatientAccountLinkRelation | null | undefined
): string {
  switch (relation) {
    case "self":
      return "Self";
    case "parent":
      return "Parent";
    case "spouse":
      return "Spouse";
    case "child":
      return "Child";
    case "sibling":
      return "Sibling";
    case "guardian":
      return "Guardian";
    case "other":
      return "Other dependent";
    default:
      return "Self";
  }
}

export function getAppointmentStatusLabel(status: AppointmentStatus): string {
  switch (status) {
    case "scheduled":
      return "Scheduled";
    case "checked_in":
      return "Checked In";
    case "in_progress":
      return "In Progress";
    case "completed":
      return "Completed";
    case "cancelled":
      return "Cancelled";
    case "no_show":
      return "No Show";
  }
}

export function getAppointmentBookingSourceLabel(
  source: AppointmentBookingSource
): string {
  switch (source) {
    case "staff":
      return "Staff Desk";
    case "walk_in":
      return "Walk-In";
    case "online":
      return "Online";
  }
}
