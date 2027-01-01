"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  CheckCircleOutlined,
  SearchOutlined,
  StopOutlined,
  UserAddOutlined,
} from "@ant-design/icons";
import { Alert, Button, Input, Tag } from "antd";
import { EmptyState, SectionCard } from "@/components/dashboard/ui-primitives";
import { formatClinicTimeRange } from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import type {
  EligibleCheckInAppointmentItem,
  PastDueNoShowAppointmentItem,
} from "@/lib/queue/data";
import { getAppointmentBookingSourceLabel } from "@/lib/rbac/permissions";

export function QueueCheckinPanel({
  clinicId,
  clinicTimezone,
  eligibleAppointments,
  pastDueNoShowAppointments,
  eligibleTotalCount = eligibleAppointments.length,
  eligibleOffset = 0,
  eligibleLimit = 100,
  eligibleHasMore = false,
  pastDueTotalCount = pastDueNoShowAppointments.length,
  pastDueHasMore = false,
  loading = false,
  checkingInAppointmentId,
  canMarkAppointmentNoShow,
  onCheckIn,
  onRequestAppointmentNoShow,
  onEligiblePageChange,
}: {
  clinicId: string;
  clinicTimezone: string;
  eligibleAppointments: EligibleCheckInAppointmentItem[];
  pastDueNoShowAppointments: PastDueNoShowAppointmentItem[];
  eligibleTotalCount?: number;
  eligibleOffset?: number;
  eligibleLimit?: number;
  eligibleHasMore?: boolean;
  pastDueTotalCount?: number;
  pastDueHasMore?: boolean;
  loading?: boolean;
  checkingInAppointmentId: string | null;
  canMarkAppointmentNoShow: boolean;
  onCheckIn: (item: EligibleCheckInAppointmentItem) => void;
  onRequestAppointmentNoShow: (item: PastDueNoShowAppointmentItem) => void;
  onEligiblePageChange?: (nextOffset: number) => void;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const showEligiblePagination =
    eligibleOffset > 0 ||
    eligibleHasMore ||
    eligibleTotalCount > eligibleAppointments.length;

  const filteredEligible = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return eligibleAppointments;
    }
    return eligibleAppointments.filter(
      (item) =>
        item.patientFullName.toLowerCase().includes(q) ||
        item.patientCode.toLowerCase().includes(q) ||
        item.appointmentCode.toLowerCase().includes(q) ||
        item.doctorProfessionalName.toLowerCase().includes(q) ||
        (item.patientPhone ?? "").toLowerCase().includes(q)
    );
  }, [eligibleAppointments, searchQuery]);

  return (
    <div className="space-y-6">
      <SectionCard
        title="Today's Check-In Desk"
        description="Check in today's scheduled appointments to issue the next daily clinic token. Early and late arrivals on today's date are eligible."
        extra={
          <div className="flex items-center gap-2">
            {showEligiblePagination ? (
              <Tag color="blue" className="m-0">
                {eligibleAppointments.length === 0
                  ? `0 of ${eligibleTotalCount}`
                  : `${eligibleOffset + 1}–${eligibleOffset + eligibleAppointments.length} of ${eligibleTotalCount}`}
              </Tag>
            ) : null}
            <UserAddOutlined className="text-teal-700" />
          </div>
        }
      >
        <div className="space-y-4">
          <div className="space-y-1">
            <label
              htmlFor="queue-checkin-search"
              className="block text-xs font-medium text-slate-700"
            >
              Find Scheduled Patient Today
            </label>
            <Input
              id="queue-checkin-search"
              prefix={<SearchOutlined className="text-slate-400" />}
              placeholder="Search patient name, code, appointment reference, phone, or doctor..."
              allowClear
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {filteredEligible.length === 0 ? (
            <EmptyState
              title={
                eligibleAppointments.length === 0
                  ? "No scheduled arrivals waiting for check-in today"
                  : "No scheduled appointments match your search"
              }
              description={
                eligibleAppointments.length === 0
                  ? "All today's eligible appointments have already checked in or no scheduled appointments remain today."
                  : "Clear or adjust the search box to see other scheduled appointments for today."
              }
            />
          ) : (
            <div className="space-y-2.5">
              {filteredEligible.map((item) => {
                const isThisCheckingIn =
                  checkingInAppointmentId === item.appointmentId;
                return (
                  <div
                    key={item.appointmentId}
                    className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Link
                          href={buildDashboardHref(
                            `/dashboard/appointments/${item.appointmentId}`,
                            clinicId
                          )}
                          className="font-mono text-xs font-semibold text-teal-800 hover:underline"
                        >
                          {item.appointmentCode}
                        </Link>
                        <Tag
                          color={
                            item.bookingSource === "online"
                              ? "green"
                              : item.bookingSource === "walk_in"
                                ? "blue"
                                : "default"
                          }
                          className="m-0 text-[11px]"
                        >
                          {getAppointmentBookingSourceLabel(item.bookingSource)}
                        </Tag>
                        {item.isLateArrival ? (
                          <Tag color="gold" className="m-0 text-[11px]">
                            Late Arrival
                          </Tag>
                        ) : null}
                        {!item.queueAcceptingCheckins ? (
                          <Tag color="error" className="m-0 text-[11px]">
                            Queue Paused / Inactive
                          </Tag>
                        ) : null}
                      </div>

                      <div className="text-sm font-semibold text-slate-900">
                        {item.patientFullName}{" "}
                        <span className="font-mono text-xs font-normal text-slate-500">
                          ({item.patientCode})
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-600">
                        <span>
                          {formatClinicTimeRange(
                            item.startAt,
                            item.endAt,
                            clinicTimezone
                          )}
                        </span>
                        <span>· {item.doctorProfessionalName}</span>
                        {item.roomLabel ? <span>· {item.roomLabel}</span> : null}
                        {item.patientPhone ? (
                          <span>
                            · {formatIndianPhoneForDisplay(item.patientPhone)}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Button
                        type="primary"
                        size="middle"
                        className="!min-h-[40px]"
                        icon={<CheckCircleOutlined />}
                        loading={isThisCheckingIn}
                        disabled={
                          !item.queueAcceptingCheckins ||
                          Boolean(checkingInAppointmentId && !isThisCheckingIn)
                        }
                        onClick={() => onCheckIn(item)}
                      >
                        Check In
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {showEligiblePagination && onEligiblePageChange ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-600">
              <span>
                Showing{" "}
                {eligibleAppointments.length === 0
                  ? 0
                  : `${eligibleOffset + 1}–${eligibleOffset + eligibleAppointments.length}`}{" "}
                of {eligibleTotalCount} scheduled check-in arrival
                {eligibleTotalCount === 1 ? "" : "s"}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="small"
                  disabled={loading || eligibleOffset === 0}
                  onClick={() =>
                    onEligiblePageChange(Math.max(0, eligibleOffset - eligibleLimit))
                  }
                >
                  Previous
                </Button>
                <Button
                  size="small"
                  disabled={loading || !eligibleHasMore}
                  onClick={() =>
                    onEligiblePageChange(eligibleOffset + eligibleLimit)
                  }
                >
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </SectionCard>

      {canMarkAppointmentNoShow && pastDueNoShowAppointments.length > 0 ? (
        <SectionCard
          title="Past-Due Unchecked-In Appointments"
          description="Scheduled appointments whose consultation end time has already passed without check-in."
          extra={
            <Tag color="warning" className="m-0">
              {pastDueHasMore || pastDueTotalCount > pastDueNoShowAppointments.length
                ? `${pastDueNoShowAppointments.length} of ${pastDueTotalCount} past due`
                : `${pastDueNoShowAppointments.length} past due`}
            </Tag>
          }
        >
          <div className="space-y-2.5">
            <Alert
              type="info"
              showIcon
              className="rounded-lg"
              title="Late check-in or mark no-show"
              description="You can still check in same-day late arrivals above, or explicitly mark past-due unchecked-in appointments as No Show below."
            />
            {pastDueNoShowAppointments.map((item) => (
              <div
                key={item.appointmentId}
                className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50/40 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-0.5 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Link
                      href={buildDashboardHref(
                        `/dashboard/appointments/${item.appointmentId}`,
                        clinicId
                      )}
                      className="font-mono font-semibold text-teal-800 hover:underline"
                    >
                      {item.appointmentCode}
                    </Link>
                    <span className="font-semibold text-slate-900">
                      {item.patientFullName} ({item.patientCode})
                    </span>
                  </div>
                  <div className="text-slate-600">
                    {formatClinicTimeRange(
                      item.startAt,
                      item.endAt,
                      clinicTimezone
                    )}{" "}
                    · {item.doctorProfessionalName}
                  </div>
                </div>

                <Button
                  size="middle"
                  danger
                  className="!min-h-[40px] shrink-0"
                  icon={<StopOutlined />}
                  onClick={() => onRequestAppointmentNoShow(item)}
                >
                  Mark No-Show
                </Button>
              </div>
            ))}
          </div>
        </SectionCard>
      ) : null}
    </div>
  );
}
