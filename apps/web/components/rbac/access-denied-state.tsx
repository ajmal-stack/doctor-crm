"use client";

import { ArrowLeftOutlined, LockOutlined } from "@ant-design/icons";
import { Button, Card, Result, Tag, Typography } from "antd";
import Link from "next/link";
import { type ClinicRole, getClinicRoleLabel } from "@/lib/rbac/permissions";

const { Text } = Typography;

export function AccessDeniedState({
  clinicName,
  role,
  requiredAccessLabel = "Clinic Owner or Manager",
}: {
  clinicName: string;
  role: ClinicRole;
  requiredAccessLabel?: string;
}) {
  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10 sm:px-6">
      <div className="mx-auto max-w-2xl">
        <Card className="rounded-2xl border-slate-200 shadow-sm">
          <Result
            status="403"
            icon={<LockOutlined className="text-rose-600" />}
            title="Access restricted"
            subTitle={
              <div className="space-y-2">
                <div>
                  Your current role in <Text strong>{clinicName}</Text> is{" "}
                  <Tag className="mx-1 border-slate-300 bg-slate-100 text-slate-800">
                    {getClinicRoleLabel(role)}
                  </Tag>
                  , which does not have permission to open Staff Management.
                </div>
                <div className="text-xs text-slate-500">
                  Required authorization: {requiredAccessLabel}.
                </div>
              </div>
            }
            extra={
              <Link href="/dashboard">
                <Button type="primary" size="large" icon={<ArrowLeftOutlined />}>
                  Return to Dashboard
                </Button>
              </Link>
            }
          />
        </Card>
      </div>
    </main>
  );
}
