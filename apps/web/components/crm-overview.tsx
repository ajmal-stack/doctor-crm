"use client";

import {
  AuditOutlined,
  CheckCircleOutlined,
  DatabaseOutlined,
  LoginOutlined,
  MedicineBoxOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
  UserAddOutlined,
} from "@ant-design/icons";
import { Alert, Button, Card, Space, Statistic, Tag, Typography } from "antd";
import Link from "next/link";

const { Paragraph, Text, Title } = Typography;

const AUTH_ROUTES = [
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/auth/callback",
  "/auth/confirm",
];

export function CrmOverview({
  supabaseConfigured,
  workspaceHref,
}: {
  supabaseConfigured: boolean;
  workspaceHref?: string | null;
}) {
  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Space size="middle" align="center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm">
              <MedicineBoxOutlined className="text-xl" />
            </div>
            <div>
              <Title level={2} className="!mb-0">
                Doctor CRM
              </Title>
              <Text type="secondary">
                Multi-Tenant Clinical Practice SaaS Workspace
              </Text>
            </div>
          </Space>

          <Space wrap>
            {workspaceHref ? (
              <Link href={workspaceHref}>
                <Button type="primary" icon={<CheckCircleOutlined />}>
                  Open Workspace
                </Button>
              </Link>
            ) : (
              <>
                <Link href="/login">
                  <Button type="primary" icon={<LoginOutlined />}>
                    Sign in
                  </Button>
                </Link>
                <Link href="/register">
                  <Button icon={<UserAddOutlined />}>Create account</Button>
                </Link>
              </>
            )}
          </Space>
        </div>

        <div className="flex flex-wrap gap-2">
          <Tag className="m-0 border-cyan-300 bg-cyan-50 text-cyan-900">
            Turborepo Monorepo
          </Tag>
          <Tag className="m-0 border-teal-300 bg-teal-50 text-teal-800">
            Next.js 16 + Tailwind v4
          </Tag>
          <Tag className="m-0 border-sky-300 bg-sky-50 text-sky-800">
            Ant Design 6
          </Tag>
          <Tag
            className={
              supabaseConfigured
                ? "m-0 border-emerald-300 bg-emerald-50 text-emerald-800"
                : "m-0 border-amber-300 bg-amber-50 text-amber-900"
            }
          >
            {supabaseConfigured ? "Supabase Connected" : "Supabase Pending Keys"}
          </Tag>
        </div>

        {!supabaseConfigured && (
          <Alert
            type="warning"
            showIcon
            title="Supabase environment variables are not configured yet"
            description="Create or connect your Supabase project and populate NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in apps/web/.env.local."
          />
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <Statistic
              title="Foundation Tables"
              value={7}
              prefix={<DatabaseOutlined />}
            />
          </Card>
          <Card>
            <Statistic
              title="Clinic RBAC Roles"
              value={4}
              prefix={<TeamOutlined />}
            />
          </Card>
          <Card>
            <Statistic
              title="RLS Protected"
              value="100%"
              prefix={<SafetyCertificateOutlined />}
            />
          </Card>
          <Card>
            <Statistic
              title="Audit & Settings"
              value="Active"
              prefix={<AuditOutlined />}
            />
          </Card>
        </div>

        <Card
          title={
            <div className="flex flex-wrap items-center justify-between gap-2 whitespace-normal py-0.5">
              <span>Phase 2.2 Authentication &amp; Database Foundation</span>
              <Tag
                icon={<CheckCircleOutlined />}
                className="m-0 border-emerald-300 bg-emerald-50 text-emerald-800"
              >
                Auth Ready
              </Tag>
            </div>
          }
        >
          <Paragraph className="!mb-3 text-slate-600">
            Monorepo configured with Turborepo, shared TypeScript config, Tailwind CSS v4 CSS layers,
            Ant Design SSR registry, Supabase SSR authentication, and the Phase 2.1 multi-tenant
            foundation schema.
          </Paragraph>
          <div className="flex flex-wrap gap-1.5">
            {AUTH_ROUTES.map((route) => (
              <Text key={route} code className="whitespace-nowrap">
                {route}
              </Text>
            ))}
          </div>
        </Card>
      </div>
    </main>
  );
}
