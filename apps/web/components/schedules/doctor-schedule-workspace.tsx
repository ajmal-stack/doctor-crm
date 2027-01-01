"use client";

import React, { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  CalendarOutlined,
  ClockCircleOutlined,
  MedicineBoxOutlined,
  ReloadOutlined,
  SettingOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Select,
  Tabs,
  Tag,
  Typography,
} from "antd";
import {
  PageHeader,
  StatusBadge,
  type SemanticTone,
} from "@/components/dashboard/ui-primitives";
import {
  GuardedLink,
  useUnsavedNavigation,
} from "@/components/navigation/unsaved-navigation-guard";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import type { ClinicDoctorDirectoryItem } from "@/lib/doctors/data";
import {
  type ClinicDoctorStatus,
  type ClinicRole,
  getClinicDoctorStatusLabel,
  hasClinicPermission,
} from "@/lib/rbac/permissions";
import {
  fetchClinicDoctorScheduleAction,
  fetchDoctorExceptionsAndSlotsAction,
} from "@/lib/schedules/actions";
import { createScopedAsyncCoordinator } from "@/lib/schedules/async-guard";
import type {
  AvailableSlotItem,
  ClinicDoctorScheduleData,
  DoctorScheduleExceptionsData,
  WeeklyIntervalItem,
} from "@/lib/schedules/data";
import { DateExceptionsPanel } from "./date-exceptions-panel";
import { SlotPreviewPanel } from "./slot-preview-panel";
import { WeeklyAvailabilityEditor } from "./weekly-availability-editor";

const { Text } = Typography;

function getDoctorTone(status: ClinicDoctorStatus): SemanticTone {
  if (status === "active") return "success";
  if (status === "suspended") return "warning";
  return "neutral";
}

export function DoctorScheduleWorkspace({
  clinicId,
  clinicName,
  currentRole,
  doctors,
  initialSchedule,
  initialExceptions,
  initialExceptionsError,
  initialSlots,
  initialSlotsError,
  initialSlotStartDate,
  initialSlotEndDate,
}: {
  clinicId: string;
  clinicName: string;
  currentRole: ClinicRole;
  doctors: ClinicDoctorDirectoryItem[];
  initialSchedule: ClinicDoctorScheduleData;
  initialExceptions: DoctorScheduleExceptionsData;
  initialExceptionsError: { code?: string; message: string } | null;
  initialSlots: AvailableSlotItem[];
  initialSlotsError: { code?: string; message: string } | null;
  initialSlotStartDate: string;
  initialSlotEndDate: string;
}) {
  const router = useRouter();
  const { requestNavigation } = useUnsavedNavigation();
  const [isReloading, startReload] = useTransition();

  const [schedule, setSchedule] =
    useState<ClinicDoctorScheduleData>(initialSchedule);
  const [exceptionsData, setExceptionsData] =
    useState<DoctorScheduleExceptionsData>(initialExceptions);
  const [exceptionsError, setExceptionsError] = useState<{
    code?: string;
    message: string;
  } | null>(initialExceptionsError);
  const [slots, setSlots] = useState<AvailableSlotItem[]>(initialSlots);
  const [slotsError, setSlotsError] = useState<{
    code?: string;
    message: string;
  } | null>(initialSlotsError);
  const [slotStartDate, setSlotStartDate] = useState(initialSlotStartDate);
  const [slotEndDate, setSlotEndDate] = useState(initialSlotEndDate);
  const [slotsLoading, setSlotsLoading] = useState(false);

  const [staleMessage, setStaleMessage] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Scoped race coordinator protects against delayed responses across clinics, doctors, date ranges, and unmounts.
  const asyncGuardRef = useRef(
    createScopedAsyncCoordinator(clinicId, initialSchedule.clinicDoctorId)
  );

  useEffect(() => {
    const coordinator = asyncGuardRef.current;
    coordinator.setScope(clinicId, initialSchedule.clinicDoctorId);
    return () => {
      coordinator.dispose();
    };
  }, [clinicId, initialSchedule.clinicDoctorId]);

  const canManage =
    hasClinicPermission(currentRole, "schedules.manage") &&
    hasClinicPermission(currentRole, "schedules.exceptions.manage");
  const canConfigureDuration = hasClinicPermission(
    currentRole,
    "doctors.configure"
  );

  const refreshWindowData = useCallback(
    async (opts?: {
      excStart?: string;
      excEnd?: string;
      sStart?: string;
      sEnd?: string;
    }) => {
      const coordinator = asyncGuardRef.current;
      const excTicket = coordinator.begin("exceptions");
      const slotTicket = coordinator.begin("slots");

      const nextExcStart = opts?.excStart ?? exceptionsData.startDate;
      const nextExcEnd = opts?.excEnd ?? exceptionsData.endDate;
      const nextSlotStart = opts?.sStart ?? slotStartDate;
      const nextSlotEnd = opts?.sEnd ?? slotEndDate;

      setSlotsLoading(true);
      try {
        const res = await fetchDoctorExceptionsAndSlotsAction({
          clinicId: excTicket.clinicId,
          clinicDoctorId: excTicket.doctorId,
          exceptionStartDate: nextExcStart,
          exceptionEndDate: nextExcEnd,
          slotStartDate: nextSlotStart,
          slotEndDate: nextSlotEnd,
        });

        if (coordinator.isCurrent(excTicket)) {
          if (res.exceptionsResult.ok) {
            setExceptionsData(res.exceptionsResult.data);
            setExceptionsError(null);
          } else {
            setExceptionsError({
              code: res.exceptionsResult.code,
              message: res.exceptionsResult.message,
            });
          }
        }

        if (coordinator.isCurrent(slotTicket)) {
          if (res.slotsResult.ok) {
            setSlots(res.slotsResult.data);
            setSlotsError(null);
          } else {
            setSlotsError({
              code: res.slotsResult.code,
              message: res.slotsResult.message,
            });
          }
        }
      } catch {
        if (coordinator.isCurrent(excTicket)) {
          setExceptionsError({
            code: "FAILED",
            message: "Unable to load schedule exceptions right now.",
          });
        }
        if (coordinator.isCurrent(slotTicket)) {
          setSlotsError({
            code: "FAILED",
            message: "Unable to load schedule slots right now.",
          });
        }
      } finally {
        if (coordinator.isCurrent(slotTicket)) {
          setSlotsLoading(false);
        }
      }
    },
    [
      exceptionsData.startDate,
      exceptionsData.endDate,
      slotStartDate,
      slotEndDate,
    ]
  );

  const handleReloadSchedule = () => {
    const coordinator = asyncGuardRef.current;
    const scope = coordinator.getScope();
    const excTicket = coordinator.begin("exceptions");
    const slotTicket = coordinator.begin("slots");

    startReload(async () => {
      try {
        const [schedRes, winRes] = await Promise.all([
          fetchClinicDoctorScheduleAction({
            clinicId: scope.clinicId,
            clinicDoctorId: scope.doctorId,
          }),
          fetchDoctorExceptionsAndSlotsAction({
            clinicId: scope.clinicId,
            clinicDoctorId: scope.doctorId,
            exceptionStartDate: exceptionsData.startDate,
            exceptionEndDate: exceptionsData.endDate,
            slotStartDate,
            slotEndDate,
          }),
        ]);

        if (!coordinator.isScopeCurrent(scope)) {
          return;
        }

        if (schedRes.ok) {
          setSchedule(schedRes.data);
          setStaleMessage(null);
          setReloadNonce((n) => n + 1);
        } else {
          setStaleMessage(schedRes.message);
        }

        if (coordinator.isCurrent(excTicket)) {
          if (winRes.exceptionsResult.ok) {
            setExceptionsData(winRes.exceptionsResult.data);
            setExceptionsError(null);
          } else {
            setExceptionsError({
              code: winRes.exceptionsResult.code,
              message: winRes.exceptionsResult.message,
            });
          }
        }

        if (coordinator.isCurrent(slotTicket)) {
          if (winRes.slotsResult.ok) {
            setSlots(winRes.slotsResult.data);
            setSlotsError(null);
          } else {
            setSlotsError({
              code: winRes.slotsResult.code,
              message: winRes.slotsResult.message,
            });
          }
        }

        router.refresh();
      } catch {
        if (coordinator.isScopeCurrent(scope)) {
          setStaleMessage("Unable to reload doctor schedule right now.");
        }
      }
    });
  };

  const navigateToDoctor = (doctorId: string) => {
    if (doctorId === schedule.clinicDoctorId) return;
    requestNavigation(
      () => {
        router.push(
          buildDashboardHref(`/dashboard/schedules/${doctorId}`, clinicId)
        );
      },
      {
        title: "Unsaved Schedule Changes",
        message: `You have unsaved schedule modifications for ${schedule.professionalName}. Switching doctors now will discard your unsaved edits.`,
      }
    );
  };

  const selectableDoctors = doctors.filter((d) => {
    if (currentRole === "owner" || currentRole === "manager") {
      return true;
    }
    if (currentRole === "receptionist") {
      return d.doctorStatus === "active" && d.memberStatus === "active";
    }
    return d.isOwnProfile && d.doctorStatus === "active";
  });

  const handleWeeklySaved = (
    nextVersion: number,
    nextIntervals: WeeklyIntervalItem[]
  ) => {
    setStaleMessage(null);
    setSchedule((prev) => ({
      ...prev,
      scheduleVersion: nextVersion,
      weeklyIntervals: nextIntervals,
    }));
    void refreshWindowData();
  };

  const handleDateExceptionSaved = (nextVersion: number) => {
    setStaleMessage(null);
    setSchedule((prev) => ({
      ...prev,
      scheduleVersion: nextVersion,
    }));
    void refreshWindowData();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Schedule — ${schedule.professionalName}`}
        subtitle={`${schedule.specialization} in ${clinicName} (${schedule.clinicTimezone})`}
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              label={getClinicDoctorStatusLabel(schedule.doctorStatus)}
              tone={getDoctorTone(schedule.doctorStatus)}
            />
            <Tag className="m-0 rounded-md">
              {schedule.appointmentDuration} min slot
            </Tag>
            <Tag color="teal" className="m-0 rounded-md">
              Rev v{schedule.scheduleVersion}
            </Tag>
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <GuardedLink
              href={buildDashboardHref(
                `/dashboard/doctors/${schedule.clinicDoctorId}`,
                clinicId
              )}
            >
              <Button icon={<MedicineBoxOutlined />}>Doctor Profile</Button>
            </GuardedLink>
            {canConfigureDuration && schedule.doctorStatus !== "inactive" ? (
              <GuardedLink
                href={buildDashboardHref(
                  `/dashboard/doctors/${schedule.clinicDoctorId}/edit`,
                  clinicId
                )}
              >
                <Button icon={<SettingOutlined />}>Edit Slot Duration</Button>
              </GuardedLink>
            ) : null}
          </div>
        }
      />

      {selectableDoctors.length > 0 ? (
        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
            <label
              htmlFor="schedule-doctor-select"
              className="text-sm font-medium text-slate-800"
            >
              Selected Doctor
            </label>
            <Select
              id="schedule-doctor-select"
              value={schedule.clinicDoctorId}
              onChange={navigateToDoctor}
              className="w-full sm:w-72"
              options={selectableDoctors.map((doc) => ({
                value: doc.clinicDoctorId,
                label: `${doc.professionalName} (${getClinicDoctorStatusLabel(doc.doctorStatus)})`,
              }))}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Text type="secondary" className="text-xs">
              Clinic calendar date: <strong>{schedule.clinicToday}</strong>
            </Text>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={isReloading}
              onClick={handleReloadSchedule}
            >
              Refresh
            </Button>
          </div>
        </div>
      ) : null}

      {schedule.doctorStatus !== "active" ? (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          className="rounded-xl"
          title={`Schedule is read-only (${getClinicDoctorStatusLabel(schedule.doctorStatus)})`}
          description="Schedule edits and calculated consultation slots are disabled while this clinic doctor association is suspended or inactive. Historical hours and overrides remain preserved for explicit reactivation."
        />
      ) : !canManage ? (
        <Alert
          type="info"
          showIcon
          icon={<ClockCircleOutlined />}
          className="rounded-xl"
          title="Read-only schedule access"
          description="Only active clinic owners and managers can modify weekly hours or date overrides."
        />
      ) : null}

      {staleMessage ? (
        <Alert
          type="error"
          showIcon
          className="rounded-xl"
          title="Schedule revision conflict detected"
          description={staleMessage}
          action={
            <Button
              size="small"
              type="primary"
              icon={<ReloadOutlined />}
              loading={isReloading}
              onClick={handleReloadSchedule}
            >
              Reload Latest Schedule
            </Button>
          }
        />
      ) : null}

      <Tabs
        defaultActiveKey="weekly"
        items={[
          {
            key: "weekly",
            label: (
              <span className="inline-flex items-center gap-1.5">
                <ClockCircleOutlined />
                <span>
                  Weekly Hours ({schedule.weeklyIntervals.length})
                </span>
              </span>
            ),
            children: (
              <WeeklyAvailabilityEditor
                key={`weekly-${clinicId}-${schedule.clinicDoctorId}-${reloadNonce}`}
                clinicId={clinicId}
                clinicDoctorId={schedule.clinicDoctorId}
                clinicTimezone={schedule.clinicTimezone}
                doctorStatus={schedule.doctorStatus}
                scheduleVersion={schedule.scheduleVersion}
                canManage={canManage}
                initialIntervals={schedule.weeklyIntervals}
                onSaved={handleWeeklySaved}
                onDirtyChange={() => {}}
                onStaleConflict={(msg) => setStaleMessage(msg)}
              />
            ),
          },
          {
            key: "exceptions",
            label: (
              <span className="inline-flex items-center gap-1.5">
                <CalendarOutlined />
                <span>
                  Date Overrides ({exceptionsData.exceptions.length})
                </span>
              </span>
            ),
            children: (
              <DateExceptionsPanel
                key={`exc-${clinicId}-${schedule.clinicDoctorId}-${reloadNonce}`}
                clinicId={clinicId}
                clinicDoctorId={schedule.clinicDoctorId}
                clinicTimezone={schedule.clinicTimezone}
                clinicToday={schedule.clinicToday}
                doctorStatus={schedule.doctorStatus}
                scheduleVersion={schedule.scheduleVersion}
                canManage={canManage}
                weeklyIntervals={schedule.weeklyIntervals}
                exceptionsData={exceptionsData}
                exceptionsError={exceptionsError}
                onSaved={handleDateExceptionSaved}
                onStaleConflict={(msg) => setStaleMessage(msg)}
                onWindowChange={async (start, end) => {
                  await refreshWindowData({
                    excStart: start,
                    excEnd: end,
                  });
                }}
              />
            ),
          },
          {
            key: "slots",
            label: (
              <span className="inline-flex items-center gap-1.5">
                <ClockCircleOutlined />
                <span>Slot Preview ({slots.length})</span>
              </span>
            ),
            children: (
              <SlotPreviewPanel
                key={`slots-${clinicId}-${schedule.clinicDoctorId}-${reloadNonce}`}
                clinicTimezone={schedule.clinicTimezone}
                clinicToday={schedule.clinicToday}
                doctorStatus={schedule.doctorStatus}
                appointmentDuration={schedule.appointmentDuration}
                scheduleVersion={schedule.scheduleVersion}
                slots={slots}
                slotsError={slotsError}
                startDate={slotStartDate}
                endDate={slotEndDate}
                loading={slotsLoading}
                onRangeChange={(nextStart, nextEnd) => {
                  setSlotStartDate(nextStart);
                  setSlotEndDate(nextEnd);
                  void refreshWindowData({
                    sStart: nextStart,
                    sEnd: nextEnd,
                  });
                }}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
