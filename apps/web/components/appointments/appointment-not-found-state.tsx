"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { EmptyState, SectionCard } from "@/components/dashboard/ui-primitives";
import { buildDashboardHref } from "@/lib/dashboard/navigation";

export function AppointmentNotFoundState({
  clinicId,
  clinicName,
}: {
  clinicId: string;
  clinicName: string;
}) {
  return (
    <SectionCard
      title="Appointment Record Unavailable"
      description={`Requested record could not be loaded inside ${clinicName}.`}
    >
      <EmptyState
        title="Appointment not found or access restricted"
        description="This appointment may belong to another clinic workspace, pertain to another doctor, or the identifier may be invalid."
        action={
          <Link href={buildDashboardHref("/dashboard/appointments", clinicId)}>
            <Button type="primary" icon={<ArrowLeftOutlined />}>
              Back to Appointments
            </Button>
          </Link>
        }
      />
    </SectionCard>
  );
}
