"use client";

import React, { useEffect, useMemo, useState, useTransition } from "react";
import {
  CalendarOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  LeftOutlined,
  PlusOutlined,
  RightOutlined,
  RollbackOutlined,
  SaveOutlined,
  ScissorOutlined,
  UndoOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Modal,
  Radio,
  Select,
  Tag,
  Typography,
} from "antd";
import { SectionCard } from "@/components/dashboard/ui-primitives";
import { useUnsavedChangesGuard } from "@/components/navigation/unsaved-navigation-guard";
import type { ClinicDoctorStatus } from "@/lib/rbac/permissions";
import { replaceDoctorDateScheduleAction } from "@/lib/schedules/actions";
import type {
  DoctorScheduleExceptionsData,
  ScheduleExceptionItem,
  WeeklyIntervalItem,
} from "@/lib/schedules/data";
import {
  addClinicCalendarDays,
  computeRemainingWindowsAfterBlock,
  CUSTOM_WINDOW_REASONS,
  type DateReplacementMode,
  EXCEPTION_REASON_LABELS,
  formatClinicDateLabel,
  formatTimeDisplay12h,
  FULL_DAY_OFF_REASONS,
  getClinicWeekday,
  isValidIsoDate,
  MAX_CUSTOM_WINDOWS_PER_DATE,
  MAX_EXCEPTION_CREATION_HORIZON_DAYS,
  type ScheduleExceptionReason,
  type TimeWindowInput,
  validateDateScheduleReplacementInput,
  validateTimeWindowsList,
  WEEKDAY_FULL_LABELS,
} from "@/lib/schedules/validation";

const { Text } = Typography;

export function DateExceptionsPanel({
  clinicId,
  clinicDoctorId,
  clinicTimezone,
  clinicToday,
  doctorStatus,
  scheduleVersion,
  canManage,
  weeklyIntervals,
  exceptionsData,
  exceptionsError,
  onSaved,
  onDirtyChange,
  onStaleConflict,
  onWindowChange,
}: {
  clinicId: string;
  clinicDoctorId: string;
  clinicTimezone: string;
  clinicToday: string;
  doctorStatus: ClinicDoctorStatus;
  scheduleVersion: number;
  canManage: boolean;
  weeklyIntervals: WeeklyIntervalItem[];
  exceptionsData: DoctorScheduleExceptionsData;
  exceptionsError: { message: string; code?: string } | null;
  onSaved: (newVersion: number) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onStaleConflict: (message: string) => void;
  onWindowChange: (startDate: string, endDate: string) => Promise<void>;
}) {
  const [isPending, startTransition] = useTransition();
  const [isPaging, startPaging] = useTransition();

  const maxCreationDate = useMemo(
    () => addClinicCalendarDays(clinicToday, MAX_EXCEPTION_CREATION_HORIZON_DAYS),
    [clinicToday]
  );

  const [selectedDate, setSelectedDate] = useState<string>(clinicToday);
  const [mode, setMode] = useState<"full_day_off" | "custom_windows">(
    "full_day_off"
  );
  const [reasonCategory, setReasonCategory] =
    useState<ScheduleExceptionReason>("doctor_leave");
  const [windows, setWindows] = useState<TimeWindowInput[]>([
    { startTime: "09:00", endTime: "13:00" },
  ]);
  const [leaveBlockStart, setLeaveBlockStart] = useState("11:00");
  const [leaveBlockEnd, setLeaveBlockEnd] = useState("13:00");
  const [leaveBlockEod, setLeaveBlockEod] = useState(false);
  const [leaveHelperNotice, setLeaveHelperNotice] = useState<{
    type: "info" | "warning" | "error";
    text: string;
  } | null>(null);
  const [restoreConfirmDate, setRestoreConfirmDate] = useState<string | null>(
    null
  );
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "warning";
    text: string;
  } | null>(null);
  const [hasUnsavedEdit, setHasUnsavedEdit] = useState(false);

  useEffect(() => {
    onDirtyChange?.(hasUnsavedEdit);
  }, [hasUnsavedEdit, onDirtyChange]);

  const isDoctorActive = doctorStatus === "active";
  const isEditable = canManage && isDoctorActive;

  const groupedByDate = useMemo(() => {
    const map = new Map<string, ScheduleExceptionItem[]>();
    for (const ex of exceptionsData.exceptions) {
      const list = map.get(ex.exceptionDate) ?? [];
      list.push(ex);
      map.set(ex.exceptionDate, list);
    }
    return map;
  }, [exceptionsData.exceptions]);

  const loadDateIntoForm = (dateStr: string) => {
    setSelectedDate(dateStr);
    setFeedback(null);
    setLeaveHelperNotice(null);
    setHasUnsavedEdit(false);

    const existing = groupedByDate.get(dateStr) ?? [];
    const first = existing[0];
    if (first) {
      if (first.exceptionType === "full_day_off") {
        setMode("full_day_off");
        setReasonCategory(first.reasonCategory);
        setWindows([{ startTime: "09:00", endTime: "13:00" }]);
      } else {
        setMode("custom_windows");
        setReasonCategory(first.reasonCategory);
        setWindows(
          existing.map((e) => ({
            startTime: e.startTime ?? "09:00",
            endTime: e.endTime ?? "13:00",
          }))
        );
      }
      return;
    }

    if (!isValidIsoDate(dateStr)) {
      return;
    }

    const weekday = getClinicWeekday(dateStr);
    const baseline = weeklyIntervals.filter((w) => w.dayOfWeek === weekday);
    if (baseline.length > 0) {
      setWindows(
        baseline.map((w) => ({
          startTime: w.startTime,
          endTime: w.endTime,
        }))
      );
    } else {
      setWindows([{ startTime: "09:00", endTime: "13:00" }]);
    }
  };

  useUnsavedChangesGuard({
    id: `schedule-exceptions:${clinicId}:${clinicDoctorId}`,
    isDirty: hasUnsavedEdit,
    title: "Unsaved Schedule Changes",
    message:
      "You have unsaved date-specific schedule edits. Leaving now will discard your unsaved edits.",
    onDiscard: () => loadDateIntoForm(selectedDate),
  });

  const selectedDateWeekday = useMemo(() => {
    if (!selectedDate || !isValidIsoDate(selectedDate)) return null;
    try {
      return getClinicWeekday(selectedDate);
    } catch {
      return null;
    }
  }, [selectedDate]);

  const selectedBaseline = useMemo(() => {
    if (selectedDateWeekday === null) return [];
    return weeklyIntervals
      .filter((w) => w.dayOfWeek === selectedDateWeekday)
      .map((w) => ({ startTime: w.startTime, endTime: w.endTime }));
  }, [weeklyIntervals, selectedDateWeekday]);

  const selectedSavedOverrides = groupedByDate.get(selectedDate) ?? [];

  const handleModeChange = (nextMode: "full_day_off" | "custom_windows") => {
    setMode(nextMode);
    setHasUnsavedEdit(true);
    setFeedback(null);
    setLeaveHelperNotice(null);

    if (nextMode === "full_day_off") {
      if (!FULL_DAY_OFF_REASONS.includes(reasonCategory)) {
        setReasonCategory("doctor_leave");
      }
    } else {
      if (!CUSTOM_WINDOW_REASONS.includes(reasonCategory)) {
        setReasonCategory("extra_hours");
      }
      if (windows.length === 0) {
        setWindows(
          selectedBaseline.length > 0
            ? selectedBaseline
            : [{ startTime: "09:00", endTime: "13:00" }]
        );
      }
    }
  };

  const handleConvertPartialLeave = () => {
    setLeaveHelperNotice(null);
    const effectiveEnd = leaveBlockEod ? "24:00" : leaveBlockEnd;
    const base = selectedBaseline;
    if (base.length === 0) {
      setLeaveHelperNotice({
        type: "warning",
        text: "This weekday has no recurring consultation windows to trim. Add custom windows manually below.",
      });
      return;
    }

    const res = computeRemainingWindowsAfterBlock(
      base,
      leaveBlockStart,
      effectiveEnd
    );
    if (!res.ok) {
      setLeaveHelperNotice({ type: "error", text: res.error });
      return;
    }
    if (!res.hadOverlap) {
      setLeaveHelperNotice({
        type: "info",
        text: "That leave period does not overlap any recurring shifts on this weekday.",
      });
    }
    if (res.windows.length === 0) {
      setMode("full_day_off");
      setReasonCategory("doctor_leave");
      setHasUnsavedEdit(true);
      setLeaveHelperNotice({
        type: "warning",
        text: "That unavailable block covers all shifts for this day. Switched mode to Full-Day Unavailability.",
      });
      return;
    }

    setMode("custom_windows");
    setReasonCategory("partial_leave");
    setWindows(res.windows);
    setHasUnsavedEdit(true);
    setLeaveHelperNotice({
      type: "info",
      text: `Converted into ${res.windows.length} replacement consultation window(s). Review and click Save Date Schedule to apply atomically.`,
    });
  };

  const customWindowClientError = useMemo(() => {
    if (mode !== "custom_windows") return null;
    if (windows.length === 0) {
      return "Add at least one custom consultation window or choose Restore Weekly Schedule.";
    }
    const check = validateTimeWindowsList(windows, MAX_CUSTOM_WINDOWS_PER_DATE);
    return check.ok ? null : check.error;
  }, [mode, windows]);

  const handleSaveDate = () => {
    if (!isEditable) return;
    setFeedback(null);

    const payloadWindows = mode === "full_day_off" ? [] : windows;
    const validated = validateDateScheduleReplacementInput({
      clinicId,
      clinicDoctorId,
      exceptionDate: selectedDate,
      expectedScheduleVersion: scheduleVersion,
      mode,
      reasonCategory,
      windows: payloadWindows,
      clinicTimezone,
    });

    if (!validated.ok) {
      setFeedback({ type: "error", text: validated.message });
      return;
    }

    startTransition(async () => {
      const res = await replaceDoctorDateScheduleAction({
        clinicId,
        clinicDoctorId,
        exceptionDate: validated.data.exceptionDate,
        expectedScheduleVersion: scheduleVersion,
        mode: validated.data.mode as DateReplacementMode,
        reasonCategory: validated.data.reasonCategory,
        windows: validated.data.windows.map((w) => ({
          startTime: w.startTime,
          endTime: w.endTime,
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
          text: res.message ?? "Unable to save date override.",
        });
        return;
      }

      setHasUnsavedEdit(false);
      setFeedback({
        type: "success",
        text: res.message ?? "Date override saved successfully.",
      });
      onSaved(res.data?.scheduleVersion ?? scheduleVersion + 1);
    });
  };

  const executeRestoreWeekly = (targetDate: string) => {
    if (!isEditable) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await replaceDoctorDateScheduleAction({
        clinicId,
        clinicDoctorId,
        exceptionDate: targetDate,
        expectedScheduleVersion: scheduleVersion,
        mode: "use_weekly_schedule",
        reasonCategory: null,
        windows: [],
      });

      setRestoreConfirmDate(null);

      if (!res.ok) {
        if (res.code === "STALE_WRITE") {
          onStaleConflict(
            res.message ??
              "This schedule was updated in another session. Reload before restoring."
          );
          return;
        }
        setFeedback({
          type: res.code === "RATE_LIMITED" ? "warning" : "error",
          text: res.message ?? "Unable to restore weekly schedule.",
        });
        return;
      }

      setHasUnsavedEdit(false);
      setFeedback({
        type: "success",
        text: res.message ?? "Weekly schedule restored for selected date.",
      });
      onSaved(res.data?.scheduleVersion ?? scheduleVersion + 1);
    });
  };

  const minAllowedWindowStart = addClinicCalendarDays(
    clinicToday,
    -MAX_EXCEPTION_CREATION_HORIZON_DAYS
  );
  const maxAllowedWindowEnd = addClinicCalendarDays(
    clinicToday,
    MAX_EXCEPTION_CREATION_HORIZON_DAYS
  );

  const handleShiftWindow = (direction: -1 | 1) => {
    const nextStart = addClinicCalendarDays(
      exceptionsData.startDate,
      direction * 31
    );
    const clampedStart =
      nextStart < minAllowedWindowStart ? minAllowedWindowStart : nextStart;
    const rawEnd = addClinicCalendarDays(clampedStart, 30);
    const clampedEnd =
      rawEnd > maxAllowedWindowEnd ? maxAllowedWindowEnd : rawEnd;

    if (
      clampedStart === exceptionsData.startDate &&
      clampedEnd === exceptionsData.endDate
    ) {
      return;
    }

    startPaging(async () => {
      await onWindowChange(clampedStart, clampedEnd);
    });
  };

  const sortedExceptionDates = useMemo(
    () => Array.from(groupedByDate.keys()).sort(),
    [groupedByDate]
  );

  return (
    <div className="space-y-5">
      {exceptionsError ? (
        <Alert
          type={exceptionsError.code === "RATE_LIMITED" ? "warning" : "error"}
          showIcon
          title={exceptionsError.message}
          className="rounded-xl"
        />
      ) : null}

      {isEditable ? (
        <SectionCard
          title="Set Date-Specific Schedule Override"
          description={`Whole-date replacement for ${clinicTimezone}. Exceptions take complete precedence over recurring weekday hours on the chosen date.`}
          extra={
            hasUnsavedEdit ? (
              <Tag color="gold" className="m-0 rounded-md">
                Unsaved changes
              </Tag>
            ) : null
          }
        >
          <div className="space-y-4">
            {feedback ? (
              <Alert
                type={feedback.type}
                showIcon
                icon={
                  feedback.type === "success" ? <CheckCircleOutlined /> : undefined
                }
                title={feedback.text}
                className="rounded-lg"
              />
            ) : null}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label
                  htmlFor="exception-date-input"
                  className="mb-1.5 block text-sm font-medium text-slate-800"
                >
                  Target Date
                </label>
                <input
                  id="exception-date-input"
                  type="date"
                  min={clinicToday}
                  max={maxCreationDate}
                  disabled={isPending}
                  value={selectedDate}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    setSelectedDate(v);
                    if (isValidIsoDate(v)) {
                      loadDateIntoForm(v);
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
                <Text type="secondary" className="mt-1 block text-xs">
                  Editable range: {clinicToday} through {maxCreationDate} (past
                  dates cannot be modified).
                </Text>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {selectedDateWeekday !== null
                    ? `${WEEKDAY_FULL_LABELS[selectedDateWeekday]} Weekly Baseline`
                    : "Recurring Baseline"}
                </div>
                <div className="mt-1 text-sm text-slate-800">
                  {selectedBaseline.length > 0
                    ? selectedBaseline
                        .map((b) => `${b.startTime}–${b.endTime}`)
                        .join(", ")
                    : "Day Off (no recurring OPD shifts)"}
                </div>
                {selectedSavedOverrides.length > 0 ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Tag color="orange" className="m-0 rounded-md">
                      Existing override active
                    </Tag>
                    <Button
                      size="small"
                      icon={<RollbackOutlined />}
                      disabled={isPending}
                      onClick={() => setRestoreConfirmDate(selectedDate)}
                    >
                      Restore Weekly Schedule
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>

            <div>
              <span className="mb-1.5 block text-sm font-medium text-slate-800">
                Override Mode
              </span>
              <Radio.Group
                value={mode}
                onChange={(e) =>
                  handleModeChange(
                    e.target.value as "full_day_off" | "custom_windows"
                  )
                }
                className="flex flex-wrap gap-3"
              >
                <Radio value="full_day_off">
                  Full-Day Unavailability (Leave / Holiday)
                </Radio>
                <Radio value="custom_windows">
                  Custom Replacement Hours (Partial Leave / Extra Hours)
                </Radio>
              </Radio.Group>
            </div>

            <div>
              <label
                htmlFor="exception-reason-select"
                className="mb-1.5 block text-sm font-medium text-slate-800"
              >
                Operational Category
              </label>
              <Select
                id="exception-reason-select"
                value={reasonCategory}
                disabled={isPending}
                onChange={(val) => {
                  setReasonCategory(val);
                  setHasUnsavedEdit(true);
                }}
                className="w-full max-w-sm"
                options={(mode === "full_day_off"
                  ? FULL_DAY_OFF_REASONS
                  : CUSTOM_WINDOW_REASONS
                ).map((key) => ({
                  value: key,
                  label: EXCEPTION_REASON_LABELS[key],
                }))}
              />
            </div>

            {mode === "custom_windows" ? (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 sm:p-4">
                <div className="rounded-lg border border-teal-200/80 bg-teal-50/50 p-3">
                  <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-teal-900">
                    <ScissorOutlined />
                    Partial-Day Leave Helper (converts weekly hours into
                    replacement windows)
                  </div>
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-end">
                    <div>
                      <label
                        htmlFor="partial-leave-start"
                        className="mb-1 block text-xs font-medium text-slate-700"
                      >
                        Unavailable From
                      </label>
                      <input
                        id="partial-leave-start"
                        type="time"
                        step={60}
                        value={leaveBlockStart}
                        onChange={(e) => setLeaveBlockStart(e.target.value)}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="partial-leave-end"
                        className="mb-1 block text-xs font-medium text-slate-700"
                      >
                        Unavailable To
                      </label>
                      {leaveBlockEod ? (
                        <input
                          id="partial-leave-end"
                          type="text"
                          readOnly
                          disabled
                          value="24:00 (End of day)"
                          className="rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-sm text-slate-700"
                        />
                      ) : (
                        <input
                          id="partial-leave-end"
                          type="time"
                          step={60}
                          value={leaveBlockEnd}
                          onChange={(e) => setLeaveBlockEnd(e.target.value)}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                        />
                      )}
                    </div>
                    <div className="pb-1.5">
                      <Checkbox
                        id="partial-leave-eod"
                        checked={leaveBlockEod}
                        onChange={(e) => setLeaveBlockEod(e.target.checked)}
                      >
                        <span className="text-xs text-slate-700">24:00</span>
                      </Checkbox>
                    </div>
                    <Button
                      size="small"
                      icon={<ScissorOutlined />}
                      onClick={handleConvertPartialLeave}
                    >
                      Apply Partial Leave
                    </Button>
                  </div>
                  {leaveHelperNotice ? (
                    <Alert
                      type={leaveHelperNotice.type}
                      showIcon
                      title={leaveHelperNotice.text}
                      className="mt-2.5 rounded-lg"
                    />
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-slate-800">
                    Complete Replacement Windows ({windows.length})
                  </span>
                  <Button
                    size="small"
                    icon={<PlusOutlined />}
                    disabled={
                      isPending || windows.length >= MAX_CUSTOM_WINDOWS_PER_DATE
                    }
                    onClick={() => {
                      setWindows((prev) => [
                        ...prev,
                        { startTime: "16:00", endTime: "19:00" },
                      ]);
                      setHasUnsavedEdit(true);
                    }}
                  >
                    Add Window
                  </Button>
                </div>

                {customWindowClientError ? (
                  <Alert
                    type="error"
                    showIcon
                    title={customWindowClientError}
                    className="rounded-lg"
                  />
                ) : null}

                <div className="space-y-2.5">
                  {windows.map((win, idx) => {
                    const isEod = win.endTime === "24:00";
                    return (
                      <div
                        key={idx}
                        className="flex flex-col gap-2.5 rounded-lg border border-slate-200 bg-white p-2.5 sm:flex-row sm:flex-wrap sm:items-end"
                      >
                        <div>
                          <label
                            htmlFor={`exc-start-${idx}`}
                            className="mb-1 block text-xs font-medium text-slate-600"
                          >
                            Window {idx + 1} Start
                          </label>
                          <input
                            id={`exc-start-${idx}`}
                            type="time"
                            step={60}
                            disabled={isPending}
                            value={win.startTime}
                            onChange={(e) => {
                              setWindows((prev) =>
                                prev.map((row, rIdx) =>
                                  rIdx === idx
                                    ? { ...row, startTime: e.target.value }
                                    : row
                                )
                              );
                              setHasUnsavedEdit(true);
                            }}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor={`exc-end-${idx}`}
                            className="mb-1 block text-xs font-medium text-slate-600"
                          >
                            Window {idx + 1} End
                          </label>
                          {isEod ? (
                            <input
                              id={`exc-end-${idx}`}
                              type="text"
                              readOnly
                              disabled
                              value="24:00 (End of day)"
                              className="rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-sm text-slate-700"
                            />
                          ) : (
                            <input
                              id={`exc-end-${idx}`}
                              type="time"
                              step={60}
                              disabled={isPending}
                              value={win.endTime}
                              onChange={(e) => {
                                setWindows((prev) =>
                                  prev.map((row, rIdx) =>
                                    rIdx === idx
                                      ? { ...row, endTime: e.target.value }
                                      : row
                                  )
                                );
                                setHasUnsavedEdit(true);
                              }}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                            />
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-3 pb-1">
                          <Checkbox
                            id={`exc-eod-${idx}`}
                            checked={isEod}
                            disabled={isPending}
                            onChange={(e) => {
                              setWindows((prev) =>
                                prev.map((row, rIdx) =>
                                  rIdx === idx
                                    ? {
                                        ...row,
                                        endTime: e.target.checked
                                          ? "24:00"
                                          : "23:00",
                                      }
                                    : row
                                )
                              );
                              setHasUnsavedEdit(true);
                            }}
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
                            disabled={isPending || windows.length <= 1}
                            onClick={() => {
                              setWindows((prev) =>
                                prev.filter((_, rIdx) => rIdx !== idx)
                              );
                              setHasUnsavedEdit(true);
                            }}
                          >
                            Remove
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-200 pt-3">
              <Button
                icon={<UndoOutlined />}
                disabled={!hasUnsavedEdit || isPending}
                onClick={() => loadDateIntoForm(selectedDate)}
              >
                Discard
              </Button>
              <Button
                type="primary"
                icon={<SaveOutlined />}
                loading={isPending}
                disabled={Boolean(customWindowClientError)}
                onClick={handleSaveDate}
              >
                Save Date Schedule
              </Button>
            </div>
          </div>
        </SectionCard>
      ) : null}

      <SectionCard
        title="Date-Specific Overrides in Selected Window"
        description={`Showing ${exceptionsData.startDate} to ${exceptionsData.endDate} (max 31 days per query).`}
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="small"
              icon={<LeftOutlined />}
              loading={isPaging}
              disabled={exceptionsData.startDate <= minAllowedWindowStart}
              onClick={() => handleShiftWindow(-1)}
            >
              Previous 31 Days
            </Button>
            <Button
              size="small"
              icon={<RightOutlined />}
              loading={isPaging}
              disabled={exceptionsData.endDate >= maxAllowedWindowEnd}
              onClick={() => handleShiftWindow(1)}
            >
              Next 31 Days
            </Button>
          </div>
        }
      >
        {sortedExceptionDates.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="No date-specific overrides recorded in this 31-day window."
          />
        ) : (
          <div className="space-y-3">
            {sortedExceptionDates.map((dateStr) => {
              const rows = groupedByDate.get(dateStr) ?? [];
              const first = rows[0];
              if (!first) return null;
              const isPast = dateStr < clinicToday;
              const isFullOff = first.exceptionType === "full_day_off";

              return (
                <div
                  key={dateStr}
                  className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CalendarOutlined className="text-slate-500" />
                      <span className="text-sm font-semibold text-slate-900">
                        {formatClinicDateLabel(dateStr)}
                      </span>
                      <Tag
                        color={isFullOff ? "red" : "blue"}
                        className="m-0 rounded-md"
                      >
                        {isFullOff ? "Full Day Off" : "Custom Hours"}
                      </Tag>
                      <Tag className="m-0 rounded-md">
                        {EXCEPTION_REASON_LABELS[first.reasonCategory]}
                      </Tag>
                      {isPast ? (
                        <Tag className="m-0 rounded-md">Past (Read-Only)</Tag>
                      ) : null}
                    </div>
                    <div className="text-xs text-slate-600">
                      {isFullOff
                        ? "Doctor unavailable for the entire clinic calendar date."
                        : rows
                            .map(
                              (r) =>
                                `${formatTimeDisplay12h(r.startTime ?? "")} – ${formatTimeDisplay12h(r.endTime ?? "")}`
                            )
                            .join(" | ")}
                    </div>
                  </div>

                  {isEditable && !isPast ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="small"
                        onClick={() => loadDateIntoForm(dateStr)}
                      >
                        Edit Date
                      </Button>
                      <Button
                        size="small"
                        icon={<RollbackOutlined />}
                        onClick={() => setRestoreConfirmDate(dateStr)}
                      >
                        Restore Weekly
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>

      <Modal
        open={restoreConfirmDate !== null}
        title="Restore Weekly Schedule"
        okText="Restore Weekly Hours"
        cancelText="Cancel"
        okButtonProps={{ danger: true, loading: isPending }}
        onOk={() => {
          if (restoreConfirmDate) {
            executeRestoreWeekly(restoreConfirmDate);
          }
        }}
        onCancel={() => setRestoreConfirmDate(null)}
      >
        <p className="text-sm text-slate-700">
          Remove all date-specific overrides on{" "}
          <strong>
            {restoreConfirmDate
              ? formatClinicDateLabel(restoreConfirmDate)
              : ""}
          </strong>{" "}
          and explicitly restore the recurring weekly schedule?
        </p>
      </Modal>
    </div>
  );
}
