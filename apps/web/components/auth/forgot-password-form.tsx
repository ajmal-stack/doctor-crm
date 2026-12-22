"use client";

import { MailOutlined } from "@ant-design/icons";
import { Alert, App as AntdApp, Button, Form, Input, Typography } from "antd";
import Link from "next/link";
import { useState, useTransition } from "react";
import { forgotPasswordAction } from "@/lib/auth/actions";
import { validateEmail } from "@/lib/auth/validation";

const { Paragraph, Text, Title } = Typography;

interface ForgotPasswordValues {
  email: string;
}

export function ForgotPasswordForm() {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<ForgotPasswordValues>();
  const [isPending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const handleSubmit = (values: ForgotPasswordValues) => {
    setFeedback(null);
    startTransition(async () => {
      const result = await forgotPasswordAction({ email: values.email });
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
        "If an account exists for that email address, recovery instructions have been sent.";
      setFeedback({ type: "success", text });
      message.success("Recovery request processed.");
    });
  };

  return (
    <div className="space-y-5">
      <div>
        <Title level={4} className="!mb-1">
          Reset your password
        </Title>
        <Paragraph type="secondary" className="!mb-0">
          Enter the email address linked to your account and we&apos;ll send a
          recovery link.
        </Paragraph>
      </div>

      {feedback && (
        <Alert type={feedback.type} showIcon title={feedback.text} />
      )}

      <Form<ForgotPasswordValues>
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

        <Form.Item className="!mb-0">
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            block
            loading={isPending}
            disabled={isPending}
          >
            {isPending ? "Sending link..." : "Send reset link"}
          </Button>
        </Form.Item>
      </Form>

      <div className="border-t border-slate-100 pt-4 text-center">
        <Text type="secondary">
          Remembered your password?{" "}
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
