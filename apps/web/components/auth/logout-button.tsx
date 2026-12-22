"use client";

import { LogoutOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { useTransition } from "react";
import { logoutAction } from "@/lib/auth/actions";

export function LogoutButton({
  size = "middle",
  block = false,
}: {
  size?: "small" | "middle" | "large";
  block?: boolean;
}) {
  const [isPending, startTransition] = useTransition();

  const handleLogout = () => {
    startTransition(async () => {
      await logoutAction();
    });
  };

  return (
    <Button
      icon={<LogoutOutlined />}
      onClick={handleLogout}
      loading={isPending}
      disabled={isPending}
      size={size}
      block={block}
    >
      Sign out
    </Button>
  );
}
