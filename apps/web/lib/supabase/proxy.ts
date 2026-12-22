import { createServerClient } from "@supabase/ssr";
import type { Database } from "@doctor-crm/database";
import { NextResponse, type NextRequest } from "next/server";
import { sanitizeRedirectPath } from "@/lib/auth/redirects";

const PROTECTED_PREFIXES = ["/dashboard", "/onboarding", "/post-auth"];
const INVITE_CONTEXT_COOKIE = "dc_pending_invite";
const INVITE_CONTEXT_MAX_AGE_SECONDS = 30 * 60;
const RAW_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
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
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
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
          request,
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
      invalidRedirect.headers.set("Referrer-Policy", "no-referrer");
      invalidRedirect.headers.set(
        "Cache-Control",
        "private, no-store, no-cache, max-age=0, must-revalidate"
      );
      invalidRedirect.headers.set(
        "X-Robots-Tag",
        "noindex, nofollow, noarchive"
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
    cleanRedirect.headers.set("Referrer-Policy", "no-referrer");
    cleanRedirect.headers.set(
      "Cache-Control",
      "private, no-store, no-cache, max-age=0, must-revalidate"
    );
    cleanRedirect.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    return cleanRedirect;
  }

  // Refresh the auth token and validate the JWT signature on every request.
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;

  if (!claims && isProtectedPath(request.nextUrl.pathname)) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    loginUrl.searchParams.set(
      "next",
      sanitizeRedirectPath(request.nextUrl.pathname, "/dashboard")
    );

    const redirectResponse = NextResponse.redirect(loginUrl);
    copyCookies(supabaseResponse, redirectResponse);
    return redirectResponse;
  }

  if (request.nextUrl.pathname.startsWith("/invite/")) {
    supabaseResponse.headers.set("Referrer-Policy", "no-referrer");
    supabaseResponse.headers.set(
      "Cache-Control",
      "private, no-store, no-cache, max-age=0, must-revalidate"
    );
    supabaseResponse.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  }

  return supabaseResponse;
}
