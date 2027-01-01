"use client";

import React from "react";
import Link from "next/link";
import { ApartmentOutlined, ArrowLeftOutlined, CalendarOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Result } from "antd";
import {
  PageHeader,
  SectionCard,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { QUEUE_DISABLED_USER_MESSAGE } from "@/lib/queue/validation";

export function QueueUnavailableState({
  clinicId,
  clinicName,
  title = "Queue Operations Not Enabled",
  description = `${QUEUE_DISABLED_USER_MESSAGE} Appointment scheduling, patient registration, and clinic management remain active.`,
  backHref,
  backLabel = "Return to Dashboard",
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
    backHref ?? buildDashboardHref("/dashboard", clinicId);

  if (embedded) {
    return (
      <SectionCard
        title="Check-In & Queue Token"
        description={`Availability notice for ${clinicName}`}
      >
        <Alert
          type="info"
          showIcon
          icon={<ApartmentOutlined />}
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
        title="Live Queue"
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
          icon={<ApartmentOutlined className="!text-teal-700" />}
          title={title}
          subTitle={description}
          extra={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Link href={buildDashboardHref("/dashboard/appointments", clinicId)}>
                <Button type="primary" icon={<CalendarOutlined />}>
                  View Appointments
                </Button>
              </Link>
              <Link href={resolvedBackHref}>
                <Button icon={<ArrowLeftOutlined />}>{backLabel}</Button>
              </Link>
            </div>
          }
        />
      </Card>
    </div>
  );
}
