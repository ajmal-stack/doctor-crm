"use client";

import React, { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  CheckOutlined,
  CopyOutlined,
  GlobalOutlined,
  SaveOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Input,
  InputNumber,
  Select,
  Switch,
  Tag,
  Typography,
} from "antd";
import type { ClinicSettingsSummary } from "@/lib/auth/clinic-context";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import { updateClinicOnlineBookingSettingsAction } from "@/lib/online-booking/actions";
import {
  ONLINE_BOOKING_MIN_LEAD_OPTIONS,
  validateClinicOnlineBookingSettingsInput,
} from "@/lib/online-booking/validation";
import { SectionCard } from "./ui-primitives";

const { Text } = Typography;

export function ClinicOnlineBookingSettingsCard({
  clinicId,
  clinicSlug,
  settings,
  globalLaunchEnabled,
}: {
  clinicId: string;
  clinicSlug: string;
  settings: ClinicSettingsSummary | null;
  globalLaunchEnabled: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [onlineBookingEnabled, setOnlineBookingEnabled] = useState(
    Boolean(settings?.online_booking_enabled ?? false)
  );
  const [minLeadMinutes, setMinLeadMinutes] = useState<number>(
    settings?.online_booking_min_lead_minutes ?? 60
  );
  const [maxDays, setMaxDays] = useState<number>(
    settings?.online_booking_max_days ?? 14
  );
  const [maxActivePerUser, setMaxActivePerUser] = useState<number>(
    settings?.online_booking_max_active_per_user ?? 3
  );
  const [publicAddress, setPublicAddress] = useState<string>(
    settings?.public_booking_display_address ?? ""
  );
  const [publicPhone, setPublicPhone] = useState<string>(
    settings?.public_booking_contact_phone
      ? formatIndianPhoneForDisplay(settings.public_booking_contact_phone)
      : ""
  );

  const [copiedLink, setCopiedLink] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "warning";
    text: string;
  } | null>(null);

  const bookingPath = `/book/${clinicSlug}`;

  const handleCopyBookingLink = async () => {
    try {
      const origin =
        typeof window !== "undefined" ? window.location.origin : "";
      await navigator.clipboard.writeText(`${origin}${bookingPath}`);
      setCopiedLink(true);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setCopiedLink(false);
    }
  };

  const handleSave = () => {
    setFeedback(null);
    const validated = validateClinicOnlineBookingSettingsInput({
      clinicId,
      onlineBookingEnabled,
      minLeadMinutes,
      maxDays,
      maxActivePerUser,
      publicBookingDisplayAddress: publicAddress,
      publicBookingContactPhone: publicPhone,
    });

    if (!validated.ok) {
      setFieldErrors(validated.fieldErrors);
      setFeedback({ type: "error", text: validated.message });
      return;
    }

    setFieldErrors({});
    startTransition(async () => {
      const res = await updateClinicOnlineBookingSettingsAction(validated.data);
      if (!res.ok) {
        if (res.fieldErrors) {
          setFieldErrors(res.fieldErrors);
        }
        setFeedback({
          type: res.code === "RATE_LIMITED" ? "warning" : "error",
          text: res.message,
        });
        return;
      }

      setFeedback({
        type: "success",
        text: res.message,
      });
      router.refresh();
    });
  };

  return (
    <SectionCard
      title="Online Patient Booking Settings (Owner Only)"
      description="Configure clinic-level patient self-service booking, public reception contact display, and safety limits."
      extra={
        <Tag
          icon={<GlobalOutlined />}
          color={
            onlineBookingEnabled && globalLaunchEnabled ? "green" : "default"
          }
          className="m-0"
        >
          {onlineBookingEnabled
            ? globalLaunchEnabled
              ? "Live Publicly"
              : "Saved On (Launch Gated)"
            : "Disabled"}
        </Tag>
      }
    >
      <div className="space-y-4">
        {!globalLaunchEnabled ? (
          <Alert
            type="warning"
            showIcon
            title="Platform Launch Safety Gate Active"
            description="Global public online booking launch switch is currently OFF until custom SMTP verification and edge abuse protection are finalized. You can pre-configure your clinic preference and approved public reception contact details safely; /book URLs remain unavailable to patients until platform launch."
            className="rounded-lg"
          />
        ) : null}

        {feedback ? (
          <Alert
            type={feedback.type}
            showIcon
            title={feedback.text}
            className="rounded-lg"
          />
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
          <div>
            <Text strong className="text-slate-900">
              Enable Public Online Patient Booking
            </Text>
            <Text type="secondary" className="block text-xs">
              Doctors must also be individually opted in under Clinic Doctors settings.
            </Text>
          </div>
          <Switch
            aria-label="Enable clinic online booking"
            checked={onlineBookingEnabled}
            disabled={isPending}
            onChange={(checked) => setOnlineBookingEnabled(checked)}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1">
            <label
              htmlFor="clinic-online-min-lead"
              className="block text-xs font-medium text-slate-700"
            >
              Minimum Lead Notice
            </label>
            <Select
              id="clinic-online-min-lead"
              aria-label="Minimum lead notice before slot"
              className="w-full"
              value={minLeadMinutes}
              disabled={isPending}
              onChange={(val) => setMinLeadMinutes(Number(val))}
              options={ONLINE_BOOKING_MIN_LEAD_OPTIONS.map((mins) => ({
                value: mins,
                label:
                  mins === 0
                    ? "Immediate (0 min)"
                    : mins >= 60
                      ? `${mins / 60} hour${mins / 60 > 1 ? "s" : ""}`
                      : `${mins} minutes`,
              }))}
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="clinic-online-max-days"
              className="block text-xs font-medium text-slate-700"
            >
              Advance Window (1–30 Days)
            </label>
            <InputNumber
              id="clinic-online-max-days"
              min={1}
              max={30}
              className="w-full"
              value={maxDays}
              disabled={isPending}
              onChange={(val) => setMaxDays(Number(val ?? 14))}
            />
            {fieldErrors.maxDays ? (
              <p className="m-0 text-xs text-red-600">{fieldErrors.maxDays}</p>
            ) : null}
          </div>

          <div className="space-y-1">
            <label
              htmlFor="clinic-online-max-active"
              className="block text-xs font-medium text-slate-700"
            >
              Max Upcoming Bookings / Account
            </label>
            <InputNumber
              id="clinic-online-max-active"
              min={1}
              max={5}
              className="w-full"
              value={maxActivePerUser}
              disabled={isPending}
              onChange={(val) => setMaxActivePerUser(Number(val ?? 3))}
            />
            {fieldErrors.maxActivePerUser ? (
              <p className="m-0 text-xs text-red-600">
                {fieldErrors.maxActivePerUser}
              </p>
            ) : null}
          </div>

          <div className="space-y-1">
            <span className="block text-xs font-medium text-slate-700">
              Patient Verification Mode
            </span>
            <div className="flex h-8 items-center rounded border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700">
              Email OTP (Mandatory MVP)
            </div>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label
              htmlFor="clinic-public-booking-phone"
              className="block text-xs font-medium text-slate-700"
            >
              Public Reception Phone (optional, explicit consent)
            </label>
            <Input
              id="clinic-public-booking-phone"
              placeholder="Leave blank to keep clinic phone private"
              value={publicPhone}
              disabled={isPending}
              status={fieldErrors.publicBookingContactPhone ? "error" : ""}
              onChange={(e) => setPublicPhone(e.target.value)}
            />
            {fieldErrors.publicBookingContactPhone ? (
              <p className="m-0 text-xs text-red-600">
                {fieldErrors.publicBookingContactPhone}
              </p>
            ) : (
              <p className="m-0 text-[11px] text-slate-500">
                Internal clinic phone & email are never copied automatically to the public page.
              </p>
            )}
          </div>

          <div className="space-y-1">
            <label
              htmlFor="clinic-public-booking-address"
              className="block text-xs font-medium text-slate-700"
            >
              Public Booking Display Address (optional)
            </label>
            <Input
              id="clinic-public-booking-address"
              placeholder="e.g. Floor 2, Main Road Clinic Reception"
              value={publicAddress}
              disabled={isPending}
              status={fieldErrors.publicBookingDisplayAddress ? "error" : ""}
              onChange={(e) => setPublicAddress(e.target.value)}
            />
            {fieldErrors.publicBookingDisplayAddress ? (
              <p className="m-0 text-xs text-red-600">
                {fieldErrors.publicBookingDisplayAddress}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-600">
              Public Clinic Booking Link
            </div>
            <div className="truncate font-mono text-xs text-slate-900">
              {bookingPath}
            </div>
          </div>
          <Button
            size="small"
            icon={copiedLink ? <CheckOutlined /> : <CopyOutlined />}
            onClick={handleCopyBookingLink}
          >
            {copiedLink ? "Copied Link" : "Copy Booking Path"}
          </Button>
        </div>

        <div className="flex justify-end">
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={isPending}
            onClick={handleSave}
          >
            Save Online Booking Settings
          </Button>
        </div>
      </div>
    </SectionCard>
  );
}
