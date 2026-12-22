import { headers } from "next/headers";

const HOST_HEADER_PATTERN = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/;

export function resolveSafeOriginFromValues({
  forwardedHost,
  forwardedProto,
  host,
  originHeader,
  fallbackUrl,
}: {
  forwardedHost?: string | null;
  forwardedProto?: string | null;
  host?: string | null;
  originHeader?: string | null;
  fallbackUrl?: string | null;
}): string {
  const configuredUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (configuredUrl) {
    try {
      const parsed = new URL(configuredUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed env var and inspect validated request headers.
    }
  }

  const candidateHost = forwardedHost ?? host;
  const validHost =
    candidateHost && HOST_HEADER_PATTERN.test(candidateHost)
      ? candidateHost
      : null;

  if (originHeader && validHost) {
    try {
      const parsed = new URL(originHeader);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.host === validHost
      ) {
        return parsed.origin;
      }
    } catch {
      // Ignore invalid origin header.
    }
  }

  if (validHost) {
    const proto =
      forwardedProto === "https" || forwardedProto === "http"
        ? forwardedProto
        : validHost.startsWith("localhost") || validHost.startsWith("127.0.0.1")
          ? "http"
          : "https";
    return `${proto}://${validHost}`;
  }

  if (fallbackUrl) {
    try {
      return new URL(fallbackUrl).origin;
    } catch {
      // Ignore invalid fallback URL.
    }
  }

  return "http://localhost:3000";
}

export async function getRequestOrigin(): Promise<string> {
  const headerStore = await headers();
  return resolveSafeOriginFromValues({
    forwardedHost: headerStore.get("x-forwarded-host"),
    forwardedProto: headerStore.get("x-forwarded-proto"),
    host: headerStore.get("host"),
    originHeader: headerStore.get("origin"),
  });
}
