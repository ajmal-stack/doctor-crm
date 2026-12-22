"use client";

import {
  CalendarOutlined,
  ClockCircleOutlined,
  DollarOutlined,
  GlobalOutlined,
} from "@ant-design/icons";
import { Form, Radio, Tag } from "antd";
import {
  APPOINTMENT_DURATION_OPTIONS,
  DEFAULT_CLINIC_CURRENCY,
  DEFAULT_CLINIC_TIMEZONE,
  validateAppointmentDuration,
} from "@/lib/onboarding/validation";

export function StepClinicPreferences({
  selectedDuration,
  isSubmitting,
}: {
  selectedDuration: number;
  isSubmitting: boolean;
}) {
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">
          Clinic Preferences
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Set your default consultation slot length and regional settings.
        </p>
      </div>

      <Form.Item
        name="appointmentDuration"
        label="Default appointment duration"
        rules={[
          {
            validator: async (_, value: number) => {
              const err = validateAppointmentDuration(value);
              if (err) throw new Error(err);
            },
          },
        ]}
      >
        <Radio.Group disabled={isSubmitting} className="w-full">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {APPOINTMENT_DURATION_OPTIONS.map((minutes) => {
              const isSelected = selectedDuration === minutes;
              return (
                <label
                  key={minutes}
                  className={`flex cursor-pointer flex-col gap-1 rounded-xl border p-3.5 transition-colors focus-within:ring-2 focus-within:ring-teal-700 ${
                    isSelected
                      ? "border-teal-700 bg-teal-50/70"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <Radio value={minutes} className="!m-0">
                      <span className="font-semibold text-slate-900">
                        {minutes} min
                      </span>
                    </Radio>
                    {minutes === 15 && (
                      <Tag className="m-0 border-teal-300 bg-teal-50 text-teal-800">
                        Default
                      </Tag>
                    )}
                  </div>
                  <span className="pl-6 text-xs text-slate-600">
                    <ClockCircleOutlined className="mr-1" />
                    Per visit slot
                  </span>
                </label>
              );
            })}
          </div>
        </Radio.Group>
      </Form.Item>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-slate-600">
            <GlobalOutlined className="text-teal-700" />
            <span>Timezone</span>
          </div>
          <div className="mt-1.5 font-medium text-slate-900">
            {DEFAULT_CLINIC_TIMEZONE}
          </div>
          <p className="mt-1 mb-0 text-xs text-slate-600">
            Indian Standard Time (UTC+05:30)
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-slate-600">
            <DollarOutlined className="text-teal-700" />
            <span>Currency</span>
          </div>
          <div className="mt-1.5 font-medium text-slate-900">
            {DEFAULT_CLINIC_CURRENCY} (Indian Rupee)
          </div>
          <p className="mt-1 mb-0 text-xs text-slate-600">
            Default billing &amp; fee currency
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-medium text-slate-900">
            <CalendarOutlined className="text-teal-700" />
            <span>Online patient booking</span>
          </div>
          <Tag className="m-0 border-slate-300 bg-white text-slate-700">
            Disabled by default
          </Tag>
        </div>
        <p className="mt-1.5 mb-0 text-xs text-slate-600">
          Public online appointment booking starts disabled in Phase 2.3 and can
          be configured once appointment scheduling is enabled.
        </p>
      </div>
    </div>
  );
}
