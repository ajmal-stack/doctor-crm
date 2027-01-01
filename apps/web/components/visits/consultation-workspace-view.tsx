"use client";

import React, {
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeftOutlined,
  CalendarOutlined,
  CheckCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  FileProtectOutlined,
  LockOutlined,
  MedicineBoxOutlined,
  PlusOutlined,
  PrinterOutlined,
  ReloadOutlined,
  SaveOutlined,
  UserOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Descriptions,
  Input,
  InputNumber,
  Modal,
  Select,
  Tag,
  Typography,
} from "antd";
import {
  PageHeader,
  SectionCard,
  SecurityNoticeBanner,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import { useUnsavedChangesGuard } from "@/components/navigation/unsaved-navigation-guard";
import {
  formatClinicDateLabel,
  formatClinicTimeRange,
} from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { formatPatientAgeSummary } from "@/lib/patients/validation";
import {
  type DiagnosisCertainty,
  type DiagnosisType,
  getAppointmentStatusLabel,
  getBloodGroupLabel,
  getDiagnosisCertaintyLabel,
  getDiagnosisTypeLabel,
  getInvestigationCategoryLabel,
  getInvestigationUrgencyLabel,
  getPatientGenderLabel,
  getPrescriptionStatusLabel,
  getVisitStatusLabel,
  hasClinicPermission,
  type ClinicRole,
  type InvestigationCategory,
  type InvestigationUrgency,
  type PatientBloodGroup,
} from "@/lib/rbac/permissions";
import {
  finalizePatientVisitAction,
  updatePatientVisitDraftAction,
} from "@/lib/visits/actions";
import type {
  PatientVisitBundle,
  PatientVisitHistoryRow,
  VisitHistoryKeysetCursor,
} from "@/lib/visits/data";
import {
  CLINICAL_BLOOD_GROUPS,
  CLINICAL_MEDICATION_ROUTES,
  CLINICAL_TEXT_LIMITS,
  type DiagnosisDraftInput,
  evaluateConsultationRefreshSync,
  getAmendmentCorrectionTypeLabel,
  getAmendmentSectionLabel,
  getMedicationRouteLabel,
  type InvestigationDraftInput,
  type MedicationRoute,
  type PrescriptionItemDraftInput,
  resolveVisitMutationIdempotencyKey,
} from "@/lib/visits/validation";
import { PatientClinicalHistoryPanel } from "./patient-clinical-history-panel";
import { VisitAmendmentModal } from "./visit-amendment-modal";
import { VisitVitalsPanel } from "./visit-vitals-panel";

const { Text } = Typography;

function formatTimestamp(iso: string | null, tz: string): string {
  if (!iso) return "Not recorded";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: tz || "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

interface DraftFormSnapshot {
  chiefComplaints: string;
  historyOfPresentIllness: string;
  reportedMedicalHistory: string;
  reportedAllergies: string;
  confirmedMedicalHistory: string;
  confirmedAllergies: string;
  bloodGroup: PatientBloodGroup | null;
  clinicalExamination: string;
  clinicalAssessment: string;
  treatmentPlan: string;
  followUpInstructions: string;
  recommendedFollowUpDate: string;
  diagnoses: DiagnosisDraftInput[];
  prescriptionGeneralInstructions: string;
  prescriptionItems: PrescriptionItemDraftInput[];
  investigations: InvestigationDraftInput[];
}

function buildFormFromBundle(bundle: PatientVisitBundle): DraftFormSnapshot {
  const draftRx =
    bundle.prescriptions.find((r) => r.status === "draft") ??
    bundle.prescriptions.find((r) => r.status === "issued") ??
    null;

  return {
    chiefComplaints: bundle.visit.chiefComplaints ?? "",
    historyOfPresentIllness: bundle.visit.historyOfPresentIllness ?? "",
    reportedMedicalHistory: bundle.visit.reportedMedicalHistory ?? "",
    reportedAllergies: bundle.visit.reportedAllergies ?? "",
    confirmedMedicalHistory: bundle.visit.confirmedMedicalHistory ?? "",
    confirmedAllergies: bundle.visit.confirmedAllergies ?? "",
    bloodGroup: bundle.visit.bloodGroup ?? null,
    clinicalExamination: bundle.visit.clinicalExamination ?? "",
    clinicalAssessment: bundle.visit.clinicalAssessment ?? "",
    treatmentPlan: bundle.visit.treatmentPlan ?? "",
    followUpInstructions: bundle.visit.followUpInstructions ?? "",
    recommendedFollowUpDate: bundle.visit.recommendedFollowUpDate ?? "",
    diagnoses: bundle.diagnoses.map((d) => ({
      diagnosisType: d.diagnosisType,
      certainty: d.certainty,
      diagnosisText: d.diagnosisText,
      clinicalNotes: d.clinicalNotes ?? "",
    })),
    prescriptionGeneralInstructions: draftRx?.generalInstructions ?? "",
    prescriptionItems:
      draftRx?.items.map((m) => ({
        medicineName: m.medicineName,
        strength: m.strength ?? "",
        dosage: m.dosage,
        route: m.route,
        frequency: m.frequency,
        durationText: m.durationText,
        durationDays: m.durationDays,
        quantityText: m.quantityText ?? "",
        specialInstructions: m.specialInstructions ?? "",
      })) ?? [],
    investigations: bundle.investigations.map((inv) => ({
      category: inv.category,
      testName: inv.testName,
      clinicalIndication: inv.clinicalIndication ?? "",
      urgency: inv.urgency,
      specialInstructions: inv.specialInstructions ?? "",
    })),
  };
}

export function ConsultationWorkspaceView({
  clinicId,
  clinicName,
  currentRole,
  bundle,
  historyRows,
  historyHasMore,
  historyNextCursor,
  historyError = null,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  bundle: PatientVisitBundle;
  historyRows: PatientVisitHistoryRow[];
  historyHasMore: boolean;
  historyNextCursor: VisitHistoryKeysetCursor | null;
  historyError?: { code?: string; message: string } | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const initialSnapshot = useMemo(() => buildFormFromBundle(bundle), [bundle]);
  const initialSerialized = useMemo(
    () => JSON.stringify(initialSnapshot),
    [initialSnapshot]
  );
  const visitIdentityKey = `${bundle.visit.id}:${bundle.visit.status}`;
  const bundleSyncKey = `${bundle.visit.id}:${bundle.visit.version}:${bundle.visit.status}:${bundle.visit.updatedAt}:${bundle.appointment.version}`;
  const [syncedIdentityKey, setSyncedIdentityKey] =
    useState<string>(visitIdentityKey);
  const [syncedKey, setSyncedKey] = useState<string>(bundleSyncKey);
  const [savedSerialized, setSavedSerialized] =
    useState<string>(initialSerialized);
  const [form, setForm] = useState<DraftFormSnapshot>(initialSnapshot);
  const [visitVersion, setVisitVersion] = useState<number>(bundle.visit.version);
  const [apptVersion, setApptVersion] = useState<number>(
    bundle.appointment.version
  );
  const [draftConflict, setDraftConflict] = useState<{
    serverVersion: number;
  } | null>(null);

  const isDraft = bundle.visit.status === "draft";
  const canEditDraft = isDraft && bundle.visit.isTreatingPractitioner;
  const canAmend = !isDraft && bundle.visit.isTreatingPractitioner;
  const canBookFollowUp = hasClinicPermission(
    currentRole,
    "appointments.create"
  );

  const isDirty = useMemo(
    () => canEditDraft && JSON.stringify(form) !== savedSerialized,
    [canEditDraft, form, savedSerialized]
  );

  useUnsavedChangesGuard({
    id: `visit-workspace-${bundle.visit.id}`,
    isDirty,
    title: "Unsaved Clinical Draft Changes",
    message:
      "You have unsaved consultation edits in memory. Save Draft before navigating away or discard your edits.",
    onDiscard: () => {
      setForm(JSON.parse(savedSerialized) as DraftFormSnapshot);
    },
  });

  const [banner, setBanner] = useState<{
    type: "success" | "warning" | "error";
    title: string;
    description: string;
    isStale?: boolean;
  } | null>(null);

  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [amendOpen, setAmendOpen] = useState(false);

  const draftIdemRef = useRef<{ key: string | null; sig: string | null }>({
    key: null,
    sig: null,
  });
  const finalizeIdemRef = useRef<{ key: string | null; sig: string | null }>({
    key: null,
    sig: null,
  });

  // Distinguish vitals-only version refreshes from concurrent clinical draft changes
  // so another session's committed clinical notes can never be silently overwritten.
  const refreshSyncDecision = evaluateConsultationRefreshSync({
    prevIdentityKey: syncedIdentityKey,
    nextIdentityKey: visitIdentityKey,
    prevBundleKey: syncedKey,
    nextBundleKey: bundleSyncKey,
    prevSavedDraftSerialized: savedSerialized,
    nextServerDraftSerialized: initialSerialized,
    isDirty,
  });

  if (
    refreshSyncDecision.identityChanged ||
    refreshSyncDecision.bundleChanged
  ) {
    setSyncedIdentityKey(visitIdentityKey);
    setSyncedKey(bundleSyncKey);
    setApptVersion(bundle.appointment.version);

    if (refreshSyncDecision.shouldAdvanceVisitVersion) {
      setVisitVersion(bundle.visit.version);
    }

    if (refreshSyncDecision.shouldResetDraftForm) {
      setDraftConflict(null);
      setSavedSerialized(initialSerialized);
      setForm(initialSnapshot);
      if (refreshSyncDecision.finalizedElsewhereWithUnsavedEdits) {
        setFinalizeOpen(false);
        setBanner({
          type: "warning",
          title: "Consultation finalized in another session",
          description:
            "Another practitioner session finalized and locked this consultation while you had unsaved draft edits. Draft editing is disabled and the finalized server record is loaded.",
        });
      }
    } else if (refreshSyncDecision.conflictDetected) {
      setFinalizeOpen(false);
      setDraftConflict({ serverVersion: bundle.visit.version });
      setBanner({
        type: "warning",
        title: `Concurrent draft conflict detected (server v${bundle.visit.version})`,
        description: `Another session committed different clinical documentation (v${bundle.visit.version}) while you had unsaved edits from v${visitVersion}. Your unsaved notes stay preserved below, and saving is paused to protect committed server notes. Copy what you need, then click Reload Server Version.`,
        isStale: true,
      });
    }
  }

  const ageSummary = formatPatientAgeSummary(
    bundle.patient.dateOfBirth,
    bundle.patient.approximateBirthYear,
    bundle.visit.timezone
  );

  const activeIssuedRx =
    bundle.prescriptions.find((p) => p.status === "issued") ?? null;
  const supersededRxs = bundle.prescriptions.filter(
    (p) => p.status === "superseded"
  );

  const handleStaleConflict = (currentVer?: number, message?: string) => {
    const resolvedVer = currentVer ?? visitVersion + 1;
    setFinalizeOpen(false);
    setDraftConflict({ serverVersion: resolvedVer });
    setBanner({
      type: "warning",
      title: `Draft conflict detected (server v${resolvedVer})`,
      description:
        message ??
        `Server version is now v${resolvedVer}. Your unsaved notes remain preserved below, and saving is paused until you reload server state.`,
      isStale: true,
    });
  };

  const handleReloadServerState = () => {
    draftIdemRef.current = { key: null, sig: null };
    setDraftConflict(null);
    setBanner(null);
    setForm(initialSnapshot);
    setSavedSerialized(initialSerialized);
    setVisitVersion(bundle.visit.version);
    setApptVersion(bundle.appointment.version);
    router.refresh();
  };

  const handleSaveDraft = (afterSaveCallback?: (newVisitVer: number) => void) => {
    if (draftConflict) {
      setBanner({
        type: "warning",
        title: `Resolve draft conflict before saving (server v${draftConflict.serverVersion})`,
        description:
          "Reload Server Version first so another session's committed clinical changes are not overwritten.",
        isStale: true,
      });
      return;
    }
    setBanner(null);
    const payload = {
      clinicId,
      visitId: bundle.visit.id,
      expectedVersion: visitVersion,
      visitDate: bundle.visit.visitDate,
      chiefComplaints: form.chiefComplaints || null,
      historyOfPresentIllness: form.historyOfPresentIllness || null,
      reportedMedicalHistory: form.reportedMedicalHistory || null,
      reportedAllergies: form.reportedAllergies || null,
      confirmedMedicalHistory: form.confirmedMedicalHistory || null,
      confirmedAllergies: form.confirmedAllergies || null,
      bloodGroup: form.bloodGroup,
      clinicalExamination: form.clinicalExamination || null,
      clinicalAssessment: form.clinicalAssessment || null,
      treatmentPlan: form.treatmentPlan || null,
      followUpInstructions: form.followUpInstructions || null,
      recommendedFollowUpDate: form.recommendedFollowUpDate || null,
      diagnoses: form.diagnoses,
      prescriptionGeneralInstructions:
        form.prescriptionGeneralInstructions || null,
      prescriptionItems: form.prescriptionItems,
      investigations: form.investigations,
    };

    const idem = resolveVisitMutationIdempotencyKey({
      previousKey: draftIdemRef.current.key,
      previousSignature: draftIdemRef.current.sig,
      nextSignatureObj: payload,
      generateKey: () => crypto.randomUUID(),
    });
    draftIdemRef.current = { key: idem.key, sig: idem.signature };

    startTransition(async () => {
      try {
        const res = await updatePatientVisitDraftAction({
          ...payload,
          idempotencyKey: idem.key,
        });

        if (!res.ok || !res.data) {
          if (res.code === "STALE_WRITE") {
            handleStaleConflict(res.currentVersion, res.message);
            return;
          }
          setBanner({
            type: res.code === "RATE_LIMITED" ? "warning" : "error",
            title:
              res.code === "RATE_LIMITED"
                ? "Draft save temporarily rate-limited"
                : "Could not save consultation draft",
            description: res.message ?? "Review highlighted fields and retry.",
          });
          return;
        }

        draftIdemRef.current = { key: null, sig: null };
        setSavedSerialized(JSON.stringify(form));
        setVisitVersion(res.data.visitVersion);
        setBanner({
          type: "success",
          title: `Draft saved (v${res.data.visitVersion})`,
          description: res.data.idempotentReplay
            ? "Confirmed server state matched your previous save request."
            : "All draft sections, diagnoses, medicines, and investigations were saved atomically.",
        });
        if (afterSaveCallback) {
          afterSaveCallback(res.data.visitVersion);
        } else {
          router.refresh();
        }
      } catch {
        // Keep draftIdemRef.current intact so retrying unchanged draft hits server idempotency safely.
        setBanner({
          type: "warning",
          title: "Connection interrupted while saving draft",
          description:
            "Your draft save may have already completed on the server before the connection dropped. Click Save Draft again with the same edits to safely retry without duplicating writes, or reload server state.",
          isStale: true,
        });
      }
    });
  };

  const runFinalize = (verToUse: number) => {
    const idem = resolveVisitMutationIdempotencyKey({
      previousKey: finalizeIdemRef.current.key,
      previousSignature: finalizeIdemRef.current.sig,
      nextSignatureObj: {
        clinicId,
        visitId: bundle.visit.id,
        expectedVisitVersion: verToUse,
        expectedAppointmentVersion: apptVersion,
      },
      generateKey: () => crypto.randomUUID(),
    });
    finalizeIdemRef.current = { key: idem.key, sig: idem.signature };

    startTransition(async () => {
      try {
        const res = await finalizePatientVisitAction({
          clinicId,
          visitId: bundle.visit.id,
          expectedVisitVersion: verToUse,
          expectedAppointmentVersion: apptVersion,
          confirmFinalize: true,
          idempotencyKey: idem.key,
        });

        setFinalizeOpen(false);
        if (!res.ok || !res.data) {
          if (res.code === "STALE_WRITE") {
            handleStaleConflict(res.currentVersion, res.message);
            return;
          }
          setBanner({
            type: res.code === "RATE_LIMITED" ? "warning" : "error",
            title: "Consultation could not be finalized",
            description:
              res.message ?? "Please resolve the issue and try finalizing again.",
          });
          return;
        }

        finalizeIdemRef.current = { key: null, sig: null };
        setBanner({
          type: "success",
          title: `Consultation Finalized (${res.data.visitCode})`,
          description: res.data.prescriptionCode
            ? `Appointment marked completed and prescription ${res.data.prescriptionCode} issued.`
            : "Appointment marked completed and clinical record locked.",
        });
        router.refresh();
      } catch {
        // Keep finalizeIdemRef.current intact so retrying finalization does not allocate duplicate RX-*.
        setFinalizeOpen(false);
        setBanner({
          type: "warning",
          title: "Connection interrupted during finalization",
          description:
            "Finalization may have already completed on the server before the connection dropped. Click Complete & Finalize again to confirm safely without issuing a duplicate prescription, or reload server state.",
          isStale: true,
        });
      }
    });
  };

  const handleConfirmFinalize = () => {
    setFinalizeOpen(false);
    if (draftConflict) {
      handleStaleConflict(draftConflict.serverVersion);
      return;
    }
    if (isDirty) {
      handleSaveDraft((newVer) => runFinalize(newVer));
      return;
    }
    runFinalize(visitVersion);
  };

  const handleCopyPriorReference = () => {
    const ref = bundle.priorClinicalReference;
    if (!ref || !canEditDraft) return;
    setForm((prev) => ({
      ...prev,
      confirmedAllergies:
        prev.confirmedAllergies.trim().length > 0
          ? prev.confirmedAllergies
          : ref.confirmedAllergies ?? "",
      confirmedMedicalHistory:
        prev.confirmedMedicalHistory.trim().length > 0
          ? prev.confirmedMedicalHistory
          : ref.confirmedMedicalHistory ?? "",
      bloodGroup: prev.bloodGroup ?? ref.bloodGroup ?? null,
    }));
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Consultation ${bundle.visit.visitCode}`}
        subtitle={`${bundle.patient.fullName} (${bundle.patient.patientCode}) · ${formatClinicDateLabel(bundle.visit.visitDate, bundle.visit.timezone)} · ${clinicName}`}
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              label={`${getVisitStatusLabel(bundle.visit.status)} v${visitVersion}`}
              tone={isDraft ? "warning" : "success"}
            />
            <Tag className="m-0 font-mono text-xs">
              {bundle.appointment.appointmentCode} ·{" "}
              {getAppointmentStatusLabel(bundle.appointment.status)}
            </Tag>
            {isDirty ? (
              <Tag color="gold" className="m-0">
                Unsaved edits
              </Tag>
            ) : null}
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={buildDashboardHref(
                `/dashboard/appointments/${bundle.appointment.id}`,
                clinicId
              )}
            >
              <Button icon={<ArrowLeftOutlined />}>Appointment</Button>
            </Link>

            {canEditDraft ? (
              <>
                <Button
                  icon={<SaveOutlined />}
                  onClick={() => handleSaveDraft()}
                  loading={isPending}
                  disabled={
                    Boolean(draftConflict) ||
                    (!isDirty && savedSerialized === JSON.stringify(form))
                  }
                >
                  Save Draft
                </Button>
                <Button
                  type="primary"
                  icon={<FileProtectOutlined />}
                  onClick={() => setFinalizeOpen(true)}
                  loading={isPending}
                  disabled={Boolean(draftConflict)}
                >
                  Complete & Finalize
                </Button>
              </>
            ) : null}

            {!isDraft && activeIssuedRx ? (
              <Link
                href={buildDashboardHref(
                  `/dashboard/visits/${bundle.visit.id}/prescription`,
                  clinicId
                )}
              >
                <Button icon={<PrinterOutlined />}>
                  Print {activeIssuedRx.prescriptionCode}
                </Button>
              </Link>
            ) : null}

            {canAmend ? (
              <Button
                type="primary"
                icon={<EditOutlined />}
                onClick={() => setAmendOpen(true)}
              >
                Amend Record
              </Button>
            ) : null}
          </div>
        }
      />

      {bundle.patient.status === "archived" ? (
        <Alert
          type="warning"
          showIcon
          className="rounded-lg"
          title="Patient profile was archived"
          description={
            isDraft
              ? "This consultation had already started before archival and may still be documented and completed safely."
              : "Patient demographic profile is currently archived. Finalized clinical history remains preserved read-only."
          }
        />
      ) : null}

      {!isDraft ? (
        <SecurityNoticeBanner
          type="info"
          title={`Finalized Clinical Record (${bundle.visit.visitCode}) — Locked Against Silent Modification`}
          description={`Completed on ${formatTimestamp(bundle.visit.finalizedAt, bundle.visit.timezone)} by ${bundle.visit.finalizingDoctorNameSnapshot ?? bundle.doctor.professionalName}. Any post-finalization clarification or prescription update requires an attributed amendment below.`}
        />
      ) : null}

      {bundle.priorClinicalReference &&
      (bundle.priorClinicalReference.confirmedAllergies ||
        bundle.priorClinicalReference.confirmedMedicalHistory ||
        bundle.priorClinicalReference.bloodGroup) ? (
        <Alert
          type="warning"
          showIcon
          icon={<ExclamationCircleOutlined />}
          className="rounded-lg"
          title={`Prior Clinical Reference (${bundle.priorClinicalReference.visitCode} · ${formatClinicDateLabel(bundle.priorClinicalReference.visitDate, bundle.visit.timezone)})`}
          description={
            <div className="space-y-1.5 text-xs">
              {bundle.priorClinicalReference.confirmedAllergies ? (
                <div>
                  <strong>Documented Allergies:</strong>{" "}
                  {bundle.priorClinicalReference.confirmedAllergies}
                </div>
              ) : null}
              {bundle.priorClinicalReference.confirmedMedicalHistory ? (
                <div>
                  <strong>Prior Confirmed History:</strong>{" "}
                  {bundle.priorClinicalReference.confirmedMedicalHistory}
                </div>
              ) : null}
              {bundle.priorClinicalReference.bloodGroup ? (
                <div>
                  <strong>Blood Group on File:</strong>{" "}
                  {getBloodGroupLabel(bundle.priorClinicalReference.bloodGroup)}
                </div>
              ) : null}
              {canEditDraft ? (
                <div className="pt-1">
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={handleCopyPriorReference}
                  >
                    Carry Forward Empty Confirmed Fields (Verify With Patient Today)
                  </Button>
                </div>
              ) : null}
            </div>
          }
        />
      ) : null}

      {banner ? (
        <Alert
          type={banner.type}
          showIcon
          closable
          onClose={() => setBanner(null)}
          className="rounded-lg"
          title={banner.title}
          description={
            <div className="space-y-2">
              <p className="mb-0 text-sm">{banner.description}</p>
              {banner.isStale ? (
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={handleReloadServerState}
                >
                  Reload Server Version
                </Button>
              ) : null}
            </div>
          }
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          {/* Section 1: Patient-Reported Intake */}
          <SectionCard
            title="Patient-Reported Intake"
            description="Symptoms and background as reported by the patient or attendant (distinct from clinician findings)."
            extra={
              <Tag color="blue" className="m-0">
                Patient-Reported
              </Tag>
            }
          >
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="visit-chief-complaints"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Chief Complaints
                </label>
                {canEditDraft ? (
                  <Input.TextArea
                    id="visit-chief-complaints"
                    rows={2}
                    maxLength={CLINICAL_TEXT_LIMITS.chiefComplaints}
                    value={form.chiefComplaints}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        chiefComplaints: e.target.value,
                      }))
                    }
                    placeholder="e.g. Fever with throat pain x 3 days"
                  />
                ) : (
                  <p className="whitespace-pre-line rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm text-slate-800">
                    {bundle.visit.chiefComplaints || "Not documented"}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="visit-hpi"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  History of Present Illness (HPI)
                </label>
                {canEditDraft ? (
                  <Input.TextArea
                    id="visit-hpi"
                    rows={3}
                    maxLength={CLINICAL_TEXT_LIMITS.historyOfPresentIllness}
                    value={form.historyOfPresentIllness}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        historyOfPresentIllness: e.target.value,
                      }))
                    }
                    placeholder="Onset, duration, progression, aggravating/relieving factors..."
                  />
                ) : (
                  <p className="whitespace-pre-line rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm text-slate-800">
                    {bundle.visit.historyOfPresentIllness || "Not documented"}
                  </p>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="visit-reported-allergies"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    Patient-Reported Allergies
                  </label>
                  {canEditDraft ? (
                    <Input.TextArea
                      id="visit-reported-allergies"
                      rows={2}
                      maxLength={CLINICAL_TEXT_LIMITS.reportedAllergies}
                      value={form.reportedAllergies}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          reportedAllergies: e.target.value,
                        }))
                      }
                      placeholder="Drug, food, or seasonal reactions reported"
                    />
                  ) : (
                    <p className="whitespace-pre-line rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm text-slate-800">
                      {bundle.visit.reportedAllergies || "None reported"}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="visit-reported-history"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    Patient-Reported Medical History
                  </label>
                  {canEditDraft ? (
                    <Input.TextArea
                      id="visit-reported-history"
                      rows={2}
                      maxLength={CLINICAL_TEXT_LIMITS.reportedMedicalHistory}
                      value={form.reportedMedicalHistory}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          reportedMedicalHistory: e.target.value,
                        }))
                      }
                      placeholder="Prior conditions or surgeries mentioned"
                    />
                  ) : (
                    <p className="whitespace-pre-line rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm text-slate-800">
                      {bundle.visit.reportedMedicalHistory || "Not documented"}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </SectionCard>

          {/* Section 2: Vital Signs Panel */}
          <VisitVitalsPanel
            clinicId={clinicId}
            visitId={bundle.visit.id}
            visitVersion={visitVersion}
            timezone={bundle.visit.timezone}
            canEdit={canEditDraft && !draftConflict}
            vitals={bundle.vitals}
            onVitalsUpdated={(nextVer) => {
              setVisitVersion(nextVer);
              setBanner({
                type: "success",
                title: "Vital signs updated",
                description: `Observation saved atomically (visit v${nextVer}).`,
              });
              router.refresh();
            }}
            onStaleVersion={handleStaleConflict}
          />

          {/* Section 3: Clinician-Verified Findings & Assessment */}
          <SectionCard
            title="Clinical Examination, Assessment & Plan"
            description="Clinician-verified allergies, history, examination findings, assessment, and treatment plan."
            extra={
              <Tag color="teal" className="m-0">
                Clinician-Verified
              </Tag>
            }
          >
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="visit-confirmed-allergies"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    Confirmed Allergies
                  </label>
                  {canEditDraft ? (
                    <Input.TextArea
                      id="visit-confirmed-allergies"
                      rows={2}
                      maxLength={CLINICAL_TEXT_LIMITS.confirmedAllergies}
                      value={form.confirmedAllergies}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          confirmedAllergies: e.target.value,
                        }))
                      }
                      placeholder="e.g. No known drug allergies (NKDA)"
                    />
                  ) : (
                    <p className="whitespace-pre-line rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm text-slate-800">
                      {bundle.visit.confirmedAllergies || "Not recorded"}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="visit-confirmed-history"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    Confirmed Medical History
                  </label>
                  {canEditDraft ? (
                    <Input.TextArea
                      id="visit-confirmed-history"
                      rows={2}
                      maxLength={CLINICAL_TEXT_LIMITS.confirmedMedicalHistory}
                      value={form.confirmedMedicalHistory}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          confirmedMedicalHistory: e.target.value,
                        }))
                      }
                      placeholder="Verified chronic illnesses / meds"
                    />
                  ) : (
                    <p className="whitespace-pre-line rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm text-slate-800">
                      {bundle.visit.confirmedMedicalHistory || "Not recorded"}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="visit-blood-group"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    Blood Group (Optional)
                  </label>
                  {canEditDraft ? (
                    <Select
                      id="visit-blood-group"
                      allowClear
                      className="w-full"
                      placeholder="Select if verified"
                      value={form.bloodGroup ?? undefined}
                      onChange={(val) =>
                        setForm((prev) => ({
                          ...prev,
                          bloodGroup: (val ?? null) as PatientBloodGroup | null,
                        }))
                      }
                      options={CLINICAL_BLOOD_GROUPS.map((bg) => ({
                        value: bg,
                        label: getBloodGroupLabel(bg),
                      }))}
                    />
                  ) : (
                    <div className="rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm font-medium text-slate-900">
                      {getBloodGroupLabel(bundle.visit.bloodGroup)}
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="visit-clinical-exam"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Clinical Examination Findings
                </label>
                {canEditDraft ? (
                  <Input.TextArea
                    id="visit-clinical-exam"
                    rows={3}
                    maxLength={CLINICAL_TEXT_LIMITS.clinicalExamination}
                    value={form.clinicalExamination}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        clinicalExamination: e.target.value,
                      }))
                    }
                    placeholder="General and systemic physical examination observations..."
                  />
                ) : (
                  <p className="whitespace-pre-line rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm text-slate-800">
                    {bundle.visit.clinicalExamination || "Not documented"}
                  </p>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="visit-assessment"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    Clinical Assessment
                  </label>
                  {canEditDraft ? (
                    <Input.TextArea
                      id="visit-assessment"
                      rows={3}
                      maxLength={CLINICAL_TEXT_LIMITS.clinicalAssessment}
                      value={form.clinicalAssessment}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          clinicalAssessment: e.target.value,
                        }))
                      }
                      placeholder="Clinical reasoning and differential summary..."
                    />
                  ) : (
                    <p className="whitespace-pre-line rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm text-slate-800">
                      {bundle.visit.clinicalAssessment || "Not documented"}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="visit-treatment-plan"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    Treatment Plan
                  </label>
                  {canEditDraft ? (
                    <Input.TextArea
                      id="visit-treatment-plan"
                      rows={3}
                      maxLength={CLINICAL_TEXT_LIMITS.treatmentPlan}
                      value={form.treatmentPlan}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          treatmentPlan: e.target.value,
                        }))
                      }
                      placeholder="Non-pharmacological advice, supportive care, precautions..."
                    />
                  ) : (
                    <p className="whitespace-pre-line rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm text-slate-800">
                      {bundle.visit.treatmentPlan || "Not documented"}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </SectionCard>

          {/* Section 4: Diagnoses */}
          <SectionCard
            title="Diagnoses"
            description="Clinician-entered primary or secondary diagnoses explicitly labeled provisional or confirmed (manual entry only — zero automated inference)."
            extra={
              canEditDraft ? (
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      diagnoses: [
                        ...prev.diagnoses,
                        {
                          diagnosisType: prev.diagnoses.some(
                            (d) => d.diagnosisType === "primary"
                          )
                            ? "secondary"
                            : "primary",
                          certainty: "provisional",
                          diagnosisText: "",
                          clinicalNotes: "",
                        },
                      ],
                    }))
                  }
                >
                  Add Diagnosis
                </Button>
              ) : null
            }
          >
            {canEditDraft ? (
              <div className="space-y-3">
                {form.diagnoses.length === 0 ? (
                  <Text type="secondary" className="text-sm">
                    No diagnoses added yet.
                  </Text>
                ) : (
                  form.diagnoses.map((dx, idx) => (
                    <div
                      key={idx}
                      className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-700">
                          Diagnosis #{idx + 1}
                        </span>
                        <Button
                          size="small"
                          danger
                          icon={<DeleteOutlined />}
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              diagnoses: prev.diagnoses.filter(
                                (_, i) => i !== idx
                              ),
                            }))
                          }
                        >
                          Remove
                        </Button>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-4">
                        <Select<DiagnosisType>
                          value={dx.diagnosisType}
                          onChange={(val) =>
                            setForm((prev) => ({
                              ...prev,
                              diagnoses: prev.diagnoses.map((row, i) =>
                                i === idx
                                  ? { ...row, diagnosisType: val }
                                  : row
                              ),
                            }))
                          }
                          options={[
                            { value: "primary", label: "Primary" },
                            { value: "secondary", label: "Secondary" },
                          ]}
                        />
                        <Select<DiagnosisCertainty>
                          value={dx.certainty}
                          onChange={(val) =>
                            setForm((prev) => ({
                              ...prev,
                              diagnoses: prev.diagnoses.map((row, i) =>
                                i === idx ? { ...row, certainty: val } : row
                              ),
                            }))
                          }
                          options={[
                            { value: "provisional", label: "Provisional" },
                            { value: "confirmed", label: "Confirmed" },
                          ]}
                        />
                        <Input
                          className="sm:col-span-2"
                          maxLength={CLINICAL_TEXT_LIMITS.diagnosisText}
                          placeholder="Enter diagnosis *"
                          value={dx.diagnosisText}
                          onChange={(e) =>
                            setForm((prev) => ({
                              ...prev,
                              diagnoses: prev.diagnoses.map((row, i) =>
                                i === idx
                                  ? { ...row, diagnosisText: e.target.value }
                                  : row
                              ),
                            }))
                          }
                        />
                      </div>
                      <Input
                        maxLength={CLINICAL_TEXT_LIMITS.diagnosisNotes}
                        placeholder="Optional diagnosis note"
                        value={dx.clinicalNotes ?? ""}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            diagnoses: prev.diagnoses.map((row, i) =>
                              i === idx
                                ? { ...row, clinicalNotes: e.target.value }
                                : row
                            ),
                          }))
                        }
                      />
                    </div>
                  ))
                )}
              </div>
            ) : bundle.diagnoses.length === 0 ? (
              <Text type="secondary" className="text-sm">
                No structured diagnoses recorded.
              </Text>
            ) : (
              <div className="space-y-2">
                {bundle.diagnoses.map((dx) => (
                  <div
                    key={dx.id}
                    className="rounded-lg border border-slate-200 bg-white p-3 text-sm"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag
                        color={dx.diagnosisType === "primary" ? "teal" : "default"}
                        className="m-0"
                      >
                        {getDiagnosisTypeLabel(dx.diagnosisType)}
                      </Tag>
                      <Tag
                        color={dx.certainty === "confirmed" ? "green" : "gold"}
                        className="m-0"
                      >
                        {getDiagnosisCertaintyLabel(dx.certainty)}
                      </Tag>
                      <span className="font-semibold text-slate-900">
                        {dx.diagnosisText}
                      </span>
                    </div>
                    {dx.clinicalNotes ? (
                      <div className="mt-1 text-xs text-slate-600">
                        {dx.clinicalNotes}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </SectionCard>

          {/* Section 5: Prescription Builder / Issued Prescriptions */}
          <SectionCard
            title="Prescription"
            description="Structured clinician medication order. Prescription numbers (RX-*) are issued strictly upon consultation finalization or attributed amendment."
            extra={
              <div className="flex items-center gap-2">
                <MedicineBoxOutlined className="text-teal-700" />
                {canEditDraft ? (
                  <Button
                    size="small"
                    icon={<PlusOutlined />}
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        prescriptionItems: [
                          ...prev.prescriptionItems,
                          {
                            medicineName: "",
                            strength: "",
                            dosage: "",
                            route: "oral",
                            frequency: "",
                            durationText: "",
                            durationDays: null,
                            quantityText: "",
                            specialInstructions: "",
                          },
                        ],
                      }))
                    }
                  >
                    Add Medicine
                  </Button>
                ) : null}
              </div>
            }
          >
            {canEditDraft ? (
              <div className="space-y-4">
                <Alert
                  type="info"
                  showIcon
                  className="rounded-lg text-xs"
                  title="Clinician Prescribing Notice"
                  description="Verify allergies, strength, dosage, and duration manually. Doctor CRM does not perform automated dosage calculation or drug-interaction checks."
                />

                {form.prescriptionItems.length === 0 ? (
                  <Text type="secondary" className="block text-sm">
                    No medicines added to this draft consultation.
                  </Text>
                ) : (
                  <div className="space-y-3">
                    {form.prescriptionItems.map((item, idx) => (
                      <div
                        key={idx}
                        className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-800">
                            Medicine #{idx + 1}
                          </span>
                          <Button
                            size="small"
                            danger
                            icon={<DeleteOutlined />}
                            onClick={() =>
                              setForm((prev) => ({
                                ...prev,
                                prescriptionItems:
                                  prev.prescriptionItems.filter(
                                    (_, i) => i !== idx
                                  ),
                              }))
                            }
                          >
                            Remove
                          </Button>
                        </div>

                        <div className="grid gap-2.5 sm:grid-cols-3">
                          <Input
                            placeholder="Medicine name *"
                            maxLength={CLINICAL_TEXT_LIMITS.medicineName}
                            value={item.medicineName}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                prescriptionItems: prev.prescriptionItems.map(
                                  (r, i) =>
                                    i === idx
                                      ? { ...r, medicineName: e.target.value }
                                      : r
                                ),
                              }))
                            }
                          />
                          <Input
                            placeholder="Strength (e.g. 500 mg)"
                            maxLength={CLINICAL_TEXT_LIMITS.medicineStrength}
                            value={item.strength ?? ""}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                prescriptionItems: prev.prescriptionItems.map(
                                  (r, i) =>
                                    i === idx
                                      ? { ...r, strength: e.target.value }
                                      : r
                                ),
                              }))
                            }
                          />
                          <Input
                            placeholder="Dosage * (e.g. 1 tablet)"
                            maxLength={CLINICAL_TEXT_LIMITS.medicineDosage}
                            value={item.dosage}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                prescriptionItems: prev.prescriptionItems.map(
                                  (r, i) =>
                                    i === idx
                                      ? { ...r, dosage: e.target.value }
                                      : r
                                ),
                              }))
                            }
                          />

                          <Select<MedicationRoute>
                            value={item.route}
                            onChange={(val) =>
                              setForm((prev) => ({
                                ...prev,
                                prescriptionItems: prev.prescriptionItems.map(
                                  (r, i) =>
                                    i === idx ? { ...r, route: val } : r
                                ),
                              }))
                            }
                            options={CLINICAL_MEDICATION_ROUTES.map((r) => ({
                              value: r,
                              label: getMedicationRouteLabel(r),
                            }))}
                          />
                          <Input
                            placeholder="Frequency * (e.g. 1-0-1)"
                            maxLength={CLINICAL_TEXT_LIMITS.medicineFrequency}
                            value={item.frequency}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                prescriptionItems: prev.prescriptionItems.map(
                                  (r, i) =>
                                    i === idx
                                      ? { ...r, frequency: e.target.value }
                                      : r
                                ),
                              }))
                            }
                          />
                          <Input
                            placeholder="Duration * (e.g. 5 days)"
                            maxLength={
                              CLINICAL_TEXT_LIMITS.medicineDurationText
                            }
                            value={item.durationText}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                prescriptionItems: prev.prescriptionItems.map(
                                  (r, i) =>
                                    i === idx
                                      ? { ...r, durationText: e.target.value }
                                      : r
                                ),
                              }))
                            }
                          />

                          <InputNumber
                            className="w-full"
                            min={1}
                            max={365}
                            precision={0}
                            placeholder="Days (optional)"
                            value={item.durationDays ?? null}
                            onChange={(val) =>
                              setForm((prev) => ({
                                ...prev,
                                prescriptionItems: prev.prescriptionItems.map(
                                  (r, i) =>
                                    i === idx
                                      ? {
                                          ...r,
                                          durationDays:
                                            typeof val === "number"
                                              ? val
                                              : null,
                                        }
                                      : r
                                ),
                              }))
                            }
                          />
                          <Input
                            placeholder="Quantity (e.g. 10 tabs)"
                            maxLength={
                              CLINICAL_TEXT_LIMITS.medicineQuantityText
                            }
                            value={item.quantityText ?? ""}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                prescriptionItems: prev.prescriptionItems.map(
                                  (r, i) =>
                                    i === idx
                                      ? { ...r, quantityText: e.target.value }
                                      : r
                                ),
                              }))
                            }
                          />
                          <Input
                            placeholder="Special instructions"
                            maxLength={
                              CLINICAL_TEXT_LIMITS.medicineInstructions
                            }
                            value={item.specialInstructions ?? ""}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                prescriptionItems: prev.prescriptionItems.map(
                                  (r, i) =>
                                    i === idx
                                      ? {
                                          ...r,
                                          specialInstructions: e.target.value,
                                        }
                                      : r
                                ),
                              }))
                            }
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="visit-rx-instructions"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    General Prescription Instructions
                  </label>
                  <Input.TextArea
                    id="visit-rx-instructions"
                    rows={2}
                    maxLength={
                      CLINICAL_TEXT_LIMITS.prescriptionGeneralInstructions
                    }
                    value={form.prescriptionGeneralInstructions}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        prescriptionGeneralInstructions: e.target.value,
                      }))
                    }
                    placeholder="e.g. Complete full course; return immediately if rash develops"
                  />
                </div>
              </div>
            ) : bundle.prescriptions.length === 0 ? (
              <Text type="secondary" className="text-sm">
                No prescription was issued for this consultation.
              </Text>
            ) : (
              <div className="space-y-4">
                {[activeIssuedRx, ...supersededRxs]
                  .filter((x): x is NonNullable<typeof x> => Boolean(x))
                  .map((rx) => (
                    <div
                      key={rx.id}
                      className={`space-y-3 rounded-lg border p-3.5 text-xs ${
                        rx.status === "superseded"
                          ? "border-amber-200 bg-amber-50/40"
                          : "border-teal-200 bg-white"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold text-teal-900">
                            {rx.prescriptionCode ?? "Draft Rx"}
                          </span>
                          <StatusBadge
                            label={getPrescriptionStatusLabel(rx.status)}
                            tone={
                              rx.status === "issued"
                                ? "success"
                                : rx.status === "superseded"
                                  ? "warning"
                                  : "neutral"
                            }
                          />
                        </div>
                        {rx.prescriptionCode ? (
                          <Link
                            href={buildDashboardHref(
                              `/dashboard/visits/${bundle.visit.id}/prescription?prescriptionId=${encodeURIComponent(rx.id)}`,
                              clinicId
                            )}
                          >
                            <Button size="small" icon={<PrinterOutlined />}>
                              Print {rx.prescriptionCode}
                            </Button>
                          </Link>
                        ) : null}
                      </div>

                      {rx.status === "superseded" && rx.supersededReason ? (
                        <div className="text-xs font-medium text-amber-800">
                          Superseded: {rx.supersededReason}
                        </div>
                      ) : null}

                      <div className="space-y-1.5">
                        {rx.items.map((item) => (
                          <div
                            key={item.id}
                            className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-1.5"
                          >
                            <div>
                              <span className="font-semibold text-slate-900">
                                {item.sortOrder}. {item.medicineName}
                              </span>
                              {item.strength ? (
                                <span className="text-slate-600">
                                  {" "}
                                  ({item.strength})
                                </span>
                              ) : null}
                              <span className="text-slate-700">
                                {" "}
                                — {item.dosage},{" "}
                                {getMedicationRouteLabel(item.route)},{" "}
                                {item.frequency}, {item.durationText}
                              </span>
                              {item.quantityText ? (
                                <span className="text-slate-500">
                                  {" "}
                                  · Qty: {item.quantityText}
                                </span>
                              ) : null}
                            </div>
                            {item.specialInstructions ? (
                              <span className="text-slate-600">
                                {item.specialInstructions}
                              </span>
                            ) : null}
                          </div>
                        ))}
                      </div>

                      {rx.generalInstructions ? (
                        <div className="text-slate-700">
                          <strong>Instructions:</strong>{" "}
                          {rx.generalInstructions}
                        </div>
                      ) : null}
                    </div>
                  ))}
              </div>
            )}
          </SectionCard>

          {/* Section 6: Investigations & Follow-Up */}
          <SectionCard
            title="Investigation Recommendations & Follow-Up"
            description="Recommended laboratory, imaging, or diagnostic workups and follow-up plan. Booking uses the standard slot engine."
            extra={
              <div className="flex items-center gap-2">
                <ExperimentOutlined className="text-teal-700" />
                {canEditDraft ? (
                  <Button
                    size="small"
                    icon={<PlusOutlined />}
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        investigations: [
                          ...prev.investigations,
                          {
                            category: "laboratory",
                            testName: "",
                            clinicalIndication: "",
                            urgency: "routine",
                            specialInstructions: "",
                          },
                        ],
                      }))
                    }
                  >
                    Add Investigation
                  </Button>
                ) : null}
              </div>
            }
          >
            <div className="space-y-4">
              {canEditDraft ? (
                form.investigations.length === 0 ? (
                  <Text type="secondary" className="block text-sm">
                    No investigations recommended.
                  </Text>
                ) : (
                  <div className="space-y-2.5">
                    {form.investigations.map((inv, idx) => (
                      <div
                        key={idx}
                        className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-700">
                            Investigation #{idx + 1}
                          </span>
                          <Button
                            size="small"
                            danger
                            icon={<DeleteOutlined />}
                            onClick={() =>
                              setForm((prev) => ({
                                ...prev,
                                investigations: prev.investigations.filter(
                                  (_, i) => i !== idx
                                ),
                              }))
                            }
                          >
                            Remove
                          </Button>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-4">
                          <Select<InvestigationCategory>
                            value={inv.category}
                            onChange={(val) =>
                              setForm((prev) => ({
                                ...prev,
                                investigations: prev.investigations.map(
                                  (r, i) =>
                                    i === idx ? { ...r, category: val } : r
                                ),
                              }))
                            }
                            options={[
                              { value: "laboratory", label: "Laboratory" },
                              { value: "imaging", label: "Imaging" },
                              {
                                value: "diagnostic_procedure",
                                label: "Diagnostic Procedure",
                              },
                              { value: "other", label: "Other" },
                            ]}
                          />
                          <Input
                            className="sm:col-span-2"
                            maxLength={
                              CLINICAL_TEXT_LIMITS.investigationTestName
                            }
                            placeholder="Test / study name *"
                            value={inv.testName}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                investigations: prev.investigations.map(
                                  (r, i) =>
                                    i === idx
                                      ? { ...r, testName: e.target.value }
                                      : r
                                ),
                              }))
                            }
                          />
                          <Select<InvestigationUrgency>
                            value={inv.urgency}
                            onChange={(val) =>
                              setForm((prev) => ({
                                ...prev,
                                investigations: prev.investigations.map(
                                  (r, i) =>
                                    i === idx ? { ...r, urgency: val } : r
                                ),
                              }))
                            }
                            options={[
                              { value: "routine", label: "Routine" },
                              { value: "urgent", label: "Urgent" },
                            ]}
                          />
                        </div>

                        <div className="grid gap-2 sm:grid-cols-2">
                          <Input
                            maxLength={
                              CLINICAL_TEXT_LIMITS.investigationIndication
                            }
                            placeholder="Clinical indication (optional)"
                            value={inv.clinicalIndication ?? ""}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                investigations: prev.investigations.map(
                                  (r, i) =>
                                    i === idx
                                      ? {
                                          ...r,
                                          clinicalIndication: e.target.value,
                                        }
                                      : r
                                ),
                              }))
                            }
                          />
                          <Input
                            maxLength={
                              CLINICAL_TEXT_LIMITS.investigationInstructions
                            }
                            placeholder="Special instructions (e.g. Fasting)"
                            value={inv.specialInstructions ?? ""}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                investigations: prev.investigations.map(
                                  (r, i) =>
                                    i === idx
                                      ? {
                                          ...r,
                                          specialInstructions: e.target.value,
                                        }
                                      : r
                                ),
                              }))
                            }
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : bundle.investigations.length === 0 ? (
                <Text type="secondary" className="block text-sm">
                  No diagnostic investigations recommended.
                </Text>
              ) : (
                <div className="space-y-2">
                  {bundle.investigations.map((inv) => (
                    <div
                      key={inv.id}
                      className="rounded-lg border border-slate-200 bg-white p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Tag className="m-0">
                          {getInvestigationCategoryLabel(inv.category)}
                        </Tag>
                        <Tag
                          color={inv.urgency === "urgent" ? "red" : "blue"}
                          className="m-0"
                        >
                          {getInvestigationUrgencyLabel(inv.urgency)}
                        </Tag>
                        <span className="text-sm font-semibold text-slate-900">
                          {inv.testName}
                        </span>
                      </div>
                      {inv.clinicalIndication || inv.specialInstructions ? (
                        <div className="mt-1 text-slate-600">
                          {inv.clinicalIndication ?? ""}
                          {inv.clinicalIndication && inv.specialInstructions
                            ? " · "
                            : ""}
                          {inv.specialInstructions ?? ""}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}

              <div className="grid gap-4 border-t border-slate-200 pt-4 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="visit-follow-up-instr"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    Follow-Up Instructions
                  </label>
                  {canEditDraft ? (
                    <Input.TextArea
                      id="visit-follow-up-instr"
                      rows={2}
                      maxLength={CLINICAL_TEXT_LIMITS.followUpInstructions}
                      value={form.followUpInstructions}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          followUpInstructions: e.target.value,
                        }))
                      }
                      placeholder="Review with CBC report after 5 days..."
                    />
                  ) : (
                    <p className="whitespace-pre-line rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm text-slate-800">
                      {bundle.visit.followUpInstructions || "Not documented"}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="visit-follow-up-date"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    Recommended Follow-Up Date
                  </label>
                  {canEditDraft ? (
                    <input
                      id="visit-follow-up-date"
                      type="date"
                      min={bundle.visit.visitDate}
                      value={form.recommendedFollowUpDate}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          recommendedFollowUpDate: e.target.value,
                        }))
                      }
                      className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
                    />
                  ) : (
                    <div className="rounded-md border border-slate-100 bg-slate-50 p-2.5 text-sm font-medium text-slate-900">
                      {bundle.visit.recommendedFollowUpDate
                        ? formatClinicDateLabel(
                            bundle.visit.recommendedFollowUpDate,
                            bundle.visit.timezone
                          )
                        : "Not scheduled"}
                    </div>
                  )}

                  {canBookFollowUp && !isDraft ? (
                    <div className="mt-2">
                      <Link
                        href={buildDashboardHref(
                          "/dashboard/appointments/new",
                          clinicId
                        )}
                      >
                        <Button size="small" icon={<CalendarOutlined />}>
                          Book Follow-Up Slot
                        </Button>
                      </Link>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </SectionCard>

          {/* Section 7: Immutable Clinical Amendments Ledger */}
          {!isDraft ? (
            <SectionCard
              title="Clinical Amendments & Addenda"
              description="Append-only post-finalization clarifications, additions, and replacement prescriptions. Original notes remain preserved above."
              extra={
                canAmend ? (
                  <Button
                    size="small"
                    type="primary"
                    icon={<EditOutlined />}
                    onClick={() => setAmendOpen(true)}
                  >
                    Add Amendment
                  </Button>
                ) : null
              }
            >
              {bundle.amendments.length === 0 ? (
                <Text type="secondary" className="text-sm">
                  No post-finalization amendments have been added to this record.
                </Text>
              ) : (
                <div className="space-y-3">
                  {bundle.amendments.map((am) => (
                    <div
                      key={am.id}
                      className="space-y-1.5 rounded-lg border border-purple-200 bg-purple-50/40 p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Tag color="purple" className="m-0 font-mono">
                            Amendment #{am.amendmentNumber}
                          </Tag>
                          <Tag className="m-0">
                            {getAmendmentSectionLabel(am.targetSection)}
                          </Tag>
                          <Tag color="blue" className="m-0">
                            {getAmendmentCorrectionTypeLabel(am.correctionType)}
                          </Tag>
                          {am.newPrescriptionCode && am.newPrescriptionId ? (
                            <Link
                              href={buildDashboardHref(
                                `/dashboard/visits/${bundle.visit.id}/prescription?prescriptionId=${encodeURIComponent(am.newPrescriptionId)}`,
                                clinicId
                              )}
                            >
                              <Tag color="green" className="m-0 font-mono">
                                Issued {am.newPrescriptionCode}
                              </Tag>
                            </Link>
                          ) : null}
                        </div>
                        <span className="text-slate-600">
                          {formatTimestamp(am.amendedAt, bundle.visit.timezone)}
                        </span>
                      </div>

                      <div className="text-slate-700">
                        <strong>Reason:</strong> {am.reasonText}
                      </div>
                      <div className="whitespace-pre-line rounded-md bg-white p-2 text-slate-900">
                        {am.amendmentText}
                      </div>
                      <div className="text-[11px] text-slate-600">
                        Attributed to {am.amendedByNameSnapshot}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>
          ) : null}
        </div>

        {/* Right Context Rail */}
        <div className="space-y-6 lg:col-span-4">
          <SectionCard
            title="Patient Clinical Context"
            description="Demographic contact details stay masked in clinical view."
            extra={<UserOutlined className="text-teal-700" />}
          >
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="Name">
                <span className="font-semibold text-slate-900">
                  {bundle.patient.fullName}
                </span>
              </Descriptions.Item>
              <Descriptions.Item label="Patient Code">
                <span className="font-mono">{bundle.patient.patientCode}</span>
              </Descriptions.Item>
              <Descriptions.Item label="Gender">
                {getPatientGenderLabel(bundle.patient.gender)}
              </Descriptions.Item>
              <Descriptions.Item label="Age">
                {ageSummary ? ageSummary.label : "Not recorded"}
              </Descriptions.Item>
              <Descriptions.Item label="Appointment">
                {bundle.appointment.appointmentCode} ·{" "}
                {formatClinicTimeRange(
                  bundle.appointment.startAt,
                  bundle.appointment.endAt,
                  bundle.visit.timezone
                )}
              </Descriptions.Item>
            </Descriptions>
          </SectionCard>

          <SectionCard
            title="Treating Practitioner"
            description="Credentials on clinical record."
            extra={<LockOutlined className="text-teal-700" />}
          >
            <div className="space-y-1 text-xs text-slate-700">
              <div className="text-sm font-semibold text-slate-900">
                {bundle.doctor.professionalName}
              </div>
              <div>
                {bundle.doctor.qualifications} · {bundle.doctor.specialization}
              </div>
              <div className="text-slate-600">
                {bundle.doctor.registrationNumber
                  ? `Reg: ${bundle.doctor.registrationNumber}${
                      bundle.doctor.registrationCouncil
                        ? ` (${bundle.doctor.registrationCouncil})`
                        : ""
                    } · Self-reported (unverified)`
                  : "Medical registration not provided on file"}
              </div>
            </div>
          </SectionCard>

          <PatientClinicalHistoryPanel
            clinicId={clinicId}
            patientId={bundle.patient.id}
            initialRows={historyRows}
            initialHasMore={historyHasMore}
            initialNextCursor={historyNextCursor}
            initialError={historyError}
            currentVisitId={bundle.visit.id}
            compact
          />
        </div>
      </div>

      {/* Bottom Sticky Draft Action Bar on Mobile/Tablet */}
      {canEditDraft ? (
        <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-md backdrop-blur-xs lg:hidden">
          <div className="text-xs font-medium text-slate-700">
            {isDirty ? (
              <span className="text-amber-700">Unsaved draft edits</span>
            ) : (
              <span className="text-teal-800">Draft synced (v{visitVersion})</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="small"
              icon={<SaveOutlined />}
              onClick={() => handleSaveDraft()}
              loading={isPending}
            >
              Save Draft
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<CheckCircleOutlined />}
              onClick={() => setFinalizeOpen(true)}
              loading={isPending}
            >
              Finalize
            </Button>
          </div>
        </div>
      ) : null}

      <Modal
        open={finalizeOpen}
        title={`Complete & Finalize ${bundle.visit.visitCode}?`}
        okText="Finalize Consultation Record"
        onOk={handleConfirmFinalize}
        onCancel={() => {
          if (!isPending) setFinalizeOpen(false);
        }}
        confirmLoading={isPending}
        destroyOnHidden
      >
        <div className="space-y-3 pt-1 text-sm text-slate-700">
          <p>
            Finalizing permanently locks clinical notes, vitals, diagnoses, and
            investigations against silent edits and transitions appointment{" "}
            <strong className="font-mono">
              {bundle.appointment.appointmentCode}
            </strong>{" "}
            to <strong>Completed</strong>.
          </p>
          {form.prescriptionItems.length > 0 ? (
            <Alert
              type="info"
              showIcon
              className="rounded-lg text-xs"
              title={`Issues ${form.prescriptionItems.length} medicine item${form.prescriptionItems.length === 1 ? "" : "s"}`}
              description="An immutable RX-* prescription code and your clinician registration snapshot will be allocated on finalization."
            />
          ) : (
            <Alert
              type="info"
              showIcon
              className="rounded-lg text-xs"
              title="No prescription medicines included"
              description="No RX-* code will be allocated because no medicines are listed."
            />
          )}
          {!bundle.doctor.registrationNumber ? (
            <Alert
              type="warning"
              showIcon
              className="rounded-lg text-xs"
              title="Registration number missing"
              description="Your doctor profile has no registration number recorded. Printable outputs will disclose that registration details are missing/unverified."
            />
          ) : null}
        </div>
      </Modal>

      {canAmend && amendOpen ? (
        <VisitAmendmentModal
          key={`${bundle.visit.id}:${visitVersion}:${activeIssuedRx?.id ?? "none"}`}
          open
          onClose={() => setAmendOpen(false)}
          clinicId={clinicId}
          visitId={bundle.visit.id}
          visitCode={bundle.visit.visitCode}
          expectedVisitVersion={visitVersion}
          currentIssuedPrescription={activeIssuedRx}
          onSuccess={() => {
            setBanner({
              type: "success",
              title: "Clinical amendment appended",
              description:
                "Your attributed amendment has been permanently recorded on this finalized encounter.",
            });
            router.refresh();
          }}
          onStaleVersion={handleStaleConflict}
        />
      ) : null}
    </div>
  );
}
