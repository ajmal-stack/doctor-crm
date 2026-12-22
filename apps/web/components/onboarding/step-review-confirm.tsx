"use client";

import { EditOutlined } from "@ant-design/icons";
import { Button, Card, Descriptions, Tag } from "antd";
import {
  CLINIC_TYPE_LABEL,
  DEFAULT_CLINIC_CURRENCY,
  DEFAULT_CLINIC_TIMEZONE,
  formatIndianPhoneForDisplay,
  normalizeClinicName,
  normalizeClinicSlug,
  normalizeIndianPhone,
  normalizeOptionalText,
  normalizePinCode,
  type OnboardingFormInput,
} from "@/lib/onboarding/validation";

export function StepReviewConfirm({
  values,
  ownerName,
  ownerEmail,
  isSubmitting,
  onEditStep,
}: {
  values: OnboardingFormInput;
  ownerName: string;
  ownerEmail: string;
  isSubmitting: boolean;
  onEditStep: (stepIndex: number) => void;
}) {
  const clinicName = normalizeClinicName(values.clinicName ?? "");
  const slug = normalizeClinicSlug(values.slug ?? "");
  const normalizedPhone = normalizeIndianPhone(values.phone ?? "");
  const phoneDisplay = normalizedPhone
    ? formatIndianPhoneForDisplay(normalizedPhone)
    : values.phone || "Not provided";
  const emailDisplay = normalizeOptionalText(values.email) ?? "Not provided";

  const addressParts = [
    normalizeOptionalText(values.address),
    normalizeOptionalText(values.city),
    normalizeOptionalText(values.state),
    normalizePinCode(values.pincode),
  ].filter(Boolean);
  const fullAddress =
    addressParts.length > 0 ? addressParts.join(", ") : "Not provided";

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">
          Review &amp; Confirm
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Verify your clinic setup below. You can return to any section to make
          changes before creating your workspace.
        </p>
      </div>

      <Card
        size="small"
        title={
          <div className="flex flex-wrap items-center justify-between gap-2 whitespace-normal py-0.5">
            <span>Clinic &amp; Ownership</span>
            <Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              disabled={isSubmitting}
              onClick={() => onEditStep(0)}
              className="!h-auto !p-0 font-medium text-teal-800"
            >
              Edit
            </Button>
          </div>
        }
      >
        <Descriptions column={1} size="small">
          <Descriptions.Item label="Clinic Name">
            {clinicName}
          </Descriptions.Item>
          <Descriptions.Item label="Clinic Type">
            {CLINIC_TYPE_LABEL}
          </Descriptions.Item>
          <Descriptions.Item label="Workspace Slug">
            <span className="font-mono text-teal-800">{slug}</span>
          </Descriptions.Item>
          <Descriptions.Item label="Clinic Owner">
            {ownerName ? `${ownerName} (${ownerEmail})` : ownerEmail}
          </Descriptions.Item>
          <Descriptions.Item label="Assigned Role">
            <Tag className="m-0 border-teal-300 bg-teal-50 text-teal-800">
              Clinic Owner
            </Tag>
          </Descriptions.Item>
        </Descriptions>
      </Card>

      <Card
        size="small"
        title={
          <div className="flex flex-wrap items-center justify-between gap-2 whitespace-normal py-0.5">
            <span>Contact &amp; Address</span>
            <Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              disabled={isSubmitting}
              onClick={() => onEditStep(1)}
              className="!h-auto !p-0 font-medium text-teal-800"
            >
              Edit
            </Button>
          </div>
        }
      >
        <Descriptions column={1} size="small">
          <Descriptions.Item label="Clinic Phone">
            {phoneDisplay}
          </Descriptions.Item>
          <Descriptions.Item label="Clinic Email">
            {emailDisplay}
          </Descriptions.Item>
          <Descriptions.Item label="Clinic Address">
            {fullAddress}
          </Descriptions.Item>
        </Descriptions>
      </Card>

      <Card
        size="small"
        title={
          <div className="flex flex-wrap items-center justify-between gap-2 whitespace-normal py-0.5">
            <span>Clinic Preferences</span>
            <Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              disabled={isSubmitting}
              onClick={() => onEditStep(2)}
              className="!h-auto !p-0 font-medium text-teal-800"
            >
              Edit
            </Button>
          </div>
        }
      >
        <Descriptions column={1} size="small">
          <Descriptions.Item label="Appointment Duration">
            {values.appointmentDuration} minutes
          </Descriptions.Item>
          <Descriptions.Item label="Timezone">
            {DEFAULT_CLINIC_TIMEZONE}
          </Descriptions.Item>
          <Descriptions.Item label="Currency">
            {DEFAULT_CLINIC_CURRENCY}
          </Descriptions.Item>
          <Descriptions.Item label="Online Booking">
            Disabled (default)
          </Descriptions.Item>
        </Descriptions>
      </Card>
    </div>
  );
}
