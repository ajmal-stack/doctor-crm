"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { PageHeader, SectionCard } from "@/components/dashboard/ui-primitives";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { PatientForm } from "./patient-form";

export function PatientNewView({
  clinicId,
  clinicName,
  clinicTimezone,
}: {
  clinicId: string;
  clinicName: string;
  clinicTimezone: string;
}) {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Register Patient"
        subtitle={`Create a clinic-scoped patient record for ${clinicName}.`}
        actions={
          <Link href={buildDashboardHref("/dashboard/patients", clinicId)}>
            <Button icon={<ArrowLeftOutlined />}>Back to Patients</Button>
          </Link>
        }
      />

      <SectionCard
        title="Patient Intake Form"
        description="Only the patient's full name is mandatory. Clinic patient codes (PAT-XXXXXX) are generated automatically by the database."
      >
        <PatientForm
          key={clinicId}
          mode="create"
          clinicId={clinicId}
          clinicName={clinicName}
          clinicTimezone={clinicTimezone}
        />
      </SectionCard>
    </div>
  );
}
