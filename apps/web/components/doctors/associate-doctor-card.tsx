"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircleOutlined,
  TeamOutlined,
  UserAddOutlined,
} from "@ant-design/icons";
import { Alert, Button, Form, Input, Select, Switch, Typography } from "antd";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { associateDoctorWithClinicAction } from "@/lib/doctors/actions";
import type { AssociableClinicDoctorRecord } from "@/lib/doctors/data";
import {
  DOCTOR_DURATION_OPTIONS,
  validateAssociateDoctorInput,
} from "@/lib/doctors/validation";
import { getClinicRoleLabel } from "@/lib/rbac/permissions";

const { Text } = Typography;

export function AssociateDoctorCard({
  clinicId,
  clinicName,
  currency,
  defaultAppointmentDuration,
  associableDoctors,
  hasOwnDoctorProfile,
  isSelfPractitionerEligible,
}: {
  clinicId: string;
  clinicName: string;
  currency: string;
  defaultAppointmentDuration: number;
  associableDoctors: AssociableClinicDoctorRecord[];
  hasOwnDoctorProfile: boolean;
  isSelfPractitionerEligible: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [clinicMemberId, setClinicMemberId] = useState<string>(
    associableDoctors[0]?.clinicMemberId ?? ""
  );
  const [consultationFee, setConsultationFee] = useState("500");
  const [appointmentDuration, setAppointmentDuration] = useState<number>(
    (DOCTOR_DURATION_OPTIONS as readonly number[]).includes(
      defaultAppointmentDuration
    )
      ? defaultAppointmentDuration
      : 15
  );
  const [onlineBookingEnabled, setOnlineBookingEnabled] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "warning";
    text: string;
  } | null>(null);

  const effectiveSelectedId =
    associableDoctors.some((d) => d.clinicMemberId === clinicMemberId)
      ? clinicMemberId
      : (associableDoctors[0]?.clinicMemberId ?? "");

  const handleFinish = () => {
    setFeedback(null);

    const validated = validateAssociateDoctorInput({
      clinicId,
      clinicMemberId: effectiveSelectedId,
      consultationFee,
      appointmentDuration,
      onlineBookingEnabled,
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
      const result = await associateDoctorWithClinicAction({
        clinicId,
        clinicMemberId: validated.data.clinicMemberId,
        consultationFee: validated.data.consultationFee,
        appointmentDuration: validated.data.appointmentDuration,
        onlineBookingEnabled: validated.data.onlineBookingEnabled,
      });

      if (!result.ok) {
        if (result.fieldErrors) {
          setFieldErrors(result.fieldErrors);
        }
        setFeedback({
          type: result.code === "RATE_LIMITED" ? "warning" : "error",
          text:
            result.message ??
            "Unable to associate this practitioner with your clinic.",
        });
        return;
      }

      setFeedback({
        type: "success",
        text:
          result.message ??
          "Practitioner successfully associated with your clinic.",
      });
      if (result.data?.id) {
        router.push(
          buildDashboardHref(`/dashboard/doctors/${result.data.id}`, clinicId)
        );
      } else {
        router.refresh();
      }
    });
  };

  if (associableDoctors.length === 0) {
    return (
      <div className="space-y-4">
        <Alert
          type="info"
          showIcon
          className="rounded-lg"
          title="No eligible unassociated doctors available yet"
          description={
            !hasOwnDoctorProfile && isSelfPractitionerEligible
              ? `To practice as a doctor in ${clinicName}, create your professional doctor profile in the form below first — your name will then appear here for clinic association. You can also invite doctors from Staff Management so they can create their own professional profiles before joining.`
              : `Only active clinic owners and active staff members with the Doctor role who have completed their own professional doctor profile can be associated with ${clinicName}. Invite new doctors through Staff Management.`
          }
        />
        <Link href={buildDashboardHref("/dashboard/staff", clinicId)}>
          <Button icon={<TeamOutlined />}>Open Staff Management</Button>
        </Link>
      </div>
    );
  }

  const selectedDoc = associableDoctors.find(
    (d) => d.clinicMemberId === effectiveSelectedId
  );

  return (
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

      <Form layout="vertical" onFinish={handleFinish} noValidate>
        <Form.Item
          htmlFor="associate-member-select"
          label="Eligible Clinic Practitioner"
          required
          validateStatus={fieldErrors.clinicMemberId ? "error" : undefined}
          help={
            fieldErrors.clinicMemberId ??
            `Active owners or doctors in ${clinicName} who have created their professional profile.`
          }
        >
          <Select
            id="associate-member-select"
            value={effectiveSelectedId || undefined}
            onChange={(val) => {
              setClinicMemberId(val);
                if (fieldErrors.clinicMemberId) {
                  setFieldErrors((prev) => {
                    const next = { ...prev };
                    delete next.clinicMemberId;
                    return next;
                  });
                }
            }}
            disabled={isPending}
            options={associableDoctors.map((doc) => ({
              value: doc.clinicMemberId,
              label: `${doc.professionalName} — ${doc.specialization} (${getClinicRoleLabel(doc.memberRole)})`,
            }))}
          />
        </Form.Item>

        {selectedDoc ? (
          <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-600">
            <span className="font-semibold text-slate-900">
              {selectedDoc.professionalName}
            </span>{" "}
            · {selectedDoc.qualifications} · {selectedDoc.specialization}
          </div>
        ) : null}

        <div className="grid gap-x-4 sm:grid-cols-2">
          <Form.Item
            htmlFor="associate-consultation-fee"
            label={`Consultation Fee (${currency})`}
            required
            validateStatus={fieldErrors.consultationFee ? "error" : undefined}
            help={
              fieldErrors.consultationFee ??
              `Clinic consultation fee in ${currency} (0.00 to 1,000,000.00).`
            }
          >
            <Input
              id="associate-consultation-fee"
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
              disabled={isPending}
              autoComplete="off"
            />
          </Form.Item>

          <Form.Item
            htmlFor="associate-appointment-duration"
            label="Default Appointment Duration"
            required
            validateStatus={
              fieldErrors.appointmentDuration ? "error" : undefined
            }
            help={
              fieldErrors.appointmentDuration ??
              `Initialized from ${clinicName}'s clinic default (${defaultAppointmentDuration} min).`
            }
          >
            <Select
              id="associate-appointment-duration"
              value={appointmentDuration}
              onChange={(val) => setAppointmentDuration(val)}
              disabled={isPending}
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
              Opt this doctor in to public online booking (also requires clinic master toggle and platform launch enablement).
            </Text>
          </div>
          <Switch
            aria-label="Enable online booking for this doctor"
            checked={onlineBookingEnabled}
            disabled={isPending}
            onChange={(checked) => setOnlineBookingEnabled(checked)}
          />
        </div>

        <Button
          type="primary"
          htmlType="submit"
          size="large"
          icon={<UserAddOutlined />}
          loading={isPending}
        >
          Associate Doctor with Clinic
        </Button>
      </Form>
    </div>
  );
}
