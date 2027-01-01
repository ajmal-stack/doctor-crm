"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  ReloadOutlined,
  UserAddOutlined,
  UserOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Descriptions,
  Radio,
  Select,
  Tag,
  Typography,
} from "antd";
import { QuickWalkInPatientPanel } from "@/components/appointments/quick-walkin-patient-panel";
import {
  EmptyState,
  PageHeader,
  SectionCard,
  StatusBadge,
} from "@/components/dashboard/ui-primitives";
import {
  GuardedLink,
  useUnsavedChangesGuard,
} from "@/components/navigation/unsaved-navigation-guard";
import {
  createAppointmentAction,
  fetchDoctorSlotsForBookingAction,
  type FeeChangedPayload,
  searchPatientsForAppointmentsAction,
} from "@/lib/appointments/actions";
import {
  type BookingSelectionFingerprint,
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatCurrencyAmount,
  MAX_BOOKING_HORIZON_DAYS,
  resolveBookingIdempotencyKey,
  type StaffBookingSource,
} from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import type { ClinicDoctorDirectoryItem } from "@/lib/doctors/data";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import type { ClinicPatientDirectoryRow } from "@/lib/patients/data";
import { createScopedAsyncCoordinator } from "@/lib/schedules/async-guard";
import type { AvailableSlotItem } from "@/lib/schedules/data";
import { addClinicCalendarDays } from "@/lib/schedules/validation";

const { Text } = Typography;

export function AppointmentBookingView({
  clinicId,
  clinicName,
  clinicTimezone,
  clinicCurrency,
  clinicToday,
  doctors,
  initialPatients,
  initialDoctorId = null,
  initialSlots = [],
  initialSlotsError = null,
}: {
  clinicId: string;
  clinicName: string;
  clinicTimezone: string;
  clinicCurrency: string;
  clinicToday: string;
  doctors: ClinicDoctorDirectoryItem[];
  initialPatients: ClinicPatientDirectoryRow[];
  initialDoctorId?: string | null;
  initialSlots?: AvailableSlotItem[];
  initialSlotsError?: { code?: string; message: string } | null;
}) {
  const router = useRouter();
  const coordinatorRef = useRef(
    createScopedAsyncCoordinator(clinicId, initialDoctorId ?? "none")
  );
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [isSubmitting, startSubmitTransition] = useTransition();
  const [isLoadingSlots, setIsLoadingSlots] = useState(false);
  const [isSearchingPatients, setIsSearchingPatients] = useState(false);
  const [bookingCompleted, setBookingCompleted] = useState(false);

  const [patientsList, setPatientsList] =
    useState<ClinicPatientDirectoryRow[]>(initialPatients);
  const [bookingSource, setBookingSource] =
    useState<StaffBookingSource>("staff");
  const [walkInPatientMode, setWalkInPatientMode] = useState<
    "existing" | "new"
  >("existing");
  const [justRegisteredWalkInPatient, setJustRegisteredWalkInPatient] =
    useState<ClinicPatientDirectoryRow | null>(null);
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(
    null
  );

  const [selectedDoctorId, setSelectedDoctorId] = useState<string | null>(
    initialDoctorId && doctors.some((d) => d.clinicDoctorId === initialDoctorId)
      ? initialDoctorId
      : doctors.length === 1
        ? (doctors[0]?.clinicDoctorId ?? null)
        : null
  );

  const [doctorOverrides, setDoctorOverrides] = useState<
    Record<
      string,
      {
        consultationFee: number;
        appointmentDuration: number;
        scheduleVersion: number;
        currency: string;
        isBookable: boolean;
      }
    >
  >({});

  const [selectedDate, setSelectedDate] = useState<string>(clinicToday);
  const [slots, setSlots] = useState<AvailableSlotItem[]>(initialSlots);
  const [selectedSlotStartAt, setSelectedSlotStartAt] = useState<string | null>(
    null
  );
  const [slotsError, setSlotsError] = useState<{
    code?: string;
    message: string;
  } | null>(initialSlotsError);

  const [feedback, setFeedback] = useState<{
    type: "error" | "warning" | "info" | "success";
    code?: string;
    title: string;
    description: string;
    feeChanged?: FeeChangedPayload;
  } | null>(null);
  const [pendingFeeChange, setPendingFeeChange] =
    useState<FeeChangedPayload | null>(null);

  const idempotencyKeyRef = useRef<string | null>(null);
  const selectionFingerprintRef = useRef<BookingSelectionFingerprint | null>(
    null
  );

  const activeDoctor = useMemo(() => {
    const base = doctors.find((d) => d.clinicDoctorId === selectedDoctorId);
    if (!base) {
      return null;
    }
    const ov = doctorOverrides[base.clinicDoctorId];
    return ov
      ? {
          ...base,
          consultationFee: ov.consultationFee,
          appointmentDuration: ov.appointmentDuration,
          scheduleVersion: ov.scheduleVersion,
          currency: ov.currency,
        }
      : base;
  }, [doctorOverrides, doctors, selectedDoctorId]);

  const activePatient = useMemo(
    () => patientsList.find((p) => p.id === selectedPatientId) ?? null,
    [patientsList, selectedPatientId]
  );

  const selectedSlot = useMemo(
    () => slots.find((s) => s.slotStartAt === selectedSlotStartAt) ?? null,
    [selectedSlotStartAt, slots]
  );

  const maxDate = useMemo(
    () => addClinicCalendarDays(clinicToday, MAX_BOOKING_HORIZON_DAYS),
    [clinicToday]
  );

  const isDirty =
    !bookingCompleted &&
    Boolean(selectedPatientId || selectedSlotStartAt || selectedDate !== clinicToday);

  useUnsavedChangesGuard({
    id: `appointment-booking-${clinicId}`,
    isDirty,
    title: "Discard Unconfirmed Appointment Draft?",
    message:
      "You have started selecting an appointment in this clinic. Leaving this page will discard your current draft.",
    onDiscard: () => {
      idempotencyKeyRef.current = null;
      selectionFingerprintRef.current = null;
    },
  });

  useEffect(() => {
    const coordinator = coordinatorRef.current;
    return () => {
      coordinator.dispose();
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const loadSlotsForSelection = useCallback(
    (docId: string, dateIso: string, preserveSelection = false) => {
      if (dateIso < clinicToday || dateIso > maxDate) {
        setSlots([]);
        setSelectedSlotStartAt(null);
        setSlotsError({
          code: "VALIDATION_ERROR",
          message: `Appointments can only be scheduled between ${clinicToday} and ${maxDate}.`,
        });
        return;
      }

      const ticket = coordinatorRef.current.begin("slots");
      setIsLoadingSlots(true);
      setSlotsError(null);
      if (!preserveSelection) {
        setSelectedSlotStartAt(null);
      }

      void fetchDoctorSlotsForBookingAction({
        clinicId,
        clinicDoctorId: docId,
        startDate: dateIso,
        endDate: dateIso,
      })
        .then((res) => {
          if (!coordinatorRef.current.isCurrent(ticket)) {
            return;
          }
          setIsLoadingSlots(false);
          if (!res.ok || !res.data) {
            setSlots([]);
            setSelectedSlotStartAt(null);
            setSlotsError({
              code: res.code,
              message:
                res.message ?? "Unable to load available consultation slots.",
            });
            return;
          }

          const nextInfo = res.data.doctorInfo;
          setDoctorOverrides((prev) => ({
            ...prev,
            [docId]: {
              consultationFee: nextInfo.consultationFee,
              appointmentDuration: nextInfo.appointmentDuration,
              scheduleVersion: nextInfo.scheduleVersion,
              currency: nextInfo.currency,
              isBookable: nextInfo.isBookable,
            },
          }));

          if (!nextInfo.isBookable) {
            setSlots([]);
            setSelectedSlotStartAt(null);
            setSlotsError({
              code: "DOCTOR_UNAVAILABLE",
              message:
                "This doctor association is no longer active for appointment booking.",
            });
            return;
          }

          setSlots(res.data.slots);
          if (preserveSelection && selectedSlotStartAt) {
            const stillOpen = res.data.slots.some(
              (s) => s.slotStartAt === selectedSlotStartAt
            );
            if (!stillOpen) {
              setSelectedSlotStartAt(null);
            }
          }
        })
        .catch(() => {
          if (!coordinatorRef.current.isCurrent(ticket)) {
            return;
          }
          setIsLoadingSlots(false);
          setSlots([]);
          setSelectedSlotStartAt(null);
          setSlotsError({
            code: "FAILED",
            message: "Unable to load available consultation slots right now.",
          });
        });
    },
    [clinicId, clinicToday, maxDate, selectedSlotStartAt]
  );

  const handleDoctorSelectionChange = (nextDoctorId: string) => {
    setSelectedDoctorId(nextDoctorId);
    setFeedback(null);
    setPendingFeeChange(null);
    coordinatorRef.current.setScope(clinicId, nextDoctorId);
    if (selectedDate) {
      loadSlotsForSelection(nextDoctorId, selectedDate);
    } else {
      setSlots([]);
      setSelectedSlotStartAt(null);
      setSlotsError(null);
    }
  };

  const handleDateSelectionChange = (nextDate: string) => {
    setSelectedDate(nextDate);
    setFeedback(null);
    setPendingFeeChange(null);
    if (selectedDoctorId) {
      coordinatorRef.current.setScope(clinicId, selectedDoctorId);
      loadSlotsForSelection(selectedDoctorId, nextDate);
    } else {
      setSlots([]);
      setSelectedSlotStartAt(null);
      setSlotsError(null);
    }
  };

  const handlePatientSearch = useCallback(
    (rawSearch: string) => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      const trimmed = rawSearch.trim();
      debounceTimerRef.current = setTimeout(() => {
        const ticket = coordinatorRef.current.begin("patient-search");
        setIsSearchingPatients(true);
        void searchPatientsForAppointmentsAction({
          clinicId,
          search: trimmed,
          statusFilter: "active",
        }).then((res) => {
          if (!coordinatorRef.current.isCurrent(ticket)) {
            return;
          }
          setIsSearchingPatients(false);
          if (res.ok && res.data) {
            setPatientsList((prev) => {
              const merged = new Map<string, ClinicPatientDirectoryRow>();
              const active = prev.find((p) => p.id === selectedPatientId);
              if (active) {
                merged.set(active.id, active);
              }
              for (const row of res.data!.rows) {
                merged.set(row.id, row);
              }
              return Array.from(merged.values());
            });
          }
        });
      }, 220);
    },
    [clinicId, selectedPatientId]
  );

  const submitBooking = (options?: {
    overrideFee?: number;
    overrideScheduleVersion?: number;
    forceRotateKey?: boolean;
  }) => {
    if (!selectedPatientId || !activeDoctor || !selectedSlot) {
      setFeedback({
        type: "error",
        title: "Incomplete Appointment Selection",
        description:
          "Please select an active patient, an active clinic doctor, a valid date, and an open time slot before confirming.",
      });
      return;
    }

    const expectedVersion =
      options?.overrideScheduleVersion ?? activeDoctor.scheduleVersion;
    const expectedFee = options?.overrideFee ?? activeDoctor.consultationFee;

    const fingerprint: BookingSelectionFingerprint = {
      clinicId,
      patientId: selectedPatientId,
      clinicDoctorId: activeDoctor.clinicDoctorId,
      startAt: selectedSlot.slotStartAt,
      expectedScheduleVersion: expectedVersion,
      expectedConsultationFee: expectedFee,
      bookingSource,
    };

    const nextKey = resolveBookingIdempotencyKey({
      previousKey: idempotencyKeyRef.current,
      previousSelection: selectionFingerprintRef.current,
      nextSelection: fingerprint,
      forceRotate: options?.forceRotateKey,
      generateKey: () => crypto.randomUUID(),
    });

    idempotencyKeyRef.current = nextKey;
    selectionFingerprintRef.current = fingerprint;
    setFeedback(null);
    setPendingFeeChange(null);

    startSubmitTransition(async () => {
      try {
        const result = await createAppointmentAction({
          clinicId,
          patientId: selectedPatientId,
          clinicDoctorId: activeDoctor.clinicDoctorId,
          startAt: selectedSlot.slotStartAt,
          expectedScheduleVersion: expectedVersion,
          idempotencyKey: nextKey,
          expectedConsultationFee: expectedFee,
          bookingSource,
        });

        if (!result.ok || !result.data) {
          if (result.code === "FEE_CHANGED" && result.feeChanged) {
            const feeInfo = result.feeChanged;
            setPendingFeeChange(feeInfo);
            setFeedback({
              type: "warning",
              code: "FEE_CHANGED",
              title: "Consultation Fee Updated — Confirmation Required",
              description:
                result.message ??
                `Consultation fee updated to ${formatCurrencyAmount(feeInfo.currentFee, feeInfo.currency)}. Confirm if you wish to proceed at this updated fee.`,
              feeChanged: feeInfo,
            });
            return;
          }

          if (
            result.code === "SLOT_UNAVAILABLE" ||
            result.code === "STALE_WRITE" ||
            result.code === "CONCURRENCY_CONFLICT"
          ) {
            idempotencyKeyRef.current = null;
            selectionFingerprintRef.current = null;
            setSelectedSlotStartAt(null);
            loadSlotsForSelection(activeDoctor.clinicDoctorId, selectedDate);
            setFeedback({
              type: "error",
              code: result.code,
              title:
                result.code === "STALE_WRITE"
                  ? "Doctor Schedule Updated"
                  : "Selected Slot Unavailable",
              description:
                result.message ??
                "Available slots were refreshed. Your selected patient and doctor were kept—please select another open slot.",
            });
            return;
          }

          if (
            result.code === "PATIENT_CONFLICT" ||
            result.code === "INVALID_STATE" ||
            result.code === "DOCTOR_UNAVAILABLE" ||
            result.code === "IDEMPOTENCY_CONFLICT"
          ) {
            idempotencyKeyRef.current = null;
            selectionFingerprintRef.current = null;
          }

          setFeedback({
            type: result.code === "RATE_LIMITED" ? "warning" : "error",
            code: result.code,
            title:
              result.code === "RATE_LIMITED"
                ? "Booking Rate Limit Reached"
                : result.code === "PATIENT_CONFLICT"
                  ? "Patient Scheduling Conflict"
                  : "Unable to Confirm Appointment",
            description:
              result.message ??
              "Could not schedule the selected appointment. Please verify details and try again.",
          });
          return;
        }

        setBookingCompleted(true);
        idempotencyKeyRef.current = null;
        selectionFingerprintRef.current = null;

        router.push(
          buildDashboardHref(
            `/dashboard/appointments/${result.data.id}`,
            clinicId
          )
        );
        router.refresh();
      } catch {
        // Preserve idempotencyKeyRef on ambiguous transport failure so retry stays safe
        setFeedback({
          type: "error",
          title: "Network Error During Confirmation",
          description:
            "The confirmation request could not be completed due to a network interruption. Click Confirm Appointment again to safely retry without duplicate booking.",
        });
      }
    });
  };

  if (doctors.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Book Appointment"
          subtitle={`Schedule a staff-assisted consultation at ${clinicName}.`}
          actions={
            <GuardedLink
              href={buildDashboardHref("/dashboard/appointments", clinicId)}
            >
              <Button icon={<ArrowLeftOutlined />}>Back to Appointments</Button>
            </GuardedLink>
          }
        />
        <SectionCard title="No Active Clinic Doctors Available">
          <EmptyState
            title="Activate or associate a clinic doctor first"
            description="Appointments require an active clinic doctor with configured consultation hours."
            action={
              <GuardedLink
                href={buildDashboardHref("/dashboard/doctors", clinicId)}
              >
                <Button type="primary">Open Doctors Directory</Button>
              </GuardedLink>
            }
          />
        </SectionCard>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Book Appointment"
        subtitle={`Create a confirmed staff-booked visit for ${clinicName} (${clinicTimezone}).`}
        actions={
          <GuardedLink
            href={buildDashboardHref("/dashboard/appointments", clinicId)}
          >
            <Button icon={<ArrowLeftOutlined />}>Back to Appointments</Button>
          </GuardedLink>
        }
      />

      {feedback ? (
        <Alert
          type={feedback.type}
          showIcon
          icon={
            feedback.type === "warning" ? (
              <WarningOutlined />
            ) : feedback.type === "success" ? (
              <CheckCircleOutlined />
            ) : undefined
          }
          title={feedback.title}
          description={
            <div className="space-y-3">
              <p className="m-0">{feedback.description}</p>
              {feedback.code === "FEE_CHANGED" && feedback.feeChanged ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="primary"
                    loading={isSubmitting}
                    onClick={() => {
                      const accepted = feedback.feeChanged!;
                      setDoctorOverrides((prev) => ({
                        ...prev,
                        [activeDoctor!.clinicDoctorId]: {
                          consultationFee: accepted.currentFee,
                          appointmentDuration:
                            accepted.appointmentDurationMinutes,
                          scheduleVersion: accepted.scheduleVersion,
                          currency: accepted.currency,
                          isBookable: true,
                        },
                      }));
                      submitBooking({
                        overrideFee: accepted.currentFee,
                        overrideScheduleVersion: accepted.scheduleVersion,
                        forceRotateKey: true,
                      });
                    }}
                  >
                    Accept Updated Fee (
                    {formatCurrencyAmount(
                      feedback.feeChanged.currentFee,
                      feedback.feeChanged.currency
                    )}
                    ) & Confirm
                  </Button>
                </div>
              ) : null}
            </div>
          }
          className="rounded-lg"
        />
      ) : null}

      <div className="grid min-w-0 gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <SectionCard
            title="Booking Channel"
            description="Choose whether this appointment is scheduled from the front desk or as an in-clinic walk-in visit."
          >
            <Radio.Group
              value={bookingSource}
              disabled={isSubmitting}
              onChange={(e) => {
                const next = e.target.value as StaffBookingSource;
                setBookingSource(next);
                if (next === "staff") {
                  setWalkInPatientMode("existing");
                }
                setFeedback(null);
                setPendingFeeChange(null);
              }}
              optionType="button"
              buttonStyle="solid"
              options={[
                { label: "Staff Desk Appointment", value: "staff" },
                { label: "Walk-In Visit", value: "walk_in" },
              ]}
            />
          </SectionCard>

          <SectionCard
            title="1. Select Patient"
            description="Search existing active patients by full name, PAT code, or phone number."
            extra={
              bookingSource === "walk_in" ? (
                <Radio.Group
                  size="small"
                  value={walkInPatientMode}
                  disabled={isSubmitting}
                  onChange={(e) =>
                    setWalkInPatientMode(e.target.value as "existing" | "new")
                  }
                  optionType="button"
                  options={[
                    { label: "Existing Patient", value: "existing" },
                    { label: "New Walk-In Patient", value: "new" },
                  ]}
                />
              ) : (
                <GuardedLink
                  href={buildDashboardHref("/dashboard/patients/new", clinicId)}
                >
                  <Button size="small" icon={<UserAddOutlined />}>
                    Register Patient
                  </Button>
                </GuardedLink>
              )
            }
          >
            <div className="min-w-0 space-y-3">
              {justRegisteredWalkInPatient ? (
                <Alert
                  type="info"
                  showIcon
                  title={`Walk-In Patient Saved: ${justRegisteredWalkInPatient.fullName} (${justRegisteredWalkInPatient.patientCode})`}
                  description="This clinic patient record is already committed and remains selected if you need to pick another time slot."
                  className="rounded-md"
                />
              ) : null}

              {bookingSource === "walk_in" && walkInPatientMode === "new" ? (
                <QuickWalkInPatientPanel
                  clinicId={clinicId}
                  clinicTimezone={clinicTimezone}
                  disabled={isSubmitting}
                  onPatientRegistered={(newPt) => {
                    setPatientsList((prev) => [
                      newPt,
                      ...prev.filter((p) => p.id !== newPt.id),
                    ]);
                    setSelectedPatientId(newPt.id);
                    setJustRegisteredWalkInPatient(newPt);
                    setWalkInPatientMode("existing");
                    setFeedback(null);
                    setPendingFeeChange(null);
                  }}
                  onUseExistingPatient={(existingPt) => {
                    setPatientsList((prev) => [
                      existingPt,
                      ...prev.filter((p) => p.id !== existingPt.id),
                    ]);
                    setSelectedPatientId(existingPt.id);
                    setWalkInPatientMode("existing");
                    setFeedback(null);
                  }}
                />
              ) : (
                <div className="min-w-0 space-y-2">
                  <label
                    htmlFor="booking-patient-select"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Active Clinic Patient{" "}
                    <span className="text-red-600">*</span>
                  </label>
                  <Select
                    id="booking-patient-select"
                    aria-label="Select patient for appointment"
                    showSearch
                    filterOption={false}
                    placeholder="Search name, PAT code, or phone..."
                    value={selectedPatientId}
                    onSearch={handlePatientSearch}
                    onChange={(val) => {
                      setSelectedPatientId(val);
                      setFeedback(null);
                      setPendingFeeChange(null);
                    }}
                    loading={isSearchingPatients}
                    disabled={isSubmitting}
                    className="w-full max-w-full"
                    size="large"
                    options={patientsList.map((pt) => ({
                      value: pt.id,
                      label: `${pt.fullName} · ${pt.patientCode}${
                        pt.phone
                          ? ` · ${formatIndianPhoneForDisplay(pt.phone)}`
                          : ""
                      }`,
                    }))}
                    notFoundContent={
                      isSearchingPatients
                        ? "Searching active clinic patients..."
                        : "No matching active patients found"
                    }
                  />
                </div>
              )}
            </div>
          </SectionCard>

          <SectionCard
            title="2. Select Doctor & Consultation Date"
            description="Available slots exclude doctor leave dates, past times, and existing booked appointments."
          >
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <label
                  htmlFor="booking-doctor-select"
                  className="block text-xs font-medium text-slate-700"
                >
                  Clinic Doctor <span className="text-red-600">*</span>
                </label>
                <Select
                  id="booking-doctor-select"
                  aria-label="Select clinic doctor"
                  placeholder="Select a clinic doctor"
                  className="w-full max-w-full"
                  size="large"
                  value={selectedDoctorId}
                  onChange={handleDoctorSelectionChange}
                  disabled={isSubmitting}
                  options={doctors.map((d) => ({
                    value: d.clinicDoctorId,
                    label: `${d.professionalName} — ${d.specialization} (${formatCurrencyAmount(d.consultationFee, d.currency)})`,
                  }))}
                />
              </div>

              <div className="min-w-0 space-y-1.5">
                <label
                  htmlFor="booking-date-input"
                  className="block text-xs font-medium text-slate-700"
                >
                  Appointment Date ({clinicTimezone}){" "}
                  <span className="text-red-600">*</span>
                </label>
                <input
                  id="booking-date-input"
                  type="date"
                  value={selectedDate}
                  min={clinicToday}
                  max={maxDate}
                  onChange={(e) => {
                    if (e.target.value) {
                      handleDateSelectionChange(e.target.value);
                    }
                  }}
                  disabled={isSubmitting}
                  className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
                />
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                size="small"
                type={selectedDate === clinicToday ? "primary" : "default"}
                onClick={() => handleDateSelectionChange(clinicToday)}
                disabled={isSubmitting}
              >
                Today ({clinicToday})
              </Button>
              <Button
                size="small"
                type={
                  selectedDate === addClinicCalendarDays(clinicToday, 1)
                    ? "primary"
                    : "default"
                }
                onClick={() =>
                  handleDateSelectionChange(
                    addClinicCalendarDays(clinicToday, 1)
                  )
                }
                disabled={isSubmitting}
              >
                Tomorrow
              </Button>
              {activeDoctor ? (
                <>
                  {bookingSource === "walk_in" ? (
                    <Button
                      size="small"
                      disabled={isSubmitting || isLoadingSlots}
                      onClick={() => {
                        setSelectedDate(clinicToday);
                        setFeedback(null);
                        setPendingFeeChange(null);
                        const ticket = coordinatorRef.current.begin("slots");
                        setIsLoadingSlots(true);
                        setSlotsError(null);
                        void fetchDoctorSlotsForBookingAction({
                          clinicId,
                          clinicDoctorId: activeDoctor.clinicDoctorId,
                          startDate: clinicToday,
                          endDate: clinicToday,
                        }).then((res) => {
                          if (!coordinatorRef.current.isCurrent(ticket)) {
                            return;
                          }
                          setIsLoadingSlots(false);
                          if (!res.ok || !res.data) {
                            setSlots([]);
                            setSelectedSlotStartAt(null);
                            setSlotsError({
                              code: res.code,
                              message:
                                res.message ??
                                "Unable to load today's open consultation slots.",
                            });
                            return;
                          }
                          const nextInfo = res.data.doctorInfo;
                          setDoctorOverrides((prev) => ({
                            ...prev,
                            [activeDoctor.clinicDoctorId]: {
                              consultationFee: nextInfo.consultationFee,
                              appointmentDuration: nextInfo.appointmentDuration,
                              scheduleVersion: nextInfo.scheduleVersion,
                              currency: nextInfo.currency,
                              isBookable: nextInfo.isBookable,
                            },
                          }));
                          if (!nextInfo.isBookable) {
                            setSlots([]);
                            setSelectedSlotStartAt(null);
                            setSlotsError({
                              code: "DOCTOR_UNAVAILABLE",
                              message:
                                "This doctor association is no longer active for appointment booking.",
                            });
                            return;
                          }
                          setSlots(res.data.slots);
                          const earliest = res.data.slots[0] ?? null;
                          setSelectedSlotStartAt(
                            earliest ? earliest.slotStartAt : null
                          );
                          if (!earliest) {
                            setFeedback({
                              type: "info",
                              title: "No Open Slots Remaining Today",
                              description:
                                "No open slots remain for today under this doctor's schedule. Select tomorrow or another available date.",
                            });
                          }
                        });
                      }}
                    >
                      Next Open Slot Today
                    </Button>
                  ) : null}
                  <Button
                    size="small"
                    icon={<ReloadOutlined />}
                    onClick={() =>
                      loadSlotsForSelection(
                        activeDoctor.clinicDoctorId,
                        selectedDate,
                        true
                      )
                    }
                    loading={isLoadingSlots}
                    disabled={isSubmitting}
                  >
                    Refresh Open Slots
                  </Button>
                </>
              ) : null}
            </div>
          </SectionCard>

          <SectionCard
            title="3. Select Available Consultation Slot"
            description={
              activeDoctor
                ? `Open ${activeDoctor.appointmentDuration}-minute slots for ${activeDoctor.professionalName} on ${formatClinicDateLabel(selectedDate, clinicTimezone)}.`
                : "Select a doctor and date first."
            }
          >
            {slotsError ? (
              <Alert
                type={slotsError.code === "RATE_LIMITED" ? "warning" : "error"}
                showIcon
                title={slotsError.message}
                className="rounded-lg"
              />
            ) : !activeDoctor ? (
              <EmptyState
                title="Select a clinic doctor"
                description="Choose an active doctor above to view open time slots."
              />
            ) : isLoadingSlots ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-8 text-center text-sm text-slate-600">
                Loading open slots from live clinic schedule...
              </div>
            ) : slots.length === 0 ? (
              <EmptyState
                title="No available slots on this date"
                description="All shifts may be booked, already passed in clinic local time, on leave, or unscheduled on this weekday. Try another date or doctor."
              />
            ) : (
              <div
                role="radiogroup"
                aria-label="Available appointment slots"
                className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4"
              >
                {slots.map((slot) => {
                  const isSelected = slot.slotStartAt === selectedSlotStartAt;
                  return (
                    <button
                      key={slot.slotStartAt}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      disabled={isSubmitting}
                      onClick={() => {
                        setSelectedSlotStartAt(slot.slotStartAt);
                        setFeedback(null);
                        setPendingFeeChange(null);
                      }}
                      className={`flex min-h-[52px] flex-col items-start justify-center rounded-lg border px-3 py-2 text-left transition focus:outline-none focus:ring-2 focus:ring-teal-700 ${
                        isSelected
                          ? "border-teal-700 bg-teal-50 text-teal-950 shadow-xs"
                          : "border-slate-200 bg-white text-slate-900 hover:border-teal-500 hover:bg-slate-50"
                      }`}
                    >
                      <span className="text-sm font-semibold">
                        {slot.startLocalTime} – {slot.endLocalTime}
                      </span>
                      <span className="text-[11px] text-slate-600">
                        {slot.scheduleSource === "custom_window"
                          ? "Override"
                          : "Weekly"}{" "}
                        · {slot.durationMinutes}m
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </SectionCard>
        </div>

        <div className="min-w-0 space-y-6">
          <SectionCard
            title="Booking Summary"
            description="Review before transactional confirmation."
            extra={<StatusBadge label="Draft" tone="info" />}
          >
            <div className="min-w-0 space-y-4">
              <div className="min-w-0 overflow-x-auto">
                <Descriptions column={1} size="small" bordered>
                <Descriptions.Item label="Channel">
                  <Tag
                    color={bookingSource === "walk_in" ? "blue" : "default"}
                    className="m-0"
                  >
                    {bookingSource === "walk_in" ? "Walk-In" : "Staff Desk"}
                  </Tag>
                </Descriptions.Item>
                <Descriptions.Item label="Clinic">
                  {clinicName} ({clinicTimezone})
                </Descriptions.Item>
                <Descriptions.Item label="Patient">
                  {activePatient ? (
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-1.5 font-medium text-slate-900">
                        <UserOutlined className="text-teal-700" />
                        <span>{activePatient.fullName}</span>
                      </div>
                      <div className="text-xs text-slate-500">
                        {activePatient.patientCode}
                      </div>
                    </div>
                  ) : (
                    <Text type="secondary">Not selected</Text>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="Doctor">
                  {activeDoctor ? (
                    <div className="space-y-0.5">
                      <div className="font-medium text-slate-900">
                        {activeDoctor.professionalName}
                      </div>
                      <div className="text-xs text-slate-500">
                        {activeDoctor.specialization} · Rev{" "}
                        {activeDoctor.scheduleVersion}
                      </div>
                    </div>
                  ) : (
                    <Text type="secondary">Not selected</Text>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="Date & Slot">
                  {selectedSlot ? (
                    <div className="space-y-0.5">
                      <div className="font-medium text-slate-900">
                        {formatClinicDateLabel(
                          selectedSlot.slotDate,
                          clinicTimezone
                        )}
                      </div>
                      <div className="text-xs text-teal-800 font-semibold">
                        {formatClinicTimeRange(
                          selectedSlot.slotStartAt,
                          selectedSlot.slotEndAt,
                          clinicTimezone
                        )}
                      </div>
                    </div>
                  ) : (
                    <Text type="secondary">Select a time slot</Text>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="Consultation Fee">
                  {activeDoctor ? (
                    <span className="font-semibold text-slate-900">
                      {formatCurrencyAmount(
                        activeDoctor.consultationFee,
                        activeDoctor.currency || clinicCurrency
                      )}{" "}
                      <Tag className="m-0 text-[11px]">
                        {activeDoctor.appointmentDuration} min
                      </Tag>
                    </span>
                  ) : (
                    <Text type="secondary">—</Text>
                  )}
                </Descriptions.Item>
              </Descriptions>
              </div>

              <Alert
                type="info"
                showIcon
                className="rounded-lg"
                title="Live Verification on Confirm"
                description="Displayed fee and slot availability are informational previews until PostgreSQL confirms and locks the appointment snapshot."
              />

              <Button
                type="primary"
                size="large"
                block
                icon={<CheckCircleOutlined />}
                loading={isSubmitting}
                disabled={
                  !selectedPatientId ||
                  !activeDoctor ||
                  !selectedSlot ||
                  Boolean(pendingFeeChange)
                }
                onClick={() => submitBooking()}
              >
                Confirm Appointment
              </Button>
            </div>
          </SectionCard>
        </div>
      </div>
    </div>
  );
}
