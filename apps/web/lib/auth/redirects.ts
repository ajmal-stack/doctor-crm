export const DEFAULT_AUTHENTICATED_FALLBACK = "/post-auth";

const BLOCKED_REDIRECT_PREFIXES = ["/auth/callback", "/auth/confirm"];

/**
 * Validates and normalizes an in-app redirect path to prevent open redirect attacks.
 * Rejects external URLs, protocol-relative paths (//), backslashes, encoded slashes,
 * control characters, and auth handler loops.
 */
export function sanitizeRedirectPath(
  candidate: string | null | undefined,
  fallback = DEFAULT_AUTHENTICATED_FALLBACK
): string {
  if (!candidate) {
    return fallback;
  }

  const trimmed = candidate.trim();

  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    /^\/(?:%2f|%5c)/i.test(trimmed) ||
    trimmed.includes("\\") ||
    /[\u0000-\u001F\u007F]/.test(trimmed)
  ) {
    return fallback;
  }

  try {
    const decoded = decodeURIComponent(trimmed);
    if (decoded.startsWith("//") || decoded.includes("\\")) {
      return fallback;
    }
  } catch {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, "http://localhost");
    if (parsed.origin !== "http://localhost") {
      return fallback;
    }
    if (
      BLOCKED_REDIRECT_PREFIXES.some(
        (prefix) =>
          parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`)
      )
    ) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
