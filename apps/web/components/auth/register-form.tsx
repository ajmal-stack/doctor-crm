"use client";

import { LockOutlined, MailOutlined, UserOutlined } from "@ant-design/icons";
import {
  Alert,
  App as AntdApp,
  Button,
  Checkbox,
  Form,
  Input,
  Typography,
} from "antd";
import Link from "next/link";
import { useState, useTransition } from "react";
import { registerAction, type AuthActionResult } from "@/lib/auth/actions";
import {
  validateConfirmPassword,
  validateEmail,
  validateFullName,
  validatePassword,
} from "@/lib/auth/validation";

const { Paragraph, Text, Title } = Typography;

interface RegisterFormValues {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
  termsAccepted: boolean;
}

export function RegisterForm({ nextPath }: { nextPath?: string | null }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<RegisterFormValues>();
  const [isPending, startTransition] = useTransition();
  const [actionError, setActionError] = useState<string | null>(null);

  const handleSubmit = (values: RegisterFormValues) => {
    setActionError(null);
    startTransition(async () => {
      const result: AuthActionResult | undefined = await registerAction({
        fullName: values.fullName,
        email: values.email,
        password: values.password,
        confirmPassword: values.confirmPassword,
        termsAccepted: Boolean(values.termsAccepted),
        next: nextPath,
      });

      if (result && !result.ok) {
        if (result.fieldErrors) {
          const fields = Object.entries(result.fieldErrors)
            .filter(([, err]) => Boolean(err))
            .map(([name, err]) => ({
              name: name as keyof RegisterFormValues,
              errors: [err as string],
            }));
          if (fields.length > 0) {
            form.setFields(fields);
          }
        }
        if (result.message) {
          setActionError(result.message);
          message.error(result.message);
        }
      }
    });
  };

  return (
    <div className="space-y-5">
      <div>
        <Title level={4} className="!mb-1">
          Create your account
        </Title>
        <Paragraph type="secondary" className="!mb-0">
          Sign up to verify your email and get started with Doctor CRM.
        </Paragraph>
      </div>

      {actionError && <Alert type="error" showIcon title={actionError} />}

      <Form<RegisterFormValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        noValidate
        onFinish={handleSubmit}
        autoComplete="on"
      >
        <Form.Item
          name="fullName"
          label="Full name"
          rules={[
            {
              validator: async (_, value: string) => {
                const err = validateFullName(value ?? "");
                if (err) throw new Error(err);
              },
            },
          ]}
        >
          <Input
            prefix={<UserOutlined className="text-slate-400" />}
            size="large"
            placeholder="Dr. Asha Patel"
            autoComplete="name"
            disabled={isPending}
          />
        </Form.Item>

        <Form.Item
          name="email"
          label="Email address"
          rules={[
            {
              validator: async (_, value: string) => {
                const err = validateEmail(value ?? "");
                if (err) throw new Error(err);
              },
            },
          ]}
        >
          <Input
            prefix={<MailOutlined className="text-slate-400" />}
            type="email"
            size="large"
            placeholder="doctor@clinic.com"
            autoComplete="email"
            disabled={isPending}
          />
        </Form.Item>

        <Form.Item
          name="password"
          label="Password"
          extra="8+ characters including uppercase, lowercase, and a number."
          rules={[
            {
              validator: async (_, value: string) => {
                const err = validatePassword(value ?? "");
                if (err) throw new Error(err);
              },
            },
          ]}
        >
          <Input.Password
            prefix={<LockOutlined className="text-slate-400" />}
            size="large"
            placeholder="Create a strong password"
            autoComplete="new-password"
            disabled={isPending}
          />
        </Form.Item>

        <Form.Item
          name="confirmPassword"
          label="Confirm password"
          dependencies={["password"]}
          rules={[
            ({ getFieldValue }) => ({
              validator: async (_, value: string) => {
                const password = (getFieldValue("password") as string) ?? "";
                const err = validateConfirmPassword(password, value ?? "");
                if (err) throw new Error(err);
              },
            }),
          ]}
        >
          <Input.Password
            prefix={<LockOutlined className="text-slate-400" />}
            size="large"
            placeholder="Re-enter your password"
            autoComplete="new-password"
            disabled={isPending}
          />
        </Form.Item>

        <Form.Item
          name="termsAccepted"
          valuePropName="checked"
          rules={[
            {
              validator: async (_, value: boolean) => {
                if (!value) {
                  throw new Error(
                    "You must accept the Terms of Service and Privacy Policy."
                  );
                }
              },
            },
          ]}
        >
          <Checkbox disabled={isPending}>
            <span className="text-sm text-slate-600">
              I agree to the Doctor CRM Terms &amp; Privacy Policy.
            </span>
          </Checkbox>
        </Form.Item>

        <Form.Item className="!mb-0">
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            block
            loading={isPending}
            disabled={isPending}
          >
            {isPending ? "Creating account..." : "Create account"}
          </Button>
        </Form.Item>
      </Form>

      <div className="border-t border-slate-100 pt-4 text-center">
        <Text type="secondary">
          Already have an account?{" "}
          <Link
            href={
              nextPath === "/invite/accept"
                ? "/login?next=%2Finvite%2Faccept"
                : "/login"
            }
            className="font-medium text-teal-700 hover:text-teal-800"
          >
            Sign in
          </Link>
        </Text>
      </div>
    </div>
  );
}
