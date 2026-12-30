"use client";

import React, { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircleOutlined,
  MailOutlined,
  SafetyCertificateOutlined,
} from "@ant-design/icons";
import { Alert, Button, Input, Typography } from "antd";
import {
  sendPatientBookingOtpAction,
  verifyPatientBookingOtpAction,
} from "@/lib/online-booking/actions";

const { Text } = Typography;

export function PatientInlineOtpCard({
  mode,
  fixedEmail,
  clinicSlug,
  onVerified,
}: {
  mode: "portal" | "reauth";
  fixedEmail?: string | null;
  clinicSlug?: string | null;
  onVerified?: (verifiedEmail: string) => void;
}) {
  const router = useRouter();
  const [email, setEmail] = useState(fixedEmail ?? "");
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [feedback, setFeedback] = useState<{
    type: "success" | "info" | "warning" | "error";
    text: string;
  } | null>(null);
  const [isSending, startSendTransition] = useTransition();
  const [isVerifying, startVerifyTransition] = useTransition();

  const targetEmail = mode === "reauth" ? (fixedEmail ?? "").trim() : email.trim();

  const handleSendOtp = () => {
    setFeedback(null);
    startSendTransition(async () => {
      const res = await sendPatientBookingOtpAction({
        email: targetEmail,
        clinicSlug: clinicSlug ?? undefined,
        portalMode: mode === "reauth" && clinicSlug ? "booking" : "portal",
      });

      if (!res.ok) {
        setFeedback({
          type:
            res.code === "SMTP_RESTRICTED" || res.code === "RATE_LIMITED"
              ? "warning"
              : "error",
          text: res.message ?? "Unable to send verification code.",
        });
        return;
      }

      setOtpSent(true);
      setFeedback({
        type: "info",
        text:
          res.message ??
          "If an appointment account matches this email and delivery is available, a 6-digit verification code has been sent.",
      });
    });
  };

  const handleVerifyOtp = () => {
    setFeedback(null);
    startVerifyTransition(async () => {
      const res = await verifyPatientBookingOtpAction({
        email: targetEmail,
        token: otpCode,
        clinicSlug: clinicSlug ?? undefined,
      });

      if (!res.ok || !res.data) {
        setFeedback({
          type: res.code === "RATE_LIMITED" ? "warning" : "error",
          text: res.message ?? "Invalid or expired verification code.",
        });
        return;
      }

      setFeedback({
        type: "success",
        text: res.message ?? "Email verified.",
      });
      if (onVerified) {
        onVerified(res.data.verifiedEmail);
      }
      router.refresh();
    });
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-700">
        {mode === "reauth" ? (
          <span>
            For your security, sensitive changes require a fresh verification code sent to{" "}
            <strong className="text-slate-900">{targetEmail}</strong>.
          </span>
        ) : (
          <span>
            Enter the email address used during online appointment booking to receive a 6-digit verification code. For patient privacy, this portal never discloses whether an email is registered.
          </span>
        )}
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={`patient-otp-email-${mode}`}
          className="block text-xs font-medium text-slate-700"
        >
          Patient Email Address
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id={`patient-otp-email-${mode}`}
            type="email"
            autoComplete="email"
            prefix={<MailOutlined className="text-slate-400" />}
            value={targetEmail}
            disabled={mode === "reauth" || isSending || isVerifying}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="patient@example.com"
          />
          <Button
            type="default"
            loading={isSending}
            disabled={!targetEmail || isVerifying}
            onClick={handleSendOtp}
            className="shrink-0"
          >
            {otpSent ? "Resend Code" : "Send 6-Digit Code"}
          </Button>
        </div>
      </div>

      {otpSent ? (
        <div className="space-y-1.5">
          <label
            htmlFor={`patient-otp-code-${mode}`}
            className="block text-xs font-medium text-slate-700"
          >
            Verification Code
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id={`patient-otp-code-${mode}`}
              inputMode="numeric"
              maxLength={8}
              prefix={<SafetyCertificateOutlined className="text-slate-400" />}
              value={otpCode}
              disabled={isVerifying}
              onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ""))}
              placeholder="Enter 6-digit code"
              onPressEnter={() => {
                if (otpCode.length >= 6) {
                  handleVerifyOtp();
                }
              }}
            />
            <Button
              type="primary"
              icon={<CheckCircleOutlined />}
              loading={isVerifying}
              disabled={otpCode.trim().length < 6}
              onClick={handleVerifyOtp}
              className="shrink-0"
            >
              Verify Session
            </Button>
          </div>
          <Text type="secondary" className="block text-[11px]">
            Codes expire automatically after a short window and are limited per email address.
          </Text>
        </div>
      ) : null}

      {feedback ? (
        <Alert
          type={feedback.type}
          showIcon
          className="rounded-lg"
          title={feedback.text}
        />
      ) : null}
    </div>
  );
}
