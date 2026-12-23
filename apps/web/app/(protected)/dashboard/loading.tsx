import { LoadingSkeleton } from "@/components/dashboard/ui-primitives";

export default function DashboardLoading() {
  return (
    <div className="min-h-screen bg-[#f5f7fa] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl">
        <LoadingSkeleton />
      </div>
    </div>
  );
}
