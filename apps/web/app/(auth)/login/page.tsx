import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/login-form";
import { redirectIfAuthenticated } from "@/lib/auth/guards";
import { sanitizeRedirectPath } from "@/lib/auth/redirects";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign In | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const nextRaw = getSingleParam(params.next);
  const nextPath = nextRaw ? sanitizeRedirectPath(nextRaw, "/post-auth") : null;
  await redirectIfAuthenticated(nextPath);
  const loggedOut = getSingleParam(params.logged_out) === "1";
  const verified = getSingleParam(params.verified) === "1";
  const errorParam = getSingleParam(params.error);

  const statusNotice = loggedOut
    ? "You have been signed out securely."
    : verified
      ? "Email verified. You can now sign in."
      : null;

  const initialError =
    errorParam === "auth_callback_failed"
      ? "Authentication link could not be verified or has expired. Please try again."
      : null;

  return (
    <LoginForm
      nextPath={nextPath}
      statusNotice={statusNotice}
      initialError={initialError}
    />
  );
}
