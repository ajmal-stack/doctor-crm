"use client";

import Link from "next/link";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Button, Card, Result } from "antd";
import { buildDashboardHref } from "@/lib/dashboard/navigation";

export function DoctorNotFoundState({
  clinicId,
  clinicName,
}: {
  clinicId: string;
  clinicName: string;
}) {
  return (
    <Card className="mx-auto max-w-2xl rounded-xl border border-slate-200 bg-white shadow-xs">
      <Result
        status="404"
        title="Doctor profile not found"
        subTitle={`No accessible doctor association matches this link in ${clinicName}.`}
        extra={
          <Link href={buildDashboardHref("/dashboard/doctors", clinicId)}>
            <Button type="primary" icon={<ArrowLeftOutlined />}>
              Return to Doctors
            </Button>
          </Link>
        }
      />
    </Card>
  );
}
