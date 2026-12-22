"use client";

import { LockOutlined, MailOutlined } from "@ant-design/icons";
import { Alert, App as AntdApp, Button, Form, Input, Typography } from "antd";
import Link from "next/link";
import { useState, useTransition } from "react";
import { loginAction, type AuthActionResult } from "@/lib/auth/actions";
import { validateEmail, validateLoginPassword } from "@/lib/auth/validation";

const { Paragraph, Text, Title } = Typography;

interface LoginFormValues {
  email: string;
  password: string;
}

export function LoginForm({
  nextPath,
  statusNotice,
  initialError,
}: {
  nextPath?: string | null;
  statusNotice?: string | null;
  initialError?: string | null;
}) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<LoginFormValues>();
  const [isPending, startTransition] = useTransition();
  const [actionResult, setActionResult] = useState<AuthActionResult | null>(
    initialError ? { ok: false, message: initialError } : null
  );

  const handleSubmit = (values: LoginFormValues) => {
    setActionResult(null);
    startTransition(async () => {
      const result = await loginAction({
        email: values.email,
        password: values.password,
        next: nextPath,
      });

      if (result && !result.ok) {
        setActionResult(result);
        if (result.fieldErrors) {
          form.setFields([
            ...(result.fieldErrors.email
              ? [{ name: "email" as const, errors: [result.fieldErrors.email] }]
              : []),
            ...(result.fieldErrors.password
              ? [
                  {
                    name: "password" as const,
                    errors: [result.fieldErrors.password],
                  },
                ]
              : []),
          ]);
        }
        if (result.message) {
          message.error(result.message);
        }
      }
    });
  };

  return (
    <div className="space-y-5">
      <div>
        <Title level={4} className="!mb-1">
          Sign in to your account
        </Title>
        <Paragraph type="secondary" className="!mb-0">
          Enter your credentials to access your clinic workspace.
        </Paragraph>
      </div>

      {statusNotice && !actionResult?.message && (
        <Alert type="success" showIcon title={statusNotice} />
      )}

      {actionResult && !actionResult.ok && actionResult.message && (
        <Alert
          type="error"
          showIcon
          title={actionResult.message}
          action={
            actionResult.needsVerification && actionResult.email ? (
              <Link
                href={
                  nextPath === "/invite/accept"
                    ? `/verify-email?email=${encodeURIComponent(actionResult.email)}&next=%2Finvite%2Faccept`
                    : `/verify-email?email=${encodeURIComponent(actionResult.email)}`
                }
                className="font-medium text-teal-700 hover:text-teal-800"
              >
                Resend link
              </Link>
            ) : undefined
          }
        />
      )}

      <Form<LoginFormValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        noValidate
        onFinish={handleSubmit}
        autoComplete="on"
      >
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
          rules={[
            {
              validator: async (_, value: string) => {
                const err = validateLoginPassword(value ?? "");
                if (err) throw new Error(err);
              },
            },
          ]}
        >
          <Input.Password
            prefix={<LockOutlined className="text-slate-400" />}
            size="large"
            placeholder="Enter your password"
            autoComplete="current-password"
            disabled={isPending}
          />
        </Form.Item>

        <div className="mb-5 flex justify-end">
          <Link
            href="/forgot-password"
            className="text-sm font-medium text-teal-700 hover:text-teal-800"
          >
            Forgot password?
          </Link>
        </div>

        <Form.Item className="!mb-0">
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            block
            loading={isPending}
            disabled={isPending}
          >
            {isPending ? "Signing in..." : "Sign in"}
          </Button>
        </Form.Item>
      </Form>

      <div className="border-t border-slate-100 pt-4 text-center">
        <Text type="secondary">
          New to Doctor CRM?{" "}
          <Link
            href={
              nextPath === "/invite/accept"
                ? "/register?next=%2Finvite%2Faccept"
                : "/register"
            }
            className="font-medium text-teal-700 hover:text-teal-800"
          >
            Create an account
          </Link>
        </Text>
      </div>
    </div>
  );
}
