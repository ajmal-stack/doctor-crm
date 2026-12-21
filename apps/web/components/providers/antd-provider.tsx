"use client";

import React from "react";
import { App, ConfigProvider, type ThemeConfig } from "antd";

const theme: ThemeConfig = {
  hashed: false,
  token: {
    colorPrimary: "#0f766e",
    colorInfo: "#0284c7",
    colorSuccess: "#15803d",
    colorWarning: "#d97706",
    colorError: "#dc2626",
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
