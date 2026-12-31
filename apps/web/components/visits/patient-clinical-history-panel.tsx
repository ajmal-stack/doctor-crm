"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import {
  ClockCircleOutlined,
  ExperimentOutlined,
  FileTextOutlined,
  HistoryOutlined,
  MedicineBoxOutlined,
  PrinterOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { Alert, Button, Empty, Tag, Timeline, Typography } from "antd";
import {
  SectionCard,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import { formatClinicDateLabel } from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { getVisitStatusLabel } from "@/lib/rbac/permissions";
import { fetchPatientVisitHistoryAction } from "@/lib/visits/actions";
import type {
  PatientVisitHistoryRow,
  VisitHistoryKeysetCursor,
} from "@/lib/visits/data";

const { Text } = Typography;

export function PatientClinicalHistoryPanel({
  clinicId,
  patientId,
  initialRows,
  initialHasMore,
  initialNextCursor,
  initialError = null,
  currentVisitId = null,
  compact = false,
}: {
  clinicId: string;
  patientId: string;
  initialRows: PatientVisitHistoryRow[];
  initialHasMore: boolean;
  initialNextCursor: VisitHistoryKeysetCursor | null;
  initialError?: { code?: string; message: string } | null;
  currentVisitId?: string | null;
  compact?: boolean;
}) {
  const historySyncKey = `${patientId}:${initialRows
    .map(
      (r) =>
        `${r.visitId}:${r.visitStatus}:${r.activePrescriptionCode ?? ""}:${r.prescriptionItemsCount}:${r.investigationsCount}:${r.amendmentCount}`
    )
    .join("|")}:${initialHasMore}:${initialError?.message ?? ""}`;
  const [syncedKey, setSyncedKey] = useState<string>(historySyncKey);
  const [rows, setRows] = useState<PatientVisitHistoryRow[]>(initialRows);
  const [hasMore, setHasMore] = useState<boolean>(initialHasMore);
  const [nextCursor, setNextCursor] =
    useState<VisitHistoryKeysetCursor | null>(initialNextCursor);
  const [errorBanner, setErrorBanner] = useState<{
    code?: string;
    message: string;
  } | null>(initialError);
  const [isPending, startTransition] = useTransition();

  if (historySyncKey !== syncedKey) {
    setSyncedKey(historySyncKey);
    setRows(initialRows);
    setHasMore(initialHasMore);
    setNextCursor(initialNextCursor);
    setErrorBanner(initialError);
  }

  const handleLoadMore = () => {
    if (!nextCursor || isPending) {
      return;
    }
    setErrorBanner(null);
    startTransition(async () => {
      const res = await fetchPatientVisitHistoryAction({
        clinicId,
        patientId,
        limit: 15,
        cursor: nextCursor,
      });

      if (!res.ok || !res.data) {
        setErrorBanner({
          code: res.code,
          message:
            res.message ?? "Unable to load older clinical visit history.",
        });
        return;
      }

      setRows((prev) => [...prev, ...res.data!.rows]);
      setHasMore(res.data.hasMore);
      setNextCursor(res.data.nextCursor);
    });
  };

  return (
    <SectionCard
      title="Clinical Visit History"
      description="Chronological clinic-scoped consultations only. Cancelled or unstarted appointments are excluded."
      extra={<HistoryOutlined className="text-teal-700" />}
    >
      <div className="space-y-4">
        {errorBanner ? (
          <Alert
            type={errorBanner.code === "FORBIDDEN" ? "info" : "warning"}
            showIcon
            className="rounded-lg"
            title={
              errorBanner.code === "FEATURE_DISABLED"
                ? "Clinical consultations not enabled"
                : errorBanner.code === "FORBIDDEN"
                  ? "Care relationship required"
                  : errorBanner.code === "RATE_LIMITED"
                    ? "History lookup rate-limited"
                    : "Unable to load clinical visit history"
            }
            description={errorBanner.message}
          />
        ) : rows.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="No recorded clinical visits exist for this patient in this clinic yet."
          />
        ) : (
          <Timeline
            className="pt-1"
            items={rows.map((item) => {
              const isCurrent = currentVisitId === item.visitId;
              return {
                key: item.visitId,
                color: item.visitStatus === "finalized" ? "green" : "orange",
                content: (
                  <div
                    className={`space-y-2 rounded-lg border p-3 text-xs ${
                      isCurrent
                        ? "border-teal-600 bg-teal-50/50"
                        : "border-slate-200 bg-slate-50/70"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-semibold text-teal-900">
                          {item.visitCode}
                        </span>
                        <StatusBadge
                          label={getVisitStatusLabel(item.visitStatus)}
                          tone={
                            item.visitStatus === "finalized"
                              ? "success"
                              : "warning"
                          }
                        />
                        {isCurrent ? (
                          <Tag color="teal" className="m-0 text-[11px]">
                            Current
                          </Tag>
                        ) : null}
                        {item.amendmentCount > 0 ? (
                          <Tag color="purple" className="m-0 text-[11px]">
                            {item.amendmentCount} Amendment
                            {item.amendmentCount === 1 ? "" : "s"}
                          </Tag>
                        ) : null}
                      </div>
                      <span className="text-[11px] font-medium text-slate-600">
                        {formatClinicDateLabel(item.visitDate, item.timezone)}
                      </span>
                    </div>

                    <div className="text-slate-700">
                      <span className="font-medium text-slate-900">
                        {item.doctorName}
                      </span>{" "}
                      <span className="text-slate-500">
                        ({item.doctorSpecialization})
                      </span>
                      <span className="ml-2 font-mono text-[11px] text-slate-500">
                        · {item.appointmentCode}
                      </span>
                    </div>

                    {item.primaryDiagnosis ? (
                      <div className="text-slate-800">
                        <span className="font-medium text-slate-600">
                          Primary Dx:
                        </span>{" "}
                        <span className="font-medium">{item.primaryDiagnosis}</span>
                      </div>
                    ) : null}

                    {!compact && item.diagnosesSummary.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {item.diagnosesSummary.map((dx, idx) => (
                          <Tag key={idx} className="m-0 text-[11px]">
                            {dx}
                          </Tag>
                        ))}
                      </div>
                    ) : null}

                    {item.chiefComplaints ? (
                      <div className="line-clamp-2 text-slate-600">
                        <strong className="font-medium text-slate-700">
                          Complaints:
                        </strong>{" "}
                        {item.chiefComplaints}
                      </div>
                    ) : null}

                    {item.confirmedAllergies ? (
                      <div>
                        <Tag color="red" className="m-0 text-[11px]">
                          Allergy: {item.confirmedAllergies}
                        </Tag>
                      </div>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[11px] text-slate-600">
                      {item.activePrescriptionCode ? (
                        <span className="inline-flex items-center gap-1 font-medium text-teal-800">
                          <MedicineBoxOutlined />
                          {item.activePrescriptionCode} ({item.prescriptionItemsCount} items)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-slate-500">
                          <MedicineBoxOutlined />
                          {item.prescriptionItemsCount} Rx items
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1">
                        <ExperimentOutlined />
                        {item.investigationsCount} Investigation
                        {item.investigationsCount === 1 ? "" : "s"}
                      </span>
                      {item.recommendedFollowUpDate ? (
                        <span className="inline-flex items-center gap-1">
                          <ClockCircleOutlined />
                          Follow-up:{" "}
                          {formatClinicDateLabel(
                            item.recommendedFollowUpDate,
                            item.timezone
                          )}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {!isCurrent ? (
                        <Link
                          href={buildDashboardHref(
                            `/dashboard/visits/${item.visitId}`,
                            clinicId
                          )}
                        >
                          <Button
                            size="small"
                            icon={<FileTextOutlined />}
                            iconPosition="start"
                          >
                            {item.visitStatus === "draft"
                              ? "Resume Draft"
                              : "View Visit"}
                            <RightOutlined className="text-[10px]" />
                          </Button>
                        </Link>
                      ) : null}
                      {item.activePrescriptionId && item.activePrescriptionCode ? (
                        <Link
                          href={buildDashboardHref(
                            `/dashboard/visits/${item.visitId}/prescription`,
                            clinicId
                          )}
                        >
                          <Button size="small" icon={<PrinterOutlined />}>
                            Print {item.activePrescriptionCode}
                          </Button>
                        </Link>
                      ) : null}
                    </div>
                  </div>
                ),
              };
            })}
          />
        )}

        {hasMore && nextCursor ? (
          <div className="flex justify-center pt-1">
            <Button
              size="small"
              onClick={handleLoadMore}
              loading={isPending}
              disabled={isPending}
            >
              Load Earlier Visits
            </Button>
          </div>
        ) : rows.length > 0 ? (
          <Text type="secondary" className="block text-center text-xs">
            End of chronological clinical visits
          </Text>
        ) : null}
      </div>
    </SectionCard>
  );
}
