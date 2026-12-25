import type { Metadata } from "next";
import { AppointmentBookingView } from "@/components/appointments/appointment-booking-view";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { AccessDeniedState } from "@/components/rbac/access-denied-state";
import { authorizeClinicPermission } from "@/lib/auth/guards";
import { loadUserProfileRecord } from "@/lib/dashboard/data";
import { loadClinicDoctors } from "@/lib/doctors/data";
import { loadClinicPatientsPage } from "@/lib/patients/data";
import { isValidUuid } from "@/lib/rbac/invitations";
import { isPractitionerEligibleRole } from "@/lib/rbac/permissions";
import {
  type AvailableSlotItem,
  loadDoctorAvailableSlots,
} from "@/lib/schedules/data";
import { getClinicCalendarToday } from "@/lib/schedules/validation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Book Appointment | Doctor CRM",
};

function getSingleParam(
  value: string | string[] | undefined
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function NewAppointmentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clinicParam = getSingleParam(params.clinic);
  const doctorParam = getSingleParam(params.doctor);
  const requestedClinicId = isValidUuid(clinicParam) ? clinicParam : null;
  const preselectedDoctorId = isValidUuid(doctorParam) ? doctorParam : null;

  const authResult = await authorizeClinicPermission(
    "appointments.create",
    "/dashboard/appointments/new",
    requestedClinicId
  );

  const { supabase, user, memberships, clinic, role } = authResult.context;
  const profile = await loadUserProfileRecord(supabase, user);

  if (!authResult.authorized) {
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
          requiredAccessLabel="Clinic Owner, Manager, or Receptionist"
        />
      </DashboardShell>
    );
  }

  const [allDoctors, initialPatientsResult] = await Promise.all([
    loadClinicDoctors(supabase, clinic.id),
    loadClinicPatientsPage(supabase, {
      clinicId: clinic.id,
      statusFilter: "active",
      pageSize: 20,
    }),
  ]);

  const activeDoctors = allDoctors.filter(
    (d) =>
      d.doctorStatus === "active" &&
      d.memberStatus === "active" &&
      isPractitionerEligibleRole(d.memberRole)
  );

  const clinicTimezone = clinic.clinic_settings?.timezone ?? "Asia/Kolkata";
  const clinicCurrency = clinic.clinic_settings?.currency ?? "INR";
  const clinicToday = getClinicCalendarToday(clinicTimezone);

  const resolvedInitialDoctorId =
    preselectedDoctorId &&
    activeDoctors.some((d) => d.clinicDoctorId === preselectedDoctorId)
      ? preselectedDoctorId
      : activeDoctors.length === 1
        ? (activeDoctors[0]?.clinicDoctorId ?? null)
        : null;

  let initialSlots: AvailableSlotItem[] = [];
  let initialSlotsError: { code?: string; message: string } | null = null;
  if (resolvedInitialDoctorId) {
    const slotsRes = await loadDoctorAvailableSlots(
      supabase,
      clinic.id,
      resolvedInitialDoctorId,
      clinicToday,
      clinicToday,
      clinicTimezone
    );
    if (slotsRes.ok) {
      initialSlots = slotsRes.data;
    } else {
      initialSlotsError = {
        code: slotsRes.code,
        message: slotsRes.message,
      };
    }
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
      <AppointmentBookingView
        key={clinic.id}
        clinicId={clinic.id}
        clinicName={clinic.name}
        clinicTimezone={clinicTimezone}
        clinicCurrency={clinicCurrency}
        clinicToday={clinicToday}
        doctors={activeDoctors}
        initialPatients={
          initialPatientsResult.ok ? initialPatientsResult.data.rows : []
        }
        initialDoctorId={resolvedInitialDoctorId}
        initialSlots={initialSlots}
        initialSlotsError={initialSlotsError}
      />
    </DashboardShell>
  );
}
