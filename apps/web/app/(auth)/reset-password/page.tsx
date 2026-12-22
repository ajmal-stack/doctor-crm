import type { Metadata } from "next";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { getRecoverySessionState } from "@/lib/auth/guards";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Reset Password | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const errorParam = getSingleParam(params.error);

  const { isRecovery, isOrdinaryAuthenticatedSession } =
    await getRecoverySessionState();
  const recoveryValid = isRecovery && !errorParam;

  const errorReason =
    errorParam === "expired_or_invalid"
      ? "This password recovery link is invalid or has expired. Please request a new link."
      : isOrdinaryAuthenticatedSession
        ? "Your current session was started with a password login rather than a recovery link. Request a password reset link via Forgot Password to reset your password here."
        : !isRecovery
          ? "No active recovery session was found. Use the password reset link sent to your email or request a new one."
          : null;

  return (
    <ResetPasswordForm
      recoveryValid={recoveryValid}
      isOrdinarySession={isOrdinaryAuthenticatedSession && !errorParam}
      errorReason={errorReason}
    />
  );
}
