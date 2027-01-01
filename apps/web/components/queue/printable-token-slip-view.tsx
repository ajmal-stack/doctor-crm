"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ArrowLeftOutlined, CalendarOutlined, PrinterOutlined } from "@ant-design/icons";
import { Alert, Button, Segmented, Tag } from "antd";
import { formatClinicDateLabel } from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import type { QueueTokenSlipData } from "@/lib/queue/data";
import {
  formatTokenIssuedTime,
  type TokenSlipPrintLayout,
} from "@/lib/queue/validation";
import { getQueueTokenStatusLabel } from "@/lib/rbac/permissions";

export function PrintableTokenSlipView({
  clinicId,
  slip,
}: {
  clinicId: string;
  slip: QueueTokenSlipData;
}) {
  const [layout, setLayout] = useState<TokenSlipPrintLayout>("thermal-80");

  const widthClass =
    layout === "thermal-58"
      ? "max-w-[230px] p-3 text-xs"
      : layout === "thermal-80"
        ? "max-w-[310px] p-4 text-sm"
        : "max-w-md p-6 text-sm";

  const isRetired =
    slip.tokenStatus === "cancelled" || slip.tokenStatus === "no_show";

  return (
    <div className="space-y-4">
      <div className="dc-print-hide flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={buildDashboardHref("/dashboard/queue", clinicId)}>
            <Button icon={<ArrowLeftOutlined />}>Back to Live Queue</Button>
          </Link>
          <Link
            href={buildDashboardHref(
              `/dashboard/appointments/${slip.appointmentId}`,
              clinicId
            )}
          >
            <Button icon={<CalendarOutlined />}>Appointment</Button>
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            value={layout}
            onChange={(v) => setLayout(v as TokenSlipPrintLayout)}
            options={[
              { label: "80mm Thermal", value: "thermal-80" },
              { label: "58mm Thermal", value: "thermal-58" },
              { label: "A4 Compact", value: "a4" },
            ]}
          />
          <Button
            type="primary"
            icon={<PrinterOutlined />}
            onClick={() => window.print()}
          >
            Print Token Slip
          </Button>
        </div>
      </div>

      {isRetired ? (
        <div className="dc-print-hide mx-auto max-w-md">
          <Alert
            type="warning"
            showIcon
            className="rounded-lg"
            title={`Token #${slip.tokenDisplay} is ${getQueueTokenStatusLabel(slip.tokenStatus)}`}
            description="Reprinting displays the original issued slip record without allocating a new queue token."
          />
        </div>
      ) : null}

      <article
        data-print-layout={layout}
        className={`mx-auto w-full ${widthClass} rounded-xl border-2 border-dashed border-slate-400 bg-white text-slate-900 shadow-xs print:rounded-none print:border print:border-slate-900 print:shadow-none`}
      >
        <div className="border-b border-slate-300 pb-2.5 text-center">
          <h1 className="m-0 text-base font-bold leading-snug text-slate-900">
            {slip.clinicName}
          </h1>
        </div>

        <section className="border-b border-slate-300 py-3 text-center">
          <div className="text-[11px] font-semibold uppercase tracking-widest text-slate-500">
            OPD Token Number
          </div>
          <div
            className={`mt-0.5 font-mono font-extrabold tracking-tight text-slate-950 ${
              layout === "thermal-58" ? "text-4xl" : "text-5xl"
            }`}
          >
            {slip.tokenDisplay}
          </div>
          {isRetired ? (
            <Tag color="error" className="mt-1 m-0 text-[11px]">
              {getQueueTokenStatusLabel(slip.tokenStatus)}
            </Tag>
          ) : null}
        </section>

        <dl className="m-0 space-y-1.5 border-b border-slate-300 py-3 text-xs">
          <div className="flex items-start justify-between gap-2">
            <dt className="font-medium text-slate-500">Doctor</dt>
            <dd className="m-0 text-right font-semibold text-slate-900">
              {slip.doctorProfessionalName}
            </dd>
          </div>
          {slip.roomLabel ? (
            <div className="flex items-start justify-between gap-2">
              <dt className="font-medium text-slate-500">Room</dt>
              <dd className="m-0 text-right font-semibold text-slate-900">
                {slip.roomLabel}
              </dd>
            </div>
          ) : null}
          <div className="flex items-start justify-between gap-2">
            <dt className="font-medium text-slate-500">Date</dt>
            <dd className="m-0 text-right font-medium text-slate-900">
              {formatClinicDateLabel(slip.queueDate, slip.timezone)}
            </dd>
          </div>
          <div className="flex items-start justify-between gap-2">
            <dt className="font-medium text-slate-500">Checked In</dt>
            <dd className="m-0 text-right font-medium text-slate-900">
              {formatTokenIssuedTime(slip.checkedInAt, slip.timezone)}
            </dd>
          </div>
        </dl>

        <footer className="pt-2.5 text-center text-[11px] text-slate-600">
          Please keep this token slip and wait for your number in the waiting area.
        </footer>
      </article>

      <p className="dc-print-hide m-0 text-center text-xs text-slate-500">
        Slips exclude patient identifiers for waiting-area privacy. 58mm/80mm thermal and A4 layouts apply in browser print preview; connect a local POS thermal printer for hardware output.
      </p>
    </div>
  );
}
