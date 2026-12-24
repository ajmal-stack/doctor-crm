"use client";

import Link from "next/link";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Alert, Button, Card } from "antd";
import { buildDashboardHref } from "@/lib/dashboard/navigation";

export function ScheduleRateLimitState({
  clinicId,
  message,
}: {
  clinicId: string;
  message: string;
}) {
  return (
    <Card className="mx-auto max-w-2xl rounded-xl border border-amber-200 bg-white shadow-xs">
      <div className="space-y-4">
        <Alert
          type="warning"
          showIcon
          title="Rate limit reached for schedule lookups"
          description={message}
          className="rounded-lg"
        />
        <div className="flex flex-wrap gap-2">
          <Link href={buildDashboardHref("/dashboard/doctors", clinicId)}>
            <Button icon={<ArrowLeftOutlined />}>Return to Doctors</Button>
          </Link>
        </div>
      </div>
    </Card>
  );
}
