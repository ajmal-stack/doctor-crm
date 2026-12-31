"use server";

import type { Json } from "@doctor-crm/database";
import { revalidatePath } from "next/cache";
import { getClinicAccessContext, getCurrentUser } from "@/lib/auth/guards";
import { isValidUuid } from "@/lib/rbac/invitations";
import { hasPractitionerClinicalCapability } from "@/lib/rbac/permissions";
import {
  isRateLimitedError,
  type ParsedRpcError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";
import {
  loadActivePractitionerEligibility,
  loadClinicClinicalConsultationEnabled,
  loadPatientVisitHistoryPage,
  type PatientVisitHistoryPage,
  type VisitHistoryKeysetCursor,
} from "./data";
import {
  type AmendVisitInput,
  type SaveVisitVitalsInput,
  type UpdateVisitDraftInput,
  validateAmendVisitInput,
  validateFinalizeVisitInput,
  validateSaveVisitVitalsInput,
  validateStartPatientVisitInput,
  validateUpdateVisitDraftInput,
} from "./validation";

export interface VisitActionResult<T = undefined> {
  ok: boolean;
  code?:
    | "UNAUTHENTICATED"
    | "FORBIDDEN"
    | "FEATURE_DISABLED"
    | "RESTRICTED_MEMBERSHIP"
    | "VALIDATION_ERROR"
    | "STALE_WRITE"
    | "IDEMPOTENCY_CONFLICT"
    | "INVALID_STATE"
    | "CONCURRENCY_CONFLICT"
    | "NOT_FOUND"
    | "RATE_LIMITED"
    | "FAILED";
  message?: string;
  retryAfterSeconds?: number;
  currentVersion?: number;
  currentAppointmentVersion?: number;
  fieldErrors?: Record<string, string>;
  data?: T;
}

export interface StartVisitPayload {
  visitId: string;
  visitCode: string;
  visitVersion: number;
  appointmentId: string;
  appointmentCode: string;
  appointmentVersion: number;
  idempotentReplay: boolean;
}

export interface SaveDraftPayload {
  visitId: string;
  visitCode: string;
  visitVersion: number;
  updatedAt: string;
  idempotentReplay: boolean;
}

export interface SaveVitalsPayload {
  visitId: string;
  visitCode: string;
  visitVersion: number;
  vitalId: string;
  idempotentReplay: boolean;
}

export interface FinalizeVisitPayload {
  visitId: string;
  visitCode: string;
  visitVersion: number;
  appointmentId: string;
  appointmentVersion: number;
  prescriptionId: string | null;
  prescriptionCode: string | null;
  finalizedAt: string;
  idempotentReplay: boolean;
}

export interface AmendVisitPayload {
  visitId: string;
  visitCode: string;
  visitVersion: number;
  amendmentId: string;
  amendmentNumber: number;
  newPrescriptionId: string | null;
  newPrescriptionCode: string | null;
  amendedAt: string;
  idempotentReplay: boolean;
}

function mapVisitRpcFailure<T>(
  failure: ParsedRpcError,
  fallbackMessage: string
): VisitActionResult<T> {
  const baseMessage = failure.message ?? fallbackMessage;
  if (isRateLimitedError(failure)) {
    const suffix =
      typeof failure.retryAfterSeconds === "number"
        ? ` Please wait ${failure.retryAfterSeconds} seconds before trying again.`
        : " Please wait before trying again.";
    return {
      ok: false,
      code: "RATE_LIMITED",
      message: `${baseMessage}${suffix}`.trim(),
      retryAfterSeconds: failure.retryAfterSeconds,
    };
  }

  const extra =
    failure.data && typeof failure.data === "object" && !Array.isArray(failure.data)
      ? (failure.data as Record<string, unknown>)
      : null;

  const currentVersion =
    extra && Number.isInteger(Number(extra.current_version ?? extra.current_visit_version))
      ? Number(extra.current_version ?? extra.current_visit_version)
      : undefined;
  const currentAppointmentVersion =
    extra && Number.isInteger(Number(extra.current_appointment_version))
      ? Number(extra.current_appointment_version)
      : undefined;

  switch (failure.code) {
    case "UNAUTHENTICATED":
      return { ok: false, code: "UNAUTHENTICATED", message: baseMessage };
    case "FORBIDDEN":
      return { ok: false, code: "FORBIDDEN", message: baseMessage };
    case "FEATURE_DISABLED":
      return { ok: false, code: "FEATURE_DISABLED", message: baseMessage };
    case "VALIDATION_ERROR":
      return { ok: false, code: "VALIDATION_ERROR", message: baseMessage };
    case "STALE_WRITE":
      return {
        ok: false,
        code: "STALE_WRITE",
        message: baseMessage,
        currentVersion,
        currentAppointmentVersion,
      };
    case "IDEMPOTENCY_CONFLICT":
      return { ok: false, code: "IDEMPOTENCY_CONFLICT", message: baseMessage };
    case "INVALID_STATE":
      return { ok: false, code: "INVALID_STATE", message: baseMessage };
    case "CONCURRENCY_CONFLICT":
      return { ok: false, code: "CONCURRENCY_CONFLICT", message: baseMessage };
    case "NOT_FOUND":
      return { ok: false, code: "NOT_FOUND", message: baseMessage };
    default:
      return { ok: false, code: "FAILED", message: baseMessage };
  }
}

function revalidateClinicalPaths(params: {
  visitId?: string;
  appointmentId?: string;
  patientId?: string;
}): void {
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/appointments");
  if (params.appointmentId && isValidUuid(params.appointmentId)) {
    revalidatePath(`/dashboard/appointments/${params.appointmentId}`);
  }
  if (params.visitId && isValidUuid(params.visitId)) {
    revalidatePath(`/dashboard/visits/${params.visitId}`);
    revalidatePath(`/dashboard/visits/${params.visitId}/prescription`);
  }
  if (params.patientId && isValidUuid(params.patientId)) {
    revalidatePath(`/dashboard/patients/${params.patientId}`);
  }
}

async function authorizeClinicalAction(
  clinicId: string,
  capability:
    | "visits.start"
    | "visits.view_care_history"
    | "visits.draft.edit"
    | "visits.vitals.record"
    | "visits.finalize"
    | "visits.amend"
) {
  const { user } = await getCurrentUser();
  if (!user) {
    return {
      ok: false as const,
      result: {
        ok: false,
        code: "UNAUTHENTICATED" as const,
        message: "Your session has expired. Please sign in again.",
      },
    };
  }

  const context = await getClinicAccessContext(clinicId);
  if (!context || context.accessState.status !== "active" || !context.role) {
    return {
      ok: false as const,
      result: {
        ok: false,
        code:
          context?.accessState.status === "restricted"
            ? ("RESTRICTED_MEMBERSHIP" as const)
            : ("FORBIDDEN" as const),
        message: "Your access to this clinic is restricted.",
      },
    };
  }

  const { eligible } = await loadActivePractitionerEligibility(
    context.supabase,
    clinicId,
    user.id,
    context.role
  );

  if (!hasPractitionerClinicalCapability(context.role, eligible, capability)) {
    return {
      ok: false as const,
      result: {
        ok: false,
        code: "FORBIDDEN" as const,
        message:
          "Clinical consultation actions require an active practicing doctor profile in this clinic.",
      },
    };
  }

  const clinicalEnabled = await loadClinicClinicalConsultationEnabled(
    context.supabase,
    clinicId
  );
  if (!clinicalEnabled) {
    return {
      ok: false as const,
      result: {
        ok: false,
        code: "FEATURE_DISABLED" as const,
        message:
          "Clinical consultation features are not currently enabled for this clinic.",
      },
    };
  }

  return { ok: true as const, user, context };
}

export async function startPatientVisitAction(input: {
  clinicId: string;
  appointmentId: string;
  expectedAppointmentVersion: number;
  idempotencyKey: string;
}): Promise<VisitActionResult<StartVisitPayload>> {
  const validated = validateStartPatientVisitInput(input);
  if (!validated.ok) {
    return { ok: false, code: "VALIDATION_ERROR", message: validated.message };
  }

  const auth = await authorizeClinicalAction(validated.data.clinicId, "visits.start");
  if (!auth.ok) {
    return auth.result;
  }

  const { data, error } = await auth.context.supabase.rpc("start_patient_visit", {
    p_clinic_id: validated.data.clinicId,
    p_appointment_id: validated.data.appointmentId,
    p_expected_appointment_version: validated.data.expectedAppointmentVersion,
    p_idempotency_key: validated.data.idempotencyKey,
  });

  const parsed = parseRpcEnvelope<{
    visit_id: string;
    visit_code: string;
    visit_version: number;
    appointment_id: string;
    appointment_code: string;
    appointment_version: number;
    idempotent_replay?: boolean;
  }>(data, error);

  if (!parsed.ok) {
    return mapVisitRpcFailure(parsed, "Unable to start consultation.");
  }

  revalidateClinicalPaths({
    visitId: parsed.data.visit_id,
    appointmentId: parsed.data.appointment_id,
  });

  return {
    ok: true,
    message: parsed.message ?? "Consultation started.",
    data: {
      visitId: parsed.data.visit_id,
      visitCode: parsed.data.visit_code,
      visitVersion: Number(parsed.data.visit_version),
      appointmentId: parsed.data.appointment_id,
      appointmentCode: parsed.data.appointment_code,
      appointmentVersion: Number(parsed.data.appointment_version),
      idempotentReplay: Boolean(parsed.data.idempotent_replay),
    },
  };
}

export async function updatePatientVisitDraftAction(
  input: UpdateVisitDraftInput
): Promise<VisitActionResult<SaveDraftPayload>> {
  const validated = validateUpdateVisitDraftInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const auth = await authorizeClinicalAction(
    validated.data.clinicId,
    "visits.draft.edit"
  );
  if (!auth.ok) {
    return auth.result;
  }

  const diagnosesJson: Json = validated.data.diagnoses.map((d) => ({
    diagnosis_type: d.diagnosisType,
    certainty: d.certainty,
    diagnosis_text: d.diagnosisText,
    clinical_notes: d.clinicalNotes ?? null,
  }));

  const rxItemsJson: Json = validated.data.prescriptionItems.map((m) => ({
    medicine_name: m.medicineName,
    strength: m.strength ?? null,
    dosage: m.dosage,
    route: m.route,
    frequency: m.frequency,
    duration_text: m.durationText,
    duration_days: m.durationDays ?? null,
    quantity_text: m.quantityText ?? null,
    special_instructions: m.specialInstructions ?? null,
  }));

  const invJson: Json = validated.data.investigations.map((item) => ({
    category: item.category,
    test_name: item.testName,
    clinical_indication: item.clinicalIndication ?? null,
    urgency: item.urgency,
    special_instructions: item.specialInstructions ?? null,
  }));

  const { data, error } = await auth.context.supabase.rpc(
    "update_patient_visit_draft",
    {
      p_clinic_id: validated.data.clinicId,
      p_visit_id: validated.data.visitId,
      p_expected_version: validated.data.expectedVersion,
      p_idempotency_key: validated.data.idempotencyKey,
      p_chief_complaints: validated.data.chiefComplaints ?? undefined,
      p_history_of_present_illness:
        validated.data.historyOfPresentIllness ?? undefined,
      p_reported_medical_history:
        validated.data.reportedMedicalHistory ?? undefined,
      p_reported_allergies: validated.data.reportedAllergies ?? undefined,
      p_confirmed_medical_history:
        validated.data.confirmedMedicalHistory ?? undefined,
      p_confirmed_allergies: validated.data.confirmedAllergies ?? undefined,
      p_blood_group: validated.data.bloodGroup ?? undefined,
      p_clinical_examination: validated.data.clinicalExamination ?? undefined,
      p_clinical_assessment: validated.data.clinicalAssessment ?? undefined,
      p_treatment_plan: validated.data.treatmentPlan ?? undefined,
      p_follow_up_instructions: validated.data.followUpInstructions ?? undefined,
      p_recommended_follow_up_date:
        validated.data.recommendedFollowUpDate ?? undefined,
      p_diagnoses: diagnosesJson,
      p_prescription_general_instructions:
        validated.data.prescriptionGeneralInstructions ?? undefined,
      p_prescription_items: rxItemsJson,
      p_investigations: invJson,
    }
  );

  const parsed = parseRpcEnvelope<{
    visit_id: string;
    visit_code: string;
    visit_version: number;
    updated_at: string;
    idempotent_replay?: boolean;
  }>(data, error);

  if (!parsed.ok) {
    return mapVisitRpcFailure(parsed, "Unable to save consultation draft.");
  }

  revalidateClinicalPaths({ visitId: parsed.data.visit_id });

  return {
    ok: true,
    message: parsed.message ?? "Consultation draft saved.",
    data: {
      visitId: parsed.data.visit_id,
      visitCode: parsed.data.visit_code,
      visitVersion: Number(parsed.data.visit_version),
      updatedAt: parsed.data.updated_at,
      idempotentReplay: Boolean(parsed.data.idempotent_replay),
    },
  };
}

export async function saveVisitVitalsAction(
  input: SaveVisitVitalsInput
): Promise<VisitActionResult<SaveVitalsPayload>> {
  const validated = validateSaveVisitVitalsInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const auth = await authorizeClinicalAction(
    validated.data.clinicId,
    "visits.vitals.record"
  );
  if (!auth.ok) {
    return auth.result;
  }

  const { data, error } = await auth.context.supabase.rpc("save_visit_vitals", {
    p_clinic_id: validated.data.clinicId,
    p_visit_id: validated.data.visitId,
    p_expected_version: validated.data.expectedVersion,
    p_idempotency_key: validated.data.idempotencyKey,
    p_mode: validated.data.mode,
    p_bp_systolic_mmhg: validated.data.bpSystolicMmhg ?? undefined,
    p_bp_diastolic_mmhg: validated.data.bpDiastolicMmhg ?? undefined,
    p_pulse_bpm: validated.data.pulseBpm ?? undefined,
    p_respiratory_rate: validated.data.respiratoryRate ?? undefined,
    p_temperature_c: validated.data.temperatureC ?? undefined,
    p_spo2_pct: validated.data.spo2Pct ?? undefined,
    p_weight_kg: validated.data.weightKg ?? undefined,
    p_height_cm: validated.data.heightCm ?? undefined,
    p_notes: validated.data.notes ?? undefined,
    p_void_vital_id: validated.data.voidVitalId ?? undefined,
    p_void_reason: validated.data.voidReason ?? undefined,
  });

  const parsed = parseRpcEnvelope<{
    visit_id: string;
    visit_code: string;
    visit_version: number;
    vital_id: string;
    idempotent_replay?: boolean;
  }>(data, error);

  if (!parsed.ok) {
    return mapVisitRpcFailure(parsed, "Unable to update vital signs.");
  }

  revalidateClinicalPaths({ visitId: parsed.data.visit_id });

  return {
    ok: true,
    message: parsed.message ?? "Vital signs updated.",
    data: {
      visitId: parsed.data.visit_id,
      visitCode: parsed.data.visit_code,
      visitVersion: Number(parsed.data.visit_version),
      vitalId: parsed.data.vital_id,
      idempotentReplay: Boolean(parsed.data.idempotent_replay),
    },
  };
}

export async function finalizePatientVisitAction(input: {
  clinicId: string;
  visitId: string;
  expectedVisitVersion: number;
  expectedAppointmentVersion: number;
  confirmFinalize: boolean;
  idempotencyKey: string;
}): Promise<VisitActionResult<FinalizeVisitPayload>> {
  const validated = validateFinalizeVisitInput(input);
  if (!validated.ok) {
    return { ok: false, code: "VALIDATION_ERROR", message: validated.message };
  }

  const auth = await authorizeClinicalAction(
    validated.data.clinicId,
    "visits.finalize"
  );
  if (!auth.ok) {
    return auth.result;
  }

  const { data, error } = await auth.context.supabase.rpc(
    "finalize_patient_visit",
    {
      p_clinic_id: validated.data.clinicId,
      p_visit_id: validated.data.visitId,
      p_expected_visit_version: validated.data.expectedVisitVersion,
      p_expected_appointment_version: validated.data.expectedAppointmentVersion,
      p_confirm_finalize: validated.data.confirmFinalize,
      p_idempotency_key: validated.data.idempotencyKey,
    }
  );

  const parsed = parseRpcEnvelope<{
    visit_id: string;
    visit_code: string;
    visit_version: number;
    appointment_id: string;
    appointment_version: number;
    prescription_id: string | null;
    prescription_code: string | null;
    finalized_at: string;
    idempotent_replay?: boolean;
  }>(data, error);

  if (!parsed.ok) {
    return mapVisitRpcFailure(parsed, "Unable to finalize consultation.");
  }

  revalidateClinicalPaths({
    visitId: parsed.data.visit_id,
    appointmentId: parsed.data.appointment_id,
  });

  return {
    ok: true,
    message: parsed.message ?? "Consultation finalized.",
    data: {
      visitId: parsed.data.visit_id,
      visitCode: parsed.data.visit_code,
      visitVersion: Number(parsed.data.visit_version),
      appointmentId: parsed.data.appointment_id,
      appointmentVersion: Number(parsed.data.appointment_version),
      prescriptionId: parsed.data.prescription_id ?? null,
      prescriptionCode: parsed.data.prescription_code ?? null,
      finalizedAt: parsed.data.finalized_at,
      idempotentReplay: Boolean(parsed.data.idempotent_replay),
    },
  };
}

export async function amendFinalizedVisitAction(
  input: AmendVisitInput
): Promise<VisitActionResult<AmendVisitPayload>> {
  const validated = validateAmendVisitInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: validated.message,
      fieldErrors: validated.fieldErrors,
    };
  }

  const auth = await authorizeClinicalAction(validated.data.clinicId, "visits.amend");
  if (!auth.ok) {
    return auth.result;
  }

  const itemsJson: Json | undefined = validated.data.replacementItems
    ? validated.data.replacementItems.map((m) => ({
        medicine_name: m.medicineName,
        strength: m.strength ?? null,
        dosage: m.dosage,
        route: m.route,
        frequency: m.frequency,
        duration_text: m.durationText,
        duration_days: m.durationDays ?? null,
        quantity_text: m.quantityText ?? null,
        special_instructions: m.specialInstructions ?? null,
      }))
    : undefined;

  const { data, error } = await auth.context.supabase.rpc(
    "amend_finalized_visit",
    {
      p_clinic_id: validated.data.clinicId,
      p_visit_id: validated.data.visitId,
      p_expected_visit_version: validated.data.expectedVisitVersion,
      p_idempotency_key: validated.data.idempotencyKey,
      p_target_section: validated.data.targetSection,
      p_correction_type: validated.data.correctionType,
      p_reason_text: validated.data.reasonText,
      p_amendment_text: validated.data.amendmentText,
      p_replacement_general_instructions:
        validated.data.replacementGeneralInstructions ?? undefined,
      p_replacement_items: itemsJson,
    }
  );

  const parsed = parseRpcEnvelope<{
    visit_id: string;
    visit_code: string;
    visit_version: number;
    amendment_id: string;
    amendment_number: number;
    new_prescription_id: string | null;
    new_prescription_code: string | null;
    amended_at: string;
    idempotent_replay?: boolean;
  }>(data, error);

  if (!parsed.ok) {
    return mapVisitRpcFailure(parsed, "Unable to save clinical amendment.");
  }

  revalidateClinicalPaths({ visitId: parsed.data.visit_id });

  return {
    ok: true,
    message: parsed.message ?? "Clinical amendment recorded.",
    data: {
      visitId: parsed.data.visit_id,
      visitCode: parsed.data.visit_code,
      visitVersion: Number(parsed.data.visit_version),
      amendmentId: parsed.data.amendment_id,
      amendmentNumber: Number(parsed.data.amendment_number),
      newPrescriptionId: parsed.data.new_prescription_id ?? null,
      newPrescriptionCode: parsed.data.new_prescription_code ?? null,
      amendedAt: parsed.data.amended_at,
      idempotentReplay: Boolean(parsed.data.idempotent_replay),
    },
  };
}

export async function fetchPatientVisitHistoryAction(input: {
  clinicId: string;
  patientId: string;
  limit?: number;
  cursor?: VisitHistoryKeysetCursor | null;
}): Promise<VisitActionResult<PatientVisitHistoryPage>> {
  if (!isValidUuid(input.clinicId) || !isValidUuid(input.patientId)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Valid clinic and patient identifiers are required.",
    };
  }

  const auth = await authorizeClinicalAction(
    input.clinicId,
    "visits.view_care_history"
  );
  if (!auth.ok) {
    return auth.result;
  }

  const res = await loadPatientVisitHistoryPage(auth.context.supabase, {
    clinicId: input.clinicId,
    patientId: input.patientId,
    limit: input.limit ?? 15,
    cursor: input.cursor ?? null,
  });

  if (!res.ok) {
    return {
      ok: false,
      code: res.code,
      message: res.message,
      retryAfterSeconds: res.retryAfterSeconds,
    };
  }

  return { ok: true, data: res.data };
}
