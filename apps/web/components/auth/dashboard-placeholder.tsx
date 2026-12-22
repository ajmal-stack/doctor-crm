"use client";

import {
  CheckCircleOutlined,
  DashboardOutlined,
  MedicineBoxOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import { Alert, Card, Space, Tag, Typography } from "antd";
import type { ClinicMembershipSummary } from "@/lib/auth/guards";
import { LogoutButton } from "./logout-button";

const { Paragraph, Text, Title } = Typography;

export function DashboardPlaceholder({
  fullName,
  email,
  memberships,
}: {
  fullName: string;
  email: string;
  memberships: ClinicMembershipSummary[];
}) {
  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Space size="middle" align="center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm">
              <MedicineBoxOutlined className="text-xl" />
            </div>
            <div>
              <Title level={3} className="!mb-0">
                Clinic Workspace
              </Title>
              <Text type="secondary">
                Signed in as {fullName || email}
              </Text>
            </div>
          </Space>

          <LogoutButton />
        </div>

        <Alert
          type="success"
          showIcon
          icon={<DashboardOutlined />}
          title="Protected dashboard placeholder (Phase 2.3+)"
          description="Authentication and clinic membership verification passed. Clinical dashboards, patient CRM, appointments, and live queue views will be implemented in subsequent phases."
        />

        <Card
          title={
            <div className="flex flex-wrap items-center justify-between gap-2 whitespace-normal py-0.5">
              <Space>
                <TeamOutlined />
                <span>Active Clinic Memberships</span>
              </Space>
              <Tag
                icon={<CheckCircleOutlined />}
                className="border-sky-300 bg-sky-50 text-sky-800"
              >
                {memberships.length} Active
              </Tag>
            </div>
          }
        >
          <ul className="m-0 list-none divide-y divide-slate-200 p-0">
            {memberships.map((membership) => (
              <li
                key={membership.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
              >
                <div>
                  <Text strong>{membership.clinics?.name ?? "Clinic"}</Text>
                  {membership.clinics?.slug && (
                    <Text type="secondary" className="ml-2">
                      ({membership.clinics.slug})
                    </Text>
                  )}
                </div>
                <Space size="small">
                  <Tag className="border-teal-300 bg-teal-50 text-teal-800">
                    {membership.role}
                  </Tag>
                  <Tag className="border-emerald-300 bg-emerald-50 text-emerald-800">
                    {membership.status}
                  </Tag>
                </Space>
              </li>
            ))}
          </ul>
          <Paragraph className="!mb-0 mt-4 text-slate-600">
            Clinic access is enforced via Supabase Row Level Security and
            verified server-side against <Text code>public.clinic_members</Text>.
          </Paragraph>
        </Card>
      </div>
    </main>
  );
}
