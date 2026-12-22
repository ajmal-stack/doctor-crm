"use client";

import { ExclamationCircleOutlined, LockOutlined } from "@ant-design/icons";
import {
  Alert,
  App as AntdApp,
  Button,
  Form,
  Input,
  Typography,
} from "antd";
import Link from "next/link";
import { useState, useTransition } from "react";
import { resetPasswordAction } from "@/lib/auth/actions";
import {
  validateConfirmPassword,
  validatePassword,
} from "@/lib/auth/validation";

const { Paragraph, Text, Title } = Typography;

interface ResetPasswordValues {
  password: string;
  confirmPassword: string;
}

export function ResetPasswordForm({
  recoveryValid,
  isOrdinarySession = false,
  errorReason,
}: {
  recoveryValid: boolean;
  isOrdinarySession?: boolean;
  errorReason?: string | null;
}) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<ResetPasswordValues>();
  const [isPending, startTransition] = useTransition();
  const [actionError, setActionError] = useState<string | null>(null);

  if (!recoveryValid) {
    return (
      <div className="space-y-6 py-2 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-amber-50 text-amber-600 ring-1 ring-amber-200">
          <ExclamationCircleOutlined className="text-2xl" />
        </div>

        <div className="space-y-2">
          <Title level={4} className="!mb-0">
            {isOrdinarySession
              ? "Recovery link required"
              : "Invalid or expired recovery link"}
          </Title>
          <Paragraph type="secondary" className="!mb-0">
            {errorReason ??
              "For your security, password resets require a valid recovery session from an active reset email."}
          </Paragraph>
        </div>

        <div className="flex flex-col gap-3">
          <Link href="/forgot-password" className="block w-full">
            <Button
              type="primary"
              size="large"
              block
              className="rounded-[10px] bg-[#0f766e] text-white hover:bg-[#115e59]"
            >
              Request a reset link
            </Button>
          </Link>
          <Link
            href={isOrdinarySession ? "/post-auth" : "/login"}
            className="block w-full"
          >
            <Button size="large" block>
              {isOrdinarySession ? "Return to workspace" : "Back to sign in"}
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  const handleSubmit = (values: ResetPasswordValues) => {
    setActionError(null);
    startTransition(async () => {
      const result = await resetPasswordAction({
        password: values.password,
        confirmPassword: values.confirmPassword,
      });

      if (result && !result.ok) {
        if (result.fieldErrors) {
          form.setFields([
            ...(result.fieldErrors.password
              ? [
                  {
                    name: "password" as const,
                    errors: [result.fieldErrors.password],
                  },
                ]
              : []),
            ...(result.fieldErrors.confirmPassword
              ? [
                  {
                    name: "confirmPassword" as const,
                    errors: [result.fieldErrors.confirmPassword],
                  },
                ]
              : []),
          ]);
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
          Choose a new password
        </Title>
        <Paragraph type="secondary" className="!mb-0">
          Your recovery session is verified. Set a strong new password below.
        </Paragraph>
      </div>

      {actionError && <Alert type="error" showIcon title={actionError} />}

      <Form<ResetPasswordValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        noValidate
        onFinish={handleSubmit}
        autoComplete="off"
      >
        <Form.Item
          name="password"
          label="New password"
          extra="Minimum 8 characters with uppercase, lowercase, and a number."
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
            placeholder="Enter new password"
            autoComplete="new-password"
            disabled={isPending}
          />
        </Form.Item>

        <Form.Item
          name="confirmPassword"
          label="Confirm new password"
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
            placeholder="Re-enter new password"
            autoComplete="new-password"
            disabled={isPending}
          />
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
            {isPending ? "Updating password..." : "Update password"}
          </Button>
        </Form.Item>
      </Form>

      <div className="border-t border-slate-100 pt-4 text-center">
        <Text type="secondary">
          <Link
            href="/login"
            className="font-medium text-teal-700 hover:text-teal-800"
          >
            Back to sign in
          </Link>
        </Text>
      </div>
    </div>
  );
}
