import type { Database } from "@doctor-crm/database";
import { isValidUuid } from "@/lib/rbac/invitations";

export type ScheduleExceptionType =
  Database["public"]["Enums"]["schedule_exception_type"];
export type ScheduleExceptionReason =
  Database["public"]["Enums"]["schedule_exception_reason"];

export type DateReplacementMode =
  | "full_day_off"
  | "custom_windows"
  | "use_weekly_schedule";

export type WeekdayNumber = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const MAX_INTERVALS_PER_WEEKDAY = 12;
export const MAX_WEEKLY_INTERVALS = 84;
export const MAX_CUSTOM_WINDOWS_PER_DATE = 12;
export const MAX_SCHEDULE_QUERY_RANGE_DAYS = 31;
export const MAX_SLOT_PREVIEW_HORIZON_DAYS = 90;
export const MAX_EXCEPTION_CREATION_HORIZON_DAYS = 365;

export const WEEKDAY_DISPLAY_ORDER: readonly {
  value: WeekdayNumber;
  label: string;
  shortLabel: string;
}[] = [
  { value: 1, label: "Monday", shortLabel: "Mon" },
  { value: 2, label: "Tuesday", shortLabel: "Tue" },
  { value: 3, label: "Wednesday", shortLabel: "Wed" },
  { value: 4, label: "Thursday", shortLabel: "Thu" },
  { value: 5, label: "Friday", shortLabel: "Fri" },
  { value: 6, label: "Saturday", shortLabel: "Sat" },
  { value: 0, label: "Sunday", shortLabel: "Sun" },
] as const;

export const WEEKDAY_FULL_LABELS: Record<WeekdayNumber, string> = {
  0: "Sunday",
  1: "Monday",
  2: "Tuesday",
  3: "Wednesday",
  4: "Thursday",
  5: "Friday",
  6: "Saturday",
};

export const WEEKDAY_SHORT_LABELS: Record<WeekdayNumber, string> = {
  0: "Sun",
  1: "Mon",
  2: "Tue",
  3: "Wed",
  4: "Thu",
  5: "Fri",
  6: "Sat",
};

export const FULL_DAY_OFF_REASONS: readonly ScheduleExceptionReason[] = [
  "doctor_leave",
  "clinic_holiday",
  "schedule_override",
] as const;

export const CUSTOM_WINDOW_REASONS: readonly ScheduleExceptionReason[] = [
  "extra_hours",
  "partial_leave",
  "schedule_override",
  "doctor_leave",
  "clinic_holiday",
] as const;

export const EXCEPTION_REASON_LABELS: Record<ScheduleExceptionReason, string> = {
  doctor_leave: "Doctor Leave",
  clinic_holiday: "Clinic Holiday",
  partial_leave: "Partial-Day Leave",
  extra_hours: "Additional Consultation Hours",
  schedule_override: "Schedule Override",
};

export interface TimeWindowInput {
  startTime: string;
  endTime: string;
}

export interface NormalizedTimeWindow {
  startTime: string;
  endTime: string;
  startMinute: number;
  endMinute: number;
}

export interface WeeklyIntervalInput extends TimeWindowInput {
  dayOfWeek: number;
}

export interface NormalizedWeeklyInterval extends NormalizedTimeWindow {
  dayOfWeek: WeekdayNumber;
}

export type ScheduleValidationResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      message: string;
      fieldErrors: Record<string, string>;
    };

const START_TIME_REGEX = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const END_TIME_REGEX = /^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$/;
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseScheduleTimeToMinutes(
  raw: string,
  allow2400 = false
):
  | { ok: true; minutes: number; normalized: string }
  | { ok: false; error: string } {
  const trimmed = raw.trim();
  const regex = allow2400 ? END_TIME_REGEX : START_TIME_REGEX;
  if (!regex.test(trimmed)) {
    return {
      ok: false,
      error: allow2400
        ? "Use whole minutes from 00:01 to 24:00 (no seconds)."
        : "Use whole minutes from 00:00 to 23:59 (no seconds).",
    };
  }
  const [hStr, mStr] = trimmed.split(":");
  const hours = Number(hStr);
  const mins = Number(mStr);
  const totalMinutes = hours * 60 + mins;
  if (allow2400) {
    if (totalMinutes < 1 || totalMinutes > 1440) {
      return {
        ok: false,
        error: "End time must be between 00:01 and 24:00.",
      };
    }
  } else if (totalMinutes < 0 || totalMinutes > 1439) {
    return {
      ok: false,
      error: "Start time must be between 00:00 and 23:59.",
    };
  }

  return {
    ok: true,
    minutes: totalMinutes,
    normalized: trimmed,
  };
}

export function minutesToTime24(minutes: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.trunc(minutes)));
  const hours = Math.floor(clamped / 60);
  const mins = clamped % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

export function formatTimeDisplay12h(time24: string): string {
  if (time24 === "24:00") {
    return "24:00 (End of day)";
  }
  const parsed = parseScheduleTimeToMinutes(time24, true);
  if (!parsed.ok) {
    return time24;
  }
  const hours24 = Math.floor(parsed.minutes / 60);
  const mins = parsed.minutes % 60;
  const suffix = hours24 >= 12 ? "PM" : "AM";
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${hours12}:${String(mins).padStart(2, "0")} ${suffix}`;
}

function parseIsoDateParts(
  isoDate: string
): { year: number; month: number; day: number } | null {
  const match = ISO_DATE_REGEX.exec(isoDate.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCFullYear(year);
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function isValidIsoDate(isoDate: string): boolean {
  return parseIsoDateParts(isoDate) !== null;
}

export function addClinicCalendarDays(isoDate: string, deltaDays: number): string {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) {
    throw new Error(`Invalid ISO date: ${isoDate}`);
  }
  const utc = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day + Math.trunc(deltaDays))
  );
  const yyyy = String(utc.getUTCFullYear()).padStart(4, "0");
  const mm = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(utc.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function getClinicWeekday(isoDate: string): WeekdayNumber {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) {
    throw new Error(`Invalid ISO date: ${isoDate}`);
  }
  const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  return utc.getUTCDay() as WeekdayNumber;
}

export function getClinicCalendarToday(
  timezone = "Asia/Kolkata",
  now: Date = new Date()
): string {
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const parts = formatter.formatToParts(now);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) {
      return `${y}-${m}-${d}`;
    }
  } catch {
    // Fall back to IST offset if invalid TZ string
  }
  const istMs = now.getTime() + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

export function diffCalendarDaysInclusive(
  startIso: string,
  endIso: string
): number {
  const start = parseIsoDateParts(startIso);
  const end = parseIsoDateParts(endIso);
  if (!start || !end) {
    return 0;
  }
  const startUtc = Date.UTC(start.year, start.month - 1, start.day);
  const endUtc = Date.UTC(end.year, end.month - 1, end.day);
  return Math.round((endUtc - startUtc) / (24 * 60 * 60 * 1000)) + 1;
}

export function formatClinicDateLabel(isoDate: string): string {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) {
    return isoDate;
  }
  const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(utc);
}

export function validateTimeWindowsList(
  windows: TimeWindowInput[],
  maxWindows = MAX_INTERVALS_PER_WEEKDAY
):
  | { ok: true; sorted: NormalizedTimeWindow[] }
  | { ok: false; error: string } {
  if (windows.length > maxWindows) {
    return {
      ok: false,
      error: `A maximum of ${maxWindows} shifts per day is allowed.`,
    };
  }

  const normalized: NormalizedTimeWindow[] = [];
  for (let i = 0; i < windows.length; i++) {
    const item = windows[i];
    if (!item) continue;
    const start = parseScheduleTimeToMinutes(item.startTime ?? "", false);
    if (!start.ok) {
      return { ok: false, error: `Shift ${i + 1}: ${start.error}` };
    }
    const end = parseScheduleTimeToMinutes(item.endTime ?? "", true);
    if (!end.ok) {
      return { ok: false, error: `Shift ${i + 1}: ${end.error}` };
    }
    if (start.minutes >= end.minutes) {
      return {
        ok: false,
        error: `Shift ${i + 1}: End time must be strictly after start time; overnight shifts are not supported.`,
      };
    }
    normalized.push({
      startTime: start.normalized,
      endTime: end.normalized,
      startMinute: start.minutes,
      endMinute: end.minutes,
    });
  }

  const sorted = [...normalized].sort((a, b) => a.startMinute - b.startMinute);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (!prev || !curr) continue;
    if (prev.endMinute > curr.startMinute) {
      return {
        ok: false,
        error: `Shift ${prev.startTime}–${prev.endTime} overlaps with ${curr.startTime}–${curr.endTime}.`,
      };
    }
  }

  return { ok: true, sorted };
}

/**
 * Converts a partial-day unavailable block `[blockStart, blockEnd)` against an existing
 * baseline schedule into complete non-overlapping replacement windows.
 */
export function computeRemainingWindowsAfterBlock(
  baseWindows: TimeWindowInput[],
  blockStart: string,
  blockEnd: string
):
  | { ok: true; windows: TimeWindowInput[]; hadOverlap: boolean }
  | { ok: false; error: string } {
  const startParsed = parseScheduleTimeToMinutes(blockStart, false);
  if (!startParsed.ok) {
    return { ok: false, error: `Leave start: ${startParsed.error}` };
  }
  const endParsed = parseScheduleTimeToMinutes(blockEnd, true);
  if (!endParsed.ok) {
    return { ok: false, error: `Leave end: ${endParsed.error}` };
  }
  if (startParsed.minutes >= endParsed.minutes) {
    return {
      ok: false,
      error: "Unavailable end time must be strictly after unavailable start time.",
    };
  }

  const validated = validateTimeWindowsList(
    baseWindows,
    MAX_CUSTOM_WINDOWS_PER_DATE
  );
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }

  const bStart = startParsed.minutes;
  const bEnd = endParsed.minutes;
  let hadOverlap = false;
  const result: TimeWindowInput[] = [];

  for (const w of validated.sorted) {
    if (bEnd <= w.startMinute || bStart >= w.endMinute) {
      result.push({ startTime: w.startTime, endTime: w.endTime });
      continue;
    }
    hadOverlap = true;
    if (w.startMinute < bStart) {
      result.push({
        startTime: minutesToTime24(w.startMinute),
        endTime: minutesToTime24(Math.min(bStart, w.endMinute)),
      });
    }
    if (bEnd < w.endMinute) {
      result.push({
        startTime: minutesToTime24(Math.max(bEnd, w.startMinute)),
        endTime: minutesToTime24(w.endMinute),
      });
    }
  }

  return { ok: true, windows: result, hadOverlap };
}

export function validateWeeklyScheduleInput(input: {
  clinicId: string;
  clinicDoctorId: string;
  expectedScheduleVersion: number;
  intervals: WeeklyIntervalInput[];
}): ScheduleValidationResult<{
  clinicId: string;
  clinicDoctorId: string;
  expectedScheduleVersion: number;
  intervals: NormalizedWeeklyInterval[];
}> {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (!isValidUuid(input.clinicDoctorId)) {
    fieldErrors.clinicDoctorId = "Invalid clinic doctor identifier.";
  }
  if (
    !Number.isInteger(input.expectedScheduleVersion) ||
    input.expectedScheduleVersion < 1
  ) {
    fieldErrors.expectedScheduleVersion = "Invalid schedule version.";
  }

  if (!Array.isArray(input.intervals)) {
    fieldErrors.intervals = "Weekly availability must be a list of intervals.";
    return {
      ok: false,
      message: "Invalid weekly schedule payload.",
      fieldErrors,
    };
  }

  if (input.intervals.length > MAX_WEEKLY_INTERVALS) {
    fieldErrors.intervals = `Weekly schedules cannot exceed ${MAX_WEEKLY_INTERVALS} intervals across all days.`;
  }

  const byDay = new Map<WeekdayNumber, TimeWindowInput[]>();
  for (let i = 0; i < input.intervals.length; i++) {
    const row = input.intervals[i];
    if (!row) continue;
    if (
      !Number.isInteger(row.dayOfWeek) ||
      row.dayOfWeek < 0 ||
      row.dayOfWeek > 6
    ) {
      fieldErrors.intervals = "Each interval must specify weekday 0–6.";
      break;
    }
    const day = row.dayOfWeek as WeekdayNumber;
    const list = byDay.get(day) ?? [];
    list.push({ startTime: row.startTime, endTime: row.endTime });
    byDay.set(day, list);
  }

  const allNormalized: NormalizedWeeklyInterval[] = [];
  if (!fieldErrors.intervals) {
    for (const { value: day, label } of WEEKDAY_DISPLAY_ORDER) {
      const list = byDay.get(day) ?? [];
      const dayCheck = validateTimeWindowsList(list, MAX_INTERVALS_PER_WEEKDAY);
      if (!dayCheck.ok) {
        fieldErrors[`day_${day}`] = `${label}: ${dayCheck.error}`;
      } else {
        for (const w of dayCheck.sorted) {
          allNormalized.push({ dayOfWeek: day, ...w });
        }
      }
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    const firstMsg = Object.values(fieldErrors)[0] ?? "Invalid weekly schedule.";
    return {
      ok: false,
      message: firstMsg,
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId,
      clinicDoctorId: input.clinicDoctorId,
      expectedScheduleVersion: input.expectedScheduleVersion,
      intervals: allNormalized,
    },
  };
}

export function validateDateScheduleReplacementInput(input: {
  clinicId: string;
  clinicDoctorId: string;
  exceptionDate: string;
  expectedScheduleVersion: number;
  mode: DateReplacementMode;
  reasonCategory: ScheduleExceptionReason | null;
  windows: TimeWindowInput[];
  clinicTimezone?: string;
}): ScheduleValidationResult<{
  clinicId: string;
  clinicDoctorId: string;
  exceptionDate: string;
  expectedScheduleVersion: number;
  mode: DateReplacementMode;
  reasonCategory: ScheduleExceptionReason | null;
  windows: NormalizedTimeWindow[];
}> {
  const fieldErrors: Record<string, string> = {};

  if (!isValidUuid(input.clinicId)) {
    fieldErrors.clinicId = "Invalid clinic identifier.";
  }
  if (!isValidUuid(input.clinicDoctorId)) {
    fieldErrors.clinicDoctorId = "Invalid clinic doctor identifier.";
  }
  if (
    !Number.isInteger(input.expectedScheduleVersion) ||
    input.expectedScheduleVersion < 1
  ) {
    fieldErrors.expectedScheduleVersion = "Invalid schedule version.";
  }

  const trimmedDate = (input.exceptionDate ?? "").trim();
  if (!isValidIsoDate(trimmedDate)) {
    fieldErrors.exceptionDate = "Choose a valid calendar date.";
  } else {
    const today = getClinicCalendarToday(input.clinicTimezone ?? "Asia/Kolkata");
    const maxDate = addClinicCalendarDays(
      today,
      MAX_EXCEPTION_CREATION_HORIZON_DAYS
    );
    if (trimmedDate < today) {
      fieldErrors.exceptionDate = "Past dates cannot be modified.";
    } else if (trimmedDate > maxDate) {
      fieldErrors.exceptionDate = `Date overrides can only be set up to ${MAX_EXCEPTION_CREATION_HORIZON_DAYS} days ahead.`;
    }
  }

  if (
    input.mode !== "full_day_off" &&
    input.mode !== "custom_windows" &&
    input.mode !== "use_weekly_schedule"
  ) {
    fieldErrors.mode = "Unsupported schedule override mode.";
  }

  let normalizedWindows: NormalizedTimeWindow[] = [];
  if (input.mode === "full_day_off") {
    if (
      !input.reasonCategory ||
      !FULL_DAY_OFF_REASONS.includes(input.reasonCategory)
    ) {
      fieldErrors.reasonCategory =
        "Select Doctor Leave, Clinic Holiday, or Schedule Override for full-day unavailability.";
    }
    if (Array.isArray(input.windows) && input.windows.length > 0) {
      fieldErrors.windows =
        "Full-day unavailability cannot include custom consultation windows.";
    }
  } else if (input.mode === "custom_windows") {
    if (
      !input.reasonCategory ||
      !CUSTOM_WINDOW_REASONS.includes(input.reasonCategory)
    ) {
      fieldErrors.reasonCategory = "Select an operational reason category.";
    }
    if (!Array.isArray(input.windows) || input.windows.length === 0) {
      fieldErrors.windows =
        "Custom hours require at least one window. Use Restore Weekly Schedule to remove overrides.";
    } else {
      const checked = validateTimeWindowsList(
        input.windows,
        MAX_CUSTOM_WINDOWS_PER_DATE
      );
      if (!checked.ok) {
        fieldErrors.windows = checked.error;
      } else {
        normalizedWindows = checked.sorted;
      }
    }
  } else if (Array.isArray(input.windows) && input.windows.length > 0) {
    fieldErrors.windows =
      "Restoring weekly availability cannot include custom consultation windows.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message:
        Object.values(fieldErrors)[0] ?? "Please review the date override.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId,
      clinicDoctorId: input.clinicDoctorId,
      exceptionDate: trimmedDate,
      expectedScheduleVersion: input.expectedScheduleVersion,
      mode: input.mode,
      reasonCategory:
        input.mode === "use_weekly_schedule" ? null : input.reasonCategory,
      windows: normalizedWindows,
    },
  };
}

export function validateDateRangeQuery(input: {
  startDate: string;
  endDate: string;
  mode: "exceptions" | "slots";
  clinicTimezone?: string;
}): { ok: true; startDate: string; endDate: string } | { ok: false; message: string } {
  const startDate = (input.startDate ?? "").trim();
  const endDate = (input.endDate ?? "").trim();
  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
    return { ok: false, message: "Provide valid start and end dates." };
  }
  if (startDate > endDate) {
    return { ok: false, message: "Start date must be on or before end date." };
  }
  const span = diffCalendarDaysInclusive(startDate, endDate);
  if (span > MAX_SCHEDULE_QUERY_RANGE_DAYS) {
    return {
      ok: false,
      message: `Queries are bounded to ${MAX_SCHEDULE_QUERY_RANGE_DAYS} calendar days inclusive.`,
    };
  }

  const today = getClinicCalendarToday(input.clinicTimezone ?? "Asia/Kolkata");
  if (input.mode === "slots") {
    const maxPreview = addClinicCalendarDays(
      today,
      MAX_SLOT_PREVIEW_HORIZON_DAYS
    );
    if (endDate > maxPreview) {
      return {
        ok: false,
        message: `Slot previews are limited to ${MAX_SLOT_PREVIEW_HORIZON_DAYS} days ahead.`,
      };
    }
  } else {
    const minHist = addClinicCalendarDays(
      today,
      -MAX_EXCEPTION_CREATION_HORIZON_DAYS
    );
    const maxFuture = addClinicCalendarDays(
      today,
      MAX_EXCEPTION_CREATION_HORIZON_DAYS
    );
    if (startDate < minHist || endDate > maxFuture) {
      return {
        ok: false,
        message: `Exception queries must stay within ${MAX_EXCEPTION_CREATION_HORIZON_DAYS} days of today.`,
      };
    }
  }

  return { ok: true, startDate, endDate };
}
