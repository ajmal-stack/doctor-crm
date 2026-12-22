"use client";

import React from "react";
import { App, ConfigProvider, type ThemeConfig } from "antd";

const theme: ThemeConfig = {
  hashed: false,
  token: {
    colorPrimary: "#0f766e",
    colorInfo: "#0284c7",
    colorSuccess: "#15803d",
    colorSuccessBg: "#f0fdf4",
    colorSuccessBorder: "#bbf7d0",
    colorSuccessText: "#166534",
    colorWarning: "#d97706",
    colorError: "#dc2626",
    colorText: "#0f172a",
    colorTextSecondary: "#475569",
    colorTextTertiary: "#475569",
    colorTextDescription: "#475569",
    colorTextPlaceholder: "#64748b",
    colorLink: "#0f766e",
    colorLinkHover: "#115e59",
    borderRadius: 8,
    fontFamily:
      "var(--font-geist-sans), -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  },
};

export function AntdProvider({ children }: { children: React.ReactNode }) {
  return (
    <ConfigProvider theme={theme}>
      <App>{children}</App>
    </ConfigProvider>
  );
}
