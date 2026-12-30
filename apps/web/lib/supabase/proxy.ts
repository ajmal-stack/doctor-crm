import { createServerClient } from "@supabase/ssr";
import type { Database } from "@doctor-crm/database";
import { NextResponse, type NextRequest } from "next/server";
import { sanitizeRedirectPath } from "@/lib/auth/redirects";

const PROTECTED_PREFIXES = ["/dashboard", "/onboarding", "/post-auth"];
const NO_STORE_PREFIXES = [
  "/auth",
  "/book",
  "/my-appointments",
  "/invite",
  "/dashboard",
  "/onboarding",
  "/post-auth",
  "/reset-password",
  "/verify-email",
];
const INVITE_CONTEXT_COOKIE = "dc_pending_invite";
const INVITE_CONTEXT_MAX_AGE_SECONDS = 30 * 60;
const RAW_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

function matchesPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function buildSupabaseConnectSources(supabaseUrl: string | undefined): string[] {
  if (!supabaseUrl) {
    return [];
  }
  try {
    const parsed = new URL(supabaseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return [];
    }
    const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
    return [parsed.origin, `${wsProtocol}//${parsed.host}`];
  } catch {
    return [];
  }
}

function isHttpsRuntime(request: NextRequest): boolean {
  if (process.env.NODE_ENV !== "production") {
    return false;
  }
  const siteUrlKey = "NEXT_PUBLIC_SITE_URL";
  const configuredSiteUrl = (
    process.env.SITE_URL ??
    process.env[siteUrlKey] ??
    ""
  ).trim();
  const forwardedProto = request.headers.get("x-forwarded-proto");
  return (
    configuredSiteUrl.startsWith("https://") ||
    forwardedProto === "https" ||
    request.nextUrl.protocol === "https:"
  );
}

function buildReportOnlyCsp(
  nonce: string,
  supabaseUrl: string | undefined,
  isHttpsProd: boolean
): string {
  const isDev = process.env.NODE_ENV === "development";

  const connectSources = ["'self'", ...buildSupabaseConnectSources(supabaseUrl)];
  const scriptSrc = [
    "'self'",
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    ...(isDev ? ["'unsafe-eval'"] : []),
  ];

  // style-src 'unsafe-inline' is required by Ant Design 6 / @ant-design/cssinjs
  // dynamic style tags and inline DOM style attributes.
  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    ...(isHttpsProd ? ["upgrade-insecure-requests"] : []),
  ];

  return directives.join("; ");
}

function applySecurityHeaders(
  response: NextResponse,
  pathname: string,
  cspReportOnly: string,
  isHttpsProd: boolean
) {
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()"
  );
  response.headers.set("Content-Security-Policy-Report-Only", cspReportOnly);

  if (isHttpsProd) {
    response.headers.set("Strict-Transport-Security", "max-age=31536000");
  }

  if (matchesPrefix(pathname, NO_STORE_PREFIXES)) {
    response.headers.set(
      "Cache-Control",
      "private, no-store, no-cache, max-age=0, must-revalidate"
    );
    response.headers.set("Pragma", "no-cache");
    response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  }
}

async function sha256HexEdge(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function copyCookies(source: NextResponse, target: NextResponse) {
  source.cookies.getAll().forEach((cookie) => {
    target.cookies.set(cookie.name, cookie.value, cookie);
  });
}

export async function updateSession(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  const nonce = generateCspNonce();
  const isHttpsProd = isHttpsRuntime(request);
  const cspReportOnly = buildReportOnlyCsp(nonce, supabaseUrl, isHttpsProd);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy-report-only", cspReportOnly);

  let supabaseResponse = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  if (!supabaseUrl || !supabaseKey) {
    applySecurityHeaders(
      supabaseResponse,
      request.nextUrl.pathname,
      cspReportOnly,
      isHttpsProd
    );
    return supabaseResponse;
  }

  const supabase = createServerClient<Database>(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value)
        );
        supabaseResponse = NextResponse.next({
          request: {
            headers: requestHeaders,
          },
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options)
        );
        Object.entries(headers).forEach(([key, value]) =>
          supabaseResponse.headers.set(key, value)
        );
      },
    },
  });

  // Exchange initial ?token= query parameter on /invite/accept for an HttpOnly server-side
  // SHA-256 context cookie and strip the raw token from the visible URL cleanly via GET redirect.
  if (
    request.nextUrl.pathname === "/invite/accept" &&
    request.method === "GET" &&
    request.nextUrl.searchParams.has("token")
  ) {
    const rawToken = (request.nextUrl.searchParams.get("token") ?? "").trim();
    const cleanUrl = request.nextUrl.clone();
    cleanUrl.search = "";

    if (!RAW_TOKEN_PATTERN.test(rawToken)) {
      cleanUrl.searchParams.set("status", "invalid");
      const invalidRedirect = NextResponse.redirect(cleanUrl);
      copyCookies(supabaseResponse, invalidRedirect);
      invalidRedirect.cookies.delete(INVITE_CONTEXT_COOKIE);
      applySecurityHeaders(
        invalidRedirect,
        request.nextUrl.pathname,
        cspReportOnly,
        isHttpsProd
      );
      return invalidRedirect;
    }

    const tokenHash = await sha256HexEdge(rawToken);
    const cleanRedirect = NextResponse.redirect(cleanUrl);
    copyCookies(supabaseResponse, cleanRedirect);
    cleanRedirect.cookies.set(INVITE_CONTEXT_COOKIE, tokenHash, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: INVITE_CONTEXT_MAX_AGE_SECONDS,
    });
    applySecurityHeaders(
      cleanRedirect,
      request.nextUrl.pathname,
      cspReportOnly,
      isHttpsProd
    );
    return cleanRedirect;
  }

  // Refresh the auth token and validate the JWT signature on every request.
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;

  if (!claims && matchesPrefix(request.nextUrl.pathname, PROTECTED_PREFIXES)) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    const requestedPath = `${request.nextUrl.pathname}${request.nextUrl.search}`;
    const safeNext = sanitizeRedirectPath(requestedPath, "/dashboard");
    loginUrl.searchParams.set("next", safeNext);

    const redirectResponse = NextResponse.redirect(loginUrl);
    copyCookies(supabaseResponse, redirectResponse);
    applySecurityHeaders(
      redirectResponse,
      request.nextUrl.pathname,
      cspReportOnly,
      isHttpsProd
    );
    return redirectResponse;
  }

  applySecurityHeaders(
    supabaseResponse,
    request.nextUrl.pathname,
    cspReportOnly,
    isHttpsProd
  );
  return supabaseResponse;
}
