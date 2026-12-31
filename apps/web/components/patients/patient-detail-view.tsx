"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeftOutlined,
  EditOutlined,
  InboxOutlined,
  ReloadOutlined,
  RollbackOutlined,
} from "@ant-design/icons";
import { Alert, Button, Modal, Tag, Typography } from "antd";
import {
  PageHeader,
  SectionCard,
  SecurityNoticeBanner,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import {
  CLINICAL_DISABLED_USER_MESSAGE,
  ClinicalUnavailableState,
} from "@/components/visits/clinical-unavailable-state";
import { PatientClinicalHistoryPanel } from "@/components/visits/patient-clinical-history-panel";
import type {
  PatientVisitHistoryRow,
  VisitHistoryKeysetCursor,
} from "@/lib/visits/data";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import { updatePatientStatusAction } from "@/lib/patients/actions";
import type { ClinicPatientDetails } from "@/lib/patients/data";
import { formatPatientAgeSummary } from "@/lib/patients/validation";
import {
  type ClinicRole,
  getPatientContactRelationLabel,
  getPatientGenderLabel,
  getPatientStatusLabel,
  hasClinicPermission,
  type PatientStatus,
} from "@/lib/rbac/permissions";

const { Text } = Typography;

function formatClinicDateTime(
  isoString: string | null,
  clinicTimezone: string
): string {
  if (!isoString) {
    return "Not recorded";
  }
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: clinicTimezone || "Asia/Kolkata",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(isoString));
  } catch {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(isoString));
  }
}

function formatCalendarIsoDate(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return isoDate;
  }
  const dt = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  );
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(dt);
}

export function PatientDetailView({
  clinicId,
  clinicName,
  currentRole,
  patient,
  clinicalHistory = null,
  clinicalHistoryDisabled = false,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  patient: ClinicPatientDetails;
  clinicalHistory?: {
    rows: PatientVisitHistoryRow[];
    hasMore: boolean;
    nextCursor: VisitHistoryKeysetCursor | null;
    error: { code?: string; message: string } | null;
  } | null;
  clinicalHistoryDisabled?: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirmTarget, setConfirmTarget] = useState<PatientStatus | null>(
    null
  );
  const [feedback, setFeedback] = useState<{
    type: "success" | "warning" | "error";
    title: string;
    description: string;
    isStale?: boolean;
  } | null>(null);

  const canEdit = hasClinicPermission(currentRole, "patients.edit");
  const canViewContact = hasClinicPermission(
    currentRole,
    "patients.contact.view"
  );
  const canArchive = hasClinicPermission(currentRole, "patients.archive");
  const canRestore = hasClinicPermission(currentRole, "patients.restore");

  const ageSummary = formatPatientAgeSummary(
    patient.dateOfBirth,
    patient.approximateBirthYear,
    patient.clinicTimezone
  );

  const handleConfirmStatusChange = () => {
    if (!confirmTarget) {
      return;
    }
    const targetStatus = confirmTarget;
    setFeedback(null);

    startTransition(async () => {
      const result = await updatePatientStatusAction({
        clinicId,
        patientId: patient.id,
        newStatus: targetStatus,
        expectedVersion: patient.version,
      });

      setConfirmTarget(null);

      if (!result.ok) {
        if (result.code === "STALE_WRITE") {
          setFeedback({
            type: "warning",
            title: "Patient record was updated elsewhere",
            description:
              result.message ??
              "Another staff member modified this patient record while you were viewing it. Refresh the record before trying again.",
            isStale: true,
          });
          return;
        }

        setFeedback({
          type: result.code === "RATE_LIMITED" ? "warning" : "error",
          title:
            result.code === "RATE_LIMITED"
              ? "Action temporarily rate-limited"
              : "Could not update patient status",
          description:
            result.message ??
            "Could not update patient status right now. Please try again.",
        });
        return;
      }

      setFeedback({
        type: "success",
        title:
          targetStatus === "archived"
            ? "Patient archived"
            : "Patient restored to active",
        description:
          targetStatus === "archived"
            ? `${patient.fullName} (${patient.patientCode}) has been archived. Patient history and code remain preserved.`
            : `${patient.fullName} (${patient.patientCode}) is active again for front-desk updates and scheduling.`,
      });
      router.refresh();
    });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={patient.fullName}
        subtitle={`Clinic patient record for ${clinicName}.`}
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <Tag className="!mr-0 font-mono text-xs border-teal-200 bg-teal-50 text-teal-900">
              {patient.patientCode}
            </Tag>
            <StatusBadge
              label={getPatientStatusLabel(patient.status)}
              tone={patient.status === "active" ? "success" : "neutral"}
            />
          </div>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={buildDashboardHref("/dashboard/patients", clinicId)}>
              <Button icon={<ArrowLeftOutlined />}>Back to Patients</Button>
            </Link>
            {canEdit && patient.status === "active" ? (
              <Link
                href={buildDashboardHref(
                  `/dashboard/patients/${patient.id}/edit`,
                  clinicId
                )}
              >
                <Button type="primary" icon={<EditOutlined />}>
                  Edit Patient
                </Button>
              </Link>
            ) : null}
            {patient.status === "active" && canArchive ? (
              <Button
                danger
                icon={<InboxOutlined />}
                onClick={() => setConfirmTarget("archived")}
              >
                Archive
              </Button>
            ) : null}
            {patient.status === "archived" && canRestore ? (
              <Button
                type="primary"
                icon={<RollbackOutlined />}
                onClick={() => setConfirmTarget("active")}
              >
                Restore
              </Button>
            ) : null}
          </div>
        }
      />

      {!canViewContact ? (
        <SecurityNoticeBanner
          title="Practitioner read-only view"
          description="Contact numbers, email addresses, street address, and guardian/emergency contact fields are hidden to enforce minimum necessary demographic visibility."
        />
      ) : null}

      {patient.status === "archived" ? (
        <Alert
          type="warning"
          showIcon
          className="rounded-xl"
          title="Archived patient record"
          description={`Archived on ${formatClinicDateTime(
            patient.archivedAt,
            patient.clinicTimezone
          )}. Archived records remain read-only with their original patient code (${
            patient.patientCode
          }) until restored by a Clinic Owner or Manager.`}
        />
      ) : null}

      {feedback ? (
        <Alert
          type={feedback.type}
          showIcon
          className="rounded-xl"
          title={feedback.title}
          description={
            <div className="space-y-2">
              <p className="mb-0 text-sm">{feedback.description}</p>
              {feedback.isStale ? (
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={() => router.refresh()}
                >
                  Reload Latest Record
                </Button>
              ) : null}
            </div>
          }
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-5">
        <SectionCard
          title="Demographics & Identity"
          description="Core clinic-scoped demographic profile."
          className="lg:col-span-3"
        >
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-xs font-medium text-slate-500">
                Patient Code (Immutable)
              </dt>
              <dd className="mt-1">
                <Tag className="!mr-0 font-mono text-sm border-teal-200 bg-teal-50 text-teal-900">
                  {patient.patientCode}
                </Tag>
              </dd>
            </div>

            <div>
              <dt className="text-xs font-medium text-slate-500">Gender</dt>
              <dd className="mt-1 text-sm font-medium text-slate-900">
                {getPatientGenderLabel(patient.gender)}
              </dd>
            </div>

            <div>
              <dt className="text-xs font-medium text-slate-500">Age</dt>
              <dd className="mt-1 flex flex-wrap items-center gap-2 text-sm font-medium text-slate-900">
                {ageSummary ? (
                  <>
                    <span>{ageSummary.label}</span>
                    {ageSummary.isApproximate ? (
                      <StatusBadge label="Approximate" tone="info" />
                    ) : null}
                  </>
                ) : (
                  <Text type="secondary" className="text-sm font-normal">
                    Not recorded
                  </Text>
                )}
              </dd>
            </div>

            <div>
              <dt className="text-xs font-medium text-slate-500">
                {patient.dateOfBirth
                  ? "Date of Birth"
                  : patient.approximateBirthYear !== null
                    ? "Approximate Birth Year"
                    : "Date of Birth / Birth Year"}
              </dt>
              <dd className="mt-1 text-sm font-medium text-slate-900">
                {patient.dateOfBirth
                  ? formatCalendarIsoDate(patient.dateOfBirth)
                  : patient.approximateBirthYear !== null
                    ? `${patient.approximateBirthYear} (estimated in ${patient.clinicTimezone})`
                    : "Unknown / not recorded"}
              </dd>
            </div>
          </dl>
        </SectionCard>

        <SectionCard
          title="Record Metadata"
          description="Optimistic concurrency version and registration audit context."
          className="lg:col-span-2"
        >
          <dl className="space-y-3 text-sm">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <dt className="text-slate-600">Record Version</dt>
              <dd className="font-mono text-xs font-semibold text-slate-900">
                v{patient.version}
              </dd>
            </div>
            <div className="border-b border-slate-100 pb-2">
              <dt className="text-xs text-slate-500">Registered</dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                {formatClinicDateTime(
                  patient.createdAt,
                  patient.clinicTimezone
                )}
              </dd>
              {patient.createdByName ? (
                <dd className="text-xs text-slate-600">
                  By {patient.createdByName}
                </dd>
              ) : null}
            </div>
            <div>
              <dt className="text-xs text-slate-500">Last Updated</dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                {formatClinicDateTime(
                  patient.updatedAt,
                  patient.clinicTimezone
                )}
              </dd>
              {patient.updatedByName ? (
                <dd className="text-xs text-slate-600">
                  By {patient.updatedByName}
                </dd>
              ) : null}
            </div>
          </dl>
        </SectionCard>
      </div>

      {canViewContact ? (
        <SectionCard
          title="Contact, Address & Guardian"
          description="Front-desk and administrative contact details for this patient."
        >
          <div className="grid gap-6 md:grid-cols-2">
            <dl className="space-y-4">
              <div>
                <dt className="text-xs font-medium text-slate-500">
                  Primary Mobile Number
                </dt>
                <dd className="mt-1 font-mono text-sm font-medium text-slate-900">
                  {patient.phone
                    ? formatIndianPhoneForDisplay(patient.phone)
                    : "Not provided"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">
                  Email Address
                </dt>
                <dd className="mt-1 text-sm font-medium text-slate-900">
                  {patient.email ?? "Not provided"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">
                  Street / Residential Address
                </dt>
                <dd className="mt-1 whitespace-pre-line text-sm text-slate-800">
                  {patient.address ?? "Not provided"}
                </dd>
              </div>
            </dl>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                Emergency / Guardian Contact
              </div>
              {patient.emergencyContactName ||
              patient.emergencyContactPhone ||
              patient.emergencyContactRelation ? (
                <dl className="mt-3 space-y-2.5 text-sm">
                  <div>
                    <dt className="text-xs text-slate-500">Contact Name</dt>
                    <dd className="font-medium text-slate-900">
                      {patient.emergencyContactName ?? "Not provided"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Relationship</dt>
                    <dd className="font-medium text-slate-900">
                      {getPatientContactRelationLabel(
                        patient.emergencyContactRelation
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Contact Phone</dt>
                    <dd className="font-mono font-medium text-slate-900">
                      {patient.emergencyContactPhone
                        ? formatIndianPhoneForDisplay(
                            patient.emergencyContactPhone
                          )
                        : "Not provided"}
                    </dd>
                  </div>
                </dl>
              ) : (
                <Text type="secondary" className="mt-2 block text-sm">
                  No emergency or guardian contact recorded.
                </Text>
              )}
            </div>
          </div>
        </SectionCard>
      ) : null}

      {clinicalHistoryDisabled ? (
        <ClinicalUnavailableState
          embedded
          clinicId={clinicId}
          clinicName={clinicName}
          title="Clinical History Not Enabled"
          description={`${CLINICAL_DISABLED_USER_MESSAGE} Patient registration, demographics, and archival controls remain available.`}
        />
      ) : clinicalHistory ? (
        <PatientClinicalHistoryPanel
          clinicId={clinicId}
          patientId={patient.id}
          initialRows={clinicalHistory.rows}
          initialHasMore={clinicalHistory.hasMore}
          initialNextCursor={clinicalHistory.nextCursor}
          initialError={clinicalHistory.error}
        />
      ) : null}

      <Modal
        open={confirmTarget !== null}
        title={
          confirmTarget === "archived"
            ? `Archive ${patient.fullName}?`
            : `Restore ${patient.fullName}?`
        }
        onCancel={() => {
          if (!isPending) {
            setConfirmTarget(null);
          }
        }}
        onOk={handleConfirmStatusChange}
        confirmLoading={isPending}
        okText={
          confirmTarget === "archived" ? "Archive Patient" : "Restore Patient"
        }
        okButtonProps={{
          danger: confirmTarget === "archived",
        }}
        cancelButtonProps={{
          disabled: isPending,
        }}
        destroyOnHidden
      >
        <p className="mb-0 text-sm text-slate-700">
          {confirmTarget === "archived"
            ? `Archiving hides ${patient.fullName} (${patient.patientCode}) from active reception lookups and locks demographic edits. Patient codes are never reused, and an Owner or Manager can restore the record at any time.`
            : `Restoring reactivates ${patient.fullName} (${patient.patientCode}) with their original patient code for front-desk lookups and future visits.`}
        </p>
      </Modal>
    </div>
  );
}
