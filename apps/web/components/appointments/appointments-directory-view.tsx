"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import {
  CalendarOutlined,
  ClearOutlined,
  EyeOutlined,
  LeftOutlined,
  PlusOutlined,
  RightOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { Alert, Button, Select, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  EmptyState,
  PageHeader,
  SectionCard,
  SecurityNoticeBanner,
  StatCard,
  StatusBadge,
  type SemanticTone,
} from "@/components/dashboard/ui-primitives";
import {
  fetchAppointmentSummaryAction,
  fetchClinicAppointmentsAction,
  searchPatientsForAppointmentsAction,
} from "@/lib/appointments/actions";
import type {
  AppointmentDirectoryRow,
  AppointmentKeysetCursor,
  AppointmentSummaryData,
} from "@/lib/appointments/data";
import {
  APPOINTMENT_PAGE_SIZE_DEFAULT,
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatCurrencyAmount,
  getAppointmentChangeReasonLabel,
  MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS,
} from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import type { ClinicDoctorDirectoryItem } from "@/lib/doctors/data";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import type { DirectoryAppointmentQueueStub } from "@/lib/queue/data";
import {
  type AppointmentBookingSource,
  type AppointmentStatus,
  type ClinicRole,
  getAppointmentBookingSourceLabel,
  getAppointmentStatusLabel,
  getQueueTokenStatusLabel,
  hasClinicPermission,
} from "@/lib/rbac/permissions";
import { createScopedAsyncCoordinator } from "@/lib/schedules/async-guard";
import {
  addClinicCalendarDays,
  diffCalendarDaysInclusive,
} from "@/lib/schedules/validation";

const { Text } = Typography;

function getAppointmentStatusTone(status: AppointmentStatus): SemanticTone {
  switch (status) {
    case "scheduled":
      return "info";
    case "checked_in":
    case "in_progress":
      return "warning";
    case "completed":
      return "success";
    case "cancelled":
    case "no_show":
      return "error";
  }
}

export function AppointmentsDirectoryView({
  clinicId,
  clinicName,
  clinicTimezone,
  clinicToday,
  currentRole,
  doctors,
  initialSummary,
  initialRows,
  initialHasMore,
  initialNextCursor,
  initialQueueStubs = {},
  queueOperationsEnabled = false,
  initialError = null,
}: {
  clinicId: string;
  clinicName: string;
  clinicTimezone: string;
  clinicToday: string;
  currentRole: ClinicRole;
  doctors: ClinicDoctorDirectoryItem[];
  initialSummary: AppointmentSummaryData | null;
  initialRows: AppointmentDirectoryRow[];
  initialHasMore: boolean;
  initialNextCursor: AppointmentKeysetCursor | null;
  initialQueueStubs?: Record<string, DirectoryAppointmentQueueStub>;
  queueOperationsEnabled?: boolean;
  initialError?: { code: string; message: string } | null;
}) {
  const canCreate = hasClinicPermission(currentRole, "appointments.create");
  const canViewAll = hasClinicPermission(currentRole, "appointments.view");
  const canViewContact = hasClinicPermission(
    currentRole,
    "appointments.contact.view"
  );

  const [isPending, startTransition] = useTransition();
  const coordinatorRef = useRef(createScopedAsyncCoordinator(clinicId, "all"));

  const [summary, setSummary] = useState<AppointmentSummaryData | null>(
    initialSummary
  );
  const [rows, setRows] = useState<AppointmentDirectoryRow[]>(initialRows);
  const [queueStubs, setQueueStubs] =
    useState<Record<string, DirectoryAppointmentQueueStub>>(initialQueueStubs);
  const [hasMore, setHasMore] = useState<boolean>(initialHasMore);
  const [nextCursor, setNextCursor] = useState<AppointmentKeysetCursor | null>(
    initialNextCursor
  );
  const [cursorStack, setCursorStack] = useState<
    (AppointmentKeysetCursor | null)[]
  >([null]);

  const [startDate, setStartDate] = useState<string>(clinicToday);
  const [endDate, setEndDate] = useState<string>(
    addClinicCalendarDays(clinicToday, 6)
  );
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>("all");
  const [selectedPatientId, setSelectedPatientId] = useState<string>("all");
  const [selectedStatus, setSelectedStatus] = useState<
    "all" | AppointmentStatus
  >("all");
  const [selectedBookingSource, setSelectedBookingSource] = useState<
    "all" | AppointmentBookingSource
  >("all");
  const [patientOptions, setPatientOptions] = useState<
    Array<{ value: string; label: string }>
  >([]);
  const [patientSearchLoading, setPatientSearchLoading] = useState(false);

  const [errorBanner, setErrorBanner] = useState<{
    code?: string;
    message: string;
  } | null>(initialError);

  useEffect(() => {
    const coordinator = coordinatorRef.current;
    coordinator.setScope(clinicId, "all");
    return () => {
      coordinator.dispose();
    };
  }, [clinicId]);

  const loadDirectoryPage = useCallback(
    (params: {
      start: string;
      end: string;
      doctorId: string;
      patientId: string;
      status: "all" | AppointmentStatus;
      bookingSource: "all" | AppointmentBookingSource;
      cursor: AppointmentKeysetCursor | null;
      nextStack: (AppointmentKeysetCursor | null)[];
      refreshSummary?: boolean;
    }) => {
      const span = diffCalendarDaysInclusive(params.start, params.end);
      if (params.start > params.end) {
        setErrorBanner({
          code: "VALIDATION_ERROR",
          message: "Start date must be on or before end date.",
        });
        return;
      }
      if (span < 1 || span > MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS) {
        setErrorBanner({
          code: "VALIDATION_ERROR",
          message: `Date filter range cannot exceed ${MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS} calendar days.`,
        });
        return;
      }

      const ticket = coordinatorRef.current.begin("directory");
      const summaryTicket = params.refreshSummary
        ? coordinatorRef.current.begin("summary")
        : null;

      startTransition(async () => {
        try {
          const listRes = await fetchClinicAppointmentsAction({
            clinicId,
            startDate: params.start,
            endDate: params.end,
            clinicDoctorId: params.doctorId === "all" ? null : params.doctorId,
            patientId: params.patientId === "all" ? null : params.patientId,
            status: params.status === "all" ? null : params.status,
            bookingSource:
              params.bookingSource === "all" ? null : params.bookingSource,
            cursor: params.cursor,
            pageSize: APPOINTMENT_PAGE_SIZE_DEFAULT,
          });

          if (!coordinatorRef.current.isCurrent(ticket)) {
            return;
          }

          if (!listRes.ok || !listRes.data) {
            setErrorBanner({
              code: listRes.code,
              message: listRes.message ?? "Unable to load appointments.",
            });
            return;
          }

          setErrorBanner(null);
          setRows(listRes.data.rows);
          setQueueStubs(listRes.data.queueStubs ?? {});
          setHasMore(listRes.data.hasMore);
          setNextCursor(listRes.data.nextCursor);
          setCursorStack(params.nextStack);

          if (summaryTicket) {
            const sumRes = await fetchAppointmentSummaryAction(clinicId);
            if (
              coordinatorRef.current.isCurrent(summaryTicket) &&
              sumRes.ok &&
              sumRes.data
            ) {
              setSummary(sumRes.data);
            }
          }
        } catch {
          if (!coordinatorRef.current.isCurrent(ticket)) {
            return;
          }
          setErrorBanner({
            code: "FAILED",
            message: "Unable to load appointments right now.",
          });
        }
      });
    },
    [clinicId]
  );

  const handlePatientSearch = useCallback(
    (searchText: string) => {
      if (!canViewAll) {
        return;
      }
      const trimmed = searchText.trim();
      if (trimmed.length === 0) {
        setPatientOptions([]);
        return;
      }
      const ticket = coordinatorRef.current.begin("patient-filter-search");
      setPatientSearchLoading(true);
      void searchPatientsForAppointmentsAction({
        clinicId,
        search: trimmed,
        statusFilter: null,
      }).then((res) => {
        if (!coordinatorRef.current.isCurrent(ticket)) {
          return;
        }
        setPatientSearchLoading(false);
        if (res.ok && res.data) {
          setPatientOptions(
            res.data.rows.map((pt) => ({
              value: pt.id,
              label: `${pt.fullName} (${pt.patientCode})`,
            }))
          );
        }
      });
    },
    [canViewAll, clinicId]
  );

  const handleApplyFilters = () => {
    loadDirectoryPage({
      start: startDate,
      end: endDate,
      doctorId: selectedDoctorId,
      patientId: selectedPatientId,
      status: selectedStatus,
      bookingSource: selectedBookingSource,
      cursor: null,
      nextStack: [null],
      refreshSummary: true,
    });
  };

  const handlePresetWindow = (daysOffset: number) => {
    const nextStart = clinicToday;
    const nextEnd = addClinicCalendarDays(clinicToday, daysOffset);
    setStartDate(nextStart);
    setEndDate(nextEnd);
    loadDirectoryPage({
      start: nextStart,
      end: nextEnd,
      doctorId: selectedDoctorId,
      patientId: selectedPatientId,
      status: selectedStatus,
      bookingSource: selectedBookingSource,
      cursor: null,
      nextStack: [null],
    });
  };

  const handleClearFilters = () => {
    const defStart = clinicToday;
    const defEnd = addClinicCalendarDays(clinicToday, 6);
    setStartDate(defStart);
    setEndDate(defEnd);
    setSelectedDoctorId("all");
    setSelectedPatientId("all");
    setSelectedStatus("all");
    setSelectedBookingSource("all");
    setPatientOptions([]);
    loadDirectoryPage({
      start: defStart,
      end: defEnd,
      doctorId: "all",
      patientId: "all",
      status: "all",
      bookingSource: "all",
      cursor: null,
      nextStack: [null],
    });
  };

  const handleNextPage = () => {
    if (!nextCursor) {
      return;
    }
    const nextStack = [...cursorStack, nextCursor];
    loadDirectoryPage({
      start: startDate,
      end: endDate,
      doctorId: selectedDoctorId,
      patientId: selectedPatientId,
      status: selectedStatus,
      bookingSource: selectedBookingSource,
      cursor: nextCursor,
      nextStack,
    });
  };

  const handlePrevPage = () => {
    if (cursorStack.length <= 1) {
      return;
    }
    const nextStack = cursorStack.slice(0, -1);
    const prevCursor = nextStack[nextStack.length - 1] ?? null;
    loadDirectoryPage({
      start: startDate,
      end: endDate,
      doctorId: selectedDoctorId,
      patientId: selectedPatientId,
      status: selectedStatus,
      bookingSource: selectedBookingSource,
      cursor: prevCursor,
      nextStack,
    });
  };

  const doctorFilterOptions = useMemo(
    () => [
      { value: "all", label: "All clinic doctors" },
      ...doctors.map((d) => ({
        value: d.clinicDoctorId,
        label:
          d.doctorStatus === "active"
            ? `${d.professionalName} (${d.specialization})`
            : `${d.professionalName} (${d.doctorStatus})`,
      })),
    ],
    [doctors]
  );

  const columns: ColumnsType<AppointmentDirectoryRow> = useMemo(
    () => [
      {
        title: "Reference & Time",
        key: "time",
        render: (_, record) => (
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-xs font-semibold text-teal-800">
                {record.appointmentCode}
              </span>
              <Tag className="m-0 text-[11px]">
                {record.appointmentDurationMinutes} min
              </Tag>
            </div>
            <div className="text-sm font-medium text-slate-900">
              {formatClinicDateLabel(record.appointmentDate, record.timezone)}
            </div>
            <div className="text-xs text-slate-600">
              {formatClinicTimeRange(
                record.startAt,
                record.endAt,
                record.timezone
              )}
            </div>
          </div>
        ),
      },
      {
        title: "Patient",
        key: "patient",
        render: (_, record) => (
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-slate-900">
                {record.patientFullName}
              </span>
              {record.patientStatus === "archived" ? (
                <Tag color="warning" className="m-0 text-[11px]">
                  Archived patient
                </Tag>
              ) : null}
            </div>
            <div className="text-xs text-slate-500">
              {record.patientCode}
              {canViewContact && record.patientPhone
                ? ` · ${formatIndianPhoneForDisplay(record.patientPhone)}`
                : ""}
            </div>
          </div>
        ),
      },
      {
        title: "Doctor",
        key: "doctor",
        render: (_, record) => (
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-slate-900">
                {record.doctorProfessionalName}
              </span>
              {record.doctorStatus !== "active" ? (
                <Tag color="warning" className="m-0 text-[11px]">
                  {record.doctorStatus}
                </Tag>
              ) : null}
            </div>
            <div className="text-xs text-slate-500">
              {record.doctorSpecialization} ·{" "}
              {formatCurrencyAmount(record.consultationFee, record.currency)}
            </div>
          </div>
        ),
      },
      {
        title: "Status & Source",
        key: "status",
        render: (_, record) => {
          const stub = queueOperationsEnabled ? queueStubs[record.id] : undefined;
          return (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1">
                <StatusBadge
                  label={getAppointmentStatusLabel(record.status)}
                  tone={getAppointmentStatusTone(record.status)}
                />
                {stub ? (
                  <Tag color="cyan" className="m-0 font-mono text-[11px]">
                    Token #{stub.tokenDisplay} ·{" "}
                    {getQueueTokenStatusLabel(stub.tokenStatus)}
                  </Tag>
                ) : null}
                {record.rescheduleCount > 0 ? (
                  <Tag color="purple" className="m-0 text-[11px]">
                    Rescheduled {record.rescheduleCount}x
                  </Tag>
                ) : null}
              </div>
              <div>
                <Tag
                  color={
                    record.bookingSource === "online"
                      ? "green"
                      : record.bookingSource === "walk_in"
                        ? "blue"
                        : "default"
                  }
                  className="m-0 text-[11px]"
                >
                  {getAppointmentBookingSourceLabel(record.bookingSource)}
                </Tag>
              </div>
              {record.status === "cancelled" && record.cancellationReasonCode ? (
                <div className="text-[11px] text-rose-700">
                  {getAppointmentChangeReasonLabel(record.cancellationReasonCode)}
                </div>
              ) : null}
            </div>
          );
        },
      },
      {
        title: "Action",
        key: "action",
        align: "right",
        render: (_, record) => (
          <Link
            href={buildDashboardHref(
              `/dashboard/appointments/${record.id}`,
              clinicId
            )}
          >
            <Button size="small" icon={<EyeOutlined />}>
              Details
            </Button>
          </Link>
        ),
      },
    ],
    [canViewContact, clinicId, queueOperationsEnabled, queueStubs]
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Appointments"
        subtitle={`Consultation bookings for ${clinicName} (${clinicTimezone}).`}
        badge={
          <StatusBadge
            label={canViewAll ? "Clinic Directory" : "Own Schedule Scope"}
            tone={canViewAll ? "info" : "neutral"}
          />
        }
        actions={
          canCreate ? (
            <Link
              href={buildDashboardHref("/dashboard/appointments/new", clinicId)}
            >
              <Button type="primary" icon={<PlusOutlined />}>
                Book Appointment
              </Button>
            </Link>
          ) : null
        }
      />

      {!canViewAll ? (
        <SecurityNoticeBanner
          title="Doctor Appointment Scope"
          description="You are viewing only consultations assigned to your practitioner profile in this clinic. Patient phone numbers and email addresses remain restricted to authorized front-desk staff."
          type="info"
        />
      ) : null}

      {summary ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label={
              summary.scope === "own"
                ? "My Scheduled Today"
                : "Scheduled Today"
            }
            value={summary.todayScheduled}
            hint={`${summary.todayCheckedIn} checked in · ${summary.todayTotal} total today · ${summary.upcoming7DaysScheduled} next 7 days`}
            icon={<CalendarOutlined />}
            tone="teal"
          />
          <StatCard
            label={
              summary.scope === "own"
                ? "My In Progress Today"
                : "In Progress Today"
            }
            value={summary.todayInProgress}
            hint={formatClinicDateLabel(summary.clinicToday, summary.clinicTimezone)}
            icon={<CalendarOutlined />}
            tone="amber"
          />
          <StatCard
            label={
              summary.scope === "own"
                ? "My Completed Today"
                : "Completed Today"
            }
            value={summary.todayCompleted}
            hint="Finalized consultations today"
            icon={<CalendarOutlined />}
            tone="navy"
          />
          <StatCard
            label="Cancelled Today"
            value={summary.todayCancelled}
            hint={`${summary.todayNoShow} no-show on clinic date`}
            icon={<WarningOutlined />}
            tone="slate"
          />
        </div>
      ) : null}

      {errorBanner ? (
        <Alert
          type={errorBanner.code === "RATE_LIMITED" ? "warning" : "error"}
          showIcon
          icon={errorBanner.code === "RATE_LIMITED" ? <WarningOutlined /> : undefined}
          title={
            errorBanner.code === "RATE_LIMITED"
              ? "Directory lookup rate limit reached"
              : "Appointment query issue"
          }
          description={errorBanner.message}
          className="rounded-lg"
        />
      ) : null}

      <SectionCard
        title="Schedule Filters & Booking Directory"
        description={`Browse up to ${MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS} calendar days per query. Search filters remain inside your workspace session and are never written into URLs.`}
        extra={
          <div className="flex flex-wrap gap-1.5">
            <Button size="small" onClick={() => handlePresetWindow(0)} disabled={isPending}>
              Today
            </Button>
            <Button size="small" onClick={() => handlePresetWindow(6)} disabled={isPending}>
              Next 7 Days
            </Button>
            <Button size="small" onClick={() => handlePresetWindow(29)} disabled={isPending}>
              Next 30 Days
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div
            className={`grid gap-3 sm:grid-cols-2 ${
              canViewAll ? "lg:grid-cols-5" : "lg:grid-cols-4"
            }`}
          >
            <div className="space-y-1">
              <label
                htmlFor="appointments-filter-start"
                className="block text-xs font-medium text-slate-700"
              >
                From Date
              </label>
              <input
                id="appointments-filter-start"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                disabled={isPending}
                className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="appointments-filter-end"
                className="block text-xs font-medium text-slate-700"
              >
                To Date (max {MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS} days)
              </label>
              <input
                id="appointments-filter-end"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                disabled={isPending}
                className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
              />
            </div>

            {canViewAll ? (
              <div className="space-y-1">
                <label
                  htmlFor="appointments-filter-doctor"
                  className="block text-xs font-medium text-slate-700"
                >
                  Clinic Doctor
                </label>
                <Select
                  id="appointments-filter-doctor"
                  aria-label="Filter appointments by doctor"
                  className="w-full"
                  value={selectedDoctorId}
                  onChange={(val) => setSelectedDoctorId(val)}
                  options={doctorFilterOptions}
                  disabled={isPending}
                />
              </div>
            ) : null}

            <div className="space-y-1">
              <label
                htmlFor="appointments-filter-status"
                className="block text-xs font-medium text-slate-700"
              >
                Appointment Status
              </label>
              <Select
                id="appointments-filter-status"
                aria-label="Filter appointments by status"
                className="w-full"
                value={selectedStatus}
                onChange={(val) => setSelectedStatus(val)}
                disabled={isPending}
                options={[
                  { value: "all", label: "All statuses" },
                  { value: "scheduled", label: "Scheduled" },
                  { value: "checked_in", label: "Checked In" },
                  { value: "in_progress", label: "In Progress" },
                  { value: "completed", label: "Completed" },
                  { value: "cancelled", label: "Cancelled" },
                  { value: "no_show", label: "No Show" },
                ]}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="appointments-filter-source"
                className="block text-xs font-medium text-slate-700"
              >
                Booking Source
              </label>
              <Select
                id="appointments-filter-source"
                aria-label="Filter appointments by booking source"
                className="w-full"
                value={selectedBookingSource}
                onChange={(val) => setSelectedBookingSource(val)}
                disabled={isPending}
                options={[
                  { value: "all", label: "All sources" },
                  { value: "staff", label: "Staff Desk" },
                  { value: "walk_in", label: "Walk-In" },
                  { value: "online", label: "Online" },
                ]}
              />
            </div>
          </div>

          {canViewAll ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1 sm:col-span-2">
                <label
                  htmlFor="appointments-filter-patient"
                  className="block text-xs font-medium text-slate-700"
                >
                  Filter by Patient (type name, PAT code, or phone)
                </label>
                <Select
                  id="appointments-filter-patient"
                  aria-label="Filter appointments by patient"
                  showSearch
                  allowClear
                  filterOption={false}
                  loading={patientSearchLoading}
                  placeholder="All clinic patients (type to search)"
                  value={selectedPatientId === "all" ? undefined : selectedPatientId}
                  onSearch={handlePatientSearch}
                  onChange={(val) => setSelectedPatientId(val ?? "all")}
                  options={patientOptions}
                  notFoundContent={
                    patientSearchLoading
                      ? "Searching patients..."
                      : "Type patient name, code, or phone to search"
                  }
                  className="w-full"
                  disabled={isPending}
                />
              </div>
              <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
                <Button
                  type="primary"
                  onClick={handleApplyFilters}
                  loading={isPending}
                >
                  Apply Filters
                </Button>
                <Button
                  icon={<ClearOutlined />}
                  onClick={handleClearFilters}
                  disabled={isPending}
                >
                  Reset
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="primary"
                onClick={handleApplyFilters}
                loading={isPending}
              >
                Apply Filters
              </Button>
              <Button
                icon={<ClearOutlined />}
                onClick={handleClearFilters}
                disabled={isPending}
              >
                Reset
              </Button>
            </div>
          )}

          {rows.length === 0 ? (
            <EmptyState
              title="No appointments in selected window"
              description={`No booked appointments match your selected dates (${formatClinicDateLabel(startDate, clinicTimezone)} to ${formatClinicDateLabel(endDate, clinicTimezone)}) and filters.`}
              action={
                canCreate ? (
                  <Link
                    href={buildDashboardHref(
                      "/dashboard/appointments/new",
                      clinicId
                    )}
                  >
                    <Button type="primary" icon={<PlusOutlined />}>
                      Book First Appointment
                    </Button>
                  </Link>
                ) : null
              }
            />
          ) : (
            <>
              <div className="hidden md:block">
                <Table<AppointmentDirectoryRow>
                  rowKey="id"
                  columns={columns}
                  dataSource={rows}
                  loading={isPending}
                  pagination={false}
                  scroll={{ x: 740 }}
                  size="middle"
                />
              </div>

              <div className="space-y-3 md:hidden">
                {rows.map((record) => (
                  <div
                    key={record.id}
                    className="rounded-lg border border-slate-200 bg-white p-3.5 shadow-2xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold text-teal-800">
                            {record.appointmentCode}
                          </span>
                          <StatusBadge
                            label={getAppointmentStatusLabel(record.status)}
                            tone={getAppointmentStatusTone(record.status)}
                          />
                          {queueOperationsEnabled && queueStubs[record.id] ? (
                            <Tag color="cyan" className="m-0 font-mono text-[11px]">
                              #{queueStubs[record.id]!.tokenDisplay}
                            </Tag>
                          ) : null}
                          {record.rescheduleCount > 0 ? (
                            <Tag color="purple" className="m-0 text-[11px]">
                              Rescheduled {record.rescheduleCount}x
                            </Tag>
                          ) : null}
                          <Tag
                            color={
                              record.bookingSource === "online"
                                ? "green"
                                : record.bookingSource === "walk_in"
                                  ? "blue"
                                  : "default"
                            }
                            className="m-0 text-[11px]"
                          >
                            {getAppointmentBookingSourceLabel(
                              record.bookingSource
                            )}
                          </Tag>
                        </div>
                        {record.status === "cancelled" &&
                        record.cancellationReasonCode ? (
                          <div className="mt-1 text-xs text-rose-700">
                            {getAppointmentChangeReasonLabel(
                              record.cancellationReasonCode
                            )}
                          </div>
                        ) : null}
                        <div className="mt-1 text-sm font-semibold text-slate-900">
                          {formatClinicDateLabel(
                            record.appointmentDate,
                            record.timezone
                          )}
                        </div>
                        <div className="text-xs text-slate-600">
                          {formatClinicTimeRange(
                            record.startAt,
                            record.endAt,
                            record.timezone
                          )}{" "}
                          ({record.appointmentDurationMinutes} min)
                        </div>
                      </div>
                      <Link
                        href={buildDashboardHref(
                          `/dashboard/appointments/${record.id}`,
                          clinicId
                        )}
                      >
                        <Button
                          size="middle"
                          className="!min-h-[40px]"
                          icon={<EyeOutlined />}
                        >
                          View
                        </Button>
                      </Link>
                    </div>

                    <div className="mt-3 grid gap-1.5 border-t border-slate-100 pt-2.5 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-slate-500">
                          Patient:
                        </span>
                        <span className="font-semibold text-slate-900">
                          {record.patientFullName} ({record.patientCode})
                        </span>
                        {record.patientStatus === "archived" ? (
                          <Tag color="warning" className="m-0 text-[11px]">
                            Archived
                          </Tag>
                        ) : null}
                      </div>
                      {canViewContact && record.patientPhone ? (
                        <div>
                          <span className="font-medium text-slate-500">
                            Phone:
                          </span>{" "}
                          <span className="text-slate-700">
                            {formatIndianPhoneForDisplay(record.patientPhone)}
                          </span>
                        </div>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-slate-500">
                          Doctor:
                        </span>
                        <span className="text-slate-900">
                          {record.doctorProfessionalName}
                        </span>
                        <span className="text-slate-500">
                          ({formatCurrencyAmount(record.consultationFee, record.currency)})
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
                <Text type="secondary" className="text-xs">
                  Page {cursorStack.length} · Showing {rows.length}{" "}
                  {rows.length === 1 ? "appointment" : "appointments"}
                </Text>
                <div className="flex items-center gap-2">
                  <Button
                    icon={<LeftOutlined />}
                    onClick={handlePrevPage}
                    disabled={isPending || cursorStack.length <= 1}
                  >
                    Previous
                  </Button>
                  <Button
                    icon={<RightOutlined />}
                    iconPosition="end"
                    onClick={handleNextPage}
                    disabled={isPending || !hasMore || !nextCursor}
                  >
                    Next
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
