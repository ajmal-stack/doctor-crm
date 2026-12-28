import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@doctor-crm/database";
import { isValidUuid } from "@/lib/rbac/invitations";
import type {
  AppointmentBookingSource,
  AppointmentStatus,
  OnlineVerificationMode,
  PatientAccountLinkRelation,
  PatientGender,
} from "@/lib/rbac/permissions";
import { isRateLimitedError, parseRpcEnvelope } from "@/lib/supabase/rpc-envelope";
import {
  isValidPublicClinicSlug,
  validatePublicSlotsWindow,
} from "./validation";

export interface PublicClinicDoctorCard {
  clinicDoctorId: string;
  professionalName: string;
  specialization: string;
  qualifications: string;
  yearsOfExperience: number | null;
  consultationFee: number;
  appointmentDuration: number;
  scheduleVersion: number;
}

export interface PublicClinicBookingProfile {
  clinicId: string;
  clinicName: string;
  clinicSlug: string;
  city: string | null;
  state: string | null;
  logoUrl: string | null;
  publicBookingDisplayAddress: string | null;
  publicBookingContactPhone: string | null;
  timezone: string;
  currency: string;
  clinicToday: string;
  onlineBookingMinLeadMinutes: number;
  onlineBookingMaxDays: number;
  onlineBookingMaxActivePerUser: number;
  onlineBookingVerificationMode: OnlineVerificationMode;
  doctors: PublicClinicDoctorCard[];
}

export interface PublicAvailableSlotItem {
  slotDate: string;
  slotStartAt: string;
  slotEndAt: string;
  startLocalTime: string;
  endLocalTime: string;
  durationMinutes: number;
  scheduleVersion: number;
  clinicTimezone: string;
  consultationFee: number;
  currency: string;
}

export type PublicReadResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      code: "UNAVAILABLE" | "VALIDATION_ERROR" | "RATE_LIMITED" | "FAILED";
      message: string;
      retryAfterSeconds?: number;
    };

function mapPublicReadFailure<T>(
  error: { message?: string; code?: string; details?: string; hint?: string } | null,
  fallbackMessage: string
): PublicReadResult<T> {
  const parsed = parseRpcEnvelope(null, error);
  if (!parsed.ok && isRateLimitedError(parsed)) {
    const suffix =
      typeof parsed.retryAfterSeconds === "number"
        ? ` Please wait ${parsed.retryAfterSeconds} seconds before trying again.`
        : " Please wait a moment before trying again.";
    return {
      ok: false,
      code: "RATE_LIMITED",
      message: `${parsed.message ?? "Too many booking requests."}${suffix}`.trim(),
      retryAfterSeconds: parsed.retryAfterSeconds,
    };
  }
  const pgCode = error?.code ?? "";
  if (pgCode === "22023") {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: parsed.ok ? fallbackMessage : parsed.message ?? fallbackMessage,
    };
  }
  return {
    ok: false,
    code: "FAILED",
    message: parsed.ok ? fallbackMessage : parsed.message ?? fallbackMessage,
  };
}

export async function loadPublicClinicBookingProfile(
  supabase: SupabaseClient<Database>,
  clinicSlug: string
): Promise<PublicReadResult<PublicClinicBookingProfile>> {
  if (!isValidPublicClinicSlug(clinicSlug)) {
    return {
      ok: false,
      code: "UNAVAILABLE",
      message: "Online appointment booking is currently unavailable for this clinic.",
    };
  }

  const normalizedSlug = clinicSlug.trim().toLowerCase();
  const { data, error } = await supabase.rpc(
    "get_public_clinic_booking_profile",
    {
      p_clinic_slug: normalizedSlug,
    }
  );

  if (error) {
    return mapPublicReadFailure(
      error,
      "Unable to load public booking details right now."
    );
  }

  const row = Array.isArray(data) && data.length > 0 ? data[0] : null;
  if (!row) {
    return {
      ok: false,
      code: "UNAVAILABLE",
      message: "Online appointment booking is currently unavailable for this clinic.",
    };
  }

  const rawDoctors = Array.isArray(row.doctors) ? row.doctors : [];
  const doctors: PublicClinicDoctorCard[] = rawDoctors
    .filter(
      (item): item is { [key: string]: Json | undefined } =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item)
    )
    .map((item) => ({
      clinicDoctorId: String(item.clinic_doctor_id ?? ""),
      professionalName: String(item.professional_name ?? "Clinic Doctor"),
      specialization: String(item.specialization ?? ""),
      qualifications: String(item.qualifications ?? ""),
      yearsOfExperience:
        item.years_of_experience === null ||
        item.years_of_experience === undefined
          ? null
          : Number(item.years_of_experience),
      consultationFee: Number(item.consultation_fee ?? 0),
      appointmentDuration: Number(item.appointment_duration ?? 15),
      scheduleVersion: Number(item.schedule_version ?? 1),
    }))
    .filter((d) => isValidUuid(d.clinicDoctorId));

  return {
    ok: true,
    data: {
      clinicId: row.clinic_id,
      clinicName: row.clinic_name,
      clinicSlug: row.clinic_slug,
      city: row.city,
      state: row.state,
      logoUrl: row.logo_url,
      publicBookingDisplayAddress: row.public_booking_display_address,
      publicBookingContactPhone: row.public_booking_contact_phone,
      timezone: row.timezone,
      currency: row.currency,
      clinicToday: row.clinic_today,
      onlineBookingMinLeadMinutes: Number(row.online_booking_min_lead_minutes),
      onlineBookingMaxDays: Number(row.online_booking_max_days),
      onlineBookingMaxActivePerUser: Number(
        row.online_booking_max_active_per_user
      ),
      onlineBookingVerificationMode: row.online_booking_verification_mode,
      doctors,
    },
  };
}

export async function loadPublicDoctorAvailableSlots(
  supabase: SupabaseClient<Database>,
  params: {
    clinicSlug: string;
    clinicDoctorId: string;
    clinicToday: string;
    maxDays: number;
    startDate: string;
    endDate: string;
  }
): Promise<PublicReadResult<PublicAvailableSlotItem[]>> {
  if (!isValidPublicClinicSlug(params.clinicSlug) || !isValidUuid(params.clinicDoctorId)) {
    return {
      ok: false,
      code: "UNAVAILABLE",
      message: "Selected doctor is unavailable for online booking.",
    };
  }

  const windowCheck = validatePublicSlotsWindow({
    clinicToday: params.clinicToday,
    maxDays: params.maxDays,
    startDate: params.startDate,
    endDate: params.endDate,
  });

  if (!windowCheck.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: windowCheck.message,
    };
  }

  const { data, error } = await supabase.rpc("get_public_doctor_available_slots", {
    p_clinic_slug: params.clinicSlug.trim().toLowerCase(),
    p_clinic_doctor_id: params.clinicDoctorId,
    p_start_date: windowCheck.startDate,
    p_end_date: windowCheck.endDate,
  });

  if (error) {
    return mapPublicReadFailure(
      error,
      "Unable to load available consultation slots."
    );
  }

  const rows = Array.isArray(data) ? data : [];
  return {
    ok: true,
    data: rows.map((row) => ({
      slotDate: row.slot_date,
      slotStartAt: row.slot_start_at,
      slotEndAt: row.slot_end_at,
      startLocalTime: row.start_local_time,
      endLocalTime: row.end_local_time,
      durationMinutes: Number(row.duration_minutes),
      scheduleVersion: Number(row.schedule_version),
      clinicTimezone: row.clinic_timezone,
      consultationFee: Number(row.consultation_fee),
      currency: row.currency,
    })),
  };
}

export interface OnlineLinkedPatientItem {
  linkId: string;
  patientId: string;
  patientCode: string;
  fullName: string;
  relationshipLabel: PatientAccountLinkRelation;
  gender: PatientGender | null;
  dateOfBirth: string | null;
  approximateBirthYear: number | null;
  phone: string | null;
  linkedAt: string;
  activeUpcomingCount: number;
  maxActivePerUser: number;
  hasActiveSelfLink: boolean;
}

export interface OnlineAppointmentConfirmationDetail {
  id: string;
  clinicId: string;
  clinicName: string;
  clinicSlug: string;
  clinicCity: string | null;
  clinicState: string | null;
  publicBookingDisplayAddress: string | null;
  publicBookingContactPhone: string | null;
  appointmentCode: string;
  appointmentDate: string;
  startAt: string;
  endAt: string;
  appointmentDurationMinutes: number;
  consultationFee: number;
  currency: string;
  timezone: string;
  status: AppointmentStatus;
  bookingSource: AppointmentBookingSource;
  patientCode: string;
  patientFullName: string;
  relationshipLabel: PatientAccountLinkRelation;
  doctorProfessionalName: string;
  doctorSpecialization: string;
  doctorQualifications: string;
  createdAt: string;
}

export async function loadMyOnlineBookingPatients(
  supabase: SupabaseClient<Database>,
  clinicId: string
): Promise<
  | {
      ok: true;
      data: {
        patients: OnlineLinkedPatientItem[];
        activeUpcomingCount: number;
        maxActivePerUser: number;
        hasActiveSelfLink: boolean;
      };
    }
  | {
      ok: false;
      code: "REAUTH_REQUIRED" | "RATE_LIMITED" | "UNAVAILABLE" | "FAILED";
      message: string;
      retryAfterSeconds?: number;
    }
> {
  if (!isValidUuid(clinicId)) {
    return {
      ok: false,
      code: "UNAVAILABLE",
      message: "Clinic identifier is invalid.",
    };
  }

  const { data, error } = await supabase.rpc("get_my_online_booking_patients", {
    p_clinic_id: clinicId,
  });

  if (error) {
    const parsed = parseRpcEnvelope(null, error);
    if (!parsed.ok && isRateLimitedError(parsed)) {
      return {
        ok: false,
        code: "RATE_LIMITED",
        message:
          parsed.message ??
          "Too many linked patient requests. Please wait before trying again.",
        retryAfterSeconds: parsed.retryAfterSeconds,
      };
    }
    const msg = error.message ?? "";
    if (
      msg.toLowerCase().includes("fresh email code") ||
      msg.toLowerCase().includes("verification session") ||
      msg.toLowerCase().includes("verified email") ||
      error.code === "42501"
    ) {
      return {
        ok: false,
        code: "REAUTH_REQUIRED",
        message:
          "Please verify a fresh 6-digit email code for this session to load saved profiles and book.",
      };
    }
    return {
      ok: false,
      code: "FAILED",
      message: "Unable to load your saved clinic patient profiles.",
    };
  }

  const rows = Array.isArray(data) ? data : [];
  const first = rows[0];
  return {
    ok: true,
    data: {
      patients: rows.map((row) => ({
        linkId: row.link_id,
        patientId: row.patient_id,
        patientCode: row.patient_code,
        fullName: row.full_name,
        relationshipLabel: row.relationship_label,
        gender: row.gender,
        dateOfBirth: row.date_of_birth,
        approximateBirthYear: row.approximate_birth_year,
        phone: row.phone,
        linkedAt: row.linked_at,
        activeUpcomingCount: Number(row.active_upcoming_count ?? 0),
        maxActivePerUser: Number(row.max_active_per_user ?? 3),
        hasActiveSelfLink: Boolean(row.has_active_self_link),
      })),
      activeUpcomingCount: Number(first?.active_upcoming_count ?? 0),
      maxActivePerUser: Number(first?.max_active_per_user ?? 3),
      hasActiveSelfLink: Boolean(first?.has_active_self_link),
    },
  };
}

export async function loadMyOnlineAppointmentDetails(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  appointmentId: string
): Promise<
  | { ok: true; data: OnlineAppointmentConfirmationDetail }
  | {
      ok: false;
      code: "NOT_FOUND" | "RATE_LIMITED" | "FAILED";
      message: string;
      retryAfterSeconds?: number;
    }
> {
  if (!isValidUuid(clinicId) || !isValidUuid(appointmentId)) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Appointment confirmation could not be loaded.",
    };
  }

  const { data, error } = await supabase.rpc(
    "get_my_online_appointment_details",
    {
      p_clinic_id: clinicId,
      p_appointment_id: appointmentId,
    }
  );

  if (error) {
    const parsed = parseRpcEnvelope(null, error);
    if (!parsed.ok && isRateLimitedError(parsed)) {
      return {
        ok: false,
        code: "RATE_LIMITED",
        message:
          parsed.message ??
          "Too many confirmation requests. Please wait before trying again.",
        retryAfterSeconds: parsed.retryAfterSeconds,
      };
    }
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Appointment confirmation is unavailable for this account.",
    };
  }

  const row = Array.isArray(data) && data.length > 0 ? data[0] : null;
  if (!row) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Appointment confirmation is unavailable for this account.",
    };
  }

  return {
    ok: true,
    data: {
      id: row.id,
      clinicId: row.clinic_id,
      clinicName: row.clinic_name,
      clinicSlug: row.clinic_slug,
      clinicCity: row.clinic_city,
      clinicState: row.clinic_state,
      publicBookingDisplayAddress: row.public_booking_display_address,
      publicBookingContactPhone: row.public_booking_contact_phone,
      appointmentCode: row.appointment_code,
      appointmentDate: row.appointment_date,
      startAt: row.start_at,
      endAt: row.end_at,
      appointmentDurationMinutes: Number(row.appointment_duration_minutes),
      consultationFee: Number(row.consultation_fee),
      currency: row.currency,
      timezone: row.timezone,
      status: row.status,
      bookingSource: row.booking_source,
      patientCode: row.patient_code,
      patientFullName: row.patient_full_name,
      relationshipLabel: row.relationship_label,
      doctorProfessionalName: row.doctor_professional_name,
      doctorSpecialization: row.doctor_specialization,
      doctorQualifications: row.doctor_qualifications,
      createdAt: row.created_at,
    },
  };
}

export async function loadOnlineBookingLaunchStatus(
  supabase: SupabaseClient<Database>
): Promise<boolean> {
  const { data, error } = await supabase.rpc("get_online_booking_launch_status");
  if (error || !Array.isArray(data) || data.length === 0) {
    return false;
  }
  return Boolean(data[0]?.global_launch_enabled);
}

export async function loadMyOnlineAppointmentDetailsBySlug(
  supabase: SupabaseClient<Database>,
  clinicSlug: string,
  appointmentId: string
): Promise<
  | { ok: true; data: OnlineAppointmentConfirmationDetail }
  | {
      ok: false;
      code: "NOT_FOUND" | "RATE_LIMITED" | "FAILED";
      message: string;
      retryAfterSeconds?: number;
    }
> {
  if (!isValidPublicClinicSlug(clinicSlug) || !isValidUuid(appointmentId)) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Appointment confirmation could not be loaded.",
    };
  }

  const { data, error } = await supabase.rpc(
    "get_my_online_appointment_details_by_slug",
    {
      p_clinic_slug: clinicSlug.trim().toLowerCase(),
      p_appointment_id: appointmentId,
    }
  );

  if (error) {
    const parsed = parseRpcEnvelope(null, error);
    if (!parsed.ok && isRateLimitedError(parsed)) {
      return {
        ok: false,
        code: "RATE_LIMITED",
        message:
          parsed.message ??
          "Too many confirmation requests. Please wait before trying again.",
        retryAfterSeconds: parsed.retryAfterSeconds,
      };
    }
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Appointment confirmation is unavailable for this account.",
    };
  }

  const row = Array.isArray(data) && data.length > 0 ? data[0] : null;
  if (!row) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Appointment confirmation is unavailable for this account.",
    };
  }

  return {
    ok: true,
    data: {
      id: row.id,
      clinicId: row.clinic_id,
      clinicName: row.clinic_name,
      clinicSlug: row.clinic_slug,
      clinicCity: row.clinic_city,
      clinicState: row.clinic_state,
      publicBookingDisplayAddress: row.public_booking_display_address,
      publicBookingContactPhone: row.public_booking_contact_phone,
      appointmentCode: row.appointment_code,
      appointmentDate: row.appointment_date,
      startAt: row.start_at,
      endAt: row.end_at,
      appointmentDurationMinutes: Number(row.appointment_duration_minutes),
      consultationFee: Number(row.consultation_fee),
      currency: row.currency,
      timezone: row.timezone,
      status: row.status,
      bookingSource: row.booking_source,
      patientCode: row.patient_code,
      patientFullName: row.patient_full_name,
      relationshipLabel: row.relationship_label,
      doctorProfessionalName: row.doctor_professional_name,
      doctorSpecialization: row.doctor_specialization,
      doctorQualifications: row.doctor_qualifications,
      createdAt: row.created_at,
    },
  };
}
