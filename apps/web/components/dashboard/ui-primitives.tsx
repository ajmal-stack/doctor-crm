"use client";

import React from "react";
import Link from "next/link";
import { ArrowRightOutlined, LockOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Empty, Result, Skeleton, Typography } from "antd";

const { Title, Text, Paragraph } = Typography;

export type SemanticTone = "success" | "warning" | "error" | "info" | "neutral";

const TONE_CLASSES: Record<SemanticTone, string> = {
  success: "border-emerald-200 bg-emerald-50 text-emerald-800",
  warning: "border-amber-200 bg-amber-50 text-amber-900",
  error: "border-red-200 bg-red-50 text-red-800",
  info: "border-teal-200 bg-teal-50 text-teal-900",
  neutral: "border-slate-200 bg-slate-100 text-slate-700",
};

export function StatusBadge({
  label,
  tone = "neutral",
  className = "",
}: {
  label: string;
  tone?: SemanticTone;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`}
    >
      {label}
    </span>
  );
}

export function PageHeader({
  title,
  subtitle,
  badge,
  actions,
}: {
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <header className="flex flex-col gap-3 border-b border-slate-200/80 pb-5 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2.5">
          <Title
            level={2}
            className="!mb-0 !text-xl !font-semibold !text-slate-900 sm:!text-2xl"
          >
            {title}
          </Title>
          {badge}
        </div>
        {subtitle ? (
          <Paragraph className="!mb-0 text-sm text-slate-600">
            {subtitle}
          </Paragraph>
        ) : null}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2.5 sm:shrink-0">
          {actions}
        </div>
      ) : null}
    </header>
  );
}

export function SectionCard({
  title,
  description,
  extra,
  children,
  className = "",
}: {
  title: string;
  description?: string;
  extra?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Card
      className={`min-w-0 rounded-xl border border-slate-200 bg-white shadow-xs ${className}`}
      styles={{ body: { padding: "20px" } }}
    >
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <Title level={3} className="!mb-0.5 !text-base !font-semibold !text-slate-900">
            {title}
          </Title>
          {description ? (
            <Text type="secondary" className="block text-sm">
              {description}
            </Text>
          ) : null}
        </div>
        {extra ? <div className="shrink-0">{extra}</div> : null}
      </div>
      {children}
    </Card>
  );
}

export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = "teal",
  href,
}: {
  label: string;
  value: string | number;
  hint?: string;
  icon: React.ReactNode;
  tone?: "teal" | "navy" | "amber" | "slate";
  href?: string;
}) {
  const iconToneMap: Record<"teal" | "navy" | "amber" | "slate", string> = {
    teal: "bg-teal-50 text-teal-700 border-teal-100",
    navy: "bg-slate-100 text-[#102b3c] border-slate-200",
    amber: "bg-amber-50 text-amber-800 border-amber-100",
    slate: "bg-slate-100 text-slate-700 border-slate-200",
  };

  const inner = (
    <div
      className={`h-full rounded-xl border border-slate-200 bg-white p-5 shadow-xs transition-colors ${
        href ? "hover:border-teal-500/60" : ""
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <Text className="block text-xs font-medium uppercase tracking-wide text-slate-500">
            {label}
          </Text>
          <div className="truncate text-2xl font-semibold text-slate-900">
            {value}
          </div>
          {hint ? (
            <Text className="block text-xs text-slate-600">{hint}</Text>
          ) : null}
        </div>
        <div
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border text-lg ${iconToneMap[tone]}`}
          aria-hidden="true"
        >
          {icon}
        </div>
      </div>
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="block h-full rounded-xl focus-visible:outline-none">
        {inner}
      </Link>
    );
  }

  return inner;
}

export function QuickActionCard({
  title,
  description,
  href,
  icon,
  actionLabel,
}: {
  title: string;
  description: string;
  href: string;
  icon: React.ReactNode;
  actionLabel: string;
}) {
  return (
    <Link
      href={href}
      className="group flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-xs transition-colors hover:border-teal-600/60 hover:bg-teal-50/20"
    >
      <div className="space-y-2.5">
        <div
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-teal-100 bg-teal-50 text-base text-teal-700"
          aria-hidden="true"
        >
          {icon}
        </div>
        <div>
          <div className="text-sm font-semibold text-slate-900">{title}</div>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            {description}
          </p>
        </div>
      </div>
      <div className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-teal-800 group-hover:text-teal-900">
        <span>{actionLabel}</span>
        <ArrowRightOutlined className="text-[11px]" />
      </div>
    </Link>
  );
}

export function ComingSoonCard({
  title,
  description,
  icon,
}: {
  title: string;
  description: string;
  icon: React.ReactNode;
}) {
  return (
    <div
      aria-disabled="true"
      className="flex h-full flex-col justify-between rounded-xl border border-dashed border-slate-200 bg-slate-50/80 p-4"
    >
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-base text-slate-500"
            aria-hidden="true"
          >
            {icon}
          </div>
          <StatusBadge label="Coming Soon" tone="neutral" />
        </div>
        <div>
          <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-700">
            <span>{title}</span>
            <LockOutlined className="text-xs text-slate-400" aria-hidden="true" />
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            {description}
          </p>
        </div>
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-6 py-10 text-center">
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          <div className="mx-auto max-w-md space-y-1">
            <div className="text-sm font-semibold text-slate-900">{title}</div>
            <div className="text-xs text-slate-600">{description}</div>
          </div>
        }
      >
        {action}
      </Empty>
    </div>
  );
}

export function ErrorState({
  title = "Unable to load this view",
  description = "An unexpected issue occurred while loading your clinic workspace. Please try again.",
  onRetry,
  backHref,
}: {
  title?: string;
  description?: string;
  onRetry?: () => void;
  backHref?: string;
}) {
  return (
    <Card className="rounded-xl border border-slate-200 bg-white shadow-xs">
      <Result
        status="error"
        title={title}
        subTitle={description}
        extra={[
          onRetry ? (
            <Button key="retry" type="primary" onClick={onRetry}>
              Try again
            </Button>
          ) : null,
          backHref ? (
            <Link key="back" href={backHref}>
              <Button>Return to Overview</Button>
            </Link>
          ) : null,
        ]}
      />
    </Card>
  );
}

export function LoadingSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading workspace">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <Skeleton active paragraph={{ rows: 2 }} title={{ width: "35%" }} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[1, 2, 3, 4].map((index) => (
          <div
            key={index}
            className="rounded-xl border border-slate-200 bg-white p-5"
          >
            <Skeleton active paragraph={{ rows: 2 }} title={{ width: "50%" }} />
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {[1, 2].map((index) => (
          <div
            key={index}
            className="rounded-xl border border-slate-200 bg-white p-5"
          >
            <Skeleton active paragraph={{ rows: 4 }} title={{ width: "45%" }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SecurityNoticeBanner({
  title,
  description,
  type = "info",
}: {
  title: string;
  description: string;
  type?: "info" | "warning";
}) {
  return (
    <Alert
      showIcon
      type={type}
      title={<span className="font-medium text-slate-900">{title}</span>}
      description={<span className="text-xs text-slate-700">{description}</span>}
      className="rounded-xl"
    />
  );
}
