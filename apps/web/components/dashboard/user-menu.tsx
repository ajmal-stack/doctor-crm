"use client";

import React, { useState, useTransition } from "react";
import {
  BankOutlined,
  DownOutlined,
  LogoutOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Avatar, Button, Dropdown, type MenuProps } from "antd";
import { GuardedLink } from "@/components/navigation/unsaved-navigation-guard";
import { logoutAction } from "@/lib/auth/actions";
import { buildDashboardHref, getInitials } from "@/lib/dashboard/navigation";
import { sanitizeSafeAvatarUrl } from "@/lib/profile/validation";
import { type ClinicRole, getClinicRoleLabel } from "@/lib/rbac/permissions";

export function UserMenu({
  fullName,
  email,
  avatarUrl,
  currentRole,
  currentClinicId,
}: {
  fullName: string;
  email: string | null;
  avatarUrl: string | null;
  currentRole: ClinicRole;
  currentClinicId: string;
}) {
  const [isPending, startTransition] = useTransition();
  const [imageError, setImageError] = useState(false);

  const safeAvatarUrl = imageError ? null : sanitizeSafeAvatarUrl(avatarUrl);
  const initials = getInitials(fullName);

  const items: MenuProps["items"] = [
    {
      key: "identity",
      disabled: true,
      label: (
        <div className="min-w-[200px] cursor-default py-1">
          <div className="truncate text-sm font-semibold text-slate-900">
            {fullName}
          </div>
          {email ? (
            <div className="truncate text-xs text-slate-500">{email}</div>
          ) : null}
          <div className="mt-1.5 inline-flex rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-900">
            {getClinicRoleLabel(currentRole)}
          </div>
        </div>
      ),
    },
    { type: "divider" },
    {
      key: "profile",
      icon: <UserOutlined />,
      label: (
        <GuardedLink href={buildDashboardHref("/dashboard/profile", currentClinicId)}>
          My Profile
        </GuardedLink>
      ),
    },
    {
      key: "clinic",
      icon: <BankOutlined />,
      label: (
        <GuardedLink href={buildDashboardHref("/dashboard/clinic", currentClinicId)}>
          Clinic Details
        </GuardedLink>
      ),
    },
    { type: "divider" },
    {
      key: "logout",
      danger: true,
      icon: <LogoutOutlined />,
      disabled: isPending,
      label: isPending ? "Signing out..." : "Sign Out",
      onClick: () => {
        startTransition(() => {
          void logoutAction();
        });
      },
    },
  ];

  return (
    <Dropdown menu={{ items }} trigger={["click"]} placement="bottomRight">
      <Button
        type="text"
        className="flex !h-10 items-center gap-2 !rounded-lg !px-2 hover:!bg-slate-100"
        title="Account menu"
      >
        <span className="sr-only">
          {`Account menu for ${fullName}, ${getClinicRoleLabel(currentRole)}`}
        </span>
        <Avatar
          size={32}
          src={safeAvatarUrl ?? undefined}
          onError={() => {
            setImageError(true);
            return false;
          }}
          className="shrink-0 bg-[#102b3c] text-xs font-semibold text-white"
        >
          {initials}
        </Avatar>
        <span className="hidden max-w-[140px] flex-col items-start text-left leading-tight md:flex">
          <span className="w-full truncate text-xs font-semibold text-slate-900">
            {fullName}
          </span>
          <span className="w-full truncate text-[11px] text-slate-500">
            {getClinicRoleLabel(currentRole)}
          </span>
        </span>
        <DownOutlined className="hidden text-[10px] text-slate-400 sm:inline-block" />
      </Button>
    </Dropdown>
  );
}
