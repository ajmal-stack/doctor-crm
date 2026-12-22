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
import { Alert, Button, Card, Col, Row, Space, Statistic, Tag, Typography } from "antd";
import Link from "next/link";

const { Title, Paragraph, Text } = Typography;

export function CrmOverview({
  supabaseConfigured,
  workspaceHref,
}: {
  supabaseConfigured: boolean;
  workspaceHref?: string | null;
}) {
  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10">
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

        <Space wrap>
          <Tag color="cyan">Turborepo Monorepo</Tag>
          <Tag color="teal">Next.js 16 + Tailwind v4</Tag>
          <Tag color="blue">Ant Design 6</Tag>
          <Tag color={supabaseConfigured ? "green" : "orange"}>
            {supabaseConfigured ? "Supabase Connected" : "Supabase Pending Keys"}
          </Tag>
        </Space>

        {!supabaseConfigured && (
          <Alert
            type="warning"
            showIcon
            title="Supabase environment variables are not configured yet"
            description="Create or connect your Supabase project and populate NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in apps/web/.env.local."
          />
        )}

        <Row gutter={[16, 16]}>
          <Col xs={24} sm={12} lg={6}>
            <Card>
              <Statistic
                title="Foundation Tables"
                value={7}
                prefix={<DatabaseOutlined />}
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <Card>
              <Statistic
                title="Clinic RBAC Roles"
                value={4}
                prefix={<TeamOutlined />}
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <Card>
              <Statistic
                title="RLS Protected"
                value="100%"
                prefix={<SafetyCertificateOutlined />}
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <Card>
              <Statistic
                title="Audit & Settings"
                value="Active"
                prefix={<AuditOutlined />}
              />
            </Card>
          </Col>
        </Row>

        <Card
          title="Phase 2.2 Authentication & Database Foundation"
          extra={
            <Tag icon={<CheckCircleOutlined />} color="green">
              Auth Ready
            </Tag>
          }
        >
          <Paragraph className="!mb-0 text-slate-600">
            Monorepo configured with Turborepo, shared TypeScript config, Tailwind CSS v4 CSS layers,
            Ant Design SSR registry, Supabase SSR authentication (<Text code>/login</Text>,{" "}
            <Text code>/register</Text>, <Text code>/forgot-password</Text>,{" "}
            <Text code>/reset-password</Text>, <Text code>/verify-email</Text>,{" "}
            <Text code>/auth/callback</Text>, <Text code>/auth/confirm</Text>), and the Phase 2.1
            multi-tenant foundation schema.
          </Paragraph>
        </Card>
      </div>
    </main>
  );
}
