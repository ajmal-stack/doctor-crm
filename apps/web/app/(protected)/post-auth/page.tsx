import { redirect } from "next/navigation";
import { requireAuthenticatedUser, resolvePostAuthPath } from "@/lib/auth/guards";

export const dynamic = "force-dynamic";

export default async function PostAuthPage() {
  const { supabase, user } = await requireAuthenticatedUser("/post-auth");
  const destination = await resolvePostAuthPath(supabase, user.id);
  redirect(destination);
}
