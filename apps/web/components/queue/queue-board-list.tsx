"use client";

import React, { useMemo } from "react";
import Link from "next/link";
import {
  PrinterOutlined,
  RollbackOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { Button, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  EmptyState,
  SectionCard,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import {
  formatClinicDateLabel,
  formatClinicTimeRange,
} from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import type { QueueBoardTokenItem } from "@/lib/queue/data";
import {
  formatTokenIssuedTime,
  getQueueTokenStatusTone,
} from "@/lib/queue/validation";
import {
  type ClinicRole,
  getAppointmentBookingSourceLabel,
  getQueueTokenStatusLabel,
  hasClinicPermission,
} from "@/lib/rbac/permissions";

export function QueueBoardList({
  clinicId,
  selectedDate,
  clinicTimezone,
  currentRole,
  tokens,
  tokensOffset = 0,
  tokensLimit = 100,
  tokensTotalCount = tokens.length,
  tokensHasMore = false,
  loading = false,
  onRequestUndoCheckIn,
  onRequestMarkTokenNoShow,
  onTokensPageChange,
}: {
  clinicId: string;
  selectedDate: string;
  clinicTimezone: string;
  currentRole: ClinicRole;
  tokens: QueueBoardTokenItem[];
  tokensOffset?: number;
  tokensLimit?: number;
  tokensTotalCount?: number;
  tokensHasMore?: boolean;
  loading?: boolean;
  onRequestUndoCheckIn: (token: QueueBoardTokenItem) => void;
  onRequestMarkTokenNoShow: (token: QueueBoardTokenItem) => void;
  onTokensPageChange?: (nextOffset: number) => void;
}) {
  const showTokensPagination =
    tokensOffset > 0 || tokensHasMore || tokensTotalCount > tokens.length;
  const canPrintSlip = hasClinicPermission(currentRole, "queues.slip.print");
  const canUndoPermission = hasClinicPermission(
    currentRole,
    "queues.undo_checkin"
  );
  const canNoShowPermission = hasClinicPermission(
    currentRole,
    "queues.no_show"
  );

  const columns: ColumnsType<QueueBoardTokenItem> = useMemo(
    () => [
      {
        title: "Token",
        key: "token",
        width: 145,
        render: (_, row) => (
          <div className="space-y-1">
            <span className="inline-flex items-center rounded-md bg-teal-50 px-2.5 py-1 font-mono text-base font-bold text-teal-900">
              #{row.tokenDisplay}
            </span>
            <div>
              <StatusBadge
                label={getQueueTokenStatusLabel(row.status)}
                tone={getQueueTokenStatusTone(row.status)}
              />
            </div>
          </div>
        ),
      },
      {
        title: "Patient & Appointment",
        key: "patient",
        render: (_, row) => (
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-slate-900">
                {row.patientFullName}
              </span>
              <span className="font-mono text-xs text-slate-500">
                ({row.patientCode})
              </span>
              {row.patientStatus === "archived" ? (
                <Tag color="warning" className="m-0 text-[11px]">
                  Archived
                </Tag>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
              <Link
                href={buildDashboardHref(
                  `/dashboard/appointments/${row.appointmentId}`,
                  clinicId
                )}
                className="font-mono font-semibold text-teal-800 hover:underline"
              >
                {row.appointmentCode}
              </Link>
              <span>
                ·{" "}
                {formatClinicTimeRange(
                  row.appointmentStartAt,
                  row.appointmentEndAt,
                  row.timezone
                )}
              </span>
              <Tag className="m-0 text-[11px]">
                {getAppointmentBookingSourceLabel(row.bookingSource)}
              </Tag>
            </div>
            {row.patientPhone ? (
              <div className="text-xs text-slate-500">
                {formatIndianPhoneForDisplay(row.patientPhone)}
              </div>
            ) : null}
          </div>
        ),
      },
      {
        title: "Doctor & Queue",
        key: "doctor",
        render: (_, row) => (
          <div className="space-y-0.5 text-xs">
            <div className="font-medium text-slate-900">
              {row.doctorProfessionalName}
            </div>
            <div className="text-slate-500">
              {row.queueDisplayName}
              {row.roomLabel ? ` · ${row.roomLabel}` : ""}
            </div>
            <div className="text-slate-500">
              Checked in {formatTokenIssuedTime(row.checkedInAt, row.timezone)}
            </div>
          </div>
        ),
      },
      {
        title: "Actions",
        key: "actions",
        align: "right",
        render: (_, row) => (
          <div className="flex flex-wrap justify-end gap-1.5">
            {canPrintSlip && row.status !== "cancelled" ? (
              <Link
                href={buildDashboardHref(
                  `/dashboard/queue/tokens/${row.tokenId}/slip`,
                  clinicId
                )}
              >
                <Button size="small" icon={<PrinterOutlined />}>
                  Slip
                </Button>
              </Link>
            ) : null}
            {canUndoPermission && row.canUndoCheckIn ? (
              <Button
                size="small"
                icon={<RollbackOutlined />}
                onClick={() => onRequestUndoCheckIn(row)}
              >
                Undo
              </Button>
            ) : null}
            {canNoShowPermission && row.canMarkNoShow ? (
              <Button
                size="small"
                danger
                icon={<StopOutlined />}
                onClick={() => onRequestMarkTokenNoShow(row)}
              >
                No-Show
              </Button>
            ) : null}
            {(!canPrintSlip || row.status === "cancelled") &&
            !(canUndoPermission && row.canUndoCheckIn) &&
            !(canNoShowPermission && row.canMarkNoShow) ? (
              <Link
                href={buildDashboardHref(
                  `/dashboard/appointments/${row.appointmentId}`,
                  clinicId
                )}
              >
                <Button size="small">View Appt</Button>
              </Link>
            ) : null}
          </div>
        ),
      },
    ],
    [
      canNoShowPermission,
      canPrintSlip,
      canUndoPermission,
      clinicId,
      onRequestMarkTokenNoShow,
      onRequestUndoCheckIn,
    ]
  );

  return (
    <SectionCard
      title={`Queue Board — ${formatClinicDateLabel(selectedDate, clinicTimezone)}`}
      description="Tokens are ordered by queue priority, effective check-in time, and token number."
      extra={
        <Tag color="blue" className="m-0">
          {showTokensPagination
            ? tokens.length === 0
              ? `0 of ${tokensTotalCount} tokens`
              : `${tokensOffset + 1}–${tokensOffset + tokens.length} of ${tokensTotalCount} tokens`
            : `${tokens.length} token${tokens.length === 1 ? "" : "s"}`}
        </Tag>
      }
    >
      {tokens.length === 0 ? (
        <EmptyState
          title="No tokens issued for selected date"
          description="Checked-in patients for this date will appear here in queue order as tokens are generated."
        />
      ) : (
        <>
          <div className="hidden md:block">
            <Table<QueueBoardTokenItem>
              rowKey="tokenId"
              columns={columns}
              dataSource={tokens}
              loading={loading}
              pagination={false}
              scroll={{ x: 680 }}
              size="middle"
            />
          </div>

          <div className="space-y-3 md:hidden">
            {tokens.map((row) => (
              <div
                key={row.tokenId}
                className="rounded-lg border border-slate-200 bg-white p-3.5 shadow-2xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center rounded-md bg-teal-50 px-2.5 py-1 font-mono text-base font-bold text-teal-900">
                      #{row.tokenDisplay}
                    </span>
                    <StatusBadge
                      label={getQueueTokenStatusLabel(row.status)}
                      tone={getQueueTokenStatusTone(row.status)}
                    />
                  </div>
                  <span className="text-xs text-slate-500">
                    {formatTokenIssuedTime(row.checkedInAt, row.timezone)}
                  </span>
                </div>

                <div className="mt-2 space-y-1 text-xs">
                  <div className="text-sm font-semibold text-slate-900">
                    {row.patientFullName}{" "}
                    <span className="font-mono text-xs font-normal text-slate-500">
                      ({row.patientCode})
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-slate-600">
                    <Link
                      href={buildDashboardHref(
                        `/dashboard/appointments/${row.appointmentId}`,
                        clinicId
                      )}
                      className="font-mono font-semibold text-teal-800 hover:underline"
                    >
                      {row.appointmentCode}
                    </Link>
                    <span>
                      ·{" "}
                      {formatClinicTimeRange(
                        row.appointmentStartAt,
                        row.appointmentEndAt,
                        row.timezone
                      )}
                    </span>
                  </div>
                  <div className="text-slate-600">
                    {row.doctorProfessionalName}
                    {row.roomLabel ? ` · ${row.roomLabel}` : ""}
                  </div>
                  {row.patientPhone ? (
                    <div className="text-slate-500">
                      Ph: {formatIndianPhoneForDisplay(row.patientPhone)}
                    </div>
                  ) : null}
                </div>

                <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-2.5">
                  {canPrintSlip && row.status !== "cancelled" ? (
                    <Link
                      href={buildDashboardHref(
                        `/dashboard/queue/tokens/${row.tokenId}/slip`,
                        clinicId
                      )}
                    >
                      <Button
                        size="middle"
                        className="!min-h-[40px]"
                        icon={<PrinterOutlined />}
                      >
                        Print Slip
                      </Button>
                    </Link>
                  ) : null}
                  {canUndoPermission && row.canUndoCheckIn ? (
                    <Button
                      size="middle"
                      className="!min-h-[40px]"
                      icon={<RollbackOutlined />}
                      onClick={() => onRequestUndoCheckIn(row)}
                    >
                      Undo
                    </Button>
                  ) : null}
                  {canNoShowPermission && row.canMarkNoShow ? (
                    <Button
                      size="middle"
                      danger
                      className="!min-h-[40px]"
                      icon={<StopOutlined />}
                      onClick={() => onRequestMarkTokenNoShow(row)}
                    >
                      No-Show
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          {showTokensPagination && onTokensPageChange ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-600">
              <span>
                Showing{" "}
                {tokens.length === 0
                  ? 0
                  : `${tokensOffset + 1}–${tokensOffset + tokens.length}`}{" "}
                of {tokensTotalCount} daily queue token
                {tokensTotalCount === 1 ? "" : "s"}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="small"
                  disabled={loading || tokensOffset === 0}
                  onClick={() =>
                    onTokensPageChange(Math.max(0, tokensOffset - tokensLimit))
                  }
                >
                  Previous
                </Button>
                <Button
                  size="small"
                  disabled={loading || !tokensHasMore}
                  onClick={() => onTokensPageChange(tokensOffset + tokensLimit)}
                >
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </SectionCard>
  );
}
