"use client";

import React, { useMemo, useState } from "react";
import { CalendarOutlined, ClockCircleOutlined } from "@ant-design/icons";
import { Alert, Button, Empty, Tag, Typography } from "antd";
import { SectionCard } from "@/components/dashboard/ui-primitives";
import type { ClinicDoctorStatus } from "@/lib/rbac/permissions";
import type { AvailableSlotItem } from "@/lib/schedules/data";
import {
  addClinicCalendarDays,
  formatClinicDateLabel,
  MAX_SCHEDULE_QUERY_RANGE_DAYS,
  MAX_SLOT_PREVIEW_HORIZON_DAYS,
  validateDateRangeQuery,
} from "@/lib/schedules/validation";

const { Text } = Typography;

export function SlotPreviewPanel({
  clinicTimezone,
  clinicToday,
  doctorStatus,
  appointmentDuration,
  scheduleVersion,
  slots,
  slotsError,
  startDate,
  endDate,
  loading,
  onRangeChange,
}: {
  clinicTimezone: string;
  clinicToday: string;
  doctorStatus: ClinicDoctorStatus;
  appointmentDuration: number;
  scheduleVersion: number;
  slots: AvailableSlotItem[];
  slotsError: { code?: string; message: string } | null;
  startDate: string;
  endDate: string;
  loading: boolean;
  onRangeChange: (startDate: string, endDate: string) => void;
}) {
  const [draftStart, setDraftStart] = useState(startDate);
  const [draftEnd, setDraftEnd] = useState(endDate);
  const [rangeError, setRangeError] = useState<string | null>(null);

  const maxPreviewEnd = useMemo(
    () => addClinicCalendarDays(clinicToday, MAX_SLOT_PREVIEW_HORIZON_DAYS),
    [clinicToday]
  );

  const applyRange = (nextStart: string, nextEnd: string) => {
    const check = validateDateRangeQuery({
      startDate: nextStart,
      endDate: nextEnd,
      mode: "slots",
      clinicTimezone,
    });
    if (!check.ok) {
      setRangeError(check.message);
      return;
    }
    setRangeError(null);
    setDraftStart(check.startDate);
    setDraftEnd(check.endDate);
    onRangeChange(check.startDate, check.endDate);
  };

  const slotsByDate = useMemo(() => {
    const map = new Map<string, AvailableSlotItem[]>();
    for (const slot of slots) {
      const list = map.get(slot.slotDate) ?? [];
      list.push(slot);
      map.set(slot.slotDate, list);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [slots]);

  return (
    <SectionCard
      title="Calculated Consultation Slot Preview"
      description={`Dynamically generated from effective clinic availability (${appointmentDuration} min slots, revision v${scheduleVersion}, ${clinicTimezone}).`}
      extra={
        <Tag color="teal" className="m-0 rounded-md">
          {slots.length} open {slots.length === 1 ? "slot" : "slots"}
        </Tag>
      }
    >
      <div className="space-y-4">
        <Alert
          type="info"
          showIcon
          icon={<ClockCircleOutlined />}
          className="rounded-lg"
          title="Dynamic preview — not an appointment reservation"
          description={`Same-day slots starting at or before current clinic time are excluded. Future booking transactions revalidate availability directly in PostgreSQL.`}
        />

        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="small"
              disabled={loading}
              onClick={() => applyRange(clinicToday, clinicToday)}
            >
              Today
            </Button>
            <Button
              size="small"
              disabled={loading}
              onClick={() =>
                applyRange(clinicToday, addClinicCalendarDays(clinicToday, 6))
              }
            >
              Next 7 Days
            </Button>
            <Button
              size="small"
              disabled={loading}
              onClick={() =>
                applyRange(clinicToday, addClinicCalendarDays(clinicToday, 13))
              }
            >
              Next 14 Days
            </Button>
            <Button
              size="small"
              disabled={loading}
              onClick={() =>
                applyRange(clinicToday, addClinicCalendarDays(clinicToday, 30))
              }
            >
              Next 31 Days
            </Button>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-end">
            <div>
              <label
                htmlFor="slot-preview-start-date"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                From Date
              </label>
              <input
                id="slot-preview-start-date"
                type="date"
                min={clinicToday}
                max={maxPreviewEnd}
                value={draftStart}
                onChange={(e) => setDraftStart(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
              />
            </div>
            <div>
              <label
                htmlFor="slot-preview-end-date"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                To Date
              </label>
              <input
                id="slot-preview-end-date"
                type="date"
                min={draftStart || clinicToday}
                max={maxPreviewEnd}
                value={draftEnd}
                onChange={(e) => setDraftEnd(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
              />
            </div>
            <Button
              type="primary"
              loading={loading}
              onClick={() => applyRange(draftStart, draftEnd)}
            >
              Refresh Slots
            </Button>
          </div>
          <Text type="secondary" className="text-xs">
            Query span limit: {MAX_SCHEDULE_QUERY_RANGE_DAYS} days inclusive;
            preview horizon limit: {MAX_SLOT_PREVIEW_HORIZON_DAYS} days ahead.
          </Text>
        </div>

        {rangeError ? (
          <Alert type="error" showIcon title={rangeError} className="rounded-lg" />
        ) : null}

        {slotsError ? (
          <Alert
            type={slotsError.code === "RATE_LIMITED" ? "warning" : "error"}
            showIcon
            title={slotsError.message}
            className="rounded-lg"
          />
        ) : doctorStatus !== "active" ? (
          <Alert
            type="warning"
            showIcon
            className="rounded-lg"
            title={`Zero available slots (${doctorStatus} association)`}
            description="Reactivate this clinic doctor association to resume live consultation slot calculation using preserved schedules."
          />
        ) : slotsByDate.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="No open consultation slots in this date window."
          />
        ) : (
          <div className="space-y-3">
            {slotsByDate.map(([slotDate, daySlots]) => {
              const source = daySlots[0]?.scheduleSource ?? "weekly";
              return (
                <div
                  key={slotDate}
                  className="rounded-xl border border-slate-200 bg-white p-3.5 sm:p-4"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <CalendarOutlined className="text-slate-500" />
                      <span className="text-sm font-semibold text-slate-900">
                        {formatClinicDateLabel(slotDate)}
                      </span>
                      <Tag
                        color={source === "custom_window" ? "blue" : "default"}
                        className="m-0 rounded-md"
                      >
                        {source === "custom_window"
                          ? "Date Override"
                          : "Weekly Schedule"}
                      </Tag>
                    </div>
                    <Text type="secondary" className="text-xs">
                      {daySlots.length} {daySlots.length === 1 ? "slot" : "slots"}
                    </Text>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6">
                    {daySlots.map((slot) => (
                      <div
                        key={slot.slotStartAt}
                        className="rounded-lg border border-teal-200 bg-teal-50/40 px-2.5 py-1.5 text-center text-xs font-medium text-teal-950"
                      >
                        {slot.startLocalTime} – {slot.endLocalTime}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </SectionCard>
  );
}
