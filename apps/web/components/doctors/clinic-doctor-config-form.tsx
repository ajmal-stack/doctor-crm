"use client";

import React, { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircleOutlined, SaveOutlined } from "@ant-design/icons";
import { Alert, Button, Form, Input, Select, Switch, Typography } from "antd";
import { updateClinicDoctorSettingsAction } from "@/lib/doctors/actions";
import {
  DOCTOR_DURATION_OPTIONS,
  validateClinicDoctorSettingsInput,
} from "@/lib/doctors/validation";
import type { ClinicDoctorStatus } from "@/lib/rbac/permissions";

const { Text } = Typography;

export function ClinicDoctorConfigForm({
  clinicId,
  clinicDoctorId,
  clinicName,
  currency,
  initialConsultationFee,
  initialAppointmentDuration,
  initialScheduleVersion,
  initialOnlineBookingEnabled = false,
  doctorStatus,
}: {
  clinicId: string;
  clinicDoctorId: string;
  clinicName: string;
  currency: string;
  initialConsultationFee: number;
  initialAppointmentDuration: number;
  initialScheduleVersion: number;
  initialOnlineBookingEnabled?: boolean;
  doctorStatus: ClinicDoctorStatus;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [consultationFee, setConsultationFee] = useState(
    String(initialConsultationFee)
  );
  const [appointmentDuration, setAppointmentDuration] = useState<number>(
    initialAppointmentDuration
  );
  const [onlineBookingEnabled, setOnlineBookingEnabled] = useState<boolean>(
    Boolean(initialOnlineBookingEnabled)
  );
  const [scheduleVersion, setScheduleVersion] = useState<number>(
    initialScheduleVersion
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "warning";
    text: string;
  } | null>(null);

  const isInactive = doctorStatus === "inactive";

  const handleFinish = () => {
    setFeedback(null);

    const validated = validateClinicDoctorSettingsInput({
      clinicId,
      clinicDoctorId,
      consultationFee,
      appointmentDuration,
      onlineBookingEnabled,
      expectedScheduleVersion: scheduleVersion,
    });

    if (!validated.ok) {
      setFieldErrors(validated.fieldErrors);
      setFeedback({
        type: "error",
        text: validated.message,
      });
      return;
    }

    setFieldErrors({});
    startTransition(async () => {
      const result = await updateClinicDoctorSettingsAction({
        clinicId,
        clinicDoctorId,
        consultationFee: validated.data.consultationFee,
        appointmentDuration: validated.data.appointmentDuration,
        onlineBookingEnabled: validated.data.onlineBookingEnabled,
        expectedScheduleVersion: validated.data.expectedScheduleVersion,
      });

      if (!result.ok) {
        if (result.fieldErrors) {
          setFieldErrors(result.fieldErrors);
        }
        setFeedback({
          type: result.code === "RATE_LIMITED" ? "warning" : "error",
          text:
            result.message ??
            "Unable to save clinic practice configuration.",
        });
        if (result.code === "STALE_WRITE") {
          router.refresh();
        }
        return;
      }

      if (typeof result.data?.scheduleVersion === "number") {
        setScheduleVersion(result.data.scheduleVersion);
      }

      setConsultationFee(String(validated.data.consultationFee));
      setFeedback({
        type: "success",
        text: result.message ?? "Clinic practice configuration saved.",
      });
      router.refresh();
    });
  };

  return (
    <div className="space-y-4">
      {isInactive ? (
        <Alert
          type="warning"
          showIcon
          className="rounded-lg"
          title="Doctor association is inactive"
          description="Reactivate this clinic doctor association before editing consultation fee or slot duration."
        />
      ) : null}

      {feedback ? (
        <Alert
          type={feedback.type}
          showIcon
          icon={feedback.type === "success" ? <CheckCircleOutlined /> : undefined}
          title={feedback.text}
          className="rounded-lg"
        />
      ) : null}

      <Form layout="vertical" onFinish={handleFinish} noValidate>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Form.Item
            htmlFor="clinic-doctor-fee"
            label={`Consultation Fee (${currency})`}
            required
            validateStatus={fieldErrors.consultationFee ? "error" : undefined}
            help={
              fieldErrors.consultationFee ??
              `Clinic-specific amount in ${currency} (0.00 to 1,000,000.00).`
            }
          >
            <Input
              id="clinic-doctor-fee"
              name="consultationFee"
              type="text"
              inputMode="decimal"
              prefix={<span className="font-medium text-slate-500">{currency}</span>}
              value={consultationFee}
              onChange={(e) => {
                setConsultationFee(e.target.value);
                if (fieldErrors.consultationFee) {
                  setFieldErrors((prev) => {
                    const next = { ...prev };
                    delete next.consultationFee;
                    return next;
                  });
                }
              }}
              placeholder="500.00"
              disabled={isPending || isInactive}
              autoComplete="off"
            />
          </Form.Item>

          <Form.Item
            htmlFor="clinic-doctor-duration"
            label="Default Appointment Duration"
            required
            validateStatus={
              fieldErrors.appointmentDuration ? "error" : undefined
            }
            help={
              fieldErrors.appointmentDuration ??
              `Slot length used for this practitioner at ${clinicName}.`
            }
          >
            <Select
              id="clinic-doctor-duration"
              value={appointmentDuration}
              onChange={(val) => {
                setAppointmentDuration(val);
                if (fieldErrors.appointmentDuration) {
                  setFieldErrors((prev) => {
                    const next = { ...prev };
                    delete next.appointmentDuration;
                    return next;
                  });
                }
              }}
              disabled={isPending || isInactive}
              options={DOCTOR_DURATION_OPTIONS.map((mins) => ({
                value: mins,
                label: `${mins} minutes`,
              }))}
            />
          </Form.Item>
        </div>

        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm">
          <div>
            <Text strong className="text-slate-900">
              Online Self-Service Booking
            </Text>
            <Text type="secondary" className="block text-xs">
              Allow patients to view slots and book this doctor online (subject to clinic master toggle and platform launch switch).
            </Text>
          </div>
          <Switch
            aria-label="Enable online booking for this doctor"
            checked={onlineBookingEnabled}
            disabled={isPending || isInactive}
            onChange={(checked) => setOnlineBookingEnabled(checked)}
          />
        </div>

        <Button
          type="primary"
          htmlType="submit"
          size="large"
          icon={<SaveOutlined />}
          loading={isPending}
          disabled={isInactive}
        >
          Save Clinic Configuration
        </Button>
      </Form>
    </div>
  );
}
