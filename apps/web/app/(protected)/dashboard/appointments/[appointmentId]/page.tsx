import type { Metadata } from "next";
import { AppointmentDetailView } from "@/components/appointments/appointment-detail-view";
import { AppointmentNotFoundState } from "@/components/appointments/appointment-not-found-state";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { ErrorState } from "@/components/dashboard/ui-primitives";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import {
  checkClinicDoctorAppointmentEligibility,
  loadAppointmentHistory,
  loadClinicAppointmentDetails,
} from "@/lib/appointments/data";
import {
  loadAppointmentVisitStub,
  loadClinicClinicalConsultationEnabled,
} from "@/lib/visits/data";
import {
  loadAppointmentQueueStub,
  loadClinicQueueOperationsEnabled,
} from "@/lib/queue/data";
import { authorizeClinicAnyPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { isValidUuid } from "@/lib/rbac/invitations";
import {
  hasAnyClinicPermission,
  hasClinicPermission,
} from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Appointment Details | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function AppointmentDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ appointmentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ appointmentId }, sp] = await Promise.all([params, searchParams]);
  const clinicParam = getSingleParam(sp.clinic);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;

  const authResult = await authorizeClinicAnyPermission(
    ["appointments.view", "appointments.view_own"],
    `/dashboard/appointments/${appointmentId}`,
    requestedClinicId
  );

  const { supabase, user, memberships, clinic, role } = authResult.context;
  const profile = await loadUserProfileRecord(supabase, user);

  const isDoctorEligible = authResult.authorized
    ? await checkClinicDoctorAppointmentEligibility(
        supabase,
        clinic.id,
        user.id,
        role
      )
    : false;

  if (!authResult.authorized || !isDoctorEligible) {
    return (
      <DashboardShell
        clinicId={clinic.id}
        clinicName={clinic.name}
        clinicSlug={clinic.slug}
        currentRole={role}
        memberships={memberships}
        userFullName={profile.fullName}
        userEmail={user.email ?? null}
        userAvatarUrl={profile.avatarUrl}
      >
        <AccessDeniedState
          embedded
          clinicId={clinic.id}
          clinicName={clinic.name}
          role={role}
          requiredAccessLabel="Clinic Owner, Manager, Receptionist, or Active Clinic Practitioner (Doctor role)"
        />
      </DashboardShell>
    );
  }

  if (!isValidUuid(appointmentId)) {
    return (
      <DashboardShell
        clinicId={clinic.id}
        clinicName={clinic.name}
        clinicSlug={clinic.slug}
        currentRole={role}
        memberships={memberships}
        userFullName={profile.fullName}
        userEmail={user.email ?? null}
        userAvatarUrl={profile.avatarUrl}
      >
        <AppointmentNotFoundState clinicId={clinic.id} clinicName={clinic.name} />
      </DashboardShell>
    );
  }

  const canCheckQueue = hasAnyClinicPermission(role, [
    "queues.view",
    "queues.view_own",
  ]);

  const [detailResult, historyResult, clinicalEnabled, queueEnabled] =
    await Promise.all([
      loadClinicAppointmentDetails(supabase, clinic.id, appointmentId),
      hasClinicPermission(role, "appointments.history.view")
        ? loadAppointmentHistory(supabase, clinic.id, appointmentId)
        : Promise.resolve({ ok: true as const, data: [] }),
      loadClinicClinicalConsultationEnabled(supabase, clinic.id),
      canCheckQueue
        ? loadClinicQueueOperationsEnabled(supabase, clinic.id)
        : Promise.resolve(false),
    ]);

  const [visitStub, queueStubRes] = await Promise.all([
    detailResult.ok && detailResult.data && clinicalEnabled
      ? loadAppointmentVisitStub(supabase, clinic.id, appointmentId)
      : Promise.resolve(null),
    detailResult.ok && detailResult.data && canCheckQueue && queueEnabled
      ? loadAppointmentQueueStub(supabase, clinic.id, appointmentId)
      : Promise.resolve(null),
  ]);

  const queueStub =
    queueStubRes && queueStubRes.ok ? queueStubRes.data : null;

  if (!detailResult.ok) {
    if (detailResult.code === "FORBIDDEN") {
      return (
        <DashboardShell
          clinicId={clinic.id}
          clinicName={clinic.name}
          clinicSlug={clinic.slug}
          currentRole={role}
          memberships={memberships}
          userFullName={profile.fullName}
          userEmail={user.email ?? null}
          userAvatarUrl={profile.avatarUrl}
        >
          <AccessDeniedState
            embedded
            clinicId={clinic.id}
            clinicName={clinic.name}
            role={role}
            description={detailResult.message}
            requiredAccessLabel="Authorized clinic appointment viewer"
          />
        </DashboardShell>
      );
    }

    if (detailResult.code === "NOT_FOUND") {
      return (
        <DashboardShell
          clinicId={clinic.id}
          clinicName={clinic.name}
          clinicSlug={clinic.slug}
          currentRole={role}
          memberships={memberships}
          userFullName={profile.fullName}
          userEmail={user.email ?? null}
          userAvatarUrl={profile.avatarUrl}
        >
          <AppointmentNotFoundState
            clinicId={clinic.id}
            clinicName={clinic.name}
          />
        </DashboardShell>
      );
    }

    return (
      <DashboardShell
        clinicId={clinic.id}
        clinicName={clinic.name}
        clinicSlug={clinic.slug}
        currentRole={role}
        memberships={memberships}
        userFullName={profile.fullName}
        userEmail={user.email ?? null}
        userAvatarUrl={profile.avatarUrl}
      >
        <ErrorState
          title="Unable to load appointment details"
          description={detailResult.message}
          backHref={buildDashboardHref("/dashboard/appointments", clinic.id)}
        />
      </DashboardShell>
    );
  }

  const clinicToday = new Intl.DateTimeFormat("en-CA", {
    timeZone: detailResult.data.timezone || "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  return (
    <DashboardShell
      clinicId={clinic.id}
      clinicName={clinic.name}
      clinicSlug={clinic.slug}
      currentRole={role}
      memberships={memberships}
      userFullName={profile.fullName}
      userEmail={user.email ?? null}
      userAvatarUrl={profile.avatarUrl}
    >
      <AppointmentDetailView
        clinicId={clinic.id}
        clinicName={clinic.name}
        currentRole={role}
        appointment={detailResult.data}
        clinicToday={clinicToday}
        maxAdvanceDays={90}
        initialHistory={historyResult.ok ? historyResult.data : []}
        historyError={historyResult.ok ? null : historyResult.message}
        visitStub={visitStub}
        clinicalConsultationsEnabled={clinicalEnabled}
        queueStub={queueStub}
        queueOperationsEnabled={queueEnabled}
      />
    </DashboardShell>
  );
}
