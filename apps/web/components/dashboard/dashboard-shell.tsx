"use client";

import React, { useState } from "react";
import { usePathname } from "next/navigation";
import {
  ApartmentOutlined,
  BankOutlined,
  BarChartOutlined,
  CalendarOutlined,
  ClockCircleOutlined,
  CreditCardOutlined,
  DashboardOutlined,
  DesktopOutlined,
  IdcardOutlined,
  MedicineBoxOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  SolutionOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Breadcrumb, Button, Drawer, Tooltip } from "antd";
import {
  GuardedLink,
  UnsavedNavigationProvider,
} from "@/components/navigation/unsaved-navigation-guard";
import type { ClinicMembershipSummary } from "@/lib/auth/clinic-context";
import {
  buildDashboardHref,
  type DashboardNavIconKey,
  getActiveNavKey,
  getAuthorizedNavGroups,
  getDashboardBreadcrumbs,
} from "@/lib/dashboard/navigation";
import type { ClinicRole } from "@/lib/rbac/permissions";
import { ClinicSwitcher } from "./clinic-switcher";
import { UserMenu } from "./user-menu";

function renderNavIcon(icon: DashboardNavIconKey): React.ReactNode {
  switch (icon) {
    case "overview":
      return <DashboardOutlined />;
    case "staff":
      return <TeamOutlined />;
    case "appointments":
      return <CalendarOutlined />;
    case "patients":
      return <SolutionOutlined />;
    case "doctors":
      return <MedicineBoxOutlined />;
    case "schedules":
      return <ClockCircleOutlined />;
    case "queue":
      return <ApartmentOutlined />;
    case "devices":
      return <DesktopOutlined />;
    case "reports":
      return <BarChartOutlined />;
    case "billing":
      return <CreditCardOutlined />;
    case "clinic":
      return <BankOutlined />;
    case "profile":
      return <UserOutlined />;
    default:
      return <IdcardOutlined />;
  }
}

export function DashboardShell({
  children,
  clinicId,
  clinicName,
  clinicSlug,
  currentRole,
  memberships,
  userFullName,
  userEmail,
  userAvatarUrl,
}: {
  children: React.ReactNode;
  clinicId: string;
  clinicName: string;
  clinicSlug: string;
  currentRole: ClinicRole;
  memberships: ClinicMembershipSummary[];
  userFullName: string;
  userEmail: string | null;
  userAvatarUrl: string | null;
}) {
  const pathname = usePathname() || "/dashboard";
  const [collapsed, setCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const navGroups = getAuthorizedNavGroups(currentRole);
  const activeKey = getActiveNavKey(pathname);
  const breadcrumbs = getDashboardBreadcrumbs(pathname, clinicId);

  const renderSidebarNavigation = (isCollapsed: boolean, isMobile = false) => (
    <div className="flex h-full flex-col bg-[#102b3c] text-slate-100">
      <div
        className={`flex h-16 shrink-0 items-center border-b border-[#1d3e53] ${
          isCollapsed ? "justify-center px-2" : "justify-between px-4"
        }`}
      >
        <GuardedLink
          href={buildDashboardHref("/dashboard", clinicId)}
          onClick={isMobile ? () => setMobileDrawerOpen(false) : undefined}
          onNavigationAttempt={
            isMobile ? () => setMobileDrawerOpen(false) : undefined
          }
          className="flex min-w-0 items-center gap-2.5 rounded-lg py-1 text-white focus-visible:outline-white"
        >
          <span
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#0f766e] text-base text-white shadow-xs"
            aria-hidden="true"
          >
            <MedicineBoxOutlined />
          </span>
          {!isCollapsed ? (
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold tracking-tight text-white">
                Doctor CRM
              </span>
              <span className="block truncate text-[11px] text-slate-300">
                Clinical Workspace
              </span>
            </span>
          ) : null}
        </GuardedLink>
      </div>

      <nav
        aria-label="Dashboard navigation"
        className="flex-1 space-y-5 overflow-y-auto px-2.5 py-4"
      >
        {navGroups.map((group) => (
          <div key={group.id} className="space-y-1.5">
            {!isCollapsed ? (
              <div className="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {group.label}
              </div>
            ) : (
              <div
                className="mx-2 my-1 border-t border-[#1d3e53]"
                aria-hidden="true"
              />
            )}

            <ul className="space-y-1">
              {group.items.map((item) => {
                const iconNode = renderNavIcon(item.icon);

                if (item.disabled || !item.href) {
                  const disabledNode = (
                    <div
                      aria-disabled="true"
                      className={`flex cursor-not-allowed items-center rounded-lg px-2.5 py-2 text-sm text-slate-400/90 opacity-75 ${
                        isCollapsed ? "justify-center" : "justify-between gap-2"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span className="shrink-0 text-base" aria-hidden="true">
                          {iconNode}
                        </span>
                        {!isCollapsed ? (
                          <span className="truncate">{item.label}</span>
                        ) : null}
                      </span>
                      {!isCollapsed && item.comingSoon ? (
                        <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                          Soon
                        </span>
                      ) : null}
                    </div>
                  );

                  return (
                    <li key={item.key}>
                      <Tooltip
                        title={
                          isCollapsed
                            ? `${item.label} (Coming Soon)`
                            : item.description ?? "Available in an upcoming clinical module"
                        }
                        placement="right"
                      >
                        {disabledNode}
                      </Tooltip>
                    </li>
                  );
                }

                const isActive = activeKey === item.key;
                const destination = buildDashboardHref(item.href, clinicId);

                const linkNode = (
                  <GuardedLink
                    href={destination}
                    aria-current={isActive ? "page" : undefined}
                    onClick={isMobile ? () => setMobileDrawerOpen(false) : undefined}
                    onNavigationAttempt={
                      isMobile ? () => setMobileDrawerOpen(false) : undefined
                    }
                    className={`flex items-center rounded-lg px-2.5 py-2 text-sm transition-colors ${
                      isCollapsed ? "justify-center" : "gap-2.5"
                    } ${
                      isActive
                        ? "bg-[#0f766e] font-medium text-white shadow-xs"
                        : "text-slate-200 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    <span className="shrink-0 text-base" aria-hidden="true">
                      {iconNode}
                    </span>
                    {!isCollapsed ? (
                      <span className="truncate">{item.label}</span>
                    ) : null}
                  </GuardedLink>
                );

                return (
                  <li key={item.key}>
                    {isCollapsed ? (
                      <Tooltip title={item.label} placement="right">
                        {linkNode}
                      </Tooltip>
                    ) : (
                      linkNode
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {!isMobile ? (
        <div className="shrink-0 border-t border-[#1d3e53] p-2.5">
          {!isCollapsed ? (
            <div className="mb-2 rounded-lg bg-[#0c2230] px-3 py-2 text-xs">
              <div className="truncate font-medium text-slate-200">
                {clinicName}
              </div>
              <div className="truncate font-mono text-[11px] text-slate-400">
                /{clinicSlug}
              </div>
            </div>
          ) : null}
          <Button
            type="text"
            block
            icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            onClick={() => setCollapsed((prev) => !prev)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            className="flex !h-9 items-center justify-center !rounded-lg !text-slate-200 hover:!bg-white/10 hover:!text-white"
          >
            {!isCollapsed ? <span className="text-xs">Collapse sidebar</span> : null}
          </Button>
        </div>
      ) : null}
    </div>
  );

  return (
    <UnsavedNavigationProvider>
      <div className="flex min-h-screen bg-[#f5f7fa] text-slate-900">
      <a href="#dashboard-main-content" className="dc-skip-link">
        Skip to main content
      </a>

      <aside
        aria-label="Workspace sidebar"
        className={`hidden shrink-0 border-r border-[#0d2433] bg-[#102b3c] transition-[width] duration-200 lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col ${
          collapsed ? "w-[76px]" : "w-[252px]"
        }`}
      >
        {renderSidebarNavigation(collapsed, false)}
      </aside>

      <Drawer
        placement="left"
        open={mobileDrawerOpen}
        onClose={() => setMobileDrawerOpen(false)}
        closable={false}
        size={272}
        styles={{ body: { padding: 0, backgroundColor: "#102b3c" } }}
        className="lg:hidden"
        title={null}
      >
        {renderSidebarNavigation(false, true)}
      </Drawer>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 sm:gap-3 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden sm:gap-3">
            <Button
              type="text"
              icon={<MenuOutlined />}
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="!inline-flex !h-9 !w-9 shrink-0 items-center justify-center !p-0 !text-slate-700 lg:!hidden"
            />
            <Button
              type="text"
              icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={() => setCollapsed((prev) => !prev)}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              className="!hidden !h-9 !w-9 shrink-0 items-center justify-center !p-0 !text-slate-700 lg:!inline-flex"
            />

            <div className="hidden min-w-0 flex-1 overflow-hidden sm:block">
              <Breadcrumb
                items={breadcrumbs.map((segment) => ({
                  title: segment.href ? (
                    <GuardedLink
                      href={segment.href}
                      className="text-xs font-medium text-slate-500 hover:text-teal-800"
                    >
                      {segment.label}
                    </GuardedLink>
                  ) : (
                    <span className="text-xs font-semibold text-slate-900">
                      {segment.label}
                    </span>
                  ),
                }))}
              />
            </div>
          </div>

          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <ClinicSwitcher
              currentClinicId={clinicId}
              currentClinicName={clinicName}
              currentRole={currentRole}
              memberships={memberships}
              currentPath={pathname}
            />
            <UserMenu
              fullName={userFullName}
              email={userEmail}
              avatarUrl={userAvatarUrl}
              currentRole={currentRole}
              currentClinicId={clinicId}
            />
          </div>
        </header>

        <main
          id="dashboard-main-content"
          tabIndex={-1}
          className="min-w-0 flex-1 px-4 py-5 outline-none sm:px-6 sm:py-6 lg:px-8"
        >
          <div className="mx-auto w-full max-w-7xl space-y-6">{children}</div>
        </main>
      </div>
    </div>
    </UnsavedNavigationProvider>
  );
}
