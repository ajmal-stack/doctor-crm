"use client";

import {
  CalendarOutlined,
  CheckCircleOutlined,
  DatabaseOutlined,
  MedicineBoxOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Alert, Button, Card, Col, Row, Space, Statistic, Tag, Typography } from "antd";

const { Title, Paragraph, Text } = Typography;

export function CrmOverview({ supabaseConfigured }: { supabaseConfigured: boolean }) {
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
                Clinical Practice &amp; Patient Relationship Workspace
              </Text>
            </div>
          </Space>

          <Space wrap>
            <Tag color="cyan">Turborepo Monorepo</Tag>
            <Tag color="teal">Next.js 16 + Tailwind v4</Tag>
            <Tag color="blue">Ant Design 6</Tag>
            <Tag color={supabaseConfigured ? "green" : "orange"}>
              {supabaseConfigured ? "Supabase Connected" : "Supabase Pending Keys"}
            </Tag>
          </Space>
        </div>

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
                title="Doctors"
                value={0}
                prefix={<UserOutlined />}
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <Card>
              <Statistic
                title="Patients"
                value={0}
                prefix={<TeamOutlined />}
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <Card>
              <Statistic
                title="Appointments"
                value={0}
                prefix={<CalendarOutlined />}
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <Card>
              <Statistic
                title="Schema Tables"
                value={5}
                prefix={<DatabaseOutlined />}
              />
            </Card>
          </Col>
        </Row>

        <Card
          title="Workspace Setup Status"
          extra={
            <Button type="primary" icon={<CheckCircleOutlined />}>
              Foundation Ready
            </Button>
          }
        >
          <Paragraph className="!mb-0 text-slate-600">
            Monorepo configured with Turborepo, shared TypeScript config, Tailwind CSS v4 CSS layers,
            Ant Design SSR registry, Supabase SSR helpers, and the initial clinical CRM SQL migration
            (<Text code>profiles</Text>, <Text code>doctors</Text>, <Text code>patients</Text>,{" "}
            <Text code>appointments</Text>, <Text code>interactions</Text>).
          </Paragraph>
        </Card>
      </div>
    </main>
  );
}
