"use client";

import React from "react";
import { App, ConfigProvider, type ThemeConfig } from "antd";

const theme: ThemeConfig = {
  hashed: false,
  token: {
    colorPrimary: "#0f766e",
    colorPrimaryHover: "#115e59",
    colorPrimaryActive: "#134e4a",
    colorPrimaryBg: "#f0fdfa",
    colorPrimaryBgHover: "#ccfbf1",
    colorPrimaryBorder: "#99f6e4",
    colorInfo: "#0284c7",
    colorInfoBg: "#f0f9ff",
    colorInfoBorder: "#bae6fd",
    colorSuccess: "#15803d",
    colorSuccessBg: "#f0fdf4",
    colorSuccessBorder: "#bbf7d0",
    colorSuccessText: "#166534",
    colorWarning: "#b45309",
    colorWarningBg: "#fffbeb",
    colorWarningBorder: "#fde68a",
    colorWarningText: "#92400e",
    colorError: "#dc2626",
    colorErrorBg: "#fef2f2",
    colorErrorBorder: "#fecaca",
    colorErrorText: "#b91c1c",
    colorBgLayout: "#f5f7fa",
    colorBgContainer: "#ffffff",
    colorBgElevated: "#ffffff",
    colorBorder: "#e2e8f0",
    colorBorderSecondary: "#e2e8f0",
    colorSplit: "#e2e8f0",
    colorText: "#0f172a",
    colorTextSecondary: "#475569",
    colorTextTertiary: "#64748b",
    colorTextDescription: "#475569",
    colorTextPlaceholder: "#64748b",
    colorLink: "#0f766e",
    colorLinkHover: "#115e59",
    colorLinkActive: "#134e4a",
    borderRadius: 8,
    borderRadiusLG: 12,
    borderRadiusSM: 6,
    controlHeight: 40,
    controlHeightLG: 44,
    controlHeightSM: 32,
    fontSize: 14,
    fontSizeSM: 12,
    fontSizeLG: 16,
    fontSizeXL: 20,
    fontSizeHeading1: 28,
    fontSizeHeading2: 24,
    fontSizeHeading3: 20,
    fontSizeHeading4: 16,
    fontSizeHeading5: 14,
    boxShadowSecondary:
      "0 4px 16px -2px rgba(15, 23, 42, 0.08), 0 2px 6px -2px rgba(15, 23, 42, 0.04)",
    fontFamily:
      "var(--font-geist-sans), -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  },
  components: {
    Layout: {
      siderBg: "#102b3c",
      triggerBg: "#0c2230",
      triggerColor: "#e2e8f0",
      headerBg: "#ffffff",
      headerHeight: 64,
      headerPadding: "0 24px",
      bodyBg: "#f5f7fa",
    },
    Menu: {
      darkItemBg: "#102b3c",
      darkSubMenuItemBg: "#0c2230",
      darkItemColor: "#cbd5e1",
      darkItemHoverColor: "#ffffff",
      darkItemHoverBg: "rgba(255, 255, 255, 0.08)",
      darkItemSelectedBg: "#0f766e",
      darkItemSelectedColor: "#ffffff",
      darkItemDisabledColor: "#64748b",
      darkGroupTitleColor: "#94a3b8",
      itemBorderRadius: 8,
      itemMarginInline: 10,
      itemHeight: 40,
    },
    Button: {
      fontWeight: 500,
      borderRadius: 8,
      controlHeight: 40,
      controlHeightLG: 44,
      controlHeightSM: 32,
      primaryShadow: "none",
      defaultBorderColor: "#cbd5e1",
      defaultColor: "#0f172a",
    },
    Input: {
      borderRadius: 8,
      controlHeight: 40,
      activeBorderColor: "#0f766e",
      hoverBorderColor: "#14b8a6",
      activeShadow: "0 0 0 2px rgba(15, 118, 110, 0.14)",
    },
    Select: {
      borderRadius: 8,
      controlHeight: 40,
      optionSelectedBg: "#f0fdfa",
      optionSelectedColor: "#0f766e",
      optionSelectedFontWeight: 600,
    },
    Form: {
      labelColor: "#0f172a",
      labelFontSize: 13,
      verticalLabelPadding: "0 0 6px",
      itemMarginBottom: 20,
    },
    Table: {
      headerBg: "#f8fafc",
      headerColor: "#334155",
      headerSplitColor: "#e2e8f0",
      borderColor: "#e2e8f0",
      rowHoverBg: "#f8fafc",
      cellPaddingBlock: 14,
      cellPaddingInline: 16,
    },
    Card: {
      borderRadiusLG: 12,
      colorBorderSecondary: "#e2e8f0",
      headerFontSize: 16,
      headerHeight: 54,
    },
    Modal: {
      borderRadiusLG: 14,
      titleFontSize: 18,
      headerBg: "#ffffff",
      contentBg: "#ffffff",
    },
    Drawer: {
      colorBgElevated: "#ffffff",
    },
    Dropdown: {
      borderRadiusLG: 10,
      paddingBlock: 6,
    },
    Tag: {
      borderRadiusSM: 999,
    },
    Badge: {
      colorError: "#dc2626",
      colorSuccess: "#15803d",
    },
    Alert: {
      borderRadiusLG: 10,
    },
    Skeleton: {
      borderRadiusSM: 6,
    },
    Tooltip: {
      colorBgSpotlight: "#0f172a",
      colorTextLightSolid: "#ffffff",
      borderRadius: 6,
    },
    Avatar: {
      colorTextPlaceholder: "#0f766e",
    },
    Pagination: {
      itemActiveBg: "#f0fdfa",
      borderRadius: 8,
    },
    Empty: {
      colorTextDescription: "#475569",
    },
  },
};

export function AntdProvider({ children }: { children: React.ReactNode }) {
  return (
    <ConfigProvider theme={theme}>
      <App>{children}</App>
    </ConfigProvider>
  );
}
