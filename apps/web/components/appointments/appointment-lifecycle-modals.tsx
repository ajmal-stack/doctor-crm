"use client";

import React, { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  CalendarOutlined,
  ExclamationCircleOutlined,
  ReloadOutlined,
  SwapOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Checkbox,
  Modal,
  Select,
  Tag,
} from "antd";
import {
  type AppointmentMutationResultPayload,
  cancelAppointmentAction,
  fetchRescheduleSlotsAction,
  rescheduleAppointmentAction,
  type FeeChangedPayload,
} from "@/lib/appointments/actions";
import type { RescheduleAvailableSlotItem } from "@/lib/appointments/data";
import {
  type AppointmentChangeReasonCode,
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatCurrencyAmount,
  MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS,
  PATIENT_SELF_SERVICE_REASON_OPTIONS,
  resolveAppointmentMutationIdempotencyKey,
  STAFF_CANCELLATION_REASON_OPTIONS,
  STAFF_RESCHEDULE_REASON_OPTIONS,
} from "@/lib/appointments/validation";
import {
  cancelMyOnlineAppointmentAction,
  fetchMyOnlineRescheduleSlotsAction,
  rescheduleMyOnlineAppointmentAction,
} from "@/lib/online-booking/actions";
import { createScopedAsyncCoordinator } from "@/lib/schedules/async-guard";

export interface LifecycleModalAppointmentTarget {
  id: string;
  appointmentCode: string;
  patientFullName: string;
  doctorProfessionalName: string;
  appointmentDate: string;
  startAt: string;
  endAt: string;
  appointmentDurationMinutes: number;
  consultationFee: number;
  currency: string;
  timezone: string;
  scheduleVersion: number;
  version: number;
  rescheduleCount: number;
  patientRescheduleCount: number;
}

function addDaysIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, (d ?? 1) + days));
  return dt.toISOString().slice(0, 10);
}

export function AppointmentCancelModal(props: {
  open: boolean;
  onClose: () => void;
  mode: "staff" | "patient";
  clinicId: string;
  clinicSlug?: string | null;
  appointment: LifecycleModalAppointmentTarget;
  onSuccess: (result: AppointmentMutationResultPayload) => void;
  onReauthRequired?: () => void;
}) {
  if (!props.open) {
    return null;
  }
  return (
    <AppointmentCancelModalInner
      key={`${props.clinicId}:${props.appointment.id}:${props.appointment.version}:${props.mode}`}
      onClose={props.onClose}
      mode={props.mode}
      clinicId={props.clinicId}
      clinicSlug={props.clinicSlug}
      appointment={props.appointment}
      onSuccess={props.onSuccess}
      onReauthRequired={props.onReauthRequired}
    />
  );
}

function AppointmentCancelModalInner({
  onClose,
  mode,
  clinicId,
  clinicSlug,
  appointment,
  onSuccess,
  onReauthRequired,
}: {
  onClose: () => void;
  mode: "staff" | "patient";
  clinicId: string;
  clinicSlug?: string | null;
  appointment: LifecycleModalAppointmentTarget;
  onSuccess: (result: AppointmentMutationResultPayload) => void;
  onReauthRequired?: () => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const reasonOptions =
    mode === "patient"
      ? PATIENT_SELF_SERVICE_REASON_OPTIONS
      : STAFF_CANCELLATION_REASON_OPTIONS;
  const [reasonCode, setReasonCode] = useState<AppointmentChangeReasonCode>(
    reasonOptions[0]?.value ?? "patient_request"
  );
  const [feedback, setFeedback] = useState<{
    type: "error" | "warning";
    code?: string;
    text: string;
  } | null>(null);

  const idemRef = useRef<{ key: string | null; signature: string | null }>({
    key: null,
    signature: null,
  });

  const handleConfirm = () => {
    setFeedback(null);
    const resolved = resolveAppointmentMutationIdempotencyKey({
      currentKey: idemRef.current.key,
      previousSignature: idemRef.current.signature,
      next: {
        operationType: "cancel",
        clinicId,
        appointmentId: appointment.id,
        expectedVersion: appointment.version,
        reasonCode,
      },
    });
    idemRef.current = resolved;

    startTransition(async () => {
      try {
        const res =
          mode === "patient"
            ? await cancelMyOnlineAppointmentAction({
                clinicId,
                clinicSlug,
                appointmentId: appointment.id,
                reasonCode,
                expectedVersion: appointment.version,
                idempotencyKey: resolved.key,
              })
            : await cancelAppointmentAction({
                clinicId,
                appointmentId: appointment.id,
                reasonCode,
                expectedVersion: appointment.version,
                idempotencyKey: resolved.key,
              });

        if (!res.ok) {
          if (res.code === "REAUTH_REQUIRED") {
            onReauthRequired?.();
            setFeedback({
              type: "warning",
              code: res.code,
              text:
                res.message ??
                "Please verify a fresh 6-digit email code before cancelling.",
            });
            return;
          }
          setFeedback({
            type:
              res.code === "RATE_LIMITED" || res.code === "STALE_WRITE"
                ? "warning"
                : "error",
            code: res.code,
            text: res.message ?? "Unable to cancel this appointment.",
          });
          return;
        }

        if (res.data) {
          onSuccess(res.data);
          onClose();
        }
      } catch {
        // Keep idemRef.current intact so retrying unchanged selection safely hits server idempotency
        setFeedback({
          type: "warning",
          code: "NETWORK_ERROR",
          text: "Connection was interrupted before cancellation confirmation arrived. Keep the same reason and click Confirm Cancellation again to retry safely without duplicating, or click Refresh to check current status.",
        });
      }
    });
  };

  return (
    <Modal
      open
      onCancel={onClose}
      title={
        <span className="flex items-center gap-2 text-red-700">
          <ExclamationCircleOutlined />
          Cancel Appointment ({appointment.appointmentCode})
        </span>
      }
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose} disabled={isPending}>
            Keep Appointment
          </Button>
          <Button
            type="primary"
            danger
            loading={isPending}
            onClick={handleConfirm}
          >
            Confirm Cancellation
          </Button>
        </div>
      }
      destroyOnHidden
    >
      <div className="space-y-4 pt-2">
        <Alert
          type="warning"
          showIcon
          title="Cancellation releases the slot immediately"
          description="Cancelled appointments remain preserved in audit history and cannot be reactivated. A fresh booking is required if the consultation is needed later."
          className="rounded-lg"
        />

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 space-y-1">
          <div className="font-semibold text-slate-900">
            {appointment.doctorProfessionalName} · {appointment.patientFullName}
          </div>
          <div>
            {formatClinicDateLabel(
              appointment.appointmentDate,
              appointment.timezone
            )}{" "}
            ·{" "}
            {formatClinicTimeRange(
              appointment.startAt,
              appointment.endAt,
              appointment.timezone
            )}
          </div>
          <div className="text-slate-500">
            Duration {appointment.appointmentDurationMinutes} min · Fee snapshot{" "}
            {formatCurrencyAmount(appointment.consultationFee, appointment.currency)} · v
            {appointment.version}
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor={`cancel-reason-${appointment.id}`}
            className="block text-xs font-medium text-slate-700"
          >
            Cancellation Reason
          </label>
          <Select
            id={`cancel-reason-${appointment.id}`}
            className="w-full"
            size="large"
            value={reasonCode}
            disabled={isPending}
            onChange={(val) => setReasonCode(val as AppointmentChangeReasonCode)}
            options={reasonOptions.map((opt) => ({
              value: opt.value,
              label: opt.label,
            }))}
          />
        </div>

        {feedback ? (
          <Alert
            type={feedback.type}
            showIcon
            title={feedback.text}
            action={
              feedback.code === "STALE_WRITE" ||
              feedback.code === "INVALID_STATE" ||
              feedback.code === "NETWORK_ERROR" ? (
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={() => {
                    router.refresh();
                    onClose();
                  }}
                >
                  Refresh
                </Button>
              ) : undefined
            }
            className="rounded-lg"
          />
        ) : null}
      </div>
    </Modal>
  );
}

export function AppointmentRescheduleModal(props: {
  open: boolean;
  onClose: () => void;
  mode: "staff" | "patient";
  clinicId: string;
  clinicSlug?: string | null;
  clinicToday: string;
  maxAdvanceDays: number;
  appointment: LifecycleModalAppointmentTarget;
  onSuccess: (result: AppointmentMutationResultPayload) => void;
  onReauthRequired?: () => void;
}) {
  if (!props.open) {
    return null;
  }
  return (
    <AppointmentRescheduleModalInner
      key={`${props.clinicId}:${props.appointment.id}:${props.appointment.version}:${props.mode}`}
      onClose={props.onClose}
      mode={props.mode}
      clinicId={props.clinicId}
      clinicSlug={props.clinicSlug}
      clinicToday={props.clinicToday}
      maxAdvanceDays={props.maxAdvanceDays}
      appointment={props.appointment}
      onSuccess={props.onSuccess}
      onReauthRequired={props.onReauthRequired}
    />
  );
}

function AppointmentRescheduleModalInner({
  onClose,
  mode,
  clinicId,
  clinicSlug,
  clinicToday,
  maxAdvanceDays,
  appointment,
  onSuccess,
  onReauthRequired,
}: {
  onClose: () => void;
  mode: "staff" | "patient";
  clinicId: string;
  clinicSlug?: string | null;
  clinicToday: string;
  maxAdvanceDays: number;
  appointment: LifecycleModalAppointmentTarget;
  onSuccess: (result: AppointmentMutationResultPayload) => void;
  onReauthRequired?: () => void;
}) {
  const router = useRouter();
  const [isLoadingSlots, setIsLoadingSlots] = useState(true);
  const [isSubmitting, startSubmitTransition] = useTransition();

  const effectiveMaxDays = Math.min(
    Math.max(1, maxAdvanceDays),
    mode === "patient" ? 30 : 90
  );
  const maxAllowedDate = addDaysIsoDate(clinicToday, effectiveMaxDays);
  const initialStart =
    appointment.appointmentDate >= clinicToday &&
    appointment.appointmentDate <= maxAllowedDate
      ? appointment.appointmentDate
      : clinicToday;

  const [windowStart, setWindowStart] = useState(initialStart);
  const [slots, setSlots] = useState<RescheduleAvailableSlotItem[]>([]);
  const [selectedSlot, setSelectedSlot] =
    useState<RescheduleAvailableSlotItem | null>(null);
  const [updatedTerms, setUpdatedTerms] = useState<FeeChangedPayload | null>(
    null
  );
  const [termsAcknowledged, setTermsAcknowledged] = useState(false);

  const reasonOptions =
    mode === "patient"
      ? PATIENT_SELF_SERVICE_REASON_OPTIONS
      : STAFF_RESCHEDULE_REASON_OPTIONS;
  const [reasonCode, setReasonCode] = useState<AppointmentChangeReasonCode>(
    reasonOptions[0]?.value ?? "patient_request"
  );

  const [slotError, setSlotError] = useState<string | null>(null);
  const [submitFeedback, setSubmitFeedback] = useState<{
    type: "error" | "warning";
    code?: string;
    text: string;
  } | null>(null);

  const coordinatorRef = useRef(
    createScopedAsyncCoordinator(clinicId, appointment.id)
  );
  const idemRef = useRef<{ key: string | null; signature: string | null }>({
    key: null,
    signature: null,
  });

  const fetchWindowSlots = async (start: string) => {
    const clampedStart = start < clinicToday ? clinicToday : start;
    const windowDays = Math.min(6, MAX_APPOINTMENT_DIRECTORY_RANGE_DAYS - 1);
    const rawEnd = addDaysIsoDate(clampedStart, windowDays);
    const clampedEnd = rawEnd > maxAllowedDate ? maxAllowedDate : rawEnd;
    if (clampedStart > clampedEnd) {
      return { ok: true as const, slots: [] as RescheduleAvailableSlotItem[] };
    }

    if (mode === "patient") {
      const res = await fetchMyOnlineRescheduleSlotsAction({
        clinicId,
        appointmentId: appointment.id,
        startDate: clampedStart,
        endDate: clampedEnd,
      });
      if (!res.ok) {
        return {
          ok: false as const,
          message: res.message ?? "Unable to load reschedule slots.",
        };
      }
      return { ok: true as const, slots: res.data ?? [] };
    }

    const res = await fetchRescheduleSlotsAction({
      clinicId,
      appointmentId: appointment.id,
      startDate: clampedStart,
      endDate: clampedEnd,
    });
    if (!res.ok) {
      return {
        ok: false as const,
        message: res.message ?? "Unable to load reschedule slots.",
      };
    }
    return { ok: true as const, slots: res.data?.slots ?? [] };
  };

  const loadSlotsForWindow = async (start: string) => {
    const coordinator = coordinatorRef.current;
    const ticket = coordinator.begin("reschedule-slots");
    setIsLoadingSlots(true);
    setSlotError(null);
    try {
      const result = await fetchWindowSlots(start);
      if (!coordinator.isCurrent(ticket)) {
        return;
      }
      if (!result.ok) {
        setSlotError(result.message);
        setSlots([]);
        return;
      }
      setSlots(result.slots);
    } catch {
      if (coordinator.isCurrent(ticket)) {
        setSlotError("Unable to load reschedule slots due to a network error.");
        setSlots([]);
      }
    } finally {
      if (coordinator.isCurrent(ticket)) {
        setIsLoadingSlots(false);
      }
    }
  };

  useEffect(() => {
    const coordinator = coordinatorRef.current;
    coordinator.setScope(clinicId, appointment.id);
    const ticket = coordinator.begin("reschedule-slots");

    const runInitialFetch = async () => {
      try {
        const result = await fetchWindowSlots(initialStart);
        if (!coordinator.isCurrent(ticket)) {
          return;
        }
        if (!result.ok) {
          setSlotError(result.message);
          setSlots([]);
          return;
        }
        setSlots(result.slots);
      } catch {
        if (coordinator.isCurrent(ticket)) {
          setSlotError("Unable to load reschedule slots due to a network error.");
          setSlots([]);
        }
      } finally {
        if (coordinator.isCurrent(ticket)) {
          setIsLoadingSlots(false);
        }
      }
    };

    void runInitialFetch();

    return () => {
      coordinator.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clinicId, appointment.id, appointment.version]);

  const groupedByDate = useMemo(() => {
    const groups = new Map<string, RescheduleAvailableSlotItem[]>();
    for (const s of slots) {
      const existing = groups.get(s.slotDate) ?? [];
      existing.push(s);
      groups.set(s.slotDate, existing);
    }
    return Array.from(groups.entries());
  }, [slots]);

  const effectiveFee =
    updatedTerms?.currentFee ??
    selectedSlot?.consultationFee ??
    appointment.consultationFee;
  const effectiveDuration =
    updatedTerms?.appointmentDurationMinutes ??
    selectedSlot?.durationMinutes ??
    appointment.appointmentDurationMinutes;
  const effectiveScheduleVersion =
    updatedTerms?.scheduleVersion ??
    selectedSlot?.scheduleVersion ??
    appointment.scheduleVersion;

  const hasMaterialTermsChange =
    selectedSlot !== null &&
    (effectiveFee !== appointment.consultationFee ||
      effectiveDuration !== appointment.appointmentDurationMinutes ||
      updatedTerms !== null);

  const handleConfirmReschedule = () => {
    if (!selectedSlot) {
      return;
    }
    if (hasMaterialTermsChange && !termsAcknowledged) {
      setSubmitFeedback({
        type: "warning",
        text: "Please acknowledge the updated consultation fee and duration before confirming.",
      });
      return;
    }

    setSubmitFeedback(null);
    const resolved = resolveAppointmentMutationIdempotencyKey({
      currentKey: idemRef.current.key,
      previousSignature: idemRef.current.signature,
      next: {
        operationType: "reschedule",
        clinicId,
        appointmentId: appointment.id,
        expectedVersion: appointment.version,
        reasonCode,
        newStartAt: selectedSlot.slotStartAt,
        expectedScheduleVersion: effectiveScheduleVersion,
        expectedConsultationFee: effectiveFee,
        expectedDurationMinutes: effectiveDuration,
      },
    });
    idemRef.current = resolved;

    startSubmitTransition(async () => {
      try {
        const res =
          mode === "patient"
            ? await rescheduleMyOnlineAppointmentAction({
                clinicId,
                clinicSlug,
                appointmentId: appointment.id,
                newStartAt: selectedSlot.slotStartAt,
                expectedScheduleVersion: effectiveScheduleVersion,
                expectedConsultationFee: effectiveFee,
                expectedDurationMinutes: effectiveDuration,
                reasonCode,
                expectedVersion: appointment.version,
                idempotencyKey: resolved.key,
              })
            : await rescheduleAppointmentAction({
                clinicId,
                appointmentId: appointment.id,
                newStartAt: selectedSlot.slotStartAt,
                expectedScheduleVersion: effectiveScheduleVersion,
                expectedConsultationFee: effectiveFee,
                expectedDurationMinutes: effectiveDuration,
                reasonCode,
                expectedVersion: appointment.version,
                idempotencyKey: resolved.key,
              });

        if (!res.ok) {
          if (res.code === "REAUTH_REQUIRED") {
            onReauthRequired?.();
            setSubmitFeedback({
              type: "warning",
              code: res.code,
              text:
                res.message ??
                "Please verify a fresh 6-digit email code to reschedule online.",
            });
            return;
          }
          if (res.code === "FEE_CHANGED" && res.feeChanged) {
            setUpdatedTerms(res.feeChanged);
            setTermsAcknowledged(false);
            setSubmitFeedback({
              type: "warning",
              code: "FEE_CHANGED",
              text:
                res.message ??
                "Consultation fee or duration changed. Review the updated terms and confirm.",
            });
            return;
          }
          if (res.code === "STALE_WRITE" || res.code === "SLOT_UNAVAILABLE") {
            await loadSlotsForWindow(windowStart);
          }
          setSubmitFeedback({
            type:
              res.code === "RATE_LIMITED" ||
              res.code === "STALE_WRITE" ||
              res.code === "SLOT_UNAVAILABLE"
                ? "warning"
                : "error",
            code: res.code,
            text: res.message ?? "Unable to reschedule appointment.",
          });
          return;
        }

        if (res.data) {
          onSuccess(res.data);
          onClose();
        }
      } catch {
        // Keep idemRef.current intact so retrying unchanged selection reuses idempotencyKey;
        // selecting a different slot or reason rotates the key so expectedVersion protects against stale writes.
        setSubmitFeedback({
          type: "warning",
          code: "NETWORK_ERROR",
          text: "Connection was interrupted before reschedule confirmation arrived. Keep the same selection and click Confirm Reschedule again to retry safely without duplicating, or click Refresh Page to verify current appointment state.",
        });
      }
    });
  };

  const handleShiftWindow = (deltaDays: number) => {
    const candidate = addDaysIsoDate(windowStart, deltaDays);
    const bounded =
      candidate < clinicToday
        ? clinicToday
        : candidate > maxAllowedDate
          ? maxAllowedDate
          : candidate;
    setWindowStart(bounded);
    setSelectedSlot(null);
    setUpdatedTerms(null);
    setTermsAcknowledged(false);
    void loadSlotsForWindow(bounded);
  };

  return (
    <Modal
      open
      onCancel={onClose}
      width={720}
      title={
        <span className="flex items-center gap-2 text-slate-900">
          <SwapOutlined className="text-teal-700" />
          Reschedule Appointment ({appointment.appointmentCode})
        </span>
      }
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            type="primary"
            icon={<SwapOutlined />}
            loading={isSubmitting}
            disabled={!selectedSlot || (hasMaterialTermsChange && !termsAcknowledged)}
            onClick={handleConfirmReschedule}
          >
            {updatedTerms ? "Confirm Updated Terms & Reschedule" : "Confirm Reschedule"}
          </Button>
        </div>
      }
      destroyOnHidden
    >
      <div className="space-y-4 pt-2">
        <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs sm:grid-cols-2">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
              Current Appointment
            </div>
            <div className="mt-0.5 font-semibold text-slate-900">
              {formatClinicDateLabel(
                appointment.appointmentDate,
                appointment.timezone
              )}
            </div>
            <div className="text-slate-700">
              {formatClinicTimeRange(
                appointment.startAt,
                appointment.endAt,
                appointment.timezone
              )}
            </div>
            <div className="text-slate-500">
              {appointment.appointmentDurationMinutes} min ·{" "}
              {formatCurrencyAmount(
                appointment.consultationFee,
                appointment.currency
              )}
            </div>
          </div>

          <div>
            <div className="text-[11px] font-medium uppercase tracking-wide text-teal-800">
              New Selected Slot
            </div>
            {selectedSlot ? (
              <>
                <div className="mt-0.5 font-semibold text-slate-900">
                  {formatClinicDateLabel(
                    selectedSlot.slotDate,
                    selectedSlot.clinicTimezone
                  )}
                </div>
                <div className="font-medium text-teal-800">
                  {formatClinicTimeRange(
                    selectedSlot.slotStartAt,
                    selectedSlot.slotEndAt,
                    selectedSlot.clinicTimezone
                  )}
                </div>
                <div className="text-slate-600">
                  {effectiveDuration} min ·{" "}
                  {formatCurrencyAmount(
                    effectiveFee,
                    selectedSlot.currency
                  )}
                </div>
              </>
            ) : (
              <div className="mt-1 text-slate-500">
                Select an available time slot below.
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button
              size="small"
              disabled={isLoadingSlots || windowStart <= clinicToday}
              onClick={() => handleShiftWindow(-7)}
            >
              Previous 7 Days
            </Button>
            <span className="text-xs font-medium text-slate-700">
              From {formatClinicDateLabel(windowStart, appointment.timezone)}
            </span>
            <Button
              size="small"
              disabled={
                isLoadingSlots || addDaysIsoDate(windowStart, 7) > maxAllowedDate
              }
              onClick={() => handleShiftWindow(7)}
            >
              Next 7 Days
            </Button>
          </div>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={isLoadingSlots}
            onClick={() => void loadSlotsForWindow(windowStart)}
          >
            Refresh Slots
          </Button>
        </div>

        {slotError ? (
          <Alert type="error" showIcon title={slotError} className="rounded-lg" />
        ) : isLoadingSlots ? (
          <div className="rounded-lg border border-slate-200 p-6 text-center text-xs text-slate-500">
            Loading available consultation slots...
          </div>
        ) : groupedByDate.length === 0 ? (
          <Alert
            type="info"
            showIcon
            title="No alternate slots found in this 7-day window"
            description="Try shifting to the next 7 days, or check whether the clinic/doctor schedule has open intervals."
            className="rounded-lg"
          />
        ) : (
          <div className="max-h-60 space-y-3 overflow-y-auto rounded-lg border border-slate-200 p-3">
            {groupedByDate.map(([dateKey, daySlots]) => (
              <div key={dateKey} className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <CalendarOutlined className="text-teal-700" />
                  <span>{formatClinicDateLabel(dateKey, appointment.timezone)}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {daySlots.map((slot) => {
                    const isSelected =
                      selectedSlot?.slotStartAt === slot.slotStartAt;
                    return (
                      <Button
                        key={slot.slotStartAt}
                        size="small"
                        type={isSelected ? "primary" : "default"}
                        onClick={() => {
                          setSelectedSlot(slot);
                          setUpdatedTerms(null);
                          setTermsAcknowledged(false);
                          setSubmitFeedback(null);
                        }}
                      >
                        {slot.startLocalTime}–{slot.endLocalTime}
                        {slot.scheduleSource === "custom_window" ? (
                          <Tag className="ml-1 mr-0 text-[10px]">Custom</Tag>
                        ) : null}
                      </Button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {hasMaterialTermsChange && selectedSlot ? (
          <Alert
            type="warning"
            showIcon
            title="Consultation Fee or Duration Changed"
            description={
              <div className="space-y-2 text-xs">
                <div>
                  Original booking:{" "}
                  {formatCurrencyAmount(
                    appointment.consultationFee,
                    appointment.currency
                  )}{" "}
                  · {appointment.appointmentDurationMinutes} min. Current
                  doctor terms:{" "}
                  <strong>
                    {formatCurrencyAmount(effectiveFee, selectedSlot.currency)} ·{" "}
                    {effectiveDuration} min
                  </strong>
                  .
                </div>
                <Checkbox
                  checked={termsAcknowledged}
                  onChange={(e) => setTermsAcknowledged(e.target.checked)}
                >
                  Confirm updated fee and duration for the new slot
                </Checkbox>
              </div>
            }
            className="rounded-lg"
          />
        ) : null}

        <div className="space-y-1.5">
          <label
            htmlFor={`reschedule-reason-${appointment.id}`}
            className="block text-xs font-medium text-slate-700"
          >
            Reschedule Reason
          </label>
          <Select
            id={`reschedule-reason-${appointment.id}`}
            className="w-full"
            size="large"
            value={reasonCode}
            disabled={isSubmitting}
            onChange={(val) => setReasonCode(val as AppointmentChangeReasonCode)}
            options={reasonOptions.map((opt) => ({
              value: opt.value,
              label: opt.label,
            }))}
          />
        </div>

        {submitFeedback ? (
          <Alert
            type={submitFeedback.type}
            showIcon
            title={submitFeedback.text}
            action={
              submitFeedback.code === "STALE_WRITE" ||
              submitFeedback.code === "INVALID_STATE" ||
              submitFeedback.code === "NETWORK_ERROR" ? (
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={() => {
                    router.refresh();
                    onClose();
                  }}
                >
                  Refresh Page
                </Button>
              ) : undefined
            }
            className="rounded-lg"
          />
        ) : null}
      </div>
    </Modal>
  );
}
