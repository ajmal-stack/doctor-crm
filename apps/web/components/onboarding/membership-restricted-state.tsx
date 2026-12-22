"use client";

import {
  ExclamationCircleOutlined,
  MedicineBoxOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { Alert, Card, Descriptions, Space, Tag, Typography } from "antd";
import type { ClinicMembershipSummary } from "@/lib/auth/clinic-context";
import { LogoutButton } from "@/components/auth/logout-button";

const { Paragraph, Text, Title } = Typography;

export function MembershipRestrictedState({
  fullName,
  email,
  restrictedMemberships,
}: {
  fullName: string;
  email: string;
  restrictedMemberships: ClinicMembershipSummary[];
}) {
  const hasSuspended = restrictedMemberships.some(
    (membership) =>
      membership.status === "suspended" ||
      membership.clinics?.status === "suspended" ||
      (membership.status === "active" && membership.clinics === null)
  );

  const primaryMembership = restrictedMemberships[0];
  const membershipStatus =
    primaryMembership?.clinics?.status &&
    primaryMembership.clinics.status !== "active"
      ? primaryMembership.clinics.status
      : primaryMembership?.status === "active" &&
          primaryMembership.clinics === null
        ? "clinic_restricted"
        : (primaryMembership?.status ?? "suspended");

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Space size="middle" align="center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm">
              <MedicineBoxOutlined className="text-xl" />
            </div>
            <div>
              <Title level={3} className="!mb-0">
                Clinic Access Restricted
              </Title>
              <Text type="secondary">
                {fullName || email}
              </Text>
            </div>
          </Space>

          <LogoutButton />
        </div>

        <Alert
          type={hasSuspended ? "error" : "warning"}
          showIcon
          icon={
            hasSuspended ? <StopOutlined /> : <ExclamationCircleOutlined />
          }
          title={
            hasSuspended
              ? "Your clinic membership or workspace is suspended"
              : "Your clinic membership or workspace is currently inactive"
          }
          description="You cannot create a new clinic or access the onboarding wizard while an existing clinic membership or clinic workspace is suspended or inactive. Please contact your clinic owner or platform support to resolve your account status."
        />

        <Card
          title={
            <div className="flex flex-wrap items-center justify-between gap-2 whitespace-normal py-0.5">
              <span>Account &amp; Membership Status</span>
              <Tag className="m-0 border-amber-300 bg-amber-50 text-amber-900">
                {membershipStatus}
              </Tag>
            </div>
          }
        >
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label="Signed-in Account">
              {fullName ? `${fullName} (${email})` : email}
            </Descriptions.Item>
            <Descriptions.Item label="Assigned Role">
              {primaryMembership?.role ?? "member"}
            </Descriptions.Item>
            <Descriptions.Item label="Access Status">
              {membershipStatus}
            </Descriptions.Item>
          </Descriptions>

          <Paragraph className="!mb-0 mt-4 text-slate-600">
            Access restrictions are enforced at the database level via{" "}
            <Text code>public.clinic_members</Text> and Row Level Security.
          </Paragraph>
        </Card>
      </div>
    </main>
  );
}
