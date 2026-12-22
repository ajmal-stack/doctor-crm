import { headers } from "next/headers";

const HOST_HEADER_PATTERN = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/;
const LOCAL_DEV_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export interface ResolveOriginInput {
  forwardedHost?: string | null;
  forwardedProto?: string | null;
  host?: string | null;
  originHeader?: string | null;
  fallbackUrl?: string | null;
}

function isLocalhostHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return LOCAL_DEV_HOSTS.has(normalized);
}

function parseOriginUrl(rawValue: string | undefined | null): URL | null {
  if (!rawValue) {
    return null;
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getAllowedAppHosts(configuredOrigin: URL | null): Set<string> {
  const allowed = new Set<string>();
  if (configuredOrigin) {
    allowed.add(configuredOrigin.host.toLowerCase());
  }

  const rawList = process.env.ALLOWED_APP_HOSTS ?? "";
  for (const item of rawList.split(",")) {
    const host = item.trim().toLowerCase();
    if (host && HOST_HEADER_PATTERN.test(host)) {
      allowed.add(host);
    }
  }
  return allowed;
}

function isAllowLocalOriginInProd(): boolean {
  return process.env.ALLOW_LOCALHOST_ORIGIN === "true";
}

export function resolveSafeOriginFromValues({
  forwardedHost,
  forwardedProto,
  host,
  originHeader,
  fallbackUrl,
}: ResolveOriginInput): string {
  const isProduction = process.env.NODE_ENV === "production";
  const siteUrlEnvKey = "NEXT_PUBLIC_SITE_URL";
  const configuredOrigin = parseOriginUrl(
    process.env.SITE_URL ?? process.env[siteUrlEnvKey]
  );

  if (isProduction) {
    if (!configuredOrigin) {
      throw new Error(
        "Application origin configuration (NEXT_PUBLIC_SITE_URL) is missing or invalid in production."
      );
    }

    const allowLocal = isAllowLocalOriginInProd();
    if (
      !allowLocal &&
      (configuredOrigin.protocol !== "https:" ||
        isLocalhostHostname(configuredOrigin.hostname))
    ) {
      throw new Error(
        "Production NEXT_PUBLIC_SITE_URL must use HTTPS and cannot target localhost."
      );
    }

    const allowedHosts = getAllowedAppHosts(configuredOrigin);
    const candidateHost = (forwardedHost ?? host ?? "").trim().toLowerCase();

    if (
      candidateHost &&
      HOST_HEADER_PATTERN.test(candidateHost) &&
      allowedHosts.has(candidateHost)
    ) {
      const candidateProto =
        forwardedProto === "https" || (allowLocal && forwardedProto === "http")
          ? forwardedProto
          : configuredOrigin.protocol.replace(":", "");
      return `${candidateProto}://${candidateHost}`;
    }

    return configuredOrigin.origin;
  }

  if (configuredOrigin) {
    return configuredOrigin.origin;
  }

  // In development/test only, allow localhost/127.0.0.1 from validated local headers;
  // never trust arbitrary external Host or X-Forwarded-Host values.
  const candidateHost = (host ?? forwardedHost ?? "").trim();
  if (candidateHost && HOST_HEADER_PATTERN.test(candidateHost)) {
    const parsedHostUrl = parseOriginUrl(`http://${candidateHost}`);
    if (parsedHostUrl && isLocalhostHostname(parsedHostUrl.hostname)) {
      const proto = forwardedProto === "https" ? "https" : "http";
      return `${proto}://${parsedHostUrl.host}`;
    }
  }

  const parsedOriginHeader = parseOriginUrl(originHeader);
  if (parsedOriginHeader && isLocalhostHostname(parsedOriginHeader.hostname)) {
    return parsedOriginHeader.origin;
  }

  const parsedFallback = parseOriginUrl(fallbackUrl);
  if (parsedFallback && isLocalhostHostname(parsedFallback.hostname)) {
    return parsedFallback.origin;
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
