"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Alert, Button, Tag } from "antd";
import {
  PageHeader,
  SectionCard,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import type { ClinicPatientDetails } from "@/lib/patients/data";
import {
  type ClinicRole,
  getPatientStatusLabel,
  hasClinicPermission,
} from "@/lib/rbac/permissions";
import { PatientForm } from "./patient-form";

export function PatientEditView({
  clinicId,
  clinicName,
  currentRole,
  patient,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  patient: ClinicPatientDetails;
}) {
  const canRestore = hasClinicPermission(currentRole, "patients.restore");

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Edit ${patient.fullName}`}
        subtitle={`Update patient demographics and contact information in ${clinicName}.`}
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
            <Link
              href={buildDashboardHref(
                `/dashboard/patients/${patient.id}`,
                clinicId
              )}
            >
              <Button icon={<ArrowLeftOutlined />}>Back to Patient</Button>
            </Link>
            <Link href={buildDashboardHref("/dashboard/patients", clinicId)}>
              <Button>All Patients</Button>
            </Link>
          </div>
        }
      />

      {patient.status === "archived" ? (
        <Alert
          type="warning"
          showIcon
          className="rounded-xl"
          title="Archived patient records cannot be edited"
          description={
            <div className="space-y-3">
              <p className="mb-0 text-sm">
                This patient record ({patient.patientCode}) is currently
                archived.{" "}
                {canRestore
                  ? "Restore the patient to active status from the record detail page before editing details."
                  : "Ask a Clinic Owner or Manager to restore the record before making updates."}
              </p>
              <Link
                href={buildDashboardHref(
                  `/dashboard/patients/${patient.id}`,
                  clinicId
                )}
              >
                <Button size="small" type="primary">
                  Open Patient Record
                </Button>
              </Link>
            </div>
          }
        />
      ) : (
        <SectionCard
          title="Patient Demographics & Contact"
          description={`Editing record version v${patient.version}. Patient codes are permanent and cannot be modified.`}
        >
          <PatientForm
            key={`${clinicId}:${patient.id}:${patient.version}`}
            mode="edit"
            clinicId={clinicId}
            clinicName={clinicName}
            clinicTimezone={patient.clinicTimezone}
            initialPatient={patient}
          />
        </SectionCard>
      )}
    </div>
  );
}
