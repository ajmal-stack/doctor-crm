"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeftOutlined, LockOutlined } from "@ant-design/icons";
import { Button, Descriptions, Typography } from "antd";
import type { ClinicSummary } from "@/lib/auth/clinic-context";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import { type ClinicRole, getClinicRoleLabel } from "@/lib/rbac/permissions";
import { ClinicAppointmentPoliciesCard } from "./clinic-appointment-policies-card";
import {
  ClinicOnlineBookingSettingsCard,
} from "./clinic-online-booking-settings-card";
import {
  PageHeader,
  SectionCard,
  SecurityNoticeBanner,
  StatusBadge,
} from "./ui-primitives";

const { Text } = Typography;

function formatDisplayValue(value: string | null | undefined, fallback = "Not provided") {
  const trimmed = (value ?? "").trim();
  return trimmed ? trimmed : fallback;
}

export function ClinicDetailsView({
  clinic,
  role,
  globalLaunchEnabled = false,
}: {
  clinic: ClinicSummary;
  role: ClinicRole;
  globalLaunchEnabled?: boolean;
}) {
  const settings = clinic.clinic_settings;
  const clinicStatusTone =
    clinic.status === "active"
      ? "success"
      : clinic.status === "suspended"
        ? "error"
        : "warning";

  const statusLabel =
    clinic.status.charAt(0).toUpperCase() + clinic.status.slice(1);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Clinic Details"
        subtitle={`Read-only workspace identity, location, and default clinic configuration for ${clinic.name}.`}
        badge={<StatusBadge label={statusLabel} tone={clinicStatusTone} />}
        actions={
          <Link href={buildDashboardHref("/dashboard", clinic.id)}>
            <Button icon={<ArrowLeftOutlined />}>Back to Overview</Button>
          </Link>
        }
      />

      <SecurityNoticeBanner
        title="Read-only clinic record"
        description={`You are viewing this clinic as ${getClinicRoleLabel(role)}. Direct clinic profile and settings modifications are locked to hardened administrative workflows in the current release.`}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard
          title="Clinic Identity & Contact"
          description="Registered clinic name, workspace slug, and primary contact channels."
          extra={
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
              <LockOutlined /> Read-only
            </span>
          }
        >
          <Descriptions
            column={1}
            size="small"
            styles={{
              label: { width: 160, color: "#475569", fontWeight: 500 },
              content: { color: "#0f172a" },
            }}
          >
            <Descriptions.Item label="Clinic Name">
              <span className="font-semibold text-slate-900">{clinic.name}</span>
            </Descriptions.Item>
            <Descriptions.Item label="Workspace Slug">
              <Text className="font-mono text-xs text-slate-800">
                /{clinic.slug}
              </Text>
            </Descriptions.Item>
            <Descriptions.Item label="Clinic Status">
              <StatusBadge label={statusLabel} tone={clinicStatusTone} />
            </Descriptions.Item>
            <Descriptions.Item label="Primary Phone">
              {clinic.phone
                ? formatIndianPhoneForDisplay(clinic.phone)
                : "Not provided"}
            </Descriptions.Item>
            <Descriptions.Item label="Clinic Email">
              {formatDisplayValue(clinic.email)}
            </Descriptions.Item>
          </Descriptions>
        </SectionCard>

        <SectionCard
          title="Location & Scheduling Defaults"
          description="Physical address details and clinic-wide scheduling baselines."
          extra={
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
              <LockOutlined /> Read-only
            </span>
          }
        >
          <Descriptions
            column={1}
            size="small"
            styles={{
              label: { width: 175, color: "#475569", fontWeight: 500 },
              content: { color: "#0f172a" },
            }}
          >
            <Descriptions.Item label="Street Address">
              {formatDisplayValue(clinic.address)}
            </Descriptions.Item>
            <Descriptions.Item label="City & State">
              {[clinic.city, clinic.state].filter(Boolean).join(", ") ||
                "Not provided"}
            </Descriptions.Item>
            <Descriptions.Item label="PIN Code">
              {formatDisplayValue(clinic.pincode)}
            </Descriptions.Item>
            <Descriptions.Item label="Appointment Slot">
              {settings?.appointment_duration
                ? `${settings.appointment_duration} minutes`
                : "15 minutes (default)"}
            </Descriptions.Item>
            <Descriptions.Item label="Timezone & Currency">
              {`${settings?.timezone ?? "Asia/Kolkata"} · ${settings?.currency ?? "INR"}`}
            </Descriptions.Item>
            <Descriptions.Item label="Online Booking">
              <StatusBadge
                label={settings?.online_booking_enabled ? "Enabled" : "Disabled"}
                tone={settings?.online_booking_enabled ? "success" : "neutral"}
              />
            </Descriptions.Item>
          </Descriptions>
        </SectionCard>
      </div>

      {role === "owner" ? (
        <div className="space-y-6">
          <ClinicOnlineBookingSettingsCard
            key={clinic.id}
            clinicId={clinic.id}
            clinicSlug={clinic.slug}
            settings={settings}
            globalLaunchEnabled={globalLaunchEnabled}
          />
          <ClinicAppointmentPoliciesCard
            key={clinic.id}
            clinicId={clinic.id}
            settings={settings}
          />
        </div>
      ) : null}
    </div>
  );
}
