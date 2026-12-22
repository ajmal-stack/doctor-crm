"use client";

import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  MailOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  TeamOutlined,
  UserAddOutlined,
} from "@ant-design/icons";
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { LogoutButton } from "@/components/auth/logout-button";
import type {
  ClinicMembershipSummary,
  ClinicSummary,
} from "@/lib/auth/clinic-context";
import { validateEmail } from "@/lib/auth/validation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import {
  type CreatedInviteSummary,
  inviteStaffAction,
  regenerateInvitationAction,
  revokeInvitationAction,
  updateMemberRoleAction,
  updateMemberStatusAction,
} from "@/lib/rbac/actions";
import {
  type ClinicMemberStatus,
  type ClinicRole,
  getClinicRoleDescription,
  getClinicRoleLabel,
  getMemberStatusLabel,
  hasClinicPermission,
  INVITABLE_CLINIC_ROLES,
  type InvitableClinicRole,
  type InvitationStatus,
} from "@/lib/rbac/permissions";

const { Paragraph, Text, Title } = Typography;

export interface StaffDirectoryRow {
  membershipId: string;
  clinicId: string;
  userId: string;
  fullName: string;
  email: string;
  phone: string | null;
  avatarUrl: string | null;
  role: ClinicRole;
  status: ClinicMemberStatus;
  joinedAt: string;
  updatedAt: string;
}

export interface PendingInvitationRow {
  id: string;
  clinicId: string;
  email: string;
  role: ClinicRole;
  status: InvitationStatus;
  expiresAt: string;
  createdAt: string;
  revokedAt: string | null;
  acceptedAt: string | null;
}

function getRoleTagClass(role: ClinicRole): string {
  switch (role) {
    case "owner":
      return "m-0 border-teal-300 bg-teal-50 text-teal-900";
    case "manager":
      return "m-0 border-sky-300 bg-sky-50 text-sky-900";
    case "doctor":
      return "m-0 border-indigo-300 bg-indigo-50 text-indigo-900";
    case "receptionist":
      return "m-0 border-slate-300 bg-slate-100 text-slate-800";
  }
}

function getStatusTagClass(status: ClinicMemberStatus): string {
  switch (status) {
    case "active":
      return "m-0 border-emerald-300 bg-emerald-50 text-emerald-900";
    case "suspended":
      return "m-0 border-amber-300 bg-amber-50 text-amber-900";
    case "inactive":
      return "m-0 border-slate-300 bg-slate-100 text-slate-700";
  }
}

function isInvitationExpired(invite: PendingInvitationRow): boolean {
  if (invite.status === "expired") return true;
  if (invite.status !== "pending") return false;
  return new Date(invite.expiresAt).getTime() <= Date.now();
}

function formatDisplayDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
  }).format(d);
}

function formatDisplayDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(d);
}

function InviteStaffModal({
  clinicId,
  defaultExpiryHours,
  onCancel,
  onSuccess,
  onError,
}: {
  clinicId: string;
  defaultExpiryHours: number;
  onCancel: () => void;
  onSuccess: (created: CreatedInviteSummary, feedback: string) => void;
  onError: (msg: string) => void;
}) {
  const [form] = Form.useForm<{ email: string; role: InvitableClinicRole }>();
  const [isSubmitting, startSubmitTransition] = useTransition();

  const handleFinish = (values: {
    email: string;
    role: InvitableClinicRole;
  }) => {
    startSubmitTransition(async () => {
      const result = await inviteStaffAction({
        clinicId,
        email: values.email,
        role: values.role,
      });

      if (!result.ok || !result.data) {
        if (result.fieldErrors) {
          form.setFields(
            Object.entries(result.fieldErrors).map(([name, err]) => ({
              name: name as "email" | "role",
              errors: [err],
            }))
          );
        }
        onError(result.message ?? "Unable to create invitation right now.");
        return;
      }

      onSuccess(result.data, result.message ?? "Invitation created.");
    });
  };

  return (
    <Modal
      title="Invite Clinic Staff"
      open
      onCancel={() => {
        if (!isSubmitting) onCancel();
      }}
      footer={null}
    >
      <Form<{ email: string; role: InvitableClinicRole }>
        form={form}
        layout="vertical"
        requiredMark={false}
        noValidate
        initialValues={{ role: "doctor" }}
        onFinish={handleFinish}
      >
        <Form.Item
          name="email"
          label="Staff email address"
          rules={[
            {
              validator: async (_, value: string) => {
                const err = validateEmail((value ?? "").trim());
                if (err) throw new Error(err);
              },
            },
          ]}
        >
          <Input
            prefix={<MailOutlined className="text-slate-400" />}
            type="email"
            size="large"
            placeholder="staff.member@clinic.com"
            disabled={isSubmitting}
          />
        </Form.Item>

        <Form.Item
          name="role"
          label="Clinic role"
          rules={[{ required: true, message: "Select a clinic role." }]}
        >
          <Select
            size="large"
            disabled={isSubmitting}
            options={INVITABLE_CLINIC_ROLES.map((role) => ({
              value: role,
              label: `${getClinicRoleLabel(role)} — ${getClinicRoleDescription(role)}`,
            }))}
          />
        </Form.Item>

        <Alert
          type="info"
          showIcon
          className="mb-4"
          title={`Invitation expires in ${defaultExpiryHours} hours`}
          description="Only the verified user with the invited email address can accept this link. Owner and platform admin roles cannot be assigned through invitations."
        />

        <div className="flex justify-end gap-2">
          <Button disabled={isSubmitting} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="primary"
            htmlType="submit"
            loading={isSubmitting}
            icon={<UserAddOutlined />}
          >
            Generate Invitation Link
          </Button>
        </div>
      </Form>
    </Modal>
  );
}

function UpdateRoleModal({
  clinicId,
  member,
  onCancel,
  onSuccess,
  onError,
}: {
  clinicId: string;
  member: StaffDirectoryRow;
  onCancel: () => void;
  onSuccess: (feedback: string) => void;
  onError: (msg: string) => void;
}) {
  const [form] = Form.useForm<{ newRole: InvitableClinicRole }>();
  const [isSubmitting, startSubmitTransition] = useTransition();

  const initialRole: InvitableClinicRole =
    member.role === "owner" ? "manager" : member.role;

  const handleFinish = (values: { newRole: InvitableClinicRole }) => {
    startSubmitTransition(async () => {
      const result = await updateMemberRoleAction({
        clinicId,
        membershipId: member.membershipId,
        newRole: values.newRole,
      });
      if (!result.ok) {
        onError(result.message ?? "Could not update role.");
        return;
      }
      onSuccess(result.message ?? "Role updated.");
    });
  };

  return (
    <Modal
      title={`Update role for ${member.fullName || member.email}`}
      open
      onCancel={() => {
        if (!isSubmitting) onCancel();
      }}
      footer={null}
    >
      <Form<{ newRole: InvitableClinicRole }>
        form={form}
        layout="vertical"
        requiredMark={false}
        initialValues={{ newRole: initialRole }}
        onFinish={handleFinish}
      >
        <Form.Item
          name="newRole"
          label="New clinic role"
          rules={[{ required: true, message: "Select a role." }]}
        >
          <Select
            size="large"
            disabled={isSubmitting}
            options={INVITABLE_CLINIC_ROLES.map((role) => ({
              value: role,
              label: getClinicRoleLabel(role),
            }))}
          />
        </Form.Item>

        <div className="flex justify-end gap-2">
          <Button disabled={isSubmitting} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="primary" htmlType="submit" loading={isSubmitting}>
            Save Role
          </Button>
        </div>
      </Form>
    </Modal>
  );
}

export function StaffManagementView({
  clinic,
  currentUserId,
  currentRole,
  memberships,
  directory,
  invitations,
  defaultExpiryHours,
}: {
  clinic: ClinicSummary;
  currentUserId: string;
  currentRole: ClinicRole;
  memberships: ClinicMembershipSummary[];
  directory: StaffDirectoryRow[];
  invitations: PendingInvitationRow[];
  defaultExpiryHours: number;
}) {
  const { message, modal } = AntdApp.useApp();

  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<ClinicRole | "all">("all");
  const [statusFilter, setStatusFilter] = useState<ClinicMemberStatus | "all">(
    "all"
  );

  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<StaffDirectoryRow | null>(
    null
  );
  const [generatedInvite, setGeneratedInvite] =
    useState<CreatedInviteSummary | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const canInvite = hasClinicPermission(currentRole, "staff.invite");
  const canViewInvites = hasClinicPermission(
    currentRole,
    "staff.invitation.view"
  );
  const canManageRoles = hasClinicPermission(currentRole, "staff.role.update");
  const canManageStatuses =
    hasClinicPermission(currentRole, "staff.suspend") ||
    hasClinicPermission(currentRole, "staff.reactivate") ||
    hasClinicPermission(currentRole, "staff.deactivate");

  const activeStaffCount = useMemo(
    () => directory.filter((member) => member.status === "active").length,
    [directory]
  );

  const suspendedStaffCount = useMemo(
    () => directory.filter((member) => member.status === "suspended").length,
    [directory]
  );

  const activePendingInvitationsCount = useMemo(
    () =>
      invitations.filter(
        (invite) => invite.status === "pending" && !isInvitationExpired(invite)
      ).length,
    [invitations]
  );

  const roleCounts = useMemo(() => {
    const counts: Record<ClinicRole, number> = {
      owner: 0,
      manager: 0,
      doctor: 0,
      receptionist: 0,
    };
    for (const member of directory) {
      if (member.status === "active") {
        counts[member.role] += 1;
      }
    }
    return counts;
  }, [directory]);

  const filteredDirectory = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return directory.filter((member) => {
      if (roleFilter !== "all" && member.role !== roleFilter) {
        return false;
      }
      if (statusFilter !== "all" && member.status !== statusFilter) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        member.fullName.toLowerCase().includes(query) ||
        member.email.toLowerCase().includes(query) ||
        (member.phone ?? "").toLowerCase().includes(query)
      );
    });
  }, [directory, roleFilter, searchQuery, statusFilter]);

  const pendingOrRecentInvitations = useMemo(
    () => invitations.filter((inv) => inv.status === "pending"),
    [invitations]
  );

  const handleCopyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      message.success("Invitation link copied to clipboard.");
    } catch {
      message.info("Copy the invitation link manually from the alert box.");
    }
  };

  const handleRegenerateInvite = (invite: PendingInvitationRow) => {
    setActionError(null);
    startTransition(async () => {
      const result = await regenerateInvitationAction({
        clinicId: clinic.id,
        invitationId: invite.id,
      });
      if (!result.ok || !result.data) {
        const errMsg = result.message ?? "Could not regenerate invitation link.";
        setActionError(errMsg);
        message.error(errMsg);
        return;
      }
      setGeneratedInvite(result.data);
      message.success(result.message ?? "Invitation link regenerated.");
    });
  };

  const handleRevokeInvite = (invite: PendingInvitationRow) => {
    modal.confirm({
      title: "Revoke staff invitation?",
      icon: <ExclamationCircleOutlined className="text-rose-600" />,
      content: `The invitation link sent to ${invite.email} will stop working immediately.`,
      okText: "Revoke Invitation",
      okButtonProps: { danger: true },
      cancelText: "Cancel",
      onOk: async () => {
        const result = await revokeInvitationAction({
          clinicId: clinic.id,
          invitationId: invite.id,
        });
        if (!result.ok) {
          message.error(result.message ?? "Failed to revoke invitation.");
          return;
        }
        if (generatedInvite?.id === invite.id) {
          setGeneratedInvite(null);
        }
        message.success(result.message ?? "Invitation revoked.");
      },
    });
  };

  const openRoleModal = (member: StaffDirectoryRow) => {
    setEditingMember(member);
  };

  const confirmStatusChange = (
    member: StaffDirectoryRow,
    newStatus: ClinicMemberStatus
  ) => {
    const label =
      newStatus === "suspended"
        ? "Suspend staff member?"
        : newStatus === "active"
          ? "Reactivate staff member?"
          : "Deactivate staff member?";

    const desc =
      newStatus === "suspended"
        ? `${member.fullName || member.email} will lose access to ${clinic.name} until reactivated.`
        : newStatus === "active"
          ? `${member.fullName || member.email} will regain access to ${clinic.name}.`
          : `${member.fullName || member.email} will be permanently deactivated from ${clinic.name} while preserving membership history.`;

    modal.confirm({
      title: label,
      icon: <ExclamationCircleOutlined className="text-amber-600" />,
      content: desc,
      okText:
        newStatus === "suspended"
          ? "Suspend"
          : newStatus === "active"
            ? "Reactivate"
            : "Deactivate",
      okButtonProps: { danger: newStatus === "inactive" },
      cancelText: "Cancel",
      onOk: async () => {
        const result = await updateMemberStatusAction({
          clinicId: clinic.id,
          membershipId: member.membershipId,
          newStatus,
        });
        if (!result.ok) {
          message.error(
            result.message ?? "Could not update membership status."
          );
          return;
        }
        message.success(result.message ?? "Membership status updated.");
      },
    });
  };

  const renderMemberActions = (member: StaffDirectoryRow) => {
    const isSelf = member.userId === currentUserId;
    const isOwnerTarget = member.role === "owner";
    if (!canManageRoles && !canManageStatuses) {
      return <Text type="secondary" className="text-xs">Read only</Text>;
    }
    if (isOwnerTarget) {
      return (
        <Text type="secondary" className="text-xs">
          Protected owner
        </Text>
      );
    }
    if (isSelf) {
      return (
        <Text type="secondary" className="text-xs">
          Current account
        </Text>
      );
    }
    if (member.status === "inactive") {
      return (
        <Text type="secondary" className="text-xs">
          Deactivated
        </Text>
      );
    }

    return (
      <div className="flex flex-wrap gap-1.5">
        {member.status === "active" && canManageRoles && (
          <Button
            size="small"
            icon={<EditOutlined />}
            disabled={isPending}
            onClick={() => openRoleModal(member)}
          >
            Role
          </Button>
        )}
        {member.status === "active" && canManageStatuses && (
          <Button
            size="small"
            icon={<PauseCircleOutlined />}
            disabled={isPending}
            onClick={() => confirmStatusChange(member, "suspended")}
          >
            Suspend
          </Button>
        )}
        {member.status === "suspended" && canManageStatuses && (
          <Button
            size="small"
            type="primary"
            icon={<PlayCircleOutlined />}
            disabled={isPending}
            onClick={() => confirmStatusChange(member, "active")}
          >
            Reactivate
          </Button>
        )}
        {(member.status === "active" || member.status === "suspended") &&
          canManageStatuses && (
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              disabled={isPending}
              onClick={() => confirmStatusChange(member, "inactive")}
            >
              Deactivate
            </Button>
          )}
      </div>
    );
  };

  const directoryColumns: ColumnsType<StaffDirectoryRow> = [
    {
      title: "Staff Member",
      key: "member",
      render: (_, row) => (
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Text strong className="text-slate-900">
              {row.fullName || "Unnamed User"}
            </Text>
            {row.userId === currentUserId && (
              <Tag className="m-0 border-teal-300 bg-teal-50 text-teal-800">
                You
              </Tag>
            )}
          </div>
          <div className="break-all text-xs text-slate-600">{row.email}</div>
        </div>
      ),
    },
    {
      title: "Contact",
      key: "contact",
      render: (_, row) => (
        <div className="text-sm text-slate-700">
          {row.phone ? formatIndianPhoneForDisplay(row.phone) : "Not provided"}
        </div>
      ),
    },
    {
      title: "Role",
      dataIndex: "role",
      key: "role",
      render: (role: ClinicRole) => (
        <Tag className={getRoleTagClass(role)}>{getClinicRoleLabel(role)}</Tag>
      ),
    },
    {
      title: "Status",
      dataIndex: "status",
      key: "status",
      render: (status: ClinicMemberStatus) => (
        <Tag className={getStatusTagClass(status)}>
          {getMemberStatusLabel(status)}
        </Tag>
      ),
    },
    {
      title: "Joined",
      dataIndex: "joinedAt",
      key: "joinedAt",
      render: (val: string) => (
        <Text type="secondary" className="text-xs">
          {formatDisplayDate(val)}
        </Text>
      ),
    },
    {
      title: "Actions",
      key: "actions",
      render: (_, row) => renderMemberActions(row),
    },
  ];

  const invitationColumns: ColumnsType<PendingInvitationRow> = [
    {
      title: "Invited Email",
      dataIndex: "email",
      key: "email",
      render: (email: string) => (
        <Text strong className="break-all text-slate-800">
          {email}
        </Text>
      ),
    },
    {
      title: "Assigned Role",
      dataIndex: "role",
      key: "role",
      render: (role: ClinicRole) => (
        <Tag className={getRoleTagClass(role)}>{getClinicRoleLabel(role)}</Tag>
      ),
    },
    {
      title: "Status",
      key: "status",
      render: (_, row) => {
        const expired = isInvitationExpired(row);
        return (
          <Tag
            className={
              expired
                ? "m-0 border-amber-300 bg-amber-50 text-amber-900"
                : "m-0 border-sky-300 bg-sky-50 text-sky-900"
            }
          >
            {expired ? "Expired" : "Pending"}
          </Tag>
        );
      },
    },
    {
      title: "Created",
      dataIndex: "createdAt",
      key: "createdAt",
      render: (val: string) => (
        <Text type="secondary" className="text-xs">
          {formatDisplayDateTime(val)}
        </Text>
      ),
    },
    {
      title: "Expires",
      dataIndex: "expiresAt",
      key: "expiresAt",
      render: (val: string) => (
        <Text type="secondary" className="text-xs">
          {formatDisplayDateTime(val)}
        </Text>
      ),
    },
    {
      title: "Actions",
      key: "actions",
      render: (_, row) => (
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="small"
            icon={<ReloadOutlined />}
            disabled={isPending}
            onClick={() => handleRegenerateInvite(row)}
          >
            Regenerate Link
          </Button>
          <Button
            size="small"
            danger
            icon={<DeleteOutlined />}
            disabled={isPending}
            onClick={() => handleRevokeInvite(row)}
          >
            Revoke
          </Button>
        </div>
      ),
    },
  ];

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-6 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <Link href={`/dashboard?clinic=${encodeURIComponent(clinic.id)}`}>
              <Button icon={<ArrowLeftOutlined />} aria-label="Back to dashboard">
                Dashboard
              </Button>
            </Link>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Title level={3} className="!mb-0">
                  Staff Management
                </Title>
                <Tag className={getRoleTagClass(currentRole)}>
                  {getClinicRoleLabel(currentRole)}
                </Tag>
              </div>
              <Text type="secondary">
                {clinic.name} (<span className="font-mono">/{clinic.slug}</span>)
              </Text>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canInvite && (
              <Button
                type="primary"
                icon={<UserAddOutlined />}
                onClick={() => {
                  setActionError(null);
                  setInviteModalOpen(true);
                }}
              >
                Invite Staff
              </Button>
            )}
            <LogoutButton />
          </div>
        </div>

        {memberships.length > 1 && (
          <Card size="small" className="rounded-xl border-slate-200">
            <div className="flex flex-wrap items-center gap-2">
              <Text type="secondary" className="text-xs font-medium">
                Active Clinics:
              </Text>
              {memberships.map((m) => (
                <Link
                  key={m.clinic_id}
                  href={`/dashboard/staff?clinic=${encodeURIComponent(m.clinic_id)}`}
                >
                  <Tag
                    className={
                      m.clinic_id === clinic.id
                        ? "m-0 cursor-pointer border-teal-500 bg-teal-50 text-teal-900"
                        : "m-0 cursor-pointer border-slate-300 bg-white text-slate-700"
                    }
                  >
                    {m.clinics?.name ?? m.clinic_id} ({getClinicRoleLabel(m.role)})
                  </Tag>
                </Link>
              ))}
            </div>
          </Card>
        )}

        {!canInvite && (
          <Alert
            type="info"
            showIcon
            icon={<SafetyCertificateOutlined />}
            title="Manager read-only directory view"
            description="As a Clinic Manager, you can inspect the staff directory and role assignments. Inviting staff, revoking invitations, and updating roles or membership statuses are restricted to the Clinic Owner."
          />
        )}

        {actionError && (
          <Alert
            type="error"
            showIcon
            closable={{ onClose: () => setActionError(null) }}
            title={actionError}
          />
        )}

        {generatedInvite && (
          <Alert
            type="success"
            showIcon
            closable={{ onClose: () => setGeneratedInvite(null) }}
            icon={<CheckCircleOutlined />}
            title={`Invitation link generated for ${generatedInvite.email} (${getClinicRoleLabel(generatedInvite.role)})`}
            description={
              <div className="mt-2 space-y-2">
                <Paragraph className="!mb-0 text-xs text-slate-700">
                  Custom SMTP inbox verification is pending production setup.
                  Share this one-time link directly with your staff member. Raw
                  invitation tokens are never stored in the database and cannot
                  be retrieved again once dismissed.
                </Paragraph>
                <div className="flex flex-col gap-2 rounded-lg border border-emerald-200 bg-white p-2.5 sm:flex-row sm:items-center">
                  <Text
                    code
                    className="min-w-0 flex-1 break-all text-xs text-slate-900"
                  >
                    {generatedInvite.inviteUrl}
                  </Text>
                  <Button
                    type="primary"
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() =>
                      void handleCopyLink(generatedInvite.inviteUrl)
                    }
                  >
                    Copy Invitation Link
                  </Button>
                </div>
                <Text type="secondary" className="block text-xs">
                  Expires on {formatDisplayDateTime(generatedInvite.expiresAt)}.
                </Text>
              </div>
            }
          />
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card className="rounded-xl border-slate-200 shadow-xs">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Total Active Staff
            </div>
            <div className="mt-2 text-2xl font-semibold text-slate-900">
              {activeStaffCount}
            </div>
          </Card>

          <Card className="rounded-xl border-slate-200 shadow-xs">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Pending Invitations
            </div>
            <div className="mt-2 text-2xl font-semibold text-slate-900">
              {canViewInvites ? activePendingInvitationsCount : "Owner only"}
            </div>
          </Card>

          <Card className="rounded-xl border-slate-200 shadow-xs">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Suspended Staff
            </div>
            <div className="mt-2 text-2xl font-semibold text-slate-900">
              {suspendedStaffCount}
            </div>
          </Card>

          <Card className="rounded-xl border-slate-200 shadow-xs">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Active Roles Breakdown
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Tag className={getRoleTagClass("owner")}>
                Owner: {roleCounts.owner}
              </Tag>
              <Tag className={getRoleTagClass("manager")}>
                Mgr: {roleCounts.manager}
              </Tag>
              <Tag className={getRoleTagClass("doctor")}>
                Doc: {roleCounts.doctor}
              </Tag>
              <Tag className={getRoleTagClass("receptionist")}>
                Rec: {roleCounts.receptionist}
              </Tag>
            </div>
          </Card>
        </div>

        <Card
          className="rounded-2xl border-slate-200 shadow-xs"
          title={
            <Space>
              <TeamOutlined />
              <span>Staff Directory</span>
            </Space>
          }
        >
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
            <Input
              allowClear
              prefix={<SearchOutlined className="text-slate-400" />}
              placeholder="Search by name, email, or phone"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="sm:max-w-xs"
              aria-label="Search staff directory"
            />
            <div className="flex flex-wrap gap-2">
              <Select
                value={roleFilter}
                onChange={(val) => setRoleFilter(val)}
                aria-label="Filter by role"
                className="min-w-[140px]"
                options={[
                  { value: "all", label: "All roles" },
                  { value: "owner", label: "Owner" },
                  { value: "manager", label: "Manager" },
                  { value: "doctor", label: "Doctor" },
                  { value: "receptionist", label: "Receptionist" },
                ]}
              />
              <Select
                value={statusFilter}
                onChange={(val) => setStatusFilter(val)}
                aria-label="Filter by status"
                className="min-w-[140px]"
                options={[
                  { value: "all", label: "All statuses" },
                  { value: "active", label: "Active" },
                  { value: "suspended", label: "Suspended" },
                  { value: "inactive", label: "Inactive" },
                ]}
              />
            </div>
          </div>

          {filteredDirectory.length === 0 ? (
            <Empty description="No staff members match the selected filters." />
          ) : (
            <>
              <div className="hidden md:block">
                <Table<StaffDirectoryRow>
                  rowKey="membershipId"
                  columns={directoryColumns}
                  dataSource={filteredDirectory}
                  pagination={{ pageSize: 10, hideOnSinglePage: true }}
                  size="middle"
                />
              </div>

              <div className="space-y-3 md:hidden">
                {filteredDirectory.map((member) => (
                  <div
                    key={member.membershipId}
                    className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Text strong className="text-slate-900">
                            {member.fullName || "Unnamed User"}
                          </Text>
                          {member.userId === currentUserId && (
                            <Tag className="m-0 border-teal-300 bg-teal-50 text-teal-800">
                              You
                            </Tag>
                          )}
                        </div>
                        <div className="break-all text-xs text-slate-600">
                          {member.email}
                        </div>
                      </div>
                      <div className="flex gap-1.5">
                        <Tag className={getRoleTagClass(member.role)}>
                          {getClinicRoleLabel(member.role)}
                        </Tag>
                        <Tag className={getStatusTagClass(member.status)}>
                          {getMemberStatusLabel(member.status)}
                        </Tag>
                      </div>
                    </div>

                    <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-600">
                      <span>
                        Phone:{" "}
                        {member.phone
                          ? formatIndianPhoneForDisplay(member.phone)
                          : "Not provided"}
                      </span>
                      <span>Joined: {formatDisplayDate(member.joinedAt)}</span>
                    </div>

                    <div className="border-t border-slate-100 pt-2">
                      {renderMemberActions(member)}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>

        {canViewInvites && (
          <Card
            className="rounded-2xl border-slate-200 shadow-xs"
            title={
              <Space>
                <MailOutlined />
                <span>Pending Invitations</span>
              </Space>
            }
          >
            {pendingOrRecentInvitations.length === 0 ? (
              <Empty description="No pending invitations right now." />
            ) : (
              <>
                <div className="hidden md:block">
                  <Table<PendingInvitationRow>
                    rowKey="id"
                    columns={invitationColumns}
                    dataSource={pendingOrRecentInvitations}
                    pagination={{ pageSize: 10, hideOnSinglePage: true }}
                    size="middle"
                  />
                </div>

                <div className="space-y-3 md:hidden">
                  {pendingOrRecentInvitations.map((invite) => {
                    const expired = isInvitationExpired(invite);
                    return (
                      <div
                        key={invite.id}
                        className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <Text strong className="break-all text-slate-900">
                            {invite.email}
                          </Text>
                          <div className="flex gap-1.5">
                            <Tag className={getRoleTagClass(invite.role)}>
                              {getClinicRoleLabel(invite.role)}
                            </Tag>
                            <Tag
                              className={
                                expired
                                  ? "m-0 border-amber-300 bg-amber-50 text-amber-900"
                                  : "m-0 border-sky-300 bg-sky-50 text-sky-900"
                              }
                            >
                              {expired ? "Expired" : "Pending"}
                            </Tag>
                          </div>
                        </div>

                        <div className="text-xs text-slate-600">
                          Expires: {formatDisplayDateTime(invite.expiresAt)}
                        </div>

                        <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-2">
                          <Button
                            size="small"
                            icon={<ReloadOutlined />}
                            disabled={isPending}
                            onClick={() => handleRegenerateInvite(invite)}
                          >
                            Regenerate Link
                          </Button>
                          <Button
                            size="small"
                            danger
                            icon={<DeleteOutlined />}
                            disabled={isPending}
                            onClick={() => handleRevokeInvite(invite)}
                          >
                            Revoke
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </Card>
        )}

        {inviteModalOpen ? (
          <InviteStaffModal
            clinicId={clinic.id}
            defaultExpiryHours={defaultExpiryHours}
            onCancel={() => setInviteModalOpen(false)}
            onError={(errMsg) => {
              setActionError(errMsg);
              message.error(errMsg);
            }}
            onSuccess={(created, feedback) => {
              setActionError(null);
              setGeneratedInvite(created);
              setInviteModalOpen(false);
              message.success(feedback);
            }}
          />
        ) : null}

        {editingMember ? (
          <UpdateRoleModal
            key={editingMember.membershipId}
            clinicId={clinic.id}
            member={editingMember}
            onCancel={() => setEditingMember(null)}
            onError={(errMsg) => message.error(errMsg)}
            onSuccess={(feedback) => {
              setEditingMember(null);
              message.success(feedback);
            }}
          />
        ) : null}
      </div>
    </main>
  );
}
