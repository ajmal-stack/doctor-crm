import type { NextConfig } from "next";
import path from "node:path";

const isHttpsProductionOrigin =
  process.env.NODE_ENV === "production" &&
  (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim().startsWith("https://");

const SENSITIVE_NO_STORE_HEADERS = [
  {
    key: "Cache-Control",
    value: "private, no-store, no-cache, max-age=0, must-revalidate",
  },
  {
    key: "Pragma",
    value: "no-cache",
  },
  {
    key: "X-Robots-Tag",
    value: "noindex, nofollow, noarchive",
  },
];

const nextConfig: NextConfig = {
  transpilePackages: ["@doctor-crm/database"],
  async headers() {
    const baseSecurityHeaders = [
      {
        key: "Referrer-Policy",
        value: "no-referrer",
      },
      {
        key: "X-Content-Type-Options",
        value: "nosniff",
      },
      {
        key: "X-Frame-Options",
        value: "DENY",
      },
      {
        key: "Permissions-Policy",
        value: "camera=(), microphone=(), geolocation=()",
      },
      ...(isHttpsProductionOrigin
        ? [
            {
              key: "Strict-Transport-Security",
              value: "max-age=31536000",
            },
          ]
        : []),
    ];

    return [
      {
        source: "/(.*)",
        headers: baseSecurityHeaders,
      },
      {
        source: "/auth/:path*",
        headers: SENSITIVE_NO_STORE_HEADERS,
      },
      {
        source: "/invite/:path*",
        headers: SENSITIVE_NO_STORE_HEADERS,
      },
      {
        source: "/dashboard/:path*",
        headers: SENSITIVE_NO_STORE_HEADERS,
      },
      {
        source: "/onboarding/:path*",
        headers: SENSITIVE_NO_STORE_HEADERS,
      },
      {
        source: "/post-auth/:path*",
        headers: SENSITIVE_NO_STORE_HEADERS,
      },
      {
        source: "/reset-password/:path*",
        headers: SENSITIVE_NO_STORE_HEADERS,
      },
      {
        source: "/verify-email/:path*",
        headers: SENSITIVE_NO_STORE_HEADERS,
      },
      {
        source: "/book/:clinicSlug/confirmation/:path*",
        headers: SENSITIVE_NO_STORE_HEADERS,
      },
      {
        source: "/my-appointments/:path*",
        headers: SENSITIVE_NO_STORE_HEADERS,
      },
    ];
  },
  turbopack: {
    root: path.resolve(import.meta.dirname, "../.."),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
