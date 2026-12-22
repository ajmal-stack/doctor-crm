import { type EmailOtpType } from "@supabase/supabase-js";
import { type NextRequest, NextResponse } from "next/server";
import { RECOVERY_FLOW_COOKIE, resolvePostAuthPath } from "@/lib/auth/guards";
import { sanitizeRedirectPath } from "@/lib/auth/redirects";
import { createClient } from "@/lib/supabase/server";

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  "signup",
  "email",
  "recovery",
  "email_change",
]);

function getSafeOrigin(request: NextRequest): string {
  const configuredUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (configuredUrl) {
    try {
      const parsed = new URL(configuredUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed env var.
    }
  }

  const requestUrl = new URL(request.url);
  if (process.env.NODE_ENV === "development") {
    return requestUrl.origin;
  }

  const forwardedHost = request.headers.get("x-forwarded-host");
  if (forwardedHost && /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(forwardedHost)) {
    const forwardedProto = request.headers.get("x-forwarded-proto");
    const proto = forwardedProto === "http" ? "http" : "https";
    return `${proto}://${forwardedHost}`;
  }

  return requestUrl.origin;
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
