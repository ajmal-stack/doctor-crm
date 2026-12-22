import { type EmailOtpType } from "@supabase/supabase-js";
import { type NextRequest, NextResponse } from "next/server";
import { RECOVERY_FLOW_COOKIE, resolvePostAuthPath } from "@/lib/auth/guards";
import { resolveSafeOriginFromValues } from "@/lib/auth/origin";
import { sanitizeRedirectPath } from "@/lib/auth/redirects";
import { createClient } from "@/lib/supabase/server";

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  "signup",
  "email",
  "recovery",
  "email_change",
]);

function getSafeOrigin(request: NextRequest): string {
  return resolveSafeOriginFromValues({
    forwardedHost:
      process.env.NODE_ENV === "development"
        ? null
        : request.headers.get("x-forwarded-host"),
    forwardedProto:
      process.env.NODE_ENV === "development"
        ? null
        : request.headers.get("x-forwarded-proto"),
    fallbackUrl: request.url,
  });
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const typeParam = searchParams.get("type") as EmailOtpType | null;
  const isRecovery = typeParam === "recovery";
  const safeNext = sanitizeRedirectPath(
    searchParams.get("next"),
    isRecovery ? "/reset-password" : "/post-auth"
  );
  const origin = getSafeOrigin(request);

  if (!tokenHash || !typeParam || !ALLOWED_OTP_TYPES.has(typeParam)) {
    const failurePath =
      isRecovery || safeNext.startsWith("/reset-password")
        ? "/reset-password?error=expired_or_invalid"
        : "/verify-email?error=invalid_or_expired_link";
    return NextResponse.redirect(`${origin}${failurePath}`);
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({
    type: typeParam,
    token_hash: tokenHash,
  });

  if (error || !data.user) {
    const failurePath =
      isRecovery || safeNext.startsWith("/reset-password")
        ? "/reset-password?error=expired_or_invalid"
        : "/verify-email?error=invalid_or_expired_link";
    return NextResponse.redirect(`${origin}${failurePath}`);
  }

  if (isRecovery) {
    const { data: claimsData } = await supabase.auth.getClaims();
    const sessionId = (claimsData?.claims as { session_id?: string } | undefined)
      ?.session_id;
    const markerValue = sessionId
      ? `${data.user.id}:${sessionId}`
      : data.user.id;

    const response = NextResponse.redirect(`${origin}/reset-password`);
    response.cookies.set(RECOVERY_FLOW_COOKIE, markerValue, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 900,
    });
    return response;
  }

  const nonRecoveryNext = safeNext.startsWith("/reset-password")
    ? "/post-auth"
    : safeNext;

  const destination = await resolvePostAuthPath(
    supabase,
    data.user.id,
    nonRecoveryNext
  );
  const response = NextResponse.redirect(`${origin}${destination}`);
  response.cookies.delete(RECOVERY_FLOW_COOKIE);
  return response;
}
