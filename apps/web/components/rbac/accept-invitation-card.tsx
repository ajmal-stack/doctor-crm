"use client";

import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  LockOutlined,
  LoginOutlined,
  LogoutOutlined,
  MedicineBoxOutlined,
  SafetyCertificateOutlined,
  UserAddOutlined,
} from "@ant-design/icons";
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Descriptions,
  Result,
  Tag,
  Typography,
} from "antd";
import Link from "next/link";
import { useState, useTransition } from "react";
import { logoutAction } from "@/lib/auth/actions";
import {
  acceptPendingInvitationAction,
  clearPendingInvitationAction,
} from "@/lib/rbac/actions";
import {
  type ClinicRole,
  getClinicRoleDescription,
  getClinicRoleLabel,
  isInvitableClinicRole,
} from "@/lib/rbac/permissions";

const { Paragraph, Text, Title } = Typography;

export type InvitationViewState =
  | "unauthenticated"
  | "missing_context"
  | "valid"
  | "email_mismatch"
  | "expired"
  | "revoked"
  | "accepted"
  | "invalid"
  | "already_member"
  | "restricted_member"
  | "clinic_unavailable"
  | "rate_limited";

function isNextRedirectError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const digest = (error as { digest?: unknown }).digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

function formatUtcTimestamp(iso: string | null): string {
  if (!iso) return "Not set";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function AcceptInvitationCard({
  state,
  signedInEmail,
  clinicName,
  clinicSlug,
  role,
  expiresAt,
  hasTokenContext,
}: {
  state: InvitationViewState;
  signedInEmail?: string | null;
  clinicName?: string | null;
  clinicSlug?: string | null;
  role?: ClinicRole | null;
  expiresAt?: string | null;
  hasTokenContext: boolean;
}) {
  const { message } = AntdApp.useApp();
  const [isAccepting, startAcceptTransition] = useTransition();
  const [isClearing, startClearTransition] = useTransition();
  const [isLoggingOut, startLogoutTransition] = useTransition();
  const [actionError, setActionError] = useState<string | null>(null);

  const busy = isAccepting || isClearing || isLoggingOut;

  const handleAccept = () => {
    if (busy) return;
    setActionError(null);
    startAcceptTransition(async () => {
      try {
        const result = await acceptPendingInvitationAction();
        if (result && !result.ok) {
          const errorMsg =
            result.message ?? "Unable to accept invitation right now.";
          setActionError(errorMsg);
          message.error(errorMsg);
        }
      } catch (error) {
        if (isNextRedirectError(error)) {
          throw error;
        }
        const msg =
          "Network interruption while accepting your invitation. Please retry.";
        setActionError(msg);
        message.error(msg);
      }
    });
  };

  const handleClear = () => {
    if (busy) return;
    startClearTransition(async () => {
      try {
        await clearPendingInvitationAction();
      } catch (error) {
        if (isNextRedirectError(error)) {
          throw error;
        }
      }
    });
  };

  const handleSwitchAccount = () => {
    if (busy) return;
    startLogoutTransition(async () => {
      try {
        await logoutAction();
      } catch (error) {
        if (isNextRedirectError(error)) {
          throw error;
        }
      }
    });
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-lg space-y-6">
        <div className="flex items-center justify-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm">
            <MedicineBoxOutlined className="text-xl" />
          </div>
          <div>
            <Title level={4} className="!mb-0">
              Doctor CRM
            </Title>
            <Text type="secondary" className="text-xs">
              Clinic Staff Invitation
            </Text>
          </div>
        </div>

        <Card className="rounded-2xl border-slate-200 shadow-sm">
          {state === "unauthenticated" && (
            <div className="space-y-5">
              <div className="space-y-2 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-teal-50 text-teal-700">
                  <SafetyCertificateOutlined className="text-xl" />
                </div>
                <Title level={4} className="!mb-1">
                  Sign in to review your invitation
                </Title>
                <Paragraph type="secondary" className="!mb-0">
                  {hasTokenContext
                    ? "Sign in or create an account using the email address that received this invitation. For your security, clinic details are displayed after verifying your email."
                    : "Your invitation link session is missing or invalid. Reopen your original invitation link or sign in."}
                </Paragraph>
              </div>

              <div className="flex flex-col gap-3">
                <Link href="/login?next=%2Finvite%2Faccept" className="w-full">
                  <Button
                    type="primary"
                    size="large"
                    block
                    icon={<LoginOutlined />}
                  >
                    Sign in to accept
                  </Button>
                </Link>
                <Link href="/register?next=%2Finvite%2Faccept" className="w-full">
                  <Button size="large" block icon={<UserAddOutlined />}>
                    Create a new account
                  </Button>
                </Link>
              </div>
            </div>
          )}

          {state === "missing_context" && (
            <Result
              icon={<ExclamationCircleOutlined className="text-amber-600" />}
              title="Reopen your invitation link"
              subTitle={
                signedInEmail
                  ? `You are signed in as ${signedInEmail}, but no active invitation link is loaded in this browser session (this commonly happens if email confirmation finished in another browser). Reopen your original invitation URL here to join the clinic.`
                  : "No active invitation session was found in this browser."
              }
              extra={
                <div className="flex w-full flex-col gap-3">
                  <Link href="/post-auth" className="block w-full">
                    <Button type="primary" block size="large">
                      Continue to workspace
                    </Button>
                  </Link>
                  <Button
                    block
                    loading={isLoggingOut}
                    onClick={handleSwitchAccount}
                    icon={<LogoutOutlined />}
                  >
                    Sign out
                  </Button>
                </div>
              }
            />
          )}

          {state === "valid" && (
            <div className="space-y-5">
              <div>
                <Tag className="mb-2 border-teal-300 bg-teal-50 text-teal-800">
                  Authorized Staff Invitation
                </Tag>
                <Title level={4} className="!mb-1">
                  Join {clinicName ?? "Clinic Workspace"}
                </Title>
                <Paragraph type="secondary" className="!mb-0">
                  Review your assigned role below and explicitly confirm to join
                  this clinic workspace.
                </Paragraph>
              </div>

              {actionError && (
                <Alert type="error" showIcon title={actionError} />
              )}

              <Descriptions column={1} size="small" bordered>
                <Descriptions.Item label="Clinic">
                  <Text strong>{clinicName}</Text>
                  {clinicSlug && (
                    <Text type="secondary" className="ml-2 font-mono text-xs">
                      /{clinicSlug}
                    </Text>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="Assigned Role">
                  <Tag className="m-0 border-sky-300 bg-sky-50 text-sky-800">
                    {role ? getClinicRoleLabel(role) : "Staff"}
                  </Tag>
                  {role && isInvitableClinicRole(role) && (
                    <div className="mt-1 text-xs text-slate-600">
                      {getClinicRoleDescription(role)}
                    </div>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="Verified Account">
                  <Text>{signedInEmail}</Text>
                </Descriptions.Item>
                <Descriptions.Item label="Invitation Expires">
                  <Text>{formatUtcTimestamp(expiresAt ?? null)}</Text>
                </Descriptions.Item>
              </Descriptions>

              <div className="flex flex-col gap-3 sm:flex-row">
                <Button
                  block
                  size="large"
                  disabled={busy}
                  loading={isClearing}
                  onClick={handleClear}
                >
                  Cancel
                </Button>
                <Button
                  type="primary"
                  block
                  size="large"
                  disabled={busy}
                  loading={isAccepting}
                  icon={<CheckCircleOutlined />}
                  onClick={handleAccept}
                >
                  Accept Invitation
                </Button>
              </div>
            </div>
          )}

          {state === "email_mismatch" && (
            <Result
              status="warning"
              icon={<LockOutlined className="text-amber-600" />}
              title="Signed-in account does not match invitation"
              subTitle={`You are currently signed in as ${signedInEmail ?? "another account"}, which does not match this invitation's authorized email address. For security, sign out and sign in with the invited email before reopening your invitation link.`}
              extra={
                <div className="flex w-full flex-col gap-3">
                  <Button
                    type="primary"
                    block
                    size="large"
                    loading={isLoggingOut}
                    icon={<LogoutOutlined />}
                    onClick={handleSwitchAccount}
                  >
                    Sign out &amp; switch account
                  </Button>
                  <Button
                    block
                    loading={isClearing}
                    onClick={handleClear}
                  >
                    Clear invitation and go to workspace
                  </Button>
                </div>
              }
            />
          )}

          {state === "already_member" && (
            <Result
              status="info"
              icon={<CheckCircleOutlined className="text-teal-700" />}
              title={`Already a member of ${clinicName ?? "this clinic"}`}
              subTitle={`Your account (${signedInEmail ?? ""}) already has an active ${role ? getClinicRoleLabel(role) : ""} membership in this clinic.`}
              extra={
                <Button
                  type="primary"
                  block
                  size="large"
                  loading={isClearing}
                  onClick={handleClear}
                >
                  Continue to Dashboard
                </Button>
              }
            />
          )}

          {(state === "expired" ||
            state === "revoked" ||
            state === "accepted" ||
            state === "invalid" ||
            state === "clinic_unavailable" ||
            state === "restricted_member" ||
            state === "rate_limited") && (
            <Result
              status={state === "rate_limited" ? "warning" : "error"}
              icon={
                state === "rate_limited" ? (
                  <ExclamationCircleOutlined className="text-amber-600" />
                ) : (
                  <CloseCircleOutlined className="text-rose-600" />
                )
              }
              title={
                state === "rate_limited"
                  ? "Too many verification checks"
                  : state === "expired"
                    ? "Invitation expired"
                    : state === "revoked"
                      ? "Invitation revoked"
                      : state === "accepted"
                        ? "Invitation already accepted"
                        : state === "restricted_member"
                          ? "Membership access restricted"
                          : state === "clinic_unavailable"
                            ? "Clinic unavailable"
                            : "Invalid invitation link"
              }
              subTitle={
                state === "rate_limited"
                  ? "You have checked this invitation link too many times in a short period. Please wait a few minutes and reload the page — your invitation session has been preserved."
                  : state === "expired"
                    ? "This invitation link has passed its expiration time. Ask your clinic owner to send a fresh invitation."
                    : state === "revoked"
                      ? "This invitation was revoked or replaced by the clinic owner. Request a current invitation link if needed."
                      : state === "accepted"
                        ? "This invitation link has already been used and cannot be replayed."
                        : state === "restricted_member"
                          ? "Your previous membership in this clinic is suspended or inactive and cannot be reactivated through an invitation. Contact your clinic owner."
                          : state === "clinic_unavailable"
                            ? "This clinic or inviting owner is not currently active."
                            : "This invitation token could not be verified. Check that you opened the complete link."
              }
              extra={
                state === "rate_limited" ? (
                  <Link href="/post-auth" className="block w-full">
                    <Button type="primary" block size="large">
                      Return to workspace
                    </Button>
                  </Link>
                ) : (
                  <Button
                    type="primary"
                    block
                    size="large"
                    loading={isClearing}
                    onClick={handleClear}
                  >
                    Clear and continue
                  </Button>
                )
              }
            />
          )}
        </Card>
      </div>
    </main>
  );
}
