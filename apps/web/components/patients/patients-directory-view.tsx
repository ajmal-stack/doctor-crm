"use client";

import React, { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import {
  ClearOutlined,
  EditOutlined,
  EyeOutlined,
  LeftOutlined,
  PlusOutlined,
  RightOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { Alert, Button, Input, Select, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  EmptyState,
  PageHeader,
  SectionCard,
  SecurityNoticeBanner,
  StatusBadge,
  type SemanticTone,
} from "@/components/dashboard/ui-primitives";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import { searchClinicPatientsAction } from "@/lib/patients/actions";
import type {
  ClinicPatientDirectoryRow,
  PatientKeysetCursor,
} from "@/lib/patients/data";
import {
  formatPatientAgeSummary,
  PATIENT_PAGE_SIZE_DEFAULT,
  PATIENT_SEARCH_MAX_LENGTH,
} from "@/lib/patients/validation";
import {
  type ClinicRole,
  getPatientGenderLabel,
  getPatientStatusLabel,
  hasClinicPermission,
  type PatientStatus,
} from "@/lib/rbac/permissions";

const { Text } = Typography;

function getPatientStatusTone(status: PatientStatus): SemanticTone {
  return status === "active" ? "success" : "neutral";
}

function formatClinicDate(
  isoString: string,
  clinicTimezone: string
): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: clinicTimezone || "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(isoString));
  } catch {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(isoString));
  }
}

export function PatientsDirectoryView({
  clinicId,
  clinicName,
  clinicTimezone,
  currentRole,
  initialRows,
  initialHasMore,
  initialNextCursor,
  initialError = null,
}: {
  clinicId: string;
  clinicName: string;
  clinicTimezone: string;
  currentRole: ClinicRole;
  initialRows: ClinicPatientDirectoryRow[];
  initialHasMore: boolean;
  initialNextCursor: PatientKeysetCursor | null;
  initialError?: { code: string; message: string } | null;
}) {
  const [isPending, startTransition] = useTransition();
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | PatientStatus>(
    "active"
  );
  const [rows, setRows] = useState<ClinicPatientDirectoryRow[]>(initialRows);
  const [hasMore, setHasMore] = useState<boolean>(initialHasMore);
  const [nextCursor, setNextCursor] = useState<PatientKeysetCursor | null>(
    initialNextCursor
  );
  const [currentCursor, setCurrentCursor] =
    useState<PatientKeysetCursor | null>(null);
  const [cursorHistory, setCursorHistory] = useState<
    Array<PatientKeysetCursor | null>
  >([]);
  const [errorBanner, setErrorBanner] = useState<{
    type: "warning" | "error";
    title: string;
    description: string;
  } | null>(() =>
    initialError
      ? {
          type: initialError.code === "RATE_LIMITED" ? "warning" : "error",
          title:
            initialError.code === "RATE_LIMITED"
              ? "Too many directory requests"
              : "Unable to load patients",
          description: initialError.message,
        }
      : null
  );

  const canRegister = hasClinicPermission(currentRole, "patients.register");
  const canEdit = hasClinicPermission(currentRole, "patients.edit");
  const canViewContact = hasClinicPermission(
    currentRole,
    "patients.contact.view"
  );
  const canViewHistory = hasClinicPermission(
    currentRole,
    "patients.history.view"
  );

  const isMountedRef = useRef(true);
  const activeClinicIdRef = useRef(clinicId);
  const searchRequestSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    activeClinicIdRef.current = clinicId;
    searchRequestSeqRef.current += 1;

    return () => {
      isMountedRef.current = false;
      searchRequestSeqRef.current += 1;
    };
  }, [clinicId]);

  const runSearch = (params: {
    search: string;
    status: "all" | PatientStatus;
    cursor: PatientKeysetCursor | null;
    history: Array<PatientKeysetCursor | null>;
  }) => {
    const requestClinicId = clinicId;
    const requestSeq = searchRequestSeqRef.current + 1;
    searchRequestSeqRef.current = requestSeq;
    setErrorBanner(null);

    startTransition(async () => {
      const result = await searchClinicPatientsAction({
        clinicId: requestClinicId,
        search: params.search.trim() || null,
        statusFilter:
          canViewHistory && params.status !== "all"
            ? params.status
            : canViewHistory
              ? null
              : "active",
        cursor: params.cursor,
        pageSize: PATIENT_PAGE_SIZE_DEFAULT,
      });

      // Discard delayed responses after unmount, clinic switch, or newer search.
      if (
        !isMountedRef.current ||
        activeClinicIdRef.current !== requestClinicId ||
        searchRequestSeqRef.current !== requestSeq
      ) {
        return;
      }

      if (!result.ok || !result.data) {
        setErrorBanner({
          type: result.code === "RATE_LIMITED" ? "warning" : "error",
          title:
            result.code === "RATE_LIMITED"
              ? "Search temporarily rate-limited"
              : "Patient search failed",
          description:
            result.message ??
            "Could not load clinic patients right now. Please try again.",
        });
        return;
      }

      setRows(result.data.rows);
      setHasMore(result.data.hasMore);
      setNextCursor(result.data.nextCursor);
      setCurrentCursor(params.cursor);
      setCursorHistory(params.history);
      setAppliedSearch(params.search.trim());
    });
  };

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    runSearch({
      search: searchInput,
      status: statusFilter,
      cursor: null,
      history: [],
    });
  };

  const handleStatusChange = (value: "all" | PatientStatus) => {
    setStatusFilter(value);
    runSearch({
      search: searchInput,
      status: value,
      cursor: null,
      history: [],
    });
  };

  const handleResetFilters = () => {
    setSearchInput("");
    const defaultStatus: "all" | PatientStatus = "active";
    setStatusFilter(defaultStatus);
    runSearch({
      search: "",
      status: defaultStatus,
      cursor: null,
      history: [],
    });
  };

  const handleNextPage = () => {
    if (!nextCursor) {
      return;
    }
    runSearch({
      search: appliedSearch,
      status: statusFilter,
      cursor: nextCursor,
      history: [...cursorHistory, currentCursor],
    });
  };

  const handlePreviousPage = () => {
    if (cursorHistory.length === 0) {
      return;
    }
    const prevCursor = cursorHistory[cursorHistory.length - 1] ?? null;
    const nextHistory = cursorHistory.slice(0, -1);
    runSearch({
      search: appliedSearch,
      status: statusFilter,
      cursor: prevCursor,
      history: nextHistory,
    });
  };

  const hasActiveFilter =
    appliedSearch.length > 0 || (canViewHistory && statusFilter !== "active");

  const columns: ColumnsType<ClinicPatientDirectoryRow> = [
    {
      title: "Patient",
      key: "patient",
      render: (_, record) => (
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Tag className="!mr-0 font-mono text-xs border-teal-200 bg-teal-50 text-teal-900">
              {record.patientCode}
            </Tag>
            <Link
              href={buildDashboardHref(
                `/dashboard/patients/${record.id}`,
                clinicId
              )}
              className="font-semibold text-slate-900 hover:text-teal-700"
            >
              {record.fullName}
            </Link>
          </div>
          <div className="text-xs text-slate-500">
            Registered {formatClinicDate(record.createdAt, clinicTimezone)}
          </div>
        </div>
      ),
    },
    {
      title: "Age & Gender",
      key: "demographics",
      render: (_, record) => {
        const ageSummary = formatPatientAgeSummary(
          record.dateOfBirth,
          record.approximateBirthYear,
          clinicTimezone
        );
        return (
          <div className="space-y-0.5 text-sm">
            <div className="text-slate-900">
              {ageSummary ? (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <span>{ageSummary.label}</span>
                </span>
              ) : (
                <Text type="secondary" className="text-xs">
                  Age not recorded
                </Text>
              )}
            </div>
            <div className="text-xs text-slate-600">
              {getPatientGenderLabel(record.gender)}
            </div>
          </div>
        );
      },
    },
    ...(canViewContact
      ? ([
          {
            title: "Phone",
            key: "phone",
            render: (_: unknown, record: ClinicPatientDirectoryRow) =>
              record.phone ? (
                <Text className="font-mono text-xs text-slate-800">
                  {formatIndianPhoneForDisplay(record.phone)}
                </Text>
              ) : (
                <Text type="secondary" className="text-xs">
                  Not provided
                </Text>
              ),
          },
        ] satisfies ColumnsType<ClinicPatientDirectoryRow>)
      : []),
    {
      title: "Status",
      key: "status",
      render: (_, record) => (
        <StatusBadge
          label={getPatientStatusLabel(record.status)}
          tone={getPatientStatusTone(record.status)}
        />
      ),
    },
    {
      title: "Actions",
      key: "actions",
      align: "right",
      render: (_, record) => (
        <div className="flex flex-wrap justify-end gap-2">
          <Link
            href={buildDashboardHref(
              `/dashboard/patients/${record.id}`,
              clinicId
            )}
          >
            <Button size="small" icon={<EyeOutlined />}>
              View
            </Button>
          </Link>
          {canEdit && record.status === "active" ? (
            <Link
              href={buildDashboardHref(
                `/dashboard/patients/${record.id}/edit`,
                clinicId
              )}
            >
              <Button size="small" icon={<EditOutlined />}>
                Edit
              </Button>
            </Link>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Patients"
        subtitle={`Clinic-scoped patient directory for ${clinicName}.`}
        actions={
          canRegister ? (
            <Link
              href={buildDashboardHref("/dashboard/patients/new", clinicId)}
            >
              <Button type="primary" icon={<PlusOutlined />}>
                Register Patient
              </Button>
            </Link>
          ) : undefined
        }
      />

      {!canViewContact ? (
        <SecurityNoticeBanner
          title="Practitioner read-only view (masked contact fields)"
          description="Only active clinic patients are visible in this view. Phone numbers, email addresses, addresses, and emergency contact details are hidden for minimum necessary demographic access."
        />
      ) : null}

      {errorBanner ? (
        <Alert
          type={errorBanner.type}
          showIcon
          className="rounded-xl"
          title={errorBanner.title}
          description={errorBanner.description}
        />
      ) : null}

      <SectionCard
        title="Patient Directory"
        description={
          canViewHistory
            ? "Search by patient code, full name, or phone number across clinic records."
            : canViewContact
              ? "Search active clinic patients by patient code, full name, or phone number."
              : "Search active clinic patients by patient code or full name."
        }
      >
        <form
          onSubmit={handleSearchSubmit}
          className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <label
              htmlFor="patient-directory-search"
              className="block text-xs font-medium text-slate-700"
            >
              Search Patients
            </label>
            <Input
              id="patient-directory-search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              maxLength={PATIENT_SEARCH_MAX_LENGTH}
              prefix={<SearchOutlined className="text-slate-400" />}
              placeholder={
                canViewContact
                  ? "Search by patient code (PAT-000001), name, or phone..."
                  : "Search by patient code (PAT-000001) or name..."
              }
              allowClear
              disabled={isPending}
            />
          </div>

          {canViewHistory ? (
            <div className="w-full space-y-1 sm:w-44">
              <label
                htmlFor="patient-status-filter"
                className="block text-xs font-medium text-slate-700"
              >
                Status
              </label>
              <Select
                id="patient-status-filter"
                value={statusFilter}
                onChange={handleStatusChange}
                className="w-full"
                disabled={isPending}
                options={[
                  { value: "active", label: "Active Patients" },
                  { value: "archived", label: "Archived Patients" },
                  { value: "all", label: "All Records" },
                ]}
              />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="primary"
              htmlType="submit"
              icon={<SearchOutlined />}
              loading={isPending}
            >
              Search
            </Button>
            {hasActiveFilter || searchInput.trim().length > 0 ? (
              <Button
                type="default"
                icon={<ClearOutlined />}
                onClick={handleResetFilters}
                disabled={isPending}
              >
                Reset
              </Button>
            ) : null}
          </div>
        </form>

        {rows.length === 0 ? (
          <EmptyState
            title={
              hasActiveFilter
                ? "No matching patients found"
                : "No patients registered yet"
            }
            description={
              hasActiveFilter
                ? "Try clearing your search filter or checking a different patient code."
                : canRegister
                  ? "Register your clinic's first walk-in or scheduled patient to generate a clinic patient code."
                  : "Active clinic patients will appear here once registered by reception or clinic management."
            }
            action={
              hasActiveFilter ? (
                <Button onClick={handleResetFilters} icon={<ClearOutlined />}>
                  Reset Search
                </Button>
              ) : canRegister ? (
                <Link
                  href={buildDashboardHref("/dashboard/patients/new", clinicId)}
                >
                  <Button type="primary" icon={<PlusOutlined />}>
                    Register First Patient
                  </Button>
                </Link>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-4">
            <div className="hidden md:block">
              <Table
                rowKey="id"
                columns={columns}
                dataSource={rows}
                loading={isPending}
                pagination={false}
                size="middle"
              />
            </div>

            <div className="space-y-3 md:hidden">
              {rows.map((record) => {
                const ageSummary = formatPatientAgeSummary(
                  record.dateOfBirth,
                  record.approximateBirthYear,
                  clinicTimezone
                );
                return (
                  <article
                    key={record.id}
                    className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <Tag className="!mr-0 font-mono text-xs border-teal-200 bg-teal-50 text-teal-900">
                          {record.patientCode}
                        </Tag>
                        <div>
                          <Link
                            href={buildDashboardHref(
                              `/dashboard/patients/${record.id}`,
                              clinicId
                            )}
                            className="text-base font-semibold text-slate-900 hover:text-teal-700"
                          >
                            {record.fullName}
                          </Link>
                        </div>
                      </div>
                      <StatusBadge
                        label={getPatientStatusLabel(record.status)}
                        tone={getPatientStatusTone(record.status)}
                      />
                    </div>

                    <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-slate-100 pt-3 text-xs">
                      <div>
                        <dt className="text-slate-500">Age / Gender</dt>
                        <dd className="mt-0.5 font-medium text-slate-900">
                          {ageSummary ? ageSummary.label : "Age unknown"} ·{" "}
                          {getPatientGenderLabel(record.gender)}
                        </dd>
                      </div>
                      {canViewContact ? (
                        <div>
                          <dt className="text-slate-500">Phone</dt>
                          <dd className="mt-0.5 font-mono text-slate-900">
                            {record.phone
                              ? formatIndianPhoneForDisplay(record.phone)
                              : "Not provided"}
                          </dd>
                        </div>
                      ) : null}
                    </dl>

                    <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                      <Link
                        href={buildDashboardHref(
                          `/dashboard/patients/${record.id}`,
                          clinicId
                        )}
                      >
                        <Button size="small" icon={<EyeOutlined />}>
                          View
                        </Button>
                      </Link>
                      {canEdit && record.status === "active" ? (
                        <Link
                          href={buildDashboardHref(
                            `/dashboard/patients/${record.id}/edit`,
                            clinicId
                          )}
                        >
                          <Button size="small" icon={<EditOutlined />}>
                            Edit
                          </Button>
                        </Link>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
              <Text type="secondary" className="text-xs">
                Showing {rows.length}{" "}
                {rows.length === 1 ? "patient record" : "patient records"} on
                page {cursorHistory.length + 1}
              </Text>
              <div className="flex items-center gap-2">
                <Button
                  icon={<LeftOutlined />}
                  onClick={handlePreviousPage}
                  disabled={cursorHistory.length === 0 || isPending}
                >
                  Previous Page
                </Button>
                <Button
                  onClick={handleNextPage}
                  disabled={!hasMore || !nextCursor || isPending}
                >
                  Next Page <RightOutlined />
                </Button>
              </div>
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
