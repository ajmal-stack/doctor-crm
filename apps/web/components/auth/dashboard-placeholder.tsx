"use client";

import {
  CheckCircleOutlined,
  DashboardOutlined,
  MedicineBoxOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import { Alert, Button, Card, Descriptions, Space, Tag, Typography } from "antd";
import Link from "next/link";
import {
  type ClinicMembershipSummary,
  selectActiveMembership,
} from "@/lib/auth/clinic-context";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import {
  type ClinicRole,
  getClinicRoleLabel,
  hasClinicPermission,
} from "@/lib/rbac/permissions";
import { LogoutButton } from "./logout-button";

const { Paragraph, Text, Title } = Typography;

export function DashboardPlaceholder({
  fullName,
  email,
  memberships,
  selectedClinicId,
  currentRole,
  justCreated = false,
  joinedSlug = null,
}: {
  fullName: string;
  email: string;
  memberships: ClinicMembershipSummary[];
  selectedClinicId?: string;
  currentRole: ClinicRole;
  justCreated?: boolean;
  joinedSlug?: string | null;
}) {
  const activeMembership =
    selectActiveMembership(memberships, selectedClinicId) ?? memberships[0];
  const primaryClinic = activeMembership?.clinics;
  const activeRole = activeMembership?.role ?? currentRole;
  const canViewStaff = hasClinicPermission(activeRole, "staff.view");

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Space size="middle" align="center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm">
              <MedicineBoxOutlined className="text-xl" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Title level={3} className="!mb-0">
                  {primaryClinic?.name ?? "Clinic Workspace"}
                </Title>
                <Tag className="m-0 border-teal-300 bg-teal-50 text-teal-900">
                  {getClinicRoleLabel(activeRole)}
                </Tag>
              </div>
              <Text type="secondary">
                Signed in as {fullName || email}
              </Text>
            </div>
          </Space>

          <div className="flex flex-wrap items-center gap-2">
            {canViewStaff && primaryClinic && (
              <Link
                href={`/dashboard/staff?clinic=${encodeURIComponent(primaryClinic.id)}`}
              >
                <Button type="primary" icon={<TeamOutlined />}>
                  Staff Management
                </Button>
              </Link>
            )}
            <LogoutButton />
          </div>
        </div>

        {justCreated ? (
          <Alert
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            title="Clinic workspace created successfully"
            description={`${primaryClinic?.name ?? "Your clinic"} has been provisioned with owner membership, clinic preferences, and audit logging.`}
          />
        ) : joinedSlug ? (
          <Alert
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            title={`Joined ${primaryClinic?.name ?? joinedSlug} successfully`}
            description={`Your ${getClinicRoleLabel(activeRole)} membership is active.`}
          />
        ) : (
          <Alert
            type="success"
            showIcon
            icon={<DashboardOutlined />}
            title="Clinic workspace active"
            description="Authentication, clinic membership, and role-based authorization are active. Full clinical modules and dashboard shell arrive in subsequent phases."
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
              const isSelected = clinic?.id === primaryClinic?.id;

              return (
                <li
                  key={membership.id}
                  className={
                    isSelected
                      ? "rounded-xl border border-teal-300 bg-white p-4 shadow-xs"
                      : "rounded-xl border border-slate-200 bg-white p-4"
                  }
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <Text strong className="text-base">
                        {clinic?.name ?? "Clinic"}
                      </Text>
                      {clinic?.slug && (
                        <Text
                          type="secondary"
                          className="ml-2 font-mono text-xs"
                        >
                          /{clinic.slug}
                        </Text>
                      )}
                    </div>
                    <Space size="small">
                      {memberships.length > 1 && clinic && !isSelected && (
                        <Link
                          href={`/dashboard?clinic=${encodeURIComponent(clinic.id)}`}
                        >
                          <Button size="small">Switch</Button>
                        </Link>
                      )}
                      {hasClinicPermission(membership.role, "staff.view") &&
                        clinic && (
                          <Link
                            href={`/dashboard/staff?clinic=${encodeURIComponent(clinic.id)}`}
                          >
                            <Button size="small" icon={<TeamOutlined />}>
                              Staff
                            </Button>
                          </Link>
                        )}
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
