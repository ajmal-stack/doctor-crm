import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@doctor-crm/database";
import { isValidUuid } from "@/lib/rbac/invitations";
import type {
  ClinicDoctorStatus,
  ClinicMemberStatus,
  ClinicRole,
} from "@/lib/rbac/permissions";

export interface OwnDoctorProfileRecord {
  id: string;
  professionalName: string;
  specialization: string;
  qualifications: string;
  registrationNumber: string | null;
  registrationCouncil: string | null;
  yearsOfExperience: number | null;
  bio: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AssociableClinicDoctorRecord {
  clinicMemberId: string;
  memberRole: ClinicRole;
  professionalName: string;
  specialization: string;
  qualifications: string;
}

export interface ClinicDoctorDirectoryItem {
  clinicDoctorId: string;
  clinicId: string;
  isOwnProfile: boolean;
  memberRole: ClinicRole;
  memberStatus: ClinicMemberStatus;
  doctorStatus: ClinicDoctorStatus;
  professionalName: string;
  specialization: string;
  qualifications: string;
  registrationNumber: string | null;
  registrationCouncil: string | null;
  yearsOfExperience: number | null;
  bio: string | null;
  avatarUrl: string | null;
  consultationFee: number;
  appointmentDuration: number;
  scheduleVersion: number;
  currency: string;
  onlineBookingEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

function mapClinicDoctorRow(
  row: Database["public"]["Functions"]["get_clinic_doctors"]["Returns"][number]
): ClinicDoctorDirectoryItem {
  return {
    clinicDoctorId: row.clinic_doctor_id,
    clinicId: row.clinic_id,
    isOwnProfile: row.is_own_profile,
    memberRole: row.member_role,
    memberStatus: row.member_status,
    doctorStatus: row.doctor_status,
    professionalName: row.professional_name,
    specialization: row.specialization,
    qualifications: row.qualifications,
    registrationNumber: row.registration_number,
    registrationCouncil: row.registration_council,
    yearsOfExperience: row.years_of_experience,
    bio: row.bio,
    avatarUrl: row.avatar_url,
    consultationFee: Number(row.consultation_fee),
    appointmentDuration: row.appointment_duration,
    scheduleVersion: row.schedule_version,
    currency: row.currency,
    onlineBookingEnabled: row.online_booking_enabled,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function loadOwnDoctorProfile(
  supabase: SupabaseClient<Database>
): Promise<OwnDoctorProfileRecord | null> {
  const { data, error } = await supabase.rpc("get_own_doctor_profile");
  if (error || !data || data.length === 0) {
    return null;
  }
  const row = data[0];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    professionalName: row.professional_name,
    specialization: row.specialization,
    qualifications: row.qualifications,
    registrationNumber: row.registration_number,
    registrationCouncil: row.registration_council,
    yearsOfExperience: row.years_of_experience,
    bio: row.bio,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function loadClinicDoctors(
  supabase: SupabaseClient<Database>,
  clinicId: string
): Promise<ClinicDoctorDirectoryItem[]> {
  if (!isValidUuid(clinicId)) {
    return [];
  }
  const { data, error } = await supabase.rpc("get_clinic_doctors", {
    p_clinic_id: clinicId,
  });
  if (error || !data) {
    return [];
  }
  return data.map(mapClinicDoctorRow);
}

export async function loadClinicDoctorDetails(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  clinicDoctorId: string
): Promise<ClinicDoctorDirectoryItem | null> {
  if (!isValidUuid(clinicId) || !isValidUuid(clinicDoctorId)) {
    return null;
  }
  const { data, error } = await supabase.rpc("get_clinic_doctor_details", {
    p_clinic_id: clinicId,
    p_clinic_doctor_id: clinicDoctorId,
  });
  if (error || !data || data.length === 0) {
    return null;
  }
  const row = data[0];
  return row ? mapClinicDoctorRow(row) : null;
}

export async function loadAssociableClinicDoctors(
  supabase: SupabaseClient<Database>,
  clinicId: string
): Promise<AssociableClinicDoctorRecord[]> {
  if (!isValidUuid(clinicId)) {
    return [];
  }
  const { data, error } = await supabase.rpc("get_associable_clinic_doctors", {
    p_clinic_id: clinicId,
  });
  if (error || !data) {
    return [];
  }
  return data.map((row) => ({
    clinicMemberId: row.clinic_member_id,
    memberRole: row.member_role,
    professionalName: row.professional_name,
    specialization: row.specialization,
    qualifications: row.qualifications,
  }));
}
