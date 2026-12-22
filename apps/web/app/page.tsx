import { CrmOverview } from "@/components/crm-overview";
import { getAuthenticatedSessionUser, resolvePostAuthPath } from "@/lib/auth/guards";

export const dynamic = "force-dynamic";

export default async function Home() {
  const supabaseConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  );

  let workspaceHref: string | null = null;
  if (supabaseConfigured) {
    const { supabase, user } = await getAuthenticatedSessionUser();
    if (user?.email_confirmed_at) {
      workspaceHref = await resolvePostAuthPath(supabase, user.id);
    }
  }

  return (
    <CrmOverview
      supabaseConfigured={supabaseConfigured}
      workspaceHref={workspaceHref}
    />
  );
}
