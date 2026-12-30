"use client";

import React, { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ReloadOutlined,
  SaveOutlined,
  ScheduleOutlined,
} from "@ant-design/icons";
import { Alert, Button, Select, Switch, Tag, Typography } from "antd";
import { useUnsavedChangesGuard } from "@/components/navigation/unsaved-navigation-guard";
import { updateClinicAppointmentPoliciesAction } from "@/lib/appointments/actions";
import {
  APPOINTMENT_POLICY_CUTOFF_OPTIONS,
  APPOINTMENT_POLICY_MAX_RESCHEDULES_OPTIONS,
  validateUpdateClinicAppointmentPoliciesInput,
} from "@/lib/appointments/validation";
import type { ClinicSettingsSummary } from "@/lib/auth/clinic-context";
import { SectionCard } from "./ui-primitives";

const { Text } = Typography;

type PolicyFeedbackState = {
  type: "success" | "error" | "warning";
  code?: string;
  text: string;
} | null;

export function ClinicAppointmentPoliciesCard({
  clinicId,
  settings,
}: {
  clinicId: string;
  settings: ClinicSettingsSummary | null;
}) {
  const [feedback, setFeedback] = useState<PolicyFeedbackState>(null);

  const savedValues = useMemo(
    () => ({
      allowCancel: Boolean(settings?.allow_patient_self_cancellation ?? true),
      allowReschedule: Boolean(settings?.allow_patient_self_rescheduling ?? true),
      cancelCutoff: Number(settings?.patient_cancellation_cutoff_minutes ?? 120),
      reschedCutoff: Number(settings?.patient_reschedule_cutoff_minutes ?? 120),
      maxReschedules: Number(
        settings?.max_patient_reschedules_per_appointment ?? 2
      ),
      policyVersion: Number(settings?.policy_version ?? 1),
    }),
    [settings]
  );

  return (
    <ClinicAppointmentPoliciesForm
      key={`${clinicId}:${savedValues.policyVersion}`}
      clinicId={clinicId}
      savedValues={savedValues}
      feedback={feedback}
      setFeedback={setFeedback}
    />
  );
}

function ClinicAppointmentPoliciesForm({
  clinicId,
  savedValues,
  feedback,
  setFeedback,
}: {
  clinicId: string;
  savedValues: {
    allowCancel: boolean;
    allowReschedule: boolean;
    cancelCutoff: number;
    reschedCutoff: number;
    maxReschedules: number;
    policyVersion: number;
  };
  feedback: PolicyFeedbackState;
  setFeedback: React.Dispatch<React.SetStateAction<PolicyFeedbackState>>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [allowCancel, setAllowCancel] = useState(savedValues.allowCancel);
  const [allowReschedule, setAllowReschedule] = useState(
    savedValues.allowReschedule
  );
  const [cancelCutoff, setCancelCutoff] = useState(savedValues.cancelCutoff);
  const [reschedCutoff, setReschedCutoff] = useState(savedValues.reschedCutoff);
  const [maxReschedules, setMaxReschedules] = useState(
    savedValues.maxReschedules
  );
  const [policyVersion, setPolicyVersion] = useState(savedValues.policyVersion);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const isDirty =
    allowCancel !== savedValues.allowCancel ||
    allowReschedule !== savedValues.allowReschedule ||
    cancelCutoff !== savedValues.cancelCutoff ||
    reschedCutoff !== savedValues.reschedCutoff ||
    maxReschedules !== savedValues.maxReschedules;

  useUnsavedChangesGuard({
    id: `clinic-policies-${clinicId}`,
    isDirty,
    title: "Unsaved Appointment Policy Changes",
    message:
      "You have unsaved cancellation and rescheduling policy changes. Discard changes and leave this page?",
    onDiscard: () => {
      setAllowCancel(savedValues.allowCancel);
      setAllowReschedule(savedValues.allowReschedule);
      setCancelCutoff(savedValues.cancelCutoff);
      setReschedCutoff(savedValues.reschedCutoff);
      setMaxReschedules(savedValues.maxReschedules);
      setPolicyVersion(savedValues.policyVersion);
    },
  });

  const handleSave = () => {
    setFeedback(null);
    const validated = validateUpdateClinicAppointmentPoliciesInput({
      clinicId,
      allowPatientSelfCancellation: allowCancel,
      allowPatientSelfRescheduling: allowReschedule,
      patientCancellationCutoffMinutes: cancelCutoff,
      patientRescheduleCutoffMinutes: reschedCutoff,
      maxPatientReschedulesPerAppointment: maxReschedules,
      expectedPolicyVersion: policyVersion,
    });

    if (!validated.ok) {
      setFieldErrors(validated.fieldErrors);
      setFeedback({ type: "error", text: validated.message });
      return;
    }

    setFieldErrors({});
    startTransition(async () => {
      const res = await updateClinicAppointmentPoliciesAction(validated.data);
      if (!res.ok) {
        if (res.fieldErrors) {
          setFieldErrors(res.fieldErrors);
        }
        setFeedback({
          type:
            res.code === "RATE_LIMITED" || res.code === "STALE_WRITE"
              ? "warning"
              : "error",
          code: res.code,
          text:
            res.message ??
            "Unable to save clinic cancellation and rescheduling policies.",
        });
        return;
      }

      if (res.data) {
        setAllowCancel(res.data.allowPatientSelfCancellation);
        setAllowReschedule(res.data.allowPatientSelfRescheduling);
        setCancelCutoff(res.data.patientCancellationCutoffMinutes);
        setReschedCutoff(res.data.patientRescheduleCutoffMinutes);
        setMaxReschedules(res.data.maxPatientReschedulesPerAppointment);
        setPolicyVersion(res.data.policyVersion);
      }

      setFeedback({
        type: "success",
        text: res.message ?? "Clinic appointment policies saved.",
      });
      router.refresh();
    });
  };

  return (
    <SectionCard
      title="Appointment Cancellation & Rescheduling Policies (Owner Only)"
      description="Control dynamic self-service patient cancellation and rescheduling windows and per-appointment reschedule limits."
      extra={
        <Tag icon={<ScheduleOutlined />} color="blue" className="m-0 font-mono">
          Policy v{policyVersion}
        </Tag>
      }
    >
      <div className="space-y-4">
        {feedback ? (
          <Alert
            type={feedback.type}
            showIcon
            title={feedback.text}
            action={
              feedback.code === "STALE_WRITE" ? (
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={() => router.refresh()}
                >
                  Refresh Page
                </Button>
              ) : undefined
            }
            className="rounded-lg"
          />
        ) : null}

        <div className="grid gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2">
          <div className="flex items-start justify-between gap-4 rounded-lg border border-slate-200 bg-white p-3.5">
            <div className="space-y-0.5">
              <label
                htmlFor="policy-allow-cancel"
                className="block text-sm font-medium text-slate-900"
              >
                Allow patient self-cancellation
              </label>
              <Text type="secondary" className="block text-xs">
                When enabled, verified patients can cancel their online bookings
                within the notice window.
              </Text>
            </div>
            <Switch
              id="policy-allow-cancel"
              checked={allowCancel}
              onChange={setAllowCancel}
              disabled={isPending}
              aria-label="Allow patient self-cancellation"
            />
          </div>

          <div className="flex items-start justify-between gap-4 rounded-lg border border-slate-200 bg-white p-3.5">
            <div className="space-y-0.5">
              <label
                htmlFor="policy-allow-reschedule"
                className="block text-sm font-medium text-slate-900"
              >
                Allow patient self-rescheduling
              </label>
              <Text type="secondary" className="block text-xs">
                When enabled, verified patients can pick a new time with the same
                doctor before cutoff.
              </Text>
            </div>
            <Switch
              id="policy-allow-reschedule"
              checked={allowReschedule}
              onChange={setAllowReschedule}
              disabled={isPending}
              aria-label="Allow patient self-rescheduling"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="policy-cancel-cutoff"
              className="block text-xs font-medium text-slate-700"
            >
              Patient cancellation cutoff notice
            </label>
            <Select
              id="policy-cancel-cutoff"
              className="w-full"
              size="large"
              value={cancelCutoff}
              disabled={isPending}
              onChange={(val) => setCancelCutoff(Number(val))}
              options={APPOINTMENT_POLICY_CUTOFF_OPTIONS.map((o) => ({
                value: o.value,
                label: o.label,
              }))}
            />
            {fieldErrors.patientCancellationCutoffMinutes ? (
              <Text type="danger" className="block text-xs">
                {fieldErrors.patientCancellationCutoffMinutes}
              </Text>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="policy-reschedule-cutoff"
              className="block text-xs font-medium text-slate-700"
            >
              Patient reschedule cutoff notice
            </label>
            <Select
              id="policy-reschedule-cutoff"
              className="w-full"
              size="large"
              value={reschedCutoff}
              disabled={isPending}
              onChange={(val) => setReschedCutoff(Number(val))}
              options={APPOINTMENT_POLICY_CUTOFF_OPTIONS.map((o) => ({
                value: o.value,
                label: o.label,
              }))}
            />
            {fieldErrors.patientRescheduleCutoffMinutes ? (
              <Text type="danger" className="block text-xs">
                {fieldErrors.patientRescheduleCutoffMinutes}
              </Text>
            ) : null}
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <label
              htmlFor="policy-max-reschedules"
              className="block text-xs font-medium text-slate-700"
            >
              Maximum online patient reschedules per appointment
            </label>
            <Select
              id="policy-max-reschedules"
              className="w-full sm:max-w-xs"
              size="large"
              value={maxReschedules}
              disabled={isPending}
              onChange={(val) => setMaxReschedules(Number(val))}
              options={APPOINTMENT_POLICY_MAX_RESCHEDULES_OPTIONS.map((cnt) => ({
                value: cnt,
                label:
                  cnt === 0
                    ? "0 (Patient online rescheduling blocked)"
                    : cnt === 2
                      ? "2 reschedules per appointment (Default)"
                      : `${cnt} ${cnt === 1 ? "reschedule" : "reschedules"} per appointment`,
              }))}
            />
            <Text type="secondary" className="block text-xs">
              Staff-assisted reschedules never consume the patient&apos;s
              self-service allowance, and cancelled bookings never count as
              reschedules. Policies apply dynamically at cancellation/reschedule
              time.
            </Text>
            {fieldErrors.maxPatientReschedulesPerAppointment ? (
              <Text type="danger" className="block text-xs">
                {fieldErrors.maxPatientReschedulesPerAppointment}
              </Text>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-slate-500">
            Staff desk cancellations & reschedules always require a scheduled
            time in the future and remain available until scheduled start.
          </span>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            size="large"
            loading={isPending}
            onClick={handleSave}
          >
            Save Appointment Policies
          </Button>
        </div>
      </div>
    </SectionCard>
  );
}
