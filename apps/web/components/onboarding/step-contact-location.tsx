"use client";

import {
  EnvironmentOutlined,
  MailOutlined,
  PhoneOutlined,
} from "@ant-design/icons";
import { Form, Input, Select } from "antd";
import {
  INDIAN_STATES_AND_UTS,
  validateIndianPhone,
  validateOptionalAddress,
  validateOptionalCity,
  validateOptionalClinicEmail,
  validateOptionalPinCode,
  validateOptionalState,
} from "@/lib/onboarding/validation";

const STATE_OPTIONS = INDIAN_STATES_AND_UTS.map((stateName) => ({
  label: stateName,
  value: stateName,
}));

export function StepContactLocation({
  isSubmitting,
}: {
  isSubmitting: boolean;
}) {
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">
          Contact &amp; Location
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Provide the clinic contact details and practice address in India.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        <Form.Item
          name="phone"
          label="Clinic phone number"
          extra="10-digit Indian mobile or +91 / 0-prefixed number."
          rules={[
            {
              validator: async (_, value: string) => {
                const err = validateIndianPhone(value ?? "");
                if (err) throw new Error(err);
              },
            },
          ]}
        >
          <Input
            prefix={<PhoneOutlined className="text-slate-400" />}
            type="tel"
            size="large"
            placeholder="+91 98765 43210"
            autoComplete="tel"
            disabled={isSubmitting}
          />
        </Form.Item>

        <Form.Item
          name="email"
          label="Clinic email address (optional)"
          extra="Used for clinic communication; optional during setup."
          rules={[
            {
              validator: async (_, value: string) => {
                const err = validateOptionalClinicEmail(value);
                if (err) throw new Error(err);
              },
            },
          ]}
        >
          <Input
            prefix={<MailOutlined className="text-slate-400" />}
            type="email"
            size="large"
            placeholder="care@yourclinic.in"
            autoComplete="email"
            disabled={isSubmitting}
          />
        </Form.Item>
      </div>

      <Form.Item
        name="address"
        label="Street address (optional)"
        rules={[
          {
            validator: async (_, value: string) => {
              const err = validateOptionalAddress(value);
              if (err) throw new Error(err);
            },
          },
        ]}
      >
        <Input
          prefix={<EnvironmentOutlined className="text-slate-400" />}
          size="large"
          placeholder="Building, street, or locality"
          maxLength={250}
          disabled={isSubmitting}
        />
      </Form.Item>

      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
        <Form.Item
          name="city"
          label="City (optional)"
          rules={[
            {
              validator: async (_, value: string) => {
                const err = validateOptionalCity(value);
                if (err) throw new Error(err);
              },
            },
          ]}
        >
          <Input
            size="large"
            placeholder="e.g., Bengaluru"
            maxLength={100}
            disabled={isSubmitting}
          />
        </Form.Item>

        <Form.Item
          name="state"
          label="State / UT (optional)"
          rules={[
            {
              validator: async (_, value: string) => {
                const err = validateOptionalState(value);
                if (err) throw new Error(err);
              },
            },
          ]}
        >
          <Select
            size="large"
            showSearch={{ optionFilterProp: "label" }}
            allowClear
            placeholder="Select state"
            options={STATE_OPTIONS}
            disabled={isSubmitting}
          />
        </Form.Item>

        <Form.Item
          name="pincode"
          label="PIN code (optional)"
          rules={[
            {
              validator: async (_, value: string) => {
                const err = validateOptionalPinCode(value);
                if (err) throw new Error(err);
              },
            },
          ]}
        >
          <Input
            size="large"
            inputMode="numeric"
            placeholder="e.g., 560001"
            maxLength={6}
            disabled={isSubmitting}
          />
        </Form.Item>
      </div>
    </div>
  );
}
