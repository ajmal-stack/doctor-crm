"use client";

import React, { useEffect, useMemo, useState, useTransition } from "react";
import {
  CheckCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  PlusOutlined,
  SaveOutlined,
  UndoOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Checkbox,
  Modal,
  Switch,
  Tag,
  Typography,
} from "antd";
import { SectionCard } from "@/components/dashboard/ui-primitives";
import { useUnsavedChangesGuard } from "@/components/navigation/unsaved-navigation-guard";
import type { ClinicDoctorStatus } from "@/lib/rbac/permissions";
import { replaceDoctorWeeklyScheduleAction } from "@/lib/schedules/actions";
import type { WeeklyIntervalItem } from "@/lib/schedules/data";
import {
  formatTimeDisplay12h,
  MAX_INTERVALS_PER_WEEKDAY,
  type TimeWindowInput,
  validateTimeWindowsList,
  validateWeeklyScheduleInput,
  WEEKDAY_DISPLAY_ORDER,
  WEEKDAY_FULL_LABELS,
  type WeekdayNumber,
  type WeeklyIntervalInput,
} from "@/lib/schedules/validation";

const { Text } = Typography;

type DayMap = Record<WeekdayNumber, TimeWindowInput[]>;

function buildDayMapFromIntervals(intervals: WeeklyIntervalItem[]): DayMap {
  const map: DayMap = {
    0: [],
    1: [],
    2: [],
    3: [],
    4: [],
    5: [],
    6: [],
  };
  for (const item of intervals) {
    map[item.dayOfWeek].push({
      startTime: item.startTime,
      endTime: item.endTime,
    });
  }
  return map;
}

function serializeDayMap(map: DayMap): string {
  const rows: { d: number; s: string; e: string }[] = [];
  for (const { value: day } of WEEKDAY_DISPLAY_ORDER) {
    const sorted = [...(map[day] ?? [])].sort((a, b) =>
      a.startTime.localeCompare(b.startTime)
    );
    for (const w of sorted) {
      rows.push({ d: day, s: w.startTime, e: w.endTime });
    }
  }
  return JSON.stringify(rows);
}

export function WeeklyAvailabilityEditor({
  clinicId,
  clinicDoctorId,
  clinicTimezone,
  doctorStatus,
  scheduleVersion,
  canManage,
  initialIntervals,
  onSaved,
  onDirtyChange,
  onStaleConflict,
}: {
  clinicId: string;
  clinicDoctorId: string;
  clinicTimezone: string;
  doctorStatus: ClinicDoctorStatus;
  scheduleVersion: number;
  canManage: boolean;
  initialIntervals: WeeklyIntervalItem[];
  onSaved: (newVersion: number, intervals: WeeklyIntervalItem[]) => void;
  onDirtyChange: (dirty: boolean) => void;
  onStaleConflict: (message: string) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [dayMap, setDayMap] = useState<DayMap>(() =>
    buildDayMapFromIntervals(initialIntervals)
  );
  const [copySourceDay, setCopySourceDay] = useState<WeekdayNumber | null>(null);
  const [copyTargetDays, setCopyTargetDays] = useState<WeekdayNumber[]>([]);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "warning";
    text: string;
  } | null>(null);

  const baselineSignature = useMemo(
    () => serializeDayMap(buildDayMapFromIntervals(initialIntervals)),
    [initialIntervals]
  );

  const currentSignature = useMemo(() => serializeDayMap(dayMap), [dayMap]);
  const isDirty = currentSignature !== baselineSignature;

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const isDoctorActive = doctorStatus === "active";
  const isEditable = canManage && isDoctorActive;

  const flatIntervals: WeeklyIntervalInput[] = useMemo(() => {
    const out: WeeklyIntervalInput[] = [];
    for (const { value: day } of WEEKDAY_DISPLAY_ORDER) {
      for (const w of dayMap[day] ?? []) {
        out.push({
          dayOfWeek: day,
          startTime: w.startTime,
          endTime: w.endTime,
        });
      }
    }
    return out;
  }, [dayMap]);

  const dayValidationErrors = useMemo(() => {
    const errors: Partial<Record<WeekdayNumber, string>> = {};
    for (const { value: day } of WEEKDAY_DISPLAY_ORDER) {
      const check = validateTimeWindowsList(
        dayMap[day] ?? [],
        MAX_INTERVALS_PER_WEEKDAY
      );
      if (!check.ok) {
        errors[day] = check.error;
      }
    }
    return errors;
  }, [dayMap]);

  const hasClientErrors = Object.keys(dayValidationErrors).length > 0;

  const handleToggleDay = (day: WeekdayNumber, enabled: boolean) => {
    if (!isEditable) return;
    setFeedback(null);
    setDayMap((prev) => ({
      ...prev,
      [day]: enabled
        ? prev[day].length > 0
          ? prev[day]
          : [{ startTime: "09:00", endTime: "13:00" }]
        : [],
    }));
  };

  const handleAddShift = (day: WeekdayNumber) => {
    if (!isEditable) return;
    setFeedback(null);
    setDayMap((prev) => {
      const existing = prev[day] ?? [];
      if (existing.length >= MAX_INTERVALS_PER_WEEKDAY) return prev;
      const last = existing[existing.length - 1];
      let nextStart = "09:00";
      let nextEnd = "13:00";
      if (last) {
        if (last.endTime <= "13:00") {
          nextStart = "16:00";
          nextEnd = "19:00";
        } else if (last.endTime < "23:00") {
          nextStart = last.endTime;
          nextEnd = "23:00";
        } else {
          nextStart = "23:00";
          nextEnd = "24:00";
        }
      }
      return {
        ...prev,
        [day]: [...existing, { startTime: nextStart, endTime: nextEnd }],
      };
    });
  };

  const handleUpdateShift = (
    day: WeekdayNumber,
    index: number,
    patch: Partial<TimeWindowInput>
  ) => {
    if (!isEditable) return;
    setFeedback(null);
    setDayMap((prev) => ({
      ...prev,
      [day]: (prev[day] ?? []).map((item, idx) =>
        idx === index ? { ...item, ...patch } : item
      ),
    }));
  };

  const handleRemoveShift = (day: WeekdayNumber, index: number) => {
    if (!isEditable) return;
    setFeedback(null);
    setDayMap((prev) => ({
      ...prev,
      [day]: (prev[day] ?? []).filter((_, idx) => idx !== index),
    }));
  };

  const openCopyModal = (sourceDay: WeekdayNumber) => {
    setCopySourceDay(sourceDay);
    const defaultTargets = WEEKDAY_DISPLAY_ORDER.map((d) => d.value).filter(
      (d) => d !== sourceDay && d >= 1 && d <= 5
    );
    setCopyTargetDays(defaultTargets);
  };

  const applyCopyModal = () => {
    if (copySourceDay === null) return;
    const template = (dayMap[copySourceDay] ?? []).map((w) => ({ ...w }));
    setDayMap((prev) => {
      const next = { ...prev };
      for (const target of copyTargetDays) {
        next[target] = template.map((w) => ({ ...w }));
      }
      return next;
    });
    setCopySourceDay(null);
    setFeedback(null);
  };

  const handleDiscard = () => {
    setDayMap(buildDayMapFromIntervals(initialIntervals));
    setFeedback(null);
  };

  useUnsavedChangesGuard({
    id: `schedule-weekly:${clinicId}:${clinicDoctorId}`,
    isDirty,
    title: "Unsaved Schedule Changes",
    message:
      "You have unsaved recurring weekly availability edits. Leaving now will discard your unsaved edits.",
    onDiscard: handleDiscard,
  });

  const handleSave = () => {
    if (!isEditable) return;
    setFeedback(null);

    const validated = validateWeeklyScheduleInput({
      clinicId,
      clinicDoctorId,
      expectedScheduleVersion: scheduleVersion,
      intervals: flatIntervals,
    });

    if (!validated.ok) {
      setFeedback({ type: "error", text: validated.message });
      return;
    }

    startTransition(async () => {
      const res = await replaceDoctorWeeklyScheduleAction({
        clinicId,
        clinicDoctorId,
        expectedScheduleVersion: scheduleVersion,
        intervals: validated.data.intervals.map((i) => ({
          dayOfWeek: i.dayOfWeek,
          startTime: i.startTime,
          endTime: i.endTime,
        })),
      });

      if (!res.ok) {
        if (res.code === "STALE_WRITE") {
          onStaleConflict(
            res.message ??
              "This schedule was updated in another session. Reload before saving."
          );
          return;
        }
        setFeedback({
          type: res.code === "RATE_LIMITED" ? "warning" : "error",
          text: res.message ?? "Unable to save weekly schedule.",
        });
        return;
      }

      const nextVer = res.data?.scheduleVersion ?? scheduleVersion + 1;
      const savedList: WeeklyIntervalItem[] = validated.data.intervals.map(
        (i, idx) => ({
          id: `saved-${nextVer}-${i.dayOfWeek}-${idx}`,
          dayOfWeek: i.dayOfWeek,
          startTime: i.startTime,
          endTime: i.endTime,
          startMinute: i.startMinute,
          endMinute: i.endMinute,
          updatedAt: new Date().toISOString(),
        })
      );
      setFeedback({
        type: "success",
        text: res.message ?? "Weekly schedule saved successfully.",
      });
      onSaved(nextVer, savedList);
    });
  };

  return (
    <SectionCard
      title="Recurring Weekly Availability"
      description={`Clinic-local OPD hours (${clinicTimezone}). Breaks between shifts are represented as gaps between intervals (overnight shifts are not permitted).`}
      extra={
        <div className="flex flex-wrap items-center gap-2">
          <Tag className="m-0 rounded-md">{flatIntervals.length} shifts total</Tag>
          {isDirty ? (
            <Tag color="gold" className="m-0 rounded-md">
              Unsaved changes
            </Tag>
          ) : null}
        </div>
      }
    >
      <div className="space-y-4">
        {feedback ? (
          <Alert
            type={feedback.type}
            showIcon
            icon={feedback.type === "success" ? <CheckCircleOutlined /> : undefined}
            title={feedback.text}
            className="rounded-lg"
          />
        ) : null}

        <div className="space-y-3">
          {WEEKDAY_DISPLAY_ORDER.map(({ value: day, label }) => {
            const shifts = dayMap[day] ?? [];
            const isAvailable = shifts.length > 0;
            const dayError = dayValidationErrors[day];

            return (
              <div
                key={day}
                className={`rounded-xl border p-3.5 transition-colors sm:p-4 ${
                  dayError
                    ? "border-red-300 bg-red-50/40"
                    : isAvailable
                      ? "border-slate-200 bg-white"
                      : "border-slate-200/80 bg-slate-50/70"
                }`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-3">
                    <Switch
                      id={`weekly-day-toggle-${day}`}
                      checked={isAvailable}
                      disabled={!isEditable || isPending}
                      onChange={(checked) => handleToggleDay(day, checked)}
                      aria-label={`Toggle ${label} availability`}
                    />
                    <label
                      htmlFor={`weekly-day-toggle-${day}`}
                      className="cursor-pointer text-sm font-semibold text-slate-900"
                    >
                      {label}
                    </label>
                    {!isAvailable ? (
                      <Tag className="m-0 rounded-md border-slate-200 bg-slate-100 text-slate-600">
                        Day Off
                      </Tag>
                    ) : (
                      <Tag
                        color="cyan"
                        className="m-0 rounded-md"
                      >
                        {shifts.length} {shifts.length === 1 ? "shift" : "shifts"}
                      </Tag>
                    )}
                  </div>

                  {isEditable ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="small"
                        icon={<PlusOutlined />}
                        disabled={
                          isPending || shifts.length >= MAX_INTERVALS_PER_WEEKDAY
                        }
                        onClick={() => handleAddShift(day)}
                      >
                        Add Shift
                      </Button>
                      <Button
                        size="small"
                        icon={<CopyOutlined />}
                        disabled={isPending}
                        onClick={() => openCopyModal(day)}
                      >
                        Copy to Days
                      </Button>
                    </div>
                  ) : null}
                </div>

                {dayError ? (
                  <Alert
                    type="error"
                    showIcon
                    title={dayError}
                    className="mt-3 rounded-lg"
                  />
                ) : null}

                {isAvailable ? (
                  <div className="mt-3 space-y-2.5">
                    {shifts.map((shift, idx) => {
                      const isMidnightEnd = shift.endTime === "24:00";
                      const startId = `weekly-start-${day}-${idx}`;
                      const endId = `weekly-end-${day}-${idx}`;
                      const eodId = `weekly-eod-${day}-${idx}`;

                      return (
                        <div
                          key={`${day}-${idx}`}
                          className="flex flex-col gap-2.5 rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 sm:flex-row sm:flex-wrap sm:items-end"
                        >
                          <div className="min-w-0 flex-1 sm:max-w-[160px]">
                            <label
                              htmlFor={startId}
                              className="mb-1 block text-xs font-medium text-slate-600"
                            >
                              Shift {idx + 1} Start
                            </label>
                            <input
                              id={startId}
                              type="time"
                              step={60}
                              disabled={!isEditable || isPending}
                              value={shift.startTime}
                              onChange={(e) =>
                                handleUpdateShift(day, idx, {
                                  startTime: e.target.value,
                                })
                              }
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
                            />
                          </div>

                          <div className="min-w-0 flex-1 sm:max-w-[160px]">
                            <label
                              htmlFor={endId}
                              className="mb-1 block text-xs font-medium text-slate-600"
                            >
                              Shift {idx + 1} End
                            </label>
                            {isMidnightEnd ? (
                              <input
                                id={endId}
                                type="text"
                                readOnly
                                disabled
                                value="24:00 (End of day)"
                                aria-label={`${label} shift ${idx + 1} end time 24:00`}
                                className="w-full rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-sm font-medium text-slate-700"
                              />
                            ) : (
                              <input
                                id={endId}
                                type="time"
                                step={60}
                                disabled={!isEditable || isPending}
                                value={shift.endTime}
                                onChange={(e) =>
                                  handleUpdateShift(day, idx, {
                                    endTime: e.target.value,
                                  })
                                }
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
                              />
                            )}
                          </div>

                          {isEditable ? (
                            <div className="flex flex-wrap items-center gap-3 pb-1">
                              <Checkbox
                                id={eodId}
                                checked={isMidnightEnd}
                                disabled={isPending}
                                onChange={(e) =>
                                  handleUpdateShift(day, idx, {
                                    endTime: e.target.checked
                                      ? "24:00"
                                      : "23:00",
                                  })
                                }
                              >
                                <span className="text-xs text-slate-700">
                                  End of day (24:00)
                                </span>
                              </Checkbox>
                              <Button
                                size="small"
                                type="text"
                                danger
                                icon={<DeleteOutlined />}
                                aria-label={`Remove shift ${idx + 1} on ${label}`}
                                disabled={isPending}
                                onClick={() => handleRemoveShift(day, idx)}
                              >
                                Remove
                              </Button>
                            </div>
                          ) : (
                            <div className="pb-1.5 text-xs text-slate-600">
                              {formatTimeDisplay12h(shift.startTime)} –{" "}
                              {formatTimeDisplay12h(shift.endTime)}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {isEditable ? (
          <div className="flex flex-col gap-2.5 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <Text type="secondary" className="text-xs">
              Saving replaces all recurring weekday intervals atomically and
              advances the schedule revision.
            </Text>
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                icon={<UndoOutlined />}
                disabled={!isDirty || isPending}
                onClick={handleDiscard}
              >
                Discard
              </Button>
              <Button
                type="primary"
                icon={<SaveOutlined />}
                loading={isPending}
                disabled={!isDirty || hasClientErrors}
                onClick={handleSave}
              >
                Save Weekly Schedule
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <Modal
        open={copySourceDay !== null}
        title={
          copySourceDay !== null
            ? `Copy ${WEEKDAY_FULL_LABELS[copySourceDay]} Schedule`
            : "Copy Schedule"
        }
        okText="Apply to Selected Days"
        cancelText="Cancel"
        onOk={applyCopyModal}
        onCancel={() => setCopySourceDay(null)}
        okButtonProps={{ disabled: copyTargetDays.length === 0 }}
      >
        <div className="space-y-3 py-2">
          <Text type="secondary" className="block text-sm">
            {copySourceDay !== null && (dayMap[copySourceDay]?.length ?? 0) > 0
              ? `Copy ${dayMap[copySourceDay].length} shift(s) to the checked weekdays:`
              : "Mark the checked weekdays as Day Off:"}
          </Text>
          <Checkbox.Group
            value={copyTargetDays}
            onChange={(vals) => setCopyTargetDays(vals as WeekdayNumber[])}
            className="grid grid-cols-2 gap-2 sm:grid-cols-3"
          >
            {WEEKDAY_DISPLAY_ORDER.filter((d) => d.value !== copySourceDay).map(
              ({ value, label }) => (
                <Checkbox key={value} value={value}>
                  {label}
                </Checkbox>
              )
            )}
          </Checkbox.Group>
        </div>
      </Modal>
    </SectionCard>
  );
}
