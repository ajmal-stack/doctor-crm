"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeftOutlined, MedicineBoxOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Result } from "antd";
import {
  PageHeader,
  SectionCard,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import { buildDashboardHref } from "@/lib/dashboard/navigation";

export const CLINICAL_DISABLED_USER_MESSAGE =
  "Clinical consultation features are not currently enabled for this clinic.";

export function ClinicalUnavailableState({
  clinicId,
  clinicName,
  title = "Clinical Consultations Unavailable",
  description = "Clinical consultation features are not currently enabled for this clinic. Patient directory, doctor schedules, and appointment operations remain fully available.",
  backHref,
  backLabel = "Return to Appointments",
  embedded = false,
}: {
  clinicId: string;
  clinicName: string;
  title?: string;
  description?: string;
  backHref?: string;
  backLabel?: string;
  embedded?: boolean;
}) {
  const resolvedBackHref =
    backHref ?? buildDashboardHref("/dashboard/appointments", clinicId);

  if (embedded) {
    return (
      <SectionCard
        title="Clinical Consultations & History"
        description={`Availability notice for ${clinicName}`}
      >
        <Alert
          type="info"
          showIcon
          icon={<MedicineBoxOutlined />}
          className="rounded-lg"
          title={title}
          description={description}
        />
      </SectionCard>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Clinical Consultations"
        subtitle={clinicName}
        badge={<StatusBadge label="Feature Disabled" tone="neutral" />}
        actions={
          <Link href={resolvedBackHref}>
            <Button icon={<ArrowLeftOutlined />}>{backLabel}</Button>
          </Link>
        }
      />

      <Card className="rounded-xl border border-slate-200 bg-white shadow-xs">
        <Result
          status="info"
          icon={<MedicineBoxOutlined className="!text-teal-700" />}
          title={title}
          subTitle={description}
          extra={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Link href={resolvedBackHref}>
                <Button type="primary" icon={<ArrowLeftOutlined />}>
                  {backLabel}
                </Button>
              </Link>
              <Link href={buildDashboardHref("/dashboard/patients", clinicId)}>
                <Button>Open Patients Directory</Button>
              </Link>
            </div>
          }
        />
      </Card>
    </div>
  );
}
