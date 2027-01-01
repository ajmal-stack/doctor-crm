"use client";

import React from "react";
import Link from "next/link";
import { CheckCircleOutlined, PrinterOutlined } from "@ant-design/icons";
import { Alert, Button, Descriptions, Modal, Tag } from "antd";
import { formatClinicDateLabel } from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import type { CheckInResultPayload } from "@/lib/queue/actions";
import { formatTokenIssuedTime } from "@/lib/queue/validation";

export function TokenConfirmationModal({
  open,
  clinicId,
  result,
  onClose,
}: {
  open: boolean;
  clinicId: string;
  result: CheckInResultPayload | null;
  onClose: () => void;
}) {
  if (!open || !result) {
    return null;
  }

  const slipHref = buildDashboardHref(
    `/dashboard/queue/tokens/${result.tokenId}/slip`,
    clinicId
  );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={460}
      title={
        <span className="inline-flex items-center gap-2 text-teal-800">
          <CheckCircleOutlined />
          <span>Patient Checked In — Queue Token Issued</span>
        </span>
      }
    >
      <div className="space-y-4 pt-2">
        {result.idempotentReplay ? (
          <Alert
            type="info"
            showIcon
            className="rounded-lg"
            title="Existing token returned"
            description="Your retry matched the previously confirmed check-in without allocating a duplicate token."
          />
        ) : null}

        <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-4 text-center">
          <div className="text-xs font-semibold uppercase tracking-wider text-teal-800">
            Queue Token Number
          </div>
          <div className="mt-1 font-mono text-4xl font-extrabold tracking-tight text-teal-900">
            #{result.tokenDisplay}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5">
            {result.queueDisplayName ? (
              <Tag color="cyan" className="m-0">
                {result.queueDisplayName}
              </Tag>
            ) : null}
            {result.roomLabel ? (
              <Tag color="blue" className="m-0">
                {result.roomLabel}
              </Tag>
            ) : null}
          </div>
        </div>

        <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label="Doctor">
            {result.doctorProfessionalName}
          </Descriptions.Item>
          <Descriptions.Item label="Patient">
            <span className="font-medium text-slate-900">
              {result.patientFullName}
            </span>{" "}
            <span className="font-mono text-xs text-slate-500">
              ({result.patientCode})
            </span>
          </Descriptions.Item>
          <Descriptions.Item label="Appointment">
            <span className="font-mono text-xs font-semibold text-teal-800">
              {result.appointmentCode}
            </span>
          </Descriptions.Item>
          <Descriptions.Item label="Date & Check-In">
            {formatClinicDateLabel(result.queueDate, result.timezone)} ·{" "}
            {formatTokenIssuedTime(result.checkedInAt, result.timezone)}
          </Descriptions.Item>
        </Descriptions>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button onClick={onClose}>Close</Button>
          <Link href={slipHref}>
            <Button type="primary" icon={<PrinterOutlined />}>
              Open Printable Slip
            </Button>
          </Link>
        </div>
      </div>
    </Modal>
  );
}
