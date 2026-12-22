import type { Metadata } from "next";
import { VerifyEmailCard } from "@/components/auth/verify-email-card";
import { redirectIfAuthenticated } from "@/lib/auth/guards";
import { sanitizeRedirectPath } from "@/lib/auth/redirects";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Verify Email | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const nextRaw = getSingleParam(params.next);
  const sanitized = nextRaw ? sanitizeRedirectPath(nextRaw, "/onboarding") : null;
  const nextPath = sanitized === "/invite/accept" ? "/invite/accept" : null;

  await redirectIfAuthenticated(nextPath);

  const email = getSingleParam(params.email);
  const errorParam = getSingleParam(params.error);

  const errorNotice =
    errorParam === "invalid_or_expired_link"
      ? "That verification link is invalid or has expired. Request a new verification email below."
      : null;

  return (
    <VerifyEmailCard
      initialEmail={email}
      errorNotice={errorNotice}
      nextPath={nextPath}
    />
  );
}
