import { isValidUuid } from "@/lib/rbac/invitations";
import type {
  DiagnosisCertainty,
  DiagnosisType,
  InvestigationCategory,
  InvestigationUrgency,
  PatientBloodGroup,
} from "@/lib/rbac/permissions";
import { isValidIsoDate } from "@/lib/schedules/validation";

export const CLINICAL_MAX_ITEMS_PER_SECTION = 50;

export const CLINICAL_MEDICATION_ROUTES = [
  "oral",
  "topical",
  "inhalation",
  "ophthalmic",
  "otic",
  "nasal",
  "injectable",
  "sublingual",
  "rectal",
  "other",
] as const;

export type MedicationRoute = (typeof CLINICAL_MEDICATION_ROUTES)[number];

export const CLINICAL_BLOOD_GROUPS: readonly PatientBloodGroup[] = [
  "A+",
  "A-",
  "B+",
  "B-",
  "AB+",
  "AB-",
  "O+",
  "O-",
  "unknown",
] as const;

export const AMENDMENT_TARGET_SECTIONS = [
  "vitals",
  "chief_complaints",
  "examination",
  "diagnosis",
  "prescription",
  "investigations",
  "follow_up",
  "general_note",
] as const;

export type AmendmentTargetSection = (typeof AMENDMENT_TARGET_SECTIONS)[number];

export const AMENDMENT_CORRECTION_TYPES = [
  "clarification",
  "omission_addition",
  "error_correction",
  "prescription_revision",
] as const;

export type AmendmentCorrectionType =
  (typeof AMENDMENT_CORRECTION_TYPES)[number];

const CONTROL_CHAR_SINGLE_LINE = /[\x01-\x1F\x7F]/;
const CONTROL_CHAR_MULTI_LINE = /[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export const CLINICAL_TEXT_LIMITS = {
  chiefComplaints: 1000,
  historyOfPresentIllness: 4000,
  reportedMedicalHistory: 2000,
  reportedAllergies: 1000,
  confirmedMedicalHistory: 2000,
  confirmedAllergies: 1000,
  clinicalExamination: 4000,
  clinicalAssessment: 3000,
  treatmentPlan: 3000,
  followUpInstructions: 2000,
  vitalsNotes: 300,
  voidReason: 250,
  diagnosisText: 300,
  diagnosisNotes: 1000,
  prescriptionGeneralInstructions: 1000,
  medicineName: 200,
  medicineStrength: 80,
  medicineDosage: 120,
  medicineFrequency: 120,
  medicineDurationText: 80,
  medicineQuantityText: 80,
  medicineInstructions: 300,
  investigationTestName: 200,
  investigationIndication: 500,
  investigationInstructions: 300,
  amendmentReason: 500,
  amendmentText: 3000,
} as const;

export const VITAL_PLAUSIBILITY_BOUNDS = {
  bpSystolicMin: 30,
  bpSystolicMax: 350,
  bpDiastolicMin: 15,
  bpDiastolicMax: 220,
  pulseMin: 20,
  pulseMax: 300,
  respiratoryRateMin: 4,
  respiratoryRateMax: 80,
  temperatureMinC: 25.0,
  temperatureMaxC: 45.0,
  spo2Min: 30,
  spo2Max: 100,
  weightMinKg: 0.3,
  weightMaxKg: 500.0,
  heightMinCm: 20.0,
  heightMaxCm: 280.0,
  bmiMin: 5.0,
  bmiMax: 150.0,
} as const;

export interface DiagnosisDraftInput {
  diagnosisType: DiagnosisType;
  certainty: DiagnosisCertainty;
  diagnosisText: string;
  clinicalNotes?: string | null;
}

export interface PrescriptionItemDraftInput {
  medicineName: string;
  strength?: string | null;
  dosage: string;
  route: MedicationRoute;
  frequency: string;
  durationText: string;
  durationDays?: number | null;
  quantityText?: string | null;
  specialInstructions?: string | null;
}

export interface InvestigationDraftInput {
  category: InvestigationCategory;
  testName: string;
  clinicalIndication?: string | null;
  urgency: InvestigationUrgency;
  specialInstructions?: string | null;
}

export interface SaveVisitVitalsInput {
  clinicId: string;
  visitId: string;
  expectedVersion: number;
  idempotencyKey: string;
  mode: "record" | "void";
  bpSystolicMmhg?: number | null;
  bpDiastolicMmhg?: number | null;
  pulseBpm?: number | null;
  respiratoryRate?: number | null;
  temperatureC?: number | null;
  spo2Pct?: number | null;
  weightKg?: number | null;
  heightCm?: number | null;
  notes?: string | null;
  voidVitalId?: string | null;
  voidReason?: string | null;
}

export interface UpdateVisitDraftInput {
  clinicId: string;
  visitId: string;
  expectedVersion: number;
  idempotencyKey: string;
  visitDate?: string | null;
  chiefComplaints?: string | null;
  historyOfPresentIllness?: string | null;
  reportedMedicalHistory?: string | null;
  reportedAllergies?: string | null;
  confirmedMedicalHistory?: string | null;
  confirmedAllergies?: string | null;
  bloodGroup?: PatientBloodGroup | null;
  clinicalExamination?: string | null;
  clinicalAssessment?: string | null;
  treatmentPlan?: string | null;
  followUpInstructions?: string | null;
  recommendedFollowUpDate?: string | null;
  diagnoses: DiagnosisDraftInput[];
  prescriptionGeneralInstructions?: string | null;
  prescriptionItems: PrescriptionItemDraftInput[];
  investigations: InvestigationDraftInput[];
}

export interface AmendVisitInput {
  clinicId: string;
  visitId: string;
  expectedVisitVersion: number;
  idempotencyKey: string;
  targetSection: AmendmentTargetSection;
  correctionType: AmendmentCorrectionType;
  reasonText: string;
  amendmentText: string;
  replacementGeneralInstructions?: string | null;
  replacementItems?: PrescriptionItemDraftInput[] | null;
}

function cleanOptionalText(
  value: string | null | undefined,
  maxLength: number,
  multiline: boolean,
  label: string
): { ok: true; value: string | null } | { ok: false; message: string } {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      message: `${label} cannot exceed ${maxLength} characters.`,
    };
  }
  const regex = multiline ? CONTROL_CHAR_MULTI_LINE : CONTROL_CHAR_SINGLE_LINE;
  if (regex.test(trimmed)) {
    return {
      ok: false,
      message: `${label} contains unsupported control characters.`,
    };
  }
  return { ok: true, value: trimmed };
}

function cleanRequiredText(
  value: string | null | undefined,
  minLength: number,
  maxLength: number,
  multiline: boolean,
  label: string
): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof value !== "string") {
    return { ok: false, message: `${label} is required.` };
  }
  const trimmed = value.trim();
  if (trimmed.length < minLength) {
    return {
      ok: false,
      message: `${label} must be at least ${minLength} character${minLength === 1 ? "" : "s"}.`,
    };
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      message: `${label} cannot exceed ${maxLength} characters.`,
    };
  }
  const regex = multiline ? CONTROL_CHAR_MULTI_LINE : CONTROL_CHAR_SINGLE_LINE;
  if (regex.test(trimmed)) {
    return {
      ok: false,
      message: `${label} contains unsupported control characters.`,
    };
  }
  return { ok: true, value: trimmed };
}

export function computeBmiPreview(
  weightKg: number | null | undefined,
  heightCm: number | null | undefined
): number | null {
  if (
    typeof weightKg !== "number" ||
    typeof heightCm !== "number" ||
    !Number.isFinite(weightKg) ||
    !Number.isFinite(heightCm) ||
    weightKg <= 0 ||
    heightCm <= 0
  ) {
    return null;
  }
  const meters = heightCm / 100;
  const bmi = Math.round((weightKg / (meters * meters)) * 100) / 100;
  return Number.isFinite(bmi) ? bmi : null;
}

export function getMedicationRouteLabel(route: MedicationRoute): string {
  switch (route) {
    case "oral":
      return "Oral";
    case "topical":
      return "Topical";
    case "inhalation":
      return "Inhalation";
    case "ophthalmic":
      return "Ophthalmic (Eye)";
    case "otic":
      return "Otic (Ear)";
    case "nasal":
      return "Nasal";
    case "injectable":
      return "Injectable";
    case "sublingual":
      return "Sublingual";
    case "rectal":
      return "Rectal";
    case "other":
      return "Other";
  }
}

export function getAmendmentSectionLabel(
  section: AmendmentTargetSection | string
): string {
  switch (section) {
    case "vitals":
      return "Vital Signs";
    case "chief_complaints":
      return "Chief Complaints & History";
    case "examination":
      return "Clinical Examination & Assessment";
    case "diagnosis":
      return "Diagnosis";
    case "prescription":
      return "Prescription";
    case "investigations":
      return "Investigations";
    case "follow_up":
      return "Follow-Up Plan";
    case "general_note":
      return "General Clinical Addendum";
    default:
      return section;
  }
}

export function getAmendmentCorrectionTypeLabel(
  type: AmendmentCorrectionType | string
): string {
  switch (type) {
    case "clarification":
      return "Clarification";
    case "omission_addition":
      return "Omission / Late Addition";
    case "error_correction":
      return "Error Correction";
    case "prescription_revision":
      return "Replacement Prescription Issued";
    default:
      return type;
  }
}

export function validateStartPatientVisitInput(input: {
  clinicId: string;
  appointmentId: string;
  expectedAppointmentVersion: number;
  idempotencyKey: string;
}):
  | {
      ok: true;
      data: {
        clinicId: string;
        appointmentId: string;
        expectedAppointmentVersion: number;
        idempotencyKey: string;
      };
    }
  | { ok: false; message: string } {
  if (!isValidUuid(input.clinicId) || !isValidUuid(input.appointmentId)) {
    return {
      ok: false,
      message: "Valid clinic and appointment identifiers are required.",
    };
  }
  if (!isValidUuid(input.idempotencyKey)) {
    return {
      ok: false,
      message: "Consultation request key is invalid.",
    };
  }
  if (
    !Number.isInteger(input.expectedAppointmentVersion) ||
    input.expectedAppointmentVersion < 1
  ) {
    return {
      ok: false,
      message: "Valid appointment version is required to start consultation.",
    };
  }
  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      appointmentId: input.appointmentId.trim(),
      expectedAppointmentVersion: input.expectedAppointmentVersion,
      idempotencyKey: input.idempotencyKey.trim(),
    },
  };
}

export function validateSaveVisitVitalsInput(input: SaveVisitVitalsInput):
  | { ok: true; data: SaveVisitVitalsInput }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId) || !isValidUuid(input.visitId)) {
    fieldErrors.visitId = "Valid clinic and visit identifiers are required.";
  }
  if (!isValidUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey = "Request idempotency key is invalid.";
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    fieldErrors.expectedVersion = "Valid visit version is required.";
  }

  if (input.mode === "void") {
    if (!isValidUuid(input.voidVitalId)) {
      fieldErrors.voidVitalId = "Select an active vital entry to void.";
    }
    const reasonRes = cleanRequiredText(
      input.voidReason,
      3,
      CLINICAL_TEXT_LIMITS.voidReason,
      false,
      "Void reason"
    );
    if (!reasonRes.ok) {
      fieldErrors.voidReason = reasonRes.message;
    }
    if (Object.keys(fieldErrors).length > 0) {
      return {
        ok: false,
        message: Object.values(fieldErrors)[0] ?? "Invalid vital void request.",
        fieldErrors,
      };
    }
    return {
      ok: true,
      data: {
        clinicId: input.clinicId.trim(),
        visitId: input.visitId.trim(),
        expectedVersion: input.expectedVersion,
        idempotencyKey: input.idempotencyKey.trim(),
        mode: "void",
        voidVitalId: input.voidVitalId!.trim(),
        voidReason: reasonRes.ok ? reasonRes.value : null,
      },
    };
  }

  const checkIntRange = (
    val: number | null | undefined,
    min: number,
    max: number,
    field: string,
    label: string
  ): number | null => {
    if (val === null || val === undefined) {
      return null;
    }
    if (!Number.isInteger(val) || val < min || val > max) {
      fieldErrors[field] = `${label} must be a whole number between ${min} and ${max}.`;
      return null;
    }
    return val;
  };

  const checkDecRange = (
    val: number | null | undefined,
    min: number,
    max: number,
    decimals: number,
    field: string,
    label: string
  ): number | null => {
    if (val === null || val === undefined) {
      return null;
    }
    const factor = 10 ** decimals;
    const rounded = Math.round(val * factor) / factor;
    if (
      !Number.isFinite(val) ||
      val < min ||
      val > max ||
      Math.abs(val - rounded) > 1e-9
    ) {
      fieldErrors[field] =
        `${label} must be between ${min} and ${max} (up to ${decimals} decimal place${decimals === 1 ? "" : "s"}).`;
      return null;
    }
    return rounded;
  };

  const sys = checkIntRange(
    input.bpSystolicMmhg,
    VITAL_PLAUSIBILITY_BOUNDS.bpSystolicMin,
    VITAL_PLAUSIBILITY_BOUNDS.bpSystolicMax,
    "bpSystolicMmhg",
    "Systolic BP (mmHg)"
  );
  const dia = checkIntRange(
    input.bpDiastolicMmhg,
    VITAL_PLAUSIBILITY_BOUNDS.bpDiastolicMin,
    VITAL_PLAUSIBILITY_BOUNDS.bpDiastolicMax,
    "bpDiastolicMmhg",
    "Diastolic BP (mmHg)"
  );
  if (sys !== null && dia !== null && dia >= sys) {
    fieldErrors.bpDiastolicMmhg =
      "Diastolic blood pressure must be lower than systolic blood pressure.";
  }

  const pulse = checkIntRange(
    input.pulseBpm,
    VITAL_PLAUSIBILITY_BOUNDS.pulseMin,
    VITAL_PLAUSIBILITY_BOUNDS.pulseMax,
    "pulseBpm",
    "Pulse rate (bpm)"
  );
  const rr = checkIntRange(
    input.respiratoryRate,
    VITAL_PLAUSIBILITY_BOUNDS.respiratoryRateMin,
    VITAL_PLAUSIBILITY_BOUNDS.respiratoryRateMax,
    "respiratoryRate",
    "Respiratory rate (/min)"
  );
  const temp = checkDecRange(
    input.temperatureC,
    VITAL_PLAUSIBILITY_BOUNDS.temperatureMinC,
    VITAL_PLAUSIBILITY_BOUNDS.temperatureMaxC,
    1,
    "temperatureC",
    "Temperature (°C)"
  );
  const spo2 = checkIntRange(
    input.spo2Pct,
    VITAL_PLAUSIBILITY_BOUNDS.spo2Min,
    VITAL_PLAUSIBILITY_BOUNDS.spo2Max,
    "spo2Pct",
    "SpO2 (%)"
  );
  const weight = checkDecRange(
    input.weightKg,
    VITAL_PLAUSIBILITY_BOUNDS.weightMinKg,
    VITAL_PLAUSIBILITY_BOUNDS.weightMaxKg,
    2,
    "weightKg",
    "Weight (kg)"
  );
  const height = checkDecRange(
    input.heightCm,
    VITAL_PLAUSIBILITY_BOUNDS.heightMinCm,
    VITAL_PLAUSIBILITY_BOUNDS.heightMaxCm,
    1,
    "heightCm",
    "Height (cm)"
  );

  const bmi = computeBmiPreview(weight, height);
  if (
    bmi !== null &&
    (bmi < VITAL_PLAUSIBILITY_BOUNDS.bmiMin ||
      bmi > VITAL_PLAUSIBILITY_BOUNDS.bmiMax)
  ) {
    fieldErrors.weightKg =
      "Computed BMI falls outside plausible range (5–150 kg/m²). Review weight and height.";
  }

  const notesRes = cleanOptionalText(
    input.notes,
    CLINICAL_TEXT_LIMITS.vitalsNotes,
    false,
    "Vitals note"
  );
  if (!notesRes.ok) {
    fieldErrors.notes = notesRes.message;
  }

  const hasAnyVital =
    sys !== null ||
    dia !== null ||
    pulse !== null ||
    rr !== null ||
    temp !== null ||
    spo2 !== null ||
    weight !== null ||
    height !== null;
  if (!hasAnyVital && Object.keys(fieldErrors).length === 0) {
    fieldErrors.bpSystolicMmhg =
      "Enter at least one vital sign measurement before saving.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ?? "Invalid vital sign measurement.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      visitId: input.visitId.trim(),
      expectedVersion: input.expectedVersion,
      idempotencyKey: input.idempotencyKey.trim(),
      mode: "record",
      bpSystolicMmhg: sys,
      bpDiastolicMmhg: dia,
      pulseBpm: pulse,
      respiratoryRate: rr,
      temperatureC: temp,
      spo2Pct: spo2,
      weightKg: weight,
      heightCm: height,
      notes: notesRes.ok ? notesRes.value : null,
    },
  };
}

export function validatePrescriptionItemsList(
  items: PrescriptionItemDraftInput[]
):
  | { ok: true; data: PrescriptionItemDraftInput[] }
  | { ok: false; message: string } {
  if (!Array.isArray(items)) {
    return { ok: false, message: "Prescription items must be an array." };
  }
  if (items.length > CLINICAL_MAX_ITEMS_PER_SECTION) {
    return {
      ok: false,
      message: `Prescriptions can contain at most ${CLINICAL_MAX_ITEMS_PER_SECTION} medicines.`,
    };
  }

  const normalized: PrescriptionItemDraftInput[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const row = items[i];
    if (!row) continue;
    const rowLabel = `Medicine #${i + 1}`;
    const nameRes = cleanRequiredText(
      row.medicineName,
      1,
      CLINICAL_TEXT_LIMITS.medicineName,
      false,
      `${rowLabel} name`
    );
    if (!nameRes.ok) return nameRes;

    const strengthRes = cleanOptionalText(
      row.strength,
      CLINICAL_TEXT_LIMITS.medicineStrength,
      false,
      `${rowLabel} strength`
    );
    if (!strengthRes.ok) return strengthRes;

    const dosageRes = cleanRequiredText(
      row.dosage,
      1,
      CLINICAL_TEXT_LIMITS.medicineDosage,
      false,
      `${rowLabel} dosage`
    );
    if (!dosageRes.ok) return dosageRes;

    if (
      typeof row.route !== "string" ||
      !(CLINICAL_MEDICATION_ROUTES as readonly string[]).includes(row.route)
    ) {
      return { ok: false, message: `${rowLabel} requires a valid route.` };
    }

    const freqRes = cleanRequiredText(
      row.frequency,
      1,
      CLINICAL_TEXT_LIMITS.medicineFrequency,
      false,
      `${rowLabel} frequency`
    );
    if (!freqRes.ok) return freqRes;

    const durRes = cleanRequiredText(
      row.durationText,
      1,
      CLINICAL_TEXT_LIMITS.medicineDurationText,
      false,
      `${rowLabel} duration`
    );
    if (!durRes.ok) return durRes;

    let durDays: number | null = null;
    if (row.durationDays !== null && row.durationDays !== undefined) {
      if (
        !Number.isInteger(row.durationDays) ||
        row.durationDays < 1 ||
        row.durationDays > 365
      ) {
        return {
          ok: false,
          message: `${rowLabel} duration in days must be between 1 and 365.`,
        };
      }
      durDays = row.durationDays;
    }

    const qtyRes = cleanOptionalText(
      row.quantityText,
      CLINICAL_TEXT_LIMITS.medicineQuantityText,
      false,
      `${rowLabel} quantity`
    );
    if (!qtyRes.ok) return qtyRes;

    const instrRes = cleanOptionalText(
      row.specialInstructions,
      CLINICAL_TEXT_LIMITS.medicineInstructions,
      false,
      `${rowLabel} instructions`
    );
    if (!instrRes.ok) return instrRes;

    normalized.push({
      medicineName: nameRes.value,
      strength: strengthRes.value,
      dosage: dosageRes.value,
      route: row.route,
      frequency: freqRes.value,
      durationText: durRes.value,
      durationDays: durDays,
      quantityText: qtyRes.value,
      specialInstructions: instrRes.value,
    });
  }

  return { ok: true, data: normalized };
}

export function validateUpdateVisitDraftInput(input: UpdateVisitDraftInput):
  | { ok: true; data: UpdateVisitDraftInput }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId) || !isValidUuid(input.visitId)) {
    fieldErrors.visitId = "Valid clinic and visit identifiers are required.";
  }
  if (!isValidUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey = "Draft save request key is invalid.";
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    fieldErrors.expectedVersion = "Valid draft version is required.";
  }

  const checkOpt = (
    val: string | null | undefined,
    limit: number,
    multi: boolean,
    field: string,
    label: string
  ): string | null => {
    const res = cleanOptionalText(val, limit, multi, label);
    if (!res.ok) {
      fieldErrors[field] = res.message;
      return null;
    }
    return res.value;
  };

  const chiefComplaints = checkOpt(
    input.chiefComplaints,
    CLINICAL_TEXT_LIMITS.chiefComplaints,
    true,
    "chiefComplaints",
    "Chief complaints"
  );
  const historyOfPresentIllness = checkOpt(
    input.historyOfPresentIllness,
    CLINICAL_TEXT_LIMITS.historyOfPresentIllness,
    true,
    "historyOfPresentIllness",
    "History of present illness"
  );
  const reportedMedicalHistory = checkOpt(
    input.reportedMedicalHistory,
    CLINICAL_TEXT_LIMITS.reportedMedicalHistory,
    true,
    "reportedMedicalHistory",
    "Patient-reported medical history"
  );
  const reportedAllergies = checkOpt(
    input.reportedAllergies,
    CLINICAL_TEXT_LIMITS.reportedAllergies,
    true,
    "reportedAllergies",
    "Patient-reported allergies"
  );
  const confirmedMedicalHistory = checkOpt(
    input.confirmedMedicalHistory,
    CLINICAL_TEXT_LIMITS.confirmedMedicalHistory,
    true,
    "confirmedMedicalHistory",
    "Doctor-confirmed medical history"
  );
  const confirmedAllergies = checkOpt(
    input.confirmedAllergies,
    CLINICAL_TEXT_LIMITS.confirmedAllergies,
    true,
    "confirmedAllergies",
    "Doctor-confirmed allergies"
  );
  const clinicalExamination = checkOpt(
    input.clinicalExamination,
    CLINICAL_TEXT_LIMITS.clinicalExamination,
    true,
    "clinicalExamination",
    "Clinical examination findings"
  );
  const clinicalAssessment = checkOpt(
    input.clinicalAssessment,
    CLINICAL_TEXT_LIMITS.clinicalAssessment,
    true,
    "clinicalAssessment",
    "Clinical assessment"
  );
  const treatmentPlan = checkOpt(
    input.treatmentPlan,
    CLINICAL_TEXT_LIMITS.treatmentPlan,
    true,
    "treatmentPlan",
    "Treatment plan"
  );
  const followUpInstructions = checkOpt(
    input.followUpInstructions,
    CLINICAL_TEXT_LIMITS.followUpInstructions,
    true,
    "followUpInstructions",
    "Follow-up instructions"
  );
  const prescriptionGeneralInstructions = checkOpt(
    input.prescriptionGeneralInstructions,
    CLINICAL_TEXT_LIMITS.prescriptionGeneralInstructions,
    true,
    "prescriptionGeneralInstructions",
    "Prescription general instructions"
  );

  let bloodGroup: PatientBloodGroup | null = null;
  if (input.bloodGroup !== null && input.bloodGroup !== undefined) {
    if (!(CLINICAL_BLOOD_GROUPS as readonly string[]).includes(input.bloodGroup)) {
      fieldErrors.bloodGroup = "Select a valid blood group.";
    } else {
      bloodGroup = input.bloodGroup;
    }
  }

  let recommendedFollowUpDate: string | null = null;
  if (input.recommendedFollowUpDate) {
    const trimmedDate = input.recommendedFollowUpDate.trim();
    if (!isValidIsoDate(trimmedDate)) {
      fieldErrors.recommendedFollowUpDate =
        "Follow-up date must be a valid YYYY-MM-DD calendar date.";
    } else if (input.visitDate && trimmedDate < input.visitDate) {
      fieldErrors.recommendedFollowUpDate =
        "Recommended follow-up date cannot be earlier than the visit date.";
    } else {
      recommendedFollowUpDate = trimmedDate;
    }
  }

  const normalizedDx: DiagnosisDraftInput[] = [];
  if (!Array.isArray(input.diagnoses)) {
    fieldErrors.diagnoses = "Diagnoses must be an array.";
  } else if (input.diagnoses.length > CLINICAL_MAX_ITEMS_PER_SECTION) {
    fieldErrors.diagnoses = `At most ${CLINICAL_MAX_ITEMS_PER_SECTION} diagnoses can be entered.`;
  } else {
    let primaryCount = 0;
    for (let i = 0; i < input.diagnoses.length; i += 1) {
      const dx = input.diagnoses[i];
      if (!dx) continue;
      if (dx.diagnosisType !== "primary" && dx.diagnosisType !== "secondary") {
        fieldErrors.diagnoses = `Diagnosis #${i + 1} must be primary or secondary.`;
        break;
      }
      if (dx.diagnosisType === "primary") {
        primaryCount += 1;
        if (primaryCount > 1) {
          fieldErrors.diagnoses =
            "Only one primary diagnosis can be marked per visit.";
          break;
        }
      }
      if (dx.certainty !== "provisional" && dx.certainty !== "confirmed") {
        fieldErrors.diagnoses = `Diagnosis #${i + 1} certainty must be provisional or confirmed.`;
        break;
      }
      const dxTextRes = cleanRequiredText(
        dx.diagnosisText,
        2,
        CLINICAL_TEXT_LIMITS.diagnosisText,
        false,
        `Diagnosis #${i + 1}`
      );
      if (!dxTextRes.ok) {
        fieldErrors.diagnoses = dxTextRes.message;
        break;
      }
      const dxNotesRes = cleanOptionalText(
        dx.clinicalNotes,
        CLINICAL_TEXT_LIMITS.diagnosisNotes,
        true,
        `Diagnosis #${i + 1} notes`
      );
      if (!dxNotesRes.ok) {
        fieldErrors.diagnoses = dxNotesRes.message;
        break;
      }
      normalizedDx.push({
        diagnosisType: dx.diagnosisType,
        certainty: dx.certainty,
        diagnosisText: dxTextRes.value,
        clinicalNotes: dxNotesRes.value,
      });
    }
  }

  const rxValidation = validatePrescriptionItemsList(input.prescriptionItems);
  if (!rxValidation.ok) {
    fieldErrors.prescriptionItems = rxValidation.message;
  }

  const normalizedInv: InvestigationDraftInput[] = [];
  if (!Array.isArray(input.investigations)) {
    fieldErrors.investigations = "Investigations must be an array.";
  } else if (input.investigations.length > CLINICAL_MAX_ITEMS_PER_SECTION) {
    fieldErrors.investigations = `At most ${CLINICAL_MAX_ITEMS_PER_SECTION} investigation recommendations can be entered.`;
  } else {
    for (let i = 0; i < input.investigations.length; i += 1) {
      const inv = input.investigations[i];
      if (!inv) continue;
      if (
        inv.category !== "laboratory" &&
        inv.category !== "imaging" &&
        inv.category !== "diagnostic_procedure" &&
        inv.category !== "other"
      ) {
        fieldErrors.investigations = `Investigation #${i + 1} requires a valid category.`;
        break;
      }
      if (inv.urgency !== "routine" && inv.urgency !== "urgent") {
        fieldErrors.investigations = `Investigation #${i + 1} urgency must be routine or urgent.`;
        break;
      }
      const testRes = cleanRequiredText(
        inv.testName,
        2,
        CLINICAL_TEXT_LIMITS.investigationTestName,
        false,
        `Investigation #${i + 1} test name`
      );
      if (!testRes.ok) {
        fieldErrors.investigations = testRes.message;
        break;
      }
      const indRes = cleanOptionalText(
        inv.clinicalIndication,
        CLINICAL_TEXT_LIMITS.investigationIndication,
        false,
        `Investigation #${i + 1} indication`
      );
      if (!indRes.ok) {
        fieldErrors.investigations = indRes.message;
        break;
      }
      const invInstrRes = cleanOptionalText(
        inv.specialInstructions,
        CLINICAL_TEXT_LIMITS.investigationInstructions,
        false,
        `Investigation #${i + 1} instructions`
      );
      if (!invInstrRes.ok) {
        fieldErrors.investigations = invInstrRes.message;
        break;
      }
      normalizedInv.push({
        category: inv.category,
        testName: testRes.value,
        clinicalIndication: indRes.value,
        urgency: inv.urgency,
        specialInstructions: invInstrRes.value,
      });
    }
  }

  if (Object.keys(fieldErrors).length > 0 || !rxValidation.ok) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ?? "Invalid consultation draft input.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      visitId: input.visitId.trim(),
      expectedVersion: input.expectedVersion,
      idempotencyKey: input.idempotencyKey.trim(),
      visitDate: input.visitDate ?? null,
      chiefComplaints,
      historyOfPresentIllness,
      reportedMedicalHistory,
      reportedAllergies,
      confirmedMedicalHistory,
      confirmedAllergies,
      bloodGroup,
      clinicalExamination,
      clinicalAssessment,
      treatmentPlan,
      followUpInstructions,
      recommendedFollowUpDate,
      diagnoses: normalizedDx,
      prescriptionGeneralInstructions,
      prescriptionItems: rxValidation.data,
      investigations: normalizedInv,
    },
  };
}

export function validateFinalizeVisitInput(input: {
  clinicId: string;
  visitId: string;
  expectedVisitVersion: number;
  expectedAppointmentVersion: number;
  confirmFinalize: boolean;
  idempotencyKey: string;
}):
  | {
      ok: true;
      data: {
        clinicId: string;
        visitId: string;
        expectedVisitVersion: number;
        expectedAppointmentVersion: number;
        confirmFinalize: boolean;
        idempotencyKey: string;
      };
    }
  | { ok: false; message: string } {
  if (!isValidUuid(input.clinicId) || !isValidUuid(input.visitId)) {
    return {
      ok: false,
      message: "Valid clinic and visit identifiers are required.",
    };
  }
  if (!isValidUuid(input.idempotencyKey)) {
    return { ok: false, message: "Finalization request key is invalid." };
  }
  if (
    !Number.isInteger(input.expectedVisitVersion) ||
    input.expectedVisitVersion < 1 ||
    !Number.isInteger(input.expectedAppointmentVersion) ||
    input.expectedAppointmentVersion < 2
  ) {
    return {
      ok: false,
      message: "Valid consultation and appointment versions are required.",
    };
  }
  if (!input.confirmFinalize) {
    return {
      ok: false,
      message:
        "Explicitly confirm completion before finalizing this clinical record.",
    };
  }
  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      visitId: input.visitId.trim(),
      expectedVisitVersion: input.expectedVisitVersion,
      expectedAppointmentVersion: input.expectedAppointmentVersion,
      confirmFinalize: true,
      idempotencyKey: input.idempotencyKey.trim(),
    },
  };
}

export function validateAmendVisitInput(input: AmendVisitInput):
  | { ok: true; data: AmendVisitInput }
  | { ok: false; message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId) || !isValidUuid(input.visitId)) {
    fieldErrors.visitId = "Valid clinic and visit identifiers are required.";
  }
  if (!isValidUuid(input.idempotencyKey)) {
    fieldErrors.idempotencyKey = "Amendment request key is invalid.";
  }
  if (
    !Number.isInteger(input.expectedVisitVersion) ||
    input.expectedVisitVersion < 2
  ) {
    fieldErrors.expectedVisitVersion = "Valid finalized visit version required.";
  }
  if (
    !(AMENDMENT_TARGET_SECTIONS as readonly string[]).includes(
      input.targetSection
    )
  ) {
    fieldErrors.targetSection = "Select a valid clinical record section.";
  }
  if (
    !(AMENDMENT_CORRECTION_TYPES as readonly string[]).includes(
      input.correctionType
    )
  ) {
    fieldErrors.correctionType = "Select a valid amendment correction type.";
  }

  const reasonRes = cleanRequiredText(
    input.reasonText,
    3,
    CLINICAL_TEXT_LIMITS.amendmentReason,
    true,
    "Amendment reason"
  );
  if (!reasonRes.ok) {
    fieldErrors.reasonText = reasonRes.message;
  }

  const amendRes = cleanRequiredText(
    input.amendmentText,
    2,
    CLINICAL_TEXT_LIMITS.amendmentText,
    true,
    "Amendment note"
  );
  if (!amendRes.ok) {
    fieldErrors.amendmentText = amendRes.message;
  }

  const instrRes = cleanOptionalText(
    input.replacementGeneralInstructions,
    CLINICAL_TEXT_LIMITS.prescriptionGeneralInstructions,
    true,
    "Replacement prescription general instructions"
  );
  if (!instrRes.ok) {
    fieldErrors.replacementGeneralInstructions = instrRes.message;
  }

  let normalizedItems: PrescriptionItemDraftInput[] | null = null;
  if (input.correctionType === "prescription_revision") {
    if (input.targetSection !== "prescription") {
      fieldErrors.targetSection =
        "Prescription revisions must target the prescription section.";
    }
    if (!input.replacementItems || input.replacementItems.length === 0) {
      fieldErrors.replacementItems =
        "Add at least one medicine item for a replacement prescription.";
    } else {
      const rxRes = validatePrescriptionItemsList(input.replacementItems);
      if (!rxRes.ok) {
        fieldErrors.replacementItems = rxRes.message;
      } else {
        normalizedItems = rxRes.data;
      }
    }
  } else if (
    input.replacementItems !== null &&
    input.replacementItems !== undefined
  ) {
    fieldErrors.replacementItems =
      "Replacement prescription items are only supported for prescription revisions.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message: Object.values(fieldErrors)[0] ?? "Invalid clinical amendment.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      visitId: input.visitId.trim(),
      expectedVisitVersion: input.expectedVisitVersion,
      idempotencyKey: input.idempotencyKey.trim(),
      targetSection: input.targetSection,
      correctionType: input.correctionType,
      reasonText: reasonRes.ok ? reasonRes.value : "",
      amendmentText: amendRes.ok ? amendRes.value : "",
      replacementGeneralInstructions: instrRes.ok ? instrRes.value : null,
      replacementItems: normalizedItems,
    },
  };
}

/**
 * Pure helper managing clinical operation idempotency keys across ambiguous retries.
 */
export function resolveVisitMutationIdempotencyKey(params: {
  previousKey: string | null;
  previousSignature: string | null;
  nextSignatureObj: Record<string, unknown>;
  generateKey: () => string;
}): { key: string; signature: string } {
  const nextSignature = JSON.stringify(params.nextSignatureObj);
  if (
    params.previousKey &&
    params.previousSignature &&
    params.previousSignature === nextSignature
  ) {
    return { key: params.previousKey, signature: nextSignature };
  }
  return { key: params.generateKey(), signature: nextSignature };
}

export type ClinicalFeatureAccessMode = "denied" | "feature_disabled" | "enabled";

/**
 * Pure launch-gate UI guard: practitioners must hold active clinical capability first,
 * and clinical consultation fetching is strictly blocked unless the launch gate is enabled.
 */
export function evaluateClinicalFeatureVisibility(params: {
  hasPractitionerCapability: boolean;
  clinicalConsultationsEnabled: boolean;
}): {
  accessMode: ClinicalFeatureAccessMode;
  allowClinicalFetch: boolean;
  showDisabledNotice: boolean;
} {
  if (!params.hasPractitionerCapability) {
    return {
      accessMode: "denied",
      allowClinicalFetch: false,
      showDisabledNotice: false,
    };
  }
  if (!params.clinicalConsultationsEnabled) {
    return {
      accessMode: "feature_disabled",
      allowClinicalFetch: false,
      showDisabledNotice: true,
    };
  }
  return {
    accessMode: "enabled",
    allowClinicalFetch: true,
    showDisabledNotice: false,
  };
}

export interface ConsultationRefreshSyncDecision {
  identityChanged: boolean;
  bundleChanged: boolean;
  serverDraftChanged: boolean;
  conflictDetected: boolean;
  finalizedElsewhereWithUnsavedEdits: boolean;
  shouldResetDraftForm: boolean;
  shouldAdvanceVisitVersion: boolean;
}

/**
 * Distinguishes vitals-only server refreshes from concurrent clinical draft edits.
 * Preserves unsaved local draft typing when only vitals changed, while blocking silent
 * version advancement and flagging an explicit conflict whenever server draft notes
 * diverged concurrently.
 */
export function evaluateConsultationRefreshSync(params: {
  prevIdentityKey: string;
  nextIdentityKey: string;
  prevBundleKey: string;
  nextBundleKey: string;
  prevSavedDraftSerialized: string;
  nextServerDraftSerialized: string;
  isDirty: boolean;
  forceReload?: boolean;
}): ConsultationRefreshSyncDecision {
  const identityChanged = params.prevIdentityKey !== params.nextIdentityKey;
  const bundleChanged = params.prevBundleKey !== params.nextBundleKey;
  const serverDraftChanged =
    params.prevSavedDraftSerialized !== params.nextServerDraftSerialized;

  const [prevVisitId, prevStatus] = params.prevIdentityKey.split(":");
  const [nextVisitId, nextStatus] = params.nextIdentityKey.split(":");
  const finalizedElsewhereWithUnsavedEdits =
    prevVisitId === nextVisitId &&
    prevStatus === "draft" &&
    nextStatus === "finalized" &&
    params.isDirty;

  if (identityChanged) {
    return {
      identityChanged,
      bundleChanged,
      serverDraftChanged,
      conflictDetected: false,
      finalizedElsewhereWithUnsavedEdits,
      shouldResetDraftForm: true,
      shouldAdvanceVisitVersion: true,
    };
  }

  if (!bundleChanged && !params.forceReload) {
    return {
      identityChanged: false,
      bundleChanged: false,
      serverDraftChanged,
      conflictDetected: false,
      finalizedElsewhereWithUnsavedEdits: false,
      shouldResetDraftForm: false,
      shouldAdvanceVisitVersion: false,
    };
  }

  if (Boolean(params.forceReload) || !params.isDirty) {
    return {
      identityChanged: false,
      bundleChanged,
      serverDraftChanged,
      conflictDetected: false,
      finalizedElsewhereWithUnsavedEdits: false,
      shouldResetDraftForm: true,
      shouldAdvanceVisitVersion: true,
    };
  }

  // Dirty local draft during a same-visit refresh:
  // If remote clinical draft notes changed concurrently, NEVER bump local visitVersion
  // (doing so would allow the dirty Save Draft to silently overwrite remote edits).
  const conflictDetected = serverDraftChanged;
  return {
    identityChanged: false,
    bundleChanged,
    serverDraftChanged,
    conflictDetected,
    finalizedElsewhereWithUnsavedEdits: false,
    shouldResetDraftForm: false,
    shouldAdvanceVisitVersion: !conflictDetected,
  };
}
