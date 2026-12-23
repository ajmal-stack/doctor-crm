"use client";

import React from "react";
import { ErrorState } from "@/components/dashboard/ui-primitives";

export default function DashboardError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f5f7fa] px-4 py-10">
      <div className="w-full max-w-xl">
        <ErrorState
          title="Unable to load clinic workspace"
          description="Something unexpected happened while preparing this view. Your clinic session and data remain safe."
          onRetry={reset}
          backHref="/dashboard"
        />
      </div>
    </main>
  );
}
