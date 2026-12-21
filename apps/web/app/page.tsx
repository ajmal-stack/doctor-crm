import { CrmOverview } from "@/components/crm-overview";

export default function Home() {
  const supabaseConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  );

  return <CrmOverview supabaseConfigured={supabaseConfigured} />;
}
