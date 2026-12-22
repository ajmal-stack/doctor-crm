"use client";

import {
  CheckCircleOutlined,
  DashboardOutlined,
  MedicineBoxOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import { Alert, Card, Descriptions, Space, Tag, Typography } from "antd";
import type { ClinicMembershipSummary } from "@/lib/auth/guards";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import { LogoutButton } from "./logout-button";

const { Paragraph, Text, Title } = Typography;

export function DashboardPlaceholder({
  fullName,
  email,
  memberships,
  justCreated = false,
}: {
  fullName: string;
  email: string;
  memberships: ClinicMembershipSummary[];
  justCreated?: boolean;
}) {
  const primaryClinic = memberships[0]?.clinics;

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Space size="middle" align="center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm">
              <MedicineBoxOutlined className="text-xl" />
            </div>
            <div>
              <Title level={3} className="!mb-0">
                {primaryClinic?.name ?? "Clinic Workspace"}
              </Title>
              <Text type="secondary">
                Signed in as {fullName || email}
              </Text>
            </div>
          </Space>

          <LogoutButton />
        </div>

        {justCreated ? (
          <Alert
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            title="Clinic workspace created successfully"
            description={`${primaryClinic?.name ?? "Your clinic"} has been provisioned with owner membership, clinic preferences, and audit logging.`}
          />
        ) : (
          <Alert
            type="success"
            showIcon
            icon={<DashboardOutlined />}
            title="Protected dashboard placeholder (Phase 2.4+)"
            description="Authentication, clinic onboarding, and clinic membership verification passed. Clinical dashboards, RBAC management, patient CRM, appointments, and live queue views will be implemented in subsequent phases."
          />
        )}

        <Card
          title={
            <div className="flex flex-wrap items-center justify-between gap-2 whitespace-normal py-0.5">
              <Space>
                <TeamOutlined />
                <span>Active Clinic Workspaces</span>
              </Space>
              <Tag
                icon={<CheckCircleOutlined />}
                className="m-0 border-sky-300 bg-sky-50 text-sky-800"
              >
                {memberships.length} Active
              </Tag>
            </div>
          }
        >
          <ul className="m-0 list-none space-y-4 p-0">
            {memberships.map((membership) => {
              const clinic = membership.clinics;
              const settings = clinic?.clinic_settings;
              const addressParts = [
                clinic?.address,
                clinic?.city,
                clinic?.state,
                clinic?.pincode,
              ].filter(Boolean);

              return (
                <li
                  key={membership.id}
                  className="rounded-xl border border-slate-200 bg-white p-4"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <Text strong className="text-base">
                        {clinic?.name ?? "Clinic"}
                      </Text>
                      {clinic?.slug && (
                        <Text type="secondary" className="ml-2 font-mono text-xs">
                          /{clinic.slug}
                        </Text>
                      )}
                    </div>
                    <Space size="small">
                      <Tag className="m-0 border-teal-300 bg-teal-50 text-teal-800">
                        {membership.role}
                      </Tag>
                      <Tag className="m-0 border-emerald-300 bg-emerald-50 text-emerald-800">
                        {membership.status}
                      </Tag>
                    </Space>
                  </div>

                  <Descriptions column={1} size="small" bordered>
                    <Descriptions.Item label="Phone">
                      {clinic?.phone
                        ? formatIndianPhoneForDisplay(clinic.phone)
                        : "Not set"}
                    </Descriptions.Item>
                    <Descriptions.Item label="Email">
                      {clinic?.email ?? "Not set"}
                    </Descriptions.Item>
                    <Descriptions.Item label="Address">
                      {addressParts.length > 0
                        ? addressParts.join(", ")
                        : "Not provided"}
                    </Descriptions.Item>
                    <Descriptions.Item label="Slot Duration">
                      {settings?.appointment_duration ?? 15} minutes
                    </Descriptions.Item>
                    <Descriptions.Item label="Timezone / Currency">
                      {settings?.timezone ?? "Asia/Kolkata"} ·{" "}
                      {settings?.currency ?? "INR"}
                    </Descriptions.Item>
                    <Descriptions.Item label="Online Booking">
                      {settings?.online_booking_enabled ? "Enabled" : "Disabled"}
                    </Descriptions.Item>
                  </Descriptions>
                </li>
              );
            })}
          </ul>

          <Paragraph className="!mb-0 mt-4 text-slate-600">
            Clinic access is enforced via Supabase Row Level Security and
            verified server-side against <Text code>public.clinic_members</Text>{" "}
            and <Text code>public.clinic_settings</Text>.
          </Paragraph>
        </Card>
      </div>
    </main>
  );
}
