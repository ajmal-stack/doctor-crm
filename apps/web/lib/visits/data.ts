import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@doctor-crm/database";
import { isValidUuid } from "@/lib/rbac/invitations";
import {
  type AppointmentBookingSource,
  type AppointmentStatus,
  type ClinicRole,
  type DiagnosisCertainty,
  type DiagnosisType,
  type InvestigationCategory,
  type InvestigationUrgency,
  isPractitionerEligibleRole,
  type PatientBloodGroup,
  type PatientGender,
  type PatientStatus,
  type PrescriptionStatus,
  type VisitStatus,
} from "@/lib/rbac/permissions";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import type {
  AmendmentCorrectionType,
  AmendmentTargetSection,
  MedicationRoute,
} from "./validation";

export interface AppointmentVisitStub {
  hasVisit: boolean;
  visitId: string | null;
  visitCode: string | null;
  visitStatus: VisitStatus | null;
  visitStartedAt: string | null;
  visitFinalizedAt: string | null;
  canStartConsultation: boolean;
  canOpenClinicalWorkspace: boolean;
  clinicToday: string;
}

export interface VisitVitalRecord {
  id: string;
  recordedAt: string;
  recordedByName: string | null;
  bpSystolicMmhg: number | null;
  bpDiastolicMmhg: number | null;
  pulseBpm: number | null;
  respiratoryRate: number | null;
  temperatureC: number | null;
  spo2Pct: number | null;
  weightKg: number | null;
  heightCm: number | null;
  bmiKgM2: number | null;
  notes: string | null;
  isVoided: boolean;
  voidReason: string | null;
  voidedAt: string | null;
  voidedByName: string | null;
}

export interface VisitDiagnosisRecord {
  id: string;
  sortOrder: number;
  diagnosisType: DiagnosisType;
  certainty: DiagnosisCertainty;
  diagnosisText: string;
  clinicalNotes: string | null;
}

export interface VisitPrescriptionItemRecord {
  id: string;
  sortOrder: number;
  medicineName: string;
  strength: string | null;
  dosage: string;
  route: MedicationRoute;
  frequency: string;
  durationText: string;
  durationDays: number | null;
  quantityText: string | null;
  specialInstructions: string | null;
}

export interface VisitPrescriptionRecord {
  id: string;
  prescriptionCode: string | null;
  status: PrescriptionStatus;
  supersedesPrescriptionId: string | null;
  prescriberNameSnapshot: string;
  prescriberQualificationsSnapshot: string | null;
  prescriberSpecializationSnapshot: string | null;
  prescriberRegNumberSnapshot: string | null;
  prescriberRegCouncilSnapshot: string | null;
  prescriberRegVerified: boolean;
  clinicNameSnapshot: string;
  clinicAddressSnapshot: string | null;
  clinicPhoneSnapshot: string | null;
  generalInstructions: string | null;
  issuedAt: string | null;
  supersededAt: string | null;
  supersededReason: string | null;
  items: VisitPrescriptionItemRecord[];
}

export interface VisitInvestigationRecord {
  id: string;
  sortOrder: number;
  category: InvestigationCategory;
  testName: string;
  clinicalIndication: string | null;
  urgency: InvestigationUrgency;
  specialInstructions: string | null;
}

export interface VisitAmendmentRecord {
  id: string;
  amendmentNumber: number;
  targetSection: AmendmentTargetSection;
  correctionType: AmendmentCorrectionType;
  reasonText: string;
  amendmentText: string;
  newPrescriptionId: string | null;
  newPrescriptionCode: string | null;
  amendedByNameSnapshot: string;
  amendedAt: string;
}

export interface PriorClinicalReference {
  visitCode: string;
  visitDate: string;
  confirmedAllergies: string | null;
  confirmedMedicalHistory: string | null;
  bloodGroup: PatientBloodGroup | null;
  doctorName: string | null;
}

export interface PatientVisitBundle {
  visit: {
    id: string;
    clinicId: string;
    clinicName: string;
    appointmentId: string;
    visitCode: string;
    status: VisitStatus;
    version: number;
    visitDate: string;
    timezone: string;
    startedAt: string;
    finalizedAt: string | null;
    finalizingDoctorNameSnapshot: string | null;
    finalizingDoctorQualificationsSnapshot: string | null;
    finalizingDoctorSpecializationSnapshot: string | null;
    finalizingDoctorRegNumberSnapshot: string | null;
    finalizingDoctorRegCouncilSnapshot: string | null;
    finalizingDoctorRegVerified: boolean;
    amendmentCount: number;
    lastAmendedAt: string | null;
    updatedAt: string;
    isTreatingPractitioner: boolean;
    chiefComplaints: string | null;
    historyOfPresentIllness: string | null;
    reportedMedicalHistory: string | null;
    reportedAllergies: string | null;
    confirmedMedicalHistory: string | null;
    confirmedAllergies: string | null;
    bloodGroup: PatientBloodGroup | null;
    clinicalExamination: string | null;
    clinicalAssessment: string | null;
    treatmentPlan: string | null;
    followUpInstructions: string | null;
    recommendedFollowUpDate: string | null;
  };
  appointment: {
    id: string;
    appointmentCode: string;
    status: AppointmentStatus;
    version: number;
    appointmentDate: string;
    startAt: string;
    endAt: string;
    appointmentDurationMinutes: number;
    bookingSource: AppointmentBookingSource;
  };
  patient: {
    id: string;
    patientCode: string;
    fullName: string;
    gender: PatientGender | null;
    dateOfBirth: string | null;
    approximateBirthYear: number | null;
    status: PatientStatus;
  };
  doctor: {
    clinicDoctorId: string;
    doctorProfileId: string;
    professionalName: string;
    specialization: string;
    qualifications: string;
    registrationNumber: string | null;
    registrationCouncil: string | null;
    registrationVerified: boolean;
  };
  priorClinicalReference: PriorClinicalReference | null;
  vitals: VisitVitalRecord[];
  diagnoses: VisitDiagnosisRecord[];
  prescriptions: VisitPrescriptionRecord[];
  investigations: VisitInvestigationRecord[];
  amendments: VisitAmendmentRecord[];
}

export interface PatientVisitHistoryRow {
  visitId: string;
  clinicId: string;
  appointmentId: string;
  appointmentCode: string;
  visitCode: string;
  visitStatus: VisitStatus;
  visitDate: string;
  timezone: string;
  startedAt: string;
  finalizedAt: string | null;
  clinicDoctorId: string;
  doctorName: string;
  doctorSpecialization: string;
  isOwnVisit: boolean;
  chiefComplaints: string | null;
  confirmedAllergies: string | null;
  bloodGroup: PatientBloodGroup | null;
  primaryDiagnosis: string | null;
  diagnosesSummary: string[];
  activePrescriptionId: string | null;
  activePrescriptionCode: string | null;
  prescriptionItemsCount: number;
  investigationsCount: number;
  recommendedFollowUpDate: string | null;
  amendmentCount: number;
}

export interface VisitHistoryKeysetCursor {
  startedAt: string;
  visitId: string;
}

export interface PatientVisitHistoryPage {
  rows: PatientVisitHistoryRow[];
  hasMore: boolean;
  nextCursor: VisitHistoryKeysetCursor | null;
}

export interface PrintablePrescriptionData {
  id: string;
  clinicId: string;
  visitId: string;
  visitCode: string;
  visitDate: string;
  timezone: string;
  prescriptionCode: string;
  status: PrescriptionStatus;
  issuedAt: string;
  supersededAt: string | null;
  supersededReason: string | null;
  supersedesPrescriptionId: string | null;
  supersedesPrescriptionCode: string | null;
  replacedByPrescriptionId: string | null;
  replacedByPrescriptionCode: string | null;
  clinicNameSnapshot: string;
  clinicAddressSnapshot: string | null;
  clinicPhoneSnapshot: string | null;
  prescriberNameSnapshot: string;
  prescriberQualificationsSnapshot: string | null;
  prescriberSpecializationSnapshot: string | null;
  prescriberRegNumberSnapshot: string | null;
  prescriberRegCouncilSnapshot: string | null;
  prescriberRegVerified: boolean;
  digitalSignatureApplied: boolean;
  generalInstructions: string | null;
  confirmedAllergies: string | null;
  followUpInstructions: string | null;
  recommendedFollowUpDate: string | null;
  patient: {
    id: string;
    patientCode: string;
    fullName: string;
    gender: PatientGender | null;
    dateOfBirth: string | null;
    approximateBirthYear: number | null;
  };
  items: VisitPrescriptionItemRecord[];
}

export type VisitReadResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      code:
        | "UNAUTHENTICATED"
        | "FORBIDDEN"
        | "FEATURE_DISABLED"
        | "NOT_FOUND"
        | "INVALID_STATE"
        | "RATE_LIMITED"
        | "VALIDATION_ERROR"
        | "FAILED";
      message: string;
      retryAfterSeconds?: number;
    };

function mapVisitEnvelopeReadError<T>(
  parsed: ParsedRpcError,
  fallbackMessage: string
): VisitReadResult<T> {
  if (isRateLimitedError(parsed)) {
    return {
      ok: false,
      code: "RATE_LIMITED",
      message:
        parsed.message ??
        "Too many clinical record requests. Please wait before trying again.",
      retryAfterSeconds: parsed.retryAfterSeconds,
    };
  }
  switch (parsed.code) {
    case "UNAUTHENTICATED":
      return {
        ok: false,
        code: "UNAUTHENTICATED",
        message: parsed.message ?? "Your session has expired. Please sign in again.",
      };
    case "FORBIDDEN":
      return {
        ok: false,
        code: "FORBIDDEN",
        message: parsed.message ?? "Clinical access is restricted.",
      };
    case "FEATURE_DISABLED":
      return {
        ok: false,
        code: "FEATURE_DISABLED",
        message:
          parsed.message ??
          "Clinical consultation features are not currently enabled for this clinic.",
      };
    case "NOT_FOUND":
      return {
        ok: false,
        code: "NOT_FOUND",
        message: parsed.message ?? "Requested clinical record was not found.",
      };
    case "INVALID_STATE":
      return {
        ok: false,
        code: "INVALID_STATE",
        message: parsed.message ?? "Requested clinical state is unavailable.",
      };
    case "VALIDATION_ERROR":
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: parsed.message ?? fallbackMessage,
      };
    default:
      return {
        ok: false,
        code: "FAILED",
        message: parsed.message ?? fallbackMessage,
      };
  }
}

/**
 * Reads the global MVP clinical launch gate flag (`clinical_consultations_launch_enabled`).
 * Fail-closed: returns `false` on any error or missing row.
 */
export async function loadGlobalClinicalConsultationLaunchStatus(
  supabase: SupabaseClient<Database>
): Promise<boolean> {
  const { data, error } = await supabase.rpc(
    "get_clinical_consultation_launch_status"
  );
  if (error || !Array.isArray(data) || data.length === 0) {
    return false;
  }
  return data[0]?.global_launch_enabled === true;
}

/**
 * Resolves whether clinical consultations are enabled for `clinicId` AND the caller is an active member.
 * Never reveals private QA allowlist contents; returns `false` fail-closed on invalid input or error.
 */
export async function loadClinicClinicalConsultationEnabled(
  supabase: SupabaseClient<Database>,
  clinicId: string
): Promise<boolean> {
  if (!isValidUuid(clinicId)) {
    return false;
  }
  const { data, error } = await supabase.rpc(
    "get_clinic_clinical_consultation_status",
    { p_clinic_id: clinicId }
  );
  if (error || !Array.isArray(data) || data.length === 0) {
    return false;
  }
  return data[0]?.clinical_consultations_enabled === true;
}

/**
 * Checks whether the current user holds an active `clinic_doctors` association in `clinicId`.
 * Non-clinical owners, managers, and receptionists return `{ eligible: false }`.
 */
export async function loadActivePractitionerEligibility(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  userId: string,
  role: ClinicRole
): Promise<{ eligible: boolean; clinicDoctorId: string | null }> {
  if (!isPractitionerEligibleRole(role) || !isValidUuid(clinicId) || !isValidUuid(userId)) {
    return { eligible: false, clinicDoctorId: null };
  }

  const { data, error } = await supabase
    .from("clinic_doctors")
    .select("id")
    .eq("clinic_id", clinicId)
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();

  if (error || !data?.id) {
    return { eligible: false, clinicDoctorId: null };
  }

  return { eligible: true, clinicDoctorId: data.id };
}

export async function loadAppointmentVisitStub(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  appointmentId: string
): Promise<AppointmentVisitStub | null> {
  if (!isValidUuid(clinicId) || !isValidUuid(appointmentId)) {
    return null;
  }

  const { data, error } = await supabase.rpc("get_appointment_visit_stub", {
    p_clinic_id: clinicId,
    p_appointment_id: appointmentId,
  });

  if (error || !Array.isArray(data) || data.length === 0) {
    return null;
  }

  const row = data[0];
  if (!row) {
    return null;
  }
  return {
    hasVisit: Boolean(row.has_visit),
    visitId: row.visit_id ?? null,
    visitCode: row.visit_code ?? null,
    visitStatus: row.visit_status ?? null,
    visitStartedAt: row.visit_started_at ?? null,
    visitFinalizedAt: row.visit_finalized_at ?? null,
    canStartConsultation: Boolean(row.can_start_consultation),
    canOpenClinicalWorkspace: Boolean(row.can_open_clinical_workspace),
    clinicToday: row.clinic_today,
  };
}

function asObj(val: unknown): Record<string, unknown> {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asArr(val: unknown): Record<string, unknown>[] {
  return Array.isArray(val)
    ? val.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object" && !Array.isArray(x))
    : [];
}

function optStr(val: unknown): string | null {
  return typeof val === "string" ? val : null;
}

function optNum(val: unknown): number | null {
  if (val === null || val === undefined || val === "") {
    return null;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function mapPrescriptionItem(row: Record<string, unknown>): VisitPrescriptionItemRecord {
  return {
    id: String(row.id ?? ""),
    sortOrder: Number(row.sort_order ?? 1),
    medicineName: String(row.medicine_name ?? ""),
    strength: optStr(row.strength),
    dosage: String(row.dosage ?? ""),
    route: (typeof row.route === "string" ? row.route : "oral") as MedicationRoute,
    frequency: String(row.frequency ?? ""),
    durationText: String(row.duration_text ?? ""),
    durationDays: optNum(row.duration_days),
    quantityText: optStr(row.quantity_text),
    specialInstructions: optStr(row.special_instructions),
  };
}

export async function loadPatientVisitDetails(
  supabase: SupabaseClient<Database>,
  params: {
    clinicId: string;
    visitId?: string | null;
    appointmentId?: string | null;
  }
): Promise<VisitReadResult<PatientVisitBundle>> {
  if (!isValidUuid(params.clinicId)) {
    return { ok: false, code: "VALIDATION_ERROR", message: "Invalid clinic identifier." };
  }
  if (
    (!params.visitId || !isValidUuid(params.visitId)) &&
    (!params.appointmentId || !isValidUuid(params.appointmentId))
  ) {
    return { ok: false, code: "NOT_FOUND", message: "Clinical visit was not found." };
  }

  const { data, error } = await supabase.rpc("get_patient_visit", {
    p_clinic_id: params.clinicId,
    p_visit_id: params.visitId ?? undefined,
    p_appointment_id: params.appointmentId ?? undefined,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapVisitEnvelopeReadError(
      parsed,
      "Unable to load clinical consultation record."
    );
  }

  const raw = parsed.data;
  const v = asObj(raw.visit);
  const a = asObj(raw.appointment);
  const p = asObj(raw.patient);
  const d = asObj(raw.doctor);
  const priorRaw = raw.prior_clinical_reference ? asObj(raw.prior_clinical_reference) : null;

  return {
    ok: true,
    data: {
      visit: {
        id: String(v.id ?? ""),
        clinicId: String(v.clinic_id ?? ""),
        clinicName: String(v.clinic_name ?? ""),
        appointmentId: String(v.appointment_id ?? ""),
        visitCode: String(v.visit_code ?? ""),
        status: (v.status === "finalized" ? "finalized" : "draft") as VisitStatus,
        version: Number(v.version ?? 1),
        visitDate: String(v.visit_date ?? ""),
        timezone: String(v.timezone ?? "Asia/Kolkata"),
        startedAt: String(v.started_at ?? ""),
        finalizedAt: optStr(v.finalized_at),
        finalizingDoctorNameSnapshot: optStr(v.finalizing_doctor_name_snapshot),
        finalizingDoctorQualificationsSnapshot: optStr(v.finalizing_doctor_qualifications_snapshot),
        finalizingDoctorSpecializationSnapshot: optStr(v.finalizing_doctor_specialization_snapshot),
        finalizingDoctorRegNumberSnapshot: optStr(v.finalizing_doctor_reg_number_snapshot),
        finalizingDoctorRegCouncilSnapshot: optStr(v.finalizing_doctor_reg_council_snapshot),
        finalizingDoctorRegVerified: Boolean(v.finalizing_doctor_reg_verified),
        amendmentCount: Number(v.amendment_count ?? 0),
        lastAmendedAt: optStr(v.last_amended_at),
        updatedAt: String(v.updated_at ?? ""),
        isTreatingPractitioner: Boolean(v.is_treating_practitioner),
        chiefComplaints: optStr(v.chief_complaints),
        historyOfPresentIllness: optStr(v.history_of_present_illness),
        reportedMedicalHistory: optStr(v.reported_medical_history),
        reportedAllergies: optStr(v.reported_allergies),
        confirmedMedicalHistory: optStr(v.confirmed_medical_history),
        confirmedAllergies: optStr(v.confirmed_allergies),
        bloodGroup: optStr(v.blood_group) as PatientBloodGroup | null,
        clinicalExamination: optStr(v.clinical_examination),
        clinicalAssessment: optStr(v.clinical_assessment),
        treatmentPlan: optStr(v.treatment_plan),
        followUpInstructions: optStr(v.follow_up_instructions),
        recommendedFollowUpDate: optStr(v.recommended_follow_up_date),
      },
      appointment: {
        id: String(a.id ?? ""),
        appointmentCode: String(a.appointment_code ?? ""),
        status: String(a.status ?? "in_progress") as AppointmentStatus,
        version: Number(a.version ?? 2),
        appointmentDate: String(a.appointment_date ?? ""),
        startAt: String(a.start_at ?? ""),
        endAt: String(a.end_at ?? ""),
        appointmentDurationMinutes: Number(a.appointment_duration_minutes ?? 15),
        bookingSource: String(a.booking_source ?? "staff") as AppointmentBookingSource,
      },
      patient: {
        id: String(p.id ?? ""),
        patientCode: String(p.patient_code ?? ""),
        fullName: String(p.full_name ?? ""),
        gender: optStr(p.gender) as PatientGender | null,
        dateOfBirth: optStr(p.date_of_birth),
        approximateBirthYear: optNum(p.approximate_birth_year),
        status: (p.status === "archived" ? "archived" : "active") as PatientStatus,
      },
      doctor: {
        clinicDoctorId: String(d.clinic_doctor_id ?? ""),
        doctorProfileId: String(d.doctor_profile_id ?? ""),
        professionalName: String(d.professional_name ?? ""),
        specialization: String(d.specialization ?? ""),
        qualifications: String(d.qualifications ?? ""),
        registrationNumber: optStr(d.registration_number),
        registrationCouncil: optStr(d.registration_council),
        registrationVerified: Boolean(d.registration_verified),
      },
      priorClinicalReference: priorRaw
        ? {
            visitCode: String(priorRaw.visit_code ?? ""),
            visitDate: String(priorRaw.visit_date ?? ""),
            confirmedAllergies: optStr(priorRaw.confirmed_allergies),
            confirmedMedicalHistory: optStr(priorRaw.confirmed_medical_history),
            bloodGroup: optStr(priorRaw.blood_group) as PatientBloodGroup | null,
            doctorName: optStr(priorRaw.doctor_name),
          }
        : null,
      vitals: asArr(raw.vitals).map((row) => ({
        id: String(row.id ?? ""),
        recordedAt: String(row.recorded_at ?? ""),
        recordedByName: optStr(row.recorded_by_name),
        bpSystolicMmhg: optNum(row.bp_systolic_mmhg),
        bpDiastolicMmhg: optNum(row.bp_diastolic_mmhg),
        pulseBpm: optNum(row.pulse_bpm),
        respiratoryRate: optNum(row.respiratory_rate),
        temperatureC: optNum(row.temperature_c),
        spo2Pct: optNum(row.spo2_pct),
        weightKg: optNum(row.weight_kg),
        heightCm: optNum(row.height_cm),
        bmiKgM2: optNum(row.bmi_kg_m2),
        notes: optStr(row.notes),
        isVoided: Boolean(row.is_voided),
        voidReason: optStr(row.void_reason),
        voidedAt: optStr(row.voided_at),
        voidedByName: optStr(row.voided_by_name),
      })),
      diagnoses: asArr(raw.diagnoses).map((row) => ({
        id: String(row.id ?? ""),
        sortOrder: Number(row.sort_order ?? 1),
        diagnosisType: (row.diagnosis_type === "primary" ? "primary" : "secondary") as DiagnosisType,
        certainty: (row.certainty === "confirmed" ? "confirmed" : "provisional") as DiagnosisCertainty,
        diagnosisText: String(row.diagnosis_text ?? ""),
        clinicalNotes: optStr(row.clinical_notes),
      })),
      prescriptions: asArr(raw.prescriptions).map((row) => ({
        id: String(row.id ?? ""),
        prescriptionCode: optStr(row.prescription_code),
        status: String(row.status ?? "draft") as PrescriptionStatus,
        supersedesPrescriptionId: optStr(row.supersedes_prescription_id),
        prescriberNameSnapshot: String(row.prescriber_name_snapshot ?? ""),
        prescriberQualificationsSnapshot: optStr(row.prescriber_qualifications_snapshot),
        prescriberSpecializationSnapshot: optStr(row.prescriber_specialization_snapshot),
        prescriberRegNumberSnapshot: optStr(row.prescriber_reg_number_snapshot),
        prescriberRegCouncilSnapshot: optStr(row.prescriber_reg_council_snapshot),
        prescriberRegVerified: Boolean(row.prescriber_reg_verified),
        clinicNameSnapshot: String(row.clinic_name_snapshot ?? ""),
        clinicAddressSnapshot: optStr(row.clinic_address_snapshot),
        clinicPhoneSnapshot: optStr(row.clinic_phone_snapshot),
        generalInstructions: optStr(row.general_instructions),
        issuedAt: optStr(row.issued_at),
        supersededAt: optStr(row.superseded_at),
        supersededReason: optStr(row.superseded_reason),
        items: asArr(row.items).map(mapPrescriptionItem),
      })),
      investigations: asArr(raw.investigations).map((row) => ({
        id: String(row.id ?? ""),
        sortOrder: Number(row.sort_order ?? 1),
        category: String(row.category ?? "laboratory") as InvestigationCategory,
        testName: String(row.test_name ?? ""),
        clinicalIndication: optStr(row.clinical_indication),
        urgency: (row.urgency === "urgent" ? "urgent" : "routine") as InvestigationUrgency,
        specialInstructions: optStr(row.special_instructions),
      })),
      amendments: asArr(raw.amendments).map((row) => ({
        id: String(row.id ?? ""),
        amendmentNumber: Number(row.amendment_number ?? 1),
        targetSection: String(row.target_section ?? "general_note") as AmendmentTargetSection,
        correctionType: String(row.correction_type ?? "clarification") as AmendmentCorrectionType,
        reasonText: String(row.reason_text ?? ""),
        amendmentText: String(row.amendment_text ?? ""),
        newPrescriptionId: optStr(row.new_prescription_id),
        newPrescriptionCode: optStr(row.new_prescription_code),
        amendedByNameSnapshot: String(row.amended_by_name_snapshot ?? ""),
        amendedAt: String(row.amended_at ?? ""),
      })),
    },
  };
}

export async function loadPatientVisitHistoryPage(
  supabase: SupabaseClient<Database>,
  params: {
    clinicId: string;
    patientId: string;
    limit?: number;
    cursor?: VisitHistoryKeysetCursor | null;
  }
): Promise<VisitReadResult<PatientVisitHistoryPage>> {
  if (!isValidUuid(params.clinicId) || !isValidUuid(params.patientId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Valid clinic and patient identifiers are required.",
    };
  }

  const pageSize = Math.min(Math.max(Math.trunc(params.limit ?? 15), 1), 25);

  const { data, error } = await supabase.rpc("get_patient_visit_history", {
    p_clinic_id: params.clinicId,
    p_patient_id: params.patientId,
    p_limit: pageSize,
    p_cursor_started_at: params.cursor?.startedAt ?? undefined,
    p_cursor_id: params.cursor?.visitId ?? undefined,
  });

  if (error) {
    const parsed = parseRpcEnvelope(null, error);
    if (!parsed.ok && isRateLimitedError(parsed)) {
      return {
        ok: false,
        code: "RATE_LIMITED",
        message: parsed.message ?? "Too many history requests. Please wait.",
        retryAfterSeconds: parsed.retryAfterSeconds,
      };
    }
    const pgCode =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    if (!parsed.ok && parsed.status === 401) {
      return {
        ok: false,
        code: "UNAUTHENTICATED",
        message: parsed.message ?? "Your session has expired. Please sign in again.",
      };
    }
    if (!parsed.ok && parsed.code === "FEATURE_DISABLED") {
      return {
        ok: false,
        code: "FEATURE_DISABLED",
        message:
          parsed.message ??
          "Clinical consultation features are not currently enabled for this clinic.",
      };
    }
    if (pgCode === "42501" || (!parsed.ok && parsed.status === 403)) {
      return {
        ok: false,
        code: "FORBIDDEN",
        message:
          (!parsed.ok ? parsed.message : null) ??
          "Clinical history requires an active care relationship in this clinic.",
      };
    }
    return {
      ok: false,
      code: "FAILED",
      message:
        (!parsed.ok ? parsed.message : null) ??
        "Unable to load patient clinical visit history.",
    };
  }

  const rawRows = Array.isArray(data) ? data : [];
  const hasMore = rawRows.some((r) => r.has_more === true);
  const rows: PatientVisitHistoryRow[] = rawRows.map((row) => ({
    visitId: row.visit_id,
    clinicId: row.clinic_id,
    appointmentId: row.appointment_id,
    appointmentCode: row.appointment_code,
    visitCode: row.visit_code,
    visitStatus: row.visit_status,
    visitDate: row.visit_date,
    timezone: row.timezone,
    startedAt: row.started_at,
    finalizedAt: row.finalized_at,
    clinicDoctorId: row.clinic_doctor_id,
    doctorName: row.doctor_name,
    doctorSpecialization: row.doctor_specialization,
    isOwnVisit: Boolean(row.is_own_visit),
    chiefComplaints: row.chief_complaints,
    confirmedAllergies: row.confirmed_allergies,
    bloodGroup: row.blood_group,
    primaryDiagnosis: row.primary_diagnosis,
    diagnosesSummary: Array.isArray(row.diagnoses_summary) ? row.diagnoses_summary : [],
    activePrescriptionId: row.active_prescription_id,
    activePrescriptionCode: row.active_prescription_code,
    prescriptionItemsCount: Number(row.prescription_items_count ?? 0),
    investigationsCount: Number(row.investigations_count ?? 0),
    recommendedFollowUpDate: row.recommended_follow_up_date,
    amendmentCount: Number(row.amendment_count ?? 0),
  }));

  const last = rows[rows.length - 1] ?? null;
  return {
    ok: true,
    data: {
      rows,
      hasMore,
      nextCursor:
        hasMore && last
          ? { startedAt: last.startedAt, visitId: last.visitId }
          : null,
    },
  };
}

export async function loadVisitPrescriptionDetails(
  supabase: SupabaseClient<Database>,
  clinicId: string,
  prescriptionId: string
): Promise<VisitReadResult<PrintablePrescriptionData>> {
  if (!isValidUuid(clinicId) || !isValidUuid(prescriptionId)) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Prescription record was not found.",
    };
  }

  const { data, error } = await supabase.rpc("get_visit_prescription", {
    p_clinic_id: clinicId,
    p_prescription_id: prescriptionId,
  });

  const parsed = parseRpcEnvelope<Record<string, unknown>>(data, error);
  if (!parsed.ok) {
    return mapVisitEnvelopeReadError(parsed, "Unable to load prescription.");
  }

  const raw = parsed.data;
  const pt = asObj(raw.patient);

  return {
    ok: true,
    data: {
      id: String(raw.id ?? ""),
      clinicId: String(raw.clinic_id ?? ""),
      visitId: String(raw.visit_id ?? ""),
      visitCode: String(raw.visit_code ?? ""),
      visitDate: String(raw.visit_date ?? ""),
      timezone: String(raw.timezone ?? "Asia/Kolkata"),
      prescriptionCode: String(raw.prescription_code ?? ""),
      status: String(raw.status ?? "issued") as PrescriptionStatus,
      issuedAt: String(raw.issued_at ?? ""),
      supersededAt: optStr(raw.superseded_at),
      supersededReason: optStr(raw.superseded_reason),
      supersedesPrescriptionId: optStr(raw.supersedes_prescription_id),
      supersedesPrescriptionCode: optStr(raw.supersedes_prescription_code),
      replacedByPrescriptionId: optStr(raw.replaced_by_prescription_id),
      replacedByPrescriptionCode: optStr(raw.replaced_by_prescription_code),
      clinicNameSnapshot: String(raw.clinic_name_snapshot ?? ""),
      clinicAddressSnapshot: optStr(raw.clinic_address_snapshot),
      clinicPhoneSnapshot: optStr(raw.clinic_phone_snapshot),
      prescriberNameSnapshot: String(raw.prescriber_name_snapshot ?? ""),
      prescriberQualificationsSnapshot: optStr(raw.prescriber_qualifications_snapshot),
      prescriberSpecializationSnapshot: optStr(raw.prescriber_specialization_snapshot),
      prescriberRegNumberSnapshot: optStr(raw.prescriber_reg_number_snapshot),
      prescriberRegCouncilSnapshot: optStr(raw.prescriber_reg_council_snapshot),
      prescriberRegVerified: Boolean(raw.prescriber_reg_verified),
      digitalSignatureApplied: Boolean(raw.digital_signature_applied),
      generalInstructions: optStr(raw.general_instructions),
      confirmedAllergies: optStr(raw.confirmed_allergies),
      followUpInstructions: optStr(raw.follow_up_instructions),
      recommendedFollowUpDate: optStr(raw.recommended_follow_up_date),
      patient: {
        id: String(pt.id ?? ""),
        patientCode: String(pt.patient_code ?? ""),
        fullName: String(pt.full_name ?? ""),
        gender: optStr(pt.gender) as PatientGender | null,
        dateOfBirth: optStr(pt.date_of_birth),
        approximateBirthYear: optNum(pt.approximate_birth_year),
      },
      items: asArr(raw.items).map(mapPrescriptionItem),
    },
  };
}
