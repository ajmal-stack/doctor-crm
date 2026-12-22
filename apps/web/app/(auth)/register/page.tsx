import type { Metadata } from "next";
import { RegisterForm } from "@/components/auth/register-form";
import { redirectIfAuthenticated } from "@/lib/auth/guards";
import { sanitizeRedirectPath } from "@/lib/auth/redirects";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Create Account | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const nextRaw = getSingleParam(params.next);
  const sanitized = nextRaw ? sanitizeRedirectPath(nextRaw, "/onboarding") : null;
  const nextPath = sanitized === "/invite/accept" ? "/invite/accept" : null;

  await redirectIfAuthenticated(nextPath);
  return <RegisterForm nextPath={nextPath} />;
}
