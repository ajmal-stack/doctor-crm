"use client";

import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  GlobalOutlined,
  LoadingOutlined,
  MedicineBoxOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Button, Form, Input, Tag, Typography } from "antd";
import {
  CLINIC_TYPE_LABEL,
  validateClinicName,
  validateClinicSlug,
} from "@/lib/onboarding/validation";

const { Paragraph, Text } = Typography;

export interface SlugAvailabilityState {
  state: "idle" | "checking" | "available" | "taken" | "error";
  checkedSlug?: string;
  suggestedSlug?: string;
  message?: string;
}

export function StepClinicInfo({
  ownerName,
  ownerEmail,
  slugPreview,
  slugStatus,
  isSubmitting,
  onClinicNameChange,
  onSlugChange,
  onApplySuggestedSlug,
}: {
  ownerName: string;
  ownerEmail: string;
  slugPreview: string;
  slugStatus: SlugAvailabilityState;
  isSubmitting: boolean;
  onClinicNameChange: (value: string) => void;
  onSlugChange: (value: string) => void;
  onApplySuggestedSlug: (slug: string) => void;
}) {
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">
          Clinic Information
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Enter your clinic&apos;s display name and unique workspace web address.
        </p>
      </div>

      <Form.Item
        name="clinicName"
        label="Clinic name"
        rules={[
          {
            validator: async (_, value: string) => {
              const err = validateClinicName(value ?? "");
              if (err) throw new Error(err);
            },
          },
        ]}
      >
        <Input
          prefix={<MedicineBoxOutlined className="text-slate-400" />}
          size="large"
          placeholder="e.g., Arogyam Heart & Diabetes Clinic"
          maxLength={160}
          disabled={isSubmitting}
          onChange={(event) => onClinicNameChange(event.target.value)}
        />
      </Form.Item>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-600">
            Clinic type
          </div>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-slate-900">
              {CLINIC_TYPE_LABEL}
            </span>
            <Tag className="m-0 border-teal-300 bg-teal-50 text-teal-800">
              MVP Default
            </Tag>
          </div>
          <p className="mt-1.5 mb-0 text-xs text-slate-600">
            Structured to support additional doctors and clinics later.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-600">
            Clinic owner
          </div>
          <div className="mt-1.5 flex items-center gap-2 font-medium text-slate-900">
            <UserOutlined className="text-teal-700" />
            <span>{ownerName || ownerEmail}</span>
          </div>
          <p className="mt-1.5 mb-0 text-xs text-slate-600">
            Prefilled from your verified profile (role: Clinic Owner).
          </p>
        </div>
      </div>

      <Form.Item
        name="slug"
        label="Workspace slug"
        extra="Lowercase letters, numbers, and hyphens only (2-80 characters)."
        rules={[
          {
            validator: async (_, value: string) => {
              const err = validateClinicSlug(value ?? "");
              if (err) throw new Error(err);
            },
          },
        ]}
      >
        <Input
          prefix={<GlobalOutlined className="text-slate-400" />}
          size="large"
          placeholder="arogyam-heart-clinic"
          maxLength={80}
          disabled={isSubmitting}
          onChange={(event) => onSlugChange(event.target.value)}
        />
      </Form.Item>

      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-600">
              Workspace slug preview
            </div>
            <Paragraph className="!mb-0 mt-1 break-all font-mono text-sm text-slate-900">
              /
              <Text strong className="font-mono text-teal-800">
                {slugPreview || "your-clinic-slug"}
              </Text>
            </Paragraph>
            <p className="mt-1 mb-0 text-xs text-slate-600">
              Unique clinic identifier used within your Doctor CRM workspace.
            </p>
          </div>

          {slugStatus.state === "checking" && (
            <Tag
              icon={<LoadingOutlined />}
              className="m-0 border-sky-300 bg-sky-50 text-sky-800"
            >
              Checking
            </Tag>
          )}
          {slugStatus.state === "available" &&
            slugStatus.checkedSlug === slugPreview && (
              <Tag
                icon={<CheckCircleOutlined />}
                className="m-0 border-emerald-300 bg-emerald-50 text-emerald-800"
              >
                Available
              </Tag>
            )}
          {slugStatus.state === "taken" &&
            slugStatus.checkedSlug === slugPreview && (
              <Tag
                icon={<CloseCircleOutlined />}
                className="m-0 border-red-300 bg-red-50 text-red-800"
              >
                Already Taken
              </Tag>
            )}
        </div>

        {slugStatus.state === "taken" &&
          slugStatus.suggestedSlug &&
          slugStatus.checkedSlug === slugPreview && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-700">
              <span>Try an available slug:</span>
              <Button
                type="link"
                size="small"
                className="!h-auto !p-0 font-mono font-medium text-teal-800"
                onClick={() => onApplySuggestedSlug(slugStatus.suggestedSlug!)}
              >
                Use {slugStatus.suggestedSlug}
              </Button>
            </div>
          )}
      </div>
    </div>
  );
}
