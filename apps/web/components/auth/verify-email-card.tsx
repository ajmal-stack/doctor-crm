"use client";

import { MailOutlined } from "@ant-design/icons";
import { Alert, App as AntdApp, Button, Form, Input, Typography } from "antd";
import Link from "next/link";
import { useState, useTransition } from "react";
import { resendVerificationAction } from "@/lib/auth/actions";
import { validateEmail } from "@/lib/auth/validation";

const { Paragraph, Text, Title } = Typography;

interface ResendValues {
  email: string;
}

export function VerifyEmailCard({
  initialEmail,
  errorNotice,
  nextPath,
}: {
  initialEmail?: string | null;
  errorNotice?: string | null;
  nextPath?: string | null;
}) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<ResendValues>();
  const [isPending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const handleResend = (values: ResendValues) => {
    setFeedback(null);
    startTransition(async () => {
      const result = await resendVerificationAction({
        email: values.email,
        next: nextPath,
      });
      if (!result.ok) {
        if (result.fieldErrors?.email) {
          form.setFields([
            { name: "email", errors: [result.fieldErrors.email] },
          ]);
        }
        if (result.message) {
          setFeedback({ type: "error", text: result.message });
          message.error(result.message);
        }
        return;
      }

      const text =
        result.message ??
        "If an unverified account exists for that email, a new verification link has been sent.";
      setFeedback({ type: "success", text });
      message.success("Verification email request processed.");
    });
  };

  return (
    <div className="space-y-5">
      <div>
        <Title level={4} className="!mb-1">
          Verify your email address
        </Title>
        <Paragraph type="secondary" className="!mb-0">
          {initialEmail ? (
            <>
              If an eligible account was created for{" "}
              <Text strong>{initialEmail}</Text>, check your inbox and spam
              folder for the confirmation link.
            </>
          ) : (
            "Please confirm your email address using the link sent to your inbox before signing in."
          )}
        </Paragraph>
      </div>

      {errorNotice && <Alert type="error" showIcon title={errorNotice} />}

      {feedback && (
        <Alert type={feedback.type} showIcon title={feedback.text} />
      )}

      <Form<ResendValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        noValidate
        initialValues={initialEmail ? { email: initialEmail } : undefined}
        onFinish={handleResend}
      >
        <Form.Item
          name="email"
          label="Need a new verification link?"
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

        <Form.Item className="!mb-0">
          <Button
            type="default"
            htmlType="submit"
            size="large"
            block
            loading={isPending}
            disabled={isPending}
          >
            {isPending ? "Sending..." : "Resend verification email"}
          </Button>
        </Form.Item>
      </Form>

      <div className="border-t border-slate-100 pt-4 text-center">
        <Text type="secondary">
          Already verified?{" "}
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
