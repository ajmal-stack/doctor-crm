"use client";

import { ArrowLeftOutlined, LockOutlined } from "@ant-design/icons";
import { Button, Card, Result, Tag, Typography } from "antd";
import Link from "next/link";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { type ClinicRole, getClinicRoleLabel } from "@/lib/rbac/permissions";

const { Text } = Typography;

export function AccessDeniedState({
  clinicId,
  clinicName,
  role,
  requiredAccessLabel = "Clinic Owner or Manager",
  title = "Access restricted",
  description,
  embedded = false,
}: {
  clinicId?: string;
  clinicName: string;
  role: ClinicRole;
  requiredAccessLabel?: string;
  title?: string;
  description?: string;
  embedded?: boolean;
}) {
  const overviewHref = clinicId
    ? buildDashboardHref("/dashboard", clinicId)
    : "/dashboard";

  const content = (
    <Card className="rounded-xl border border-slate-200 bg-white shadow-xs">
      <Result
        status="403"
        icon={<LockOutlined className="text-rose-600" />}
        title={title}
        subTitle={
          <div className="space-y-2">
            <div>
              {description ?? (
                <>
                  Your current role in <Text strong>{clinicName}</Text> is{" "}
                  <Tag className="mx-1 border-slate-300 bg-slate-100 text-slate-800">
                    {getClinicRoleLabel(role)}
                  </Tag>
                  , which does not have permission to open this workspace section.
                </>
              )}
            </div>
            <div className="text-xs text-slate-500">
              Required authorization: {requiredAccessLabel}.
            </div>
          </div>
        }
        extra={
          <Link href={overviewHref}>
            <Button type="primary" size="large" icon={<ArrowLeftOutlined />}>
              Return to Overview
            </Button>
          </Link>
        }
      />
    </Card>
  );

  if (embedded) {
    return <div className="mx-auto max-w-2xl py-4">{content}</div>;
  }

  return (
    <main className="min-h-screen bg-[#f5f7fa] px-4 py-10 sm:px-6">
      <div className="mx-auto max-w-2xl">{content}</div>
    </main>
  );
}
