"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  MailOutlined,
  PhoneOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Alert, Avatar, Button, Form, Input, Tag, Typography } from "antd";
import type { ClinicMembershipSummary } from "@/lib/auth/clinic-context";
import { buildDashboardHref, getInitials } from "@/lib/dashboard/navigation";
import type { UserProfileRecord } from "@/lib/dashboard/data";
import { updateOwnProfileAction } from "@/lib/profile/actions";
import {
  type ProfileFieldErrors,
  sanitizeSafeAvatarUrl,
  validateProfileUpdateInput,
} from "@/lib/profile/validation";
import {
  type ClinicMemberStatus,
  type ClinicRole,
  getClinicRoleLabel,
  getMemberStatusLabel,
} from "@/lib/rbac/permissions";
import { PageHeader, SectionCard, StatusBadge } from "./ui-primitives";

const { Text } = Typography;

export function MyProfileView({
  profile,
  email,
  emailVerified,
  currentClinicId,
  currentClinicName,
  currentRole,
  membershipStatus,
  memberships,
}: {
  profile: UserProfileRecord;
  email: string | null;
  emailVerified: boolean;
  currentClinicId: string;
  currentClinicName: string;
  currentRole: ClinicRole;
  membershipStatus: ClinicMemberStatus;
  memberships: ClinicMembershipSummary[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [fullName, setFullName] = useState(profile.fullName);
  const [phone, setPhone] = useState(profile.phone ?? "");
  const [avatarUrl, setAvatarUrl] = useState(profile.avatarUrl ?? "");
  const [fieldErrors, setFieldErrors] = useState<ProfileFieldErrors>({});
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [previewImgError, setPreviewImgError] = useState(false);

  const safePreviewAvatar = previewImgError
    ? null
    : sanitizeSafeAvatarUrl(avatarUrl);
  const initials = getInitials(fullName || profile.fullName);

  const handleSubmit = () => {
    setFeedback(null);

    const clientCheck = validateProfileUpdateInput({
      fullName,
      phone,
      avatarUrl,
    });

    if (!clientCheck.ok) {
      setFieldErrors(clientCheck.fieldErrors);
      setFeedback({
        type: "error",
        text: "Please fix the highlighted profile fields before saving.",
      });
      return;
    }

    setFieldErrors({});
    startTransition(async () => {
      const result = await updateOwnProfileAction({
        fullName: clientCheck.data.fullName,
        phone: clientCheck.data.phone,
        avatarUrl: clientCheck.data.avatarUrl,
      });

      if (!result.ok) {
        if (result.fieldErrors) {
          setFieldErrors(result.fieldErrors);
        }
        setFeedback({
          type: "error",
          text:
            result.message ??
            "Unable to save your profile right now. Please try again.",
        });
        return;
      }

      if (result.data) {
        setFullName(result.data.fullName);
        setPhone(result.data.phone ?? "");
        setAvatarUrl(result.data.avatarUrl ?? "");
        setPreviewImgError(false);
      }

      setFeedback({
        type: "success",
        text: result.message ?? "Your profile has been updated.",
      });
      router.refresh();
    });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="My Profile"
        subtitle="Manage your personal identity fields and view your active clinic memberships."
        badge={
          <StatusBadge
            label={getClinicRoleLabel(currentRole)}
            tone="info"
          />
        }
        actions={
          <Link href={buildDashboardHref("/dashboard", currentClinicId)}>
            <Button icon={<ArrowLeftOutlined />}>Back to Overview</Button>
          </Link>
        }
      />

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-2">
          <SectionCard
            title="Account Identity"
            description="Authentication credentials and verified membership status."
          >
            <div className="flex items-center gap-4 pb-4">
              <Avatar
                size={64}
                src={safePreviewAvatar ?? undefined}
                onError={() => {
                  setPreviewImgError(true);
                  return false;
                }}
                className="shrink-0 bg-[#102b3c] text-lg font-semibold text-white"
              >
                {initials}
              </Avatar>
              <div className="min-w-0">
                <div className="truncate text-base font-semibold text-slate-900">
                  {fullName.trim() || profile.fullName}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <StatusBadge
                    label={
                      emailVerified ? "Email Verified" : "Verification Pending"
                    }
                    tone={emailVerified ? "success" : "warning"}
                  />
                  <StatusBadge
                    label={getMemberStatusLabel(membershipStatus)}
                    tone={membershipStatus === "active" ? "info" : "warning"}
                  />
                </div>
              </div>
            </div>

            <div className="space-y-3 border-t border-slate-100 pt-4 text-sm">
              <div className="flex items-start gap-2.5">
                <MailOutlined className="mt-1 shrink-0 text-slate-400" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-500">
                    Sign-in Email
                  </div>
                  <div className="truncate font-medium text-slate-900">
                    {email ?? "Not available"}
                  </div>
                  <div className="text-xs text-slate-500">
                    Managed via Supabase Authentication
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <SafetyCertificateOutlined className="mt-1 shrink-0 text-slate-400" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-500">
                    Active Workspace
                  </div>
                  <div className="truncate font-medium text-slate-900">
                    {currentClinicName} ({getClinicRoleLabel(currentRole)})
                  </div>
                </div>
              </div>
            </div>
          </SectionCard>

          <SectionCard
            title="Clinic Memberships"
            description="Clinics where your account currently holds an active membership."
          >
            <ul className="space-y-2.5">
              {memberships.map((membership) => {
                const isSelected = membership.clinic_id === currentClinicId;
                return (
                  <li
                    key={membership.clinic_id}
                    className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 ${
                      isSelected
                        ? "border-teal-200 bg-teal-50/40"
                        : "border-slate-200 bg-white"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-slate-900">
                        {membership.clinics?.name ?? "Clinic Workspace"}
                      </div>
                      <div className="truncate font-mono text-xs text-slate-500">
                        /{membership.clinics?.slug ?? "clinic"}
                      </div>
                    </div>
                    <Tag className="m-0 shrink-0 border-slate-200 bg-white text-slate-700">
                      {getClinicRoleLabel(membership.role)}
                    </Tag>
                  </li>
                );
              })}
            </ul>
          </SectionCard>
        </div>

        <SectionCard
          title="Personal Profile Settings"
          description="Only your name, contact phone number, and optional HTTPS avatar URL can be updated here."
          className="lg:col-span-3"
        >
          {feedback ? (
            <Alert
              showIcon
              type={feedback.type}
              icon={
                feedback.type === "success" ? <CheckCircleOutlined /> : undefined
              }
              title={feedback.text}
              className="mb-5 rounded-lg"
            />
          ) : null}

          <Form layout="vertical" onFinish={handleSubmit} noValidate>
            <Form.Item
              htmlFor="profile-full-name"
              label="Full Name"
              required
              validateStatus={fieldErrors.fullName ? "error" : undefined}
              help={
                fieldErrors.fullName ??
                "Displayed across the clinic workspace and staff directory (2 to 100 characters)."
              }
            >
              <Input
                id="profile-full-name"
                prefix={<UserOutlined className="text-slate-400" />}
                value={fullName}
                onChange={(e) => {
                  setFullName(e.target.value);
                  if (fieldErrors.fullName) {
                    setFieldErrors((prev) => ({ ...prev, fullName: undefined }));
                  }
                }}
                maxLength={100}
                placeholder="Dr. Aditi Sharma"
                disabled={isPending}
                autoComplete="name"
              />
            </Form.Item>

            <Form.Item
              htmlFor="profile-phone"
              label="Phone Number"
              validateStatus={fieldErrors.phone ? "error" : undefined}
              help={
                fieldErrors.phone ??
                "Optional personal contact number (7 to 20 digits, spaces, hyphens, or leading +)."
              }
            >
              <Input
                id="profile-phone"
                prefix={<PhoneOutlined className="text-slate-400" />}
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  if (fieldErrors.phone) {
                    setFieldErrors((prev) => ({ ...prev, phone: undefined }));
                  }
                }}
                maxLength={20}
                placeholder="+91 9876543210"
                disabled={isPending}
                autoComplete="tel"
              />
            </Form.Item>

            <Form.Item
              htmlFor="profile-avatar-url"
              label="Avatar Image URL"
              validateStatus={fieldErrors.avatarUrl ? "error" : undefined}
              help={
                fieldErrors.avatarUrl ??
                "Optional public https:// image URL. Leave blank to display your initials."
              }
            >
              <Input
                id="profile-avatar-url"
                value={avatarUrl}
                onChange={(e) => {
                  setAvatarUrl(e.target.value);
                  setPreviewImgError(false);
                  if (fieldErrors.avatarUrl) {
                    setFieldErrors((prev) => ({
                      ...prev,
                      avatarUrl: undefined,
                    }));
                  }
                }}
                maxLength={2048}
                placeholder="https://example.com/avatar.png"
                disabled={isPending}
                autoComplete="url"
              />
            </Form.Item>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
              <Text type="secondary" className="text-xs">
                Clinic roles and account permissions are administered separately by
                clinic owners.
              </Text>
              <Button
                type="primary"
                htmlType="submit"
                icon={<SaveOutlined />}
                loading={isPending}
                disabled={isPending}
              >
                {isPending ? "Saving..." : "Save Profile"}
              </Button>
            </div>
          </Form>
        </SectionCard>
      </div>
    </div>
  );
}
