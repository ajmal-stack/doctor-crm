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

        <p className="m-0 px-2 text-center text-xs leading-relaxed text-slate-600">
          <SafetyCertificateOutlined className="mr-1.5 inline-block align-[-0.125em] text-teal-700" />
          <span>
            Protected by Supabase Auth &amp; clinic-isolated access controls
          </span>
        </p>
      </div>
    </main>
  );
}
