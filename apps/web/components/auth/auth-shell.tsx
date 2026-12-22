"use client";

import { MedicineBoxOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import { Card, Typography } from "antd";
import Link from "next/link";
import type { ReactNode } from "react";

const { Text, Title } = Typography;

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col justify-between bg-gradient-to-br from-slate-50 via-teal-50/40 to-sky-50 px-4 py-8 sm:px-6">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center space-y-6">
        <div className="flex flex-col items-center text-center">
          <Link
            href="/"
            className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-700 text-white shadow-sm transition-colors hover:bg-teal-800"
            aria-label="Doctor CRM Home"
          >
            <MedicineBoxOutlined className="text-2xl" />
          </Link>
          <Title level={3} className="!mb-1">
            Doctor CRM
          </Title>
          <Text type="secondary">
            Clinical Practice &amp; Patient Management Platform
          </Text>
        </div>

        <Card className="w-full rounded-2xl border-slate-200 shadow-sm">
          {children}
        </Card>

        <div className="flex items-start justify-center gap-1.5 text-center text-xs text-slate-600 sm:items-center">
          <SafetyCertificateOutlined className="mt-0.5 shrink-0 text-teal-700 sm:mt-0" />
          <span>
            Protected by Supabase Auth &amp; clinic-isolated access controls
          </span>
        </div>
      </div>
    </main>
  );
}
