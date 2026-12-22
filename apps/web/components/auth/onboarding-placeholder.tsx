"use client";

import {
  BankOutlined,
  CheckCircleOutlined,
  MedicineBoxOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Alert, Card, Descriptions, Space, Tag, Typography } from "antd";
import { LogoutButton } from "./logout-button";

const { Paragraph, Text, Title } = Typography;

export function OnboardingPlaceholder({
  fullName,
  email,
}: {
  fullName: string;
  email: string;
}) {
  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Space size="middle" align="center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm">
              <MedicineBoxOutlined className="text-xl" />
            </div>
            <div>
              <Title level={3} className="!mb-0">
                Clinic Onboarding
              </Title>
              <Text type="secondary">
                Account verified — no clinic membership assigned yet
              </Text>
            </div>
          </Space>

          <LogoutButton />
        </div>

        <Alert
          type="info"
          showIcon
          icon={<BankOutlined />}
          title="Clinic onboarding placeholder (Phase 2.3+)"
          description="Your account is authenticated and your profile is ready, but clinic creation and invitation acceptance workflows are scheduled for the next phase."
        />

        <Card
          title={
            <div className="flex flex-wrap items-center justify-between gap-2 whitespace-normal py-0.5">
              <Space>
                <UserOutlined />
                <span>Authenticated Account Summary</span>
              </Space>
              <Tag
                icon={<CheckCircleOutlined />}
                className="border-emerald-300 bg-emerald-50 text-emerald-800"
              >
                Email Verified
              </Tag>
            </div>
          }
        >
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label="Full Name">
              {fullName || "Not set"}
            </Descriptions.Item>
            <Descriptions.Item label="Email">{email}</Descriptions.Item>
            <Descriptions.Item label="Active Clinic Memberships">
              0 (Pending onboarding)
            </Descriptions.Item>
          </Descriptions>

          <Paragraph className="!mb-0 mt-4 text-slate-600">
            Users without an active record in <Text code>clinic_members</Text>{" "}
            are automatically routed here to prevent unauthorized tenant
            dashboard access.
          </Paragraph>
        </Card>
      </div>
    </main>
  );
}
