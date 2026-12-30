import React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { OnlineConfirmationActions } from "@/components/online-booking/online-confirmation-actions";
import {
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatCurrencyAmount,
} from "@/lib/appointments/validation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import {
  loadMyOnlineAppointmentDetailsBySlug,
  loadMyOnlineAppointmentEvents,
} from "@/lib/online-booking/data";
import {
  getAppointmentBookingSourceLabel,
  getAppointmentStatusLabel,
} from "@/lib/rbac/permissions";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Appointment Confirmation | Doctor CRM",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function OnlineBookingConfirmationPage({
  params,
}: {
  params: Promise<{ clinicSlug: string; appointmentId: string }>;
}) {
  const { clinicSlug, appointmentId } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !user.email_confirmed_at) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
        <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 text-center shadow-xs sm:p-8">
          <div className="inline-flex rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
            Verification Required
          </div>
          <h1 className="mt-3 text-xl font-semibold text-slate-900">
            Verify Your Email to View Appointment Confirmation
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            For patient privacy, online appointment confirmations are visible only in the verified email session that created the booking.
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Link
              href={`/book/${encodeURIComponent(clinicSlug)}`}
              className="inline-flex h-10 items-center justify-center rounded-lg bg-teal-700 px-4 text-sm font-medium text-white hover:bg-teal-800"
            >
              Return to Clinic Booking Page
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const detailRes = await loadMyOnlineAppointmentDetailsBySlug(
    supabase,
    clinicSlug,
    appointmentId
  );

  if (!detailRes.ok) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
        <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 text-center shadow-xs sm:p-8">
          <div className="inline-flex rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
            Confirmation Unavailable
          </div>
          <h1 className="mt-3 text-xl font-semibold text-slate-900">
            {detailRes.code === "RATE_LIMITED"
              ? "Too Many Confirmation Lookups"
              : "Appointment Confirmation Could Not Be Loaded"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            {detailRes.message}
          </p>
          <div className="mt-6 flex justify-center">
            <Link
              href={`/book/${encodeURIComponent(clinicSlug)}`}
              className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Go to Booking Page
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const appt = detailRes.data;
  const eventsRes = await loadMyOnlineAppointmentEvents(
    supabase,
    appt.clinicId,
    appt.id
  );
  const clinicToday = new Intl.DateTimeFormat("en-CA", {
    timeZone: appt.timezone || "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const locationText = [appt.clinicCity, appt.clinicState]
    .filter(Boolean)
    .join(", ");

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-2xl space-y-5">
        <section className="rounded-xl border border-teal-200 bg-white p-6 shadow-xs sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${
                    appt.status === "cancelled"
                      ? "bg-rose-50 text-rose-800"
                      : "bg-emerald-50 text-emerald-800"
                  }`}
                >
                  {getAppointmentStatusLabel(appt.status)} ·{" "}
                  {getAppointmentBookingSourceLabel(appt.bookingSource)}
                </div>
                {appt.rescheduleCount > 0 ? (
                  <span className="inline-flex items-center rounded-full bg-purple-50 px-2.5 py-1 text-xs font-semibold text-purple-800">
                    Rescheduled {appt.rescheduleCount}x
                  </span>
                ) : null}
              </div>
              <h1 className="mt-2 text-xl font-bold text-slate-900 sm:text-2xl">
                {appt.status === "cancelled"
                  ? "Appointment Cancelled"
                  : "Appointment Confirmed"}
              </h1>
              <p className="m-0 mt-1 text-sm text-slate-600">
                Your consultation with{" "}
                <span className="font-medium text-slate-900">
                  {appt.clinicName}
                </span>{" "}
                is scheduled.
              </p>
            </div>
            <div className="rounded-lg border border-teal-200 bg-teal-50 px-3.5 py-2 text-left sm:text-right">
              <div className="text-[11px] font-medium uppercase tracking-wide text-teal-800">
                Booking Reference
              </div>
              <div className="font-mono text-base font-bold text-teal-950">
                {appt.appointmentCode}
              </div>
            </div>
          </div>

          <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2">
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs font-medium text-slate-500">Doctor</dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {appt.doctorProfessionalName}
              </dd>
              <dd className="text-xs text-slate-600">
                {appt.doctorSpecialization}
              </dd>
              <dd className="text-[11px] text-slate-500">
                {appt.doctorQualifications} (Self-reported qualifications)
              </dd>
            </div>

            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs font-medium text-slate-500">
                Date & Consultation Window
              </dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {formatClinicDateLabel(appt.appointmentDate, appt.timezone)}
              </dd>
              <dd className="text-xs font-semibold text-teal-800">
                {formatClinicTimeRange(appt.startAt, appt.endAt, appt.timezone)}
              </dd>
              <dd className="text-[11px] text-slate-500">
                {appt.appointmentDurationMinutes} minutes ({appt.timezone})
              </dd>
            </div>

            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs font-medium text-slate-500">Patient</dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {appt.patientFullName}
              </dd>
              <dd className="text-xs text-slate-600">
                {appt.patientCode} · {appt.relationshipLabel}
              </dd>
            </div>

            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs font-medium text-slate-500">
                Consultation Fee Snapshot
              </dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {formatCurrencyAmount(appt.consultationFee, appt.currency)}
              </dd>
              <dd className="text-[11px] text-slate-500">
                Payable directly at clinic reception
              </dd>
            </div>
          </dl>

          <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-600">
            <div className="font-semibold text-slate-900">
              Clinic Arrival Notes
            </div>
            <p className="m-0 mt-1">
              Please arrive 10 minutes before your scheduled slot with reference{" "}
              <strong className="font-mono text-slate-900">
                {appt.appointmentCode}
              </strong>
              .
              {locationText ? ` Clinic location: ${locationText}.` : ""}
              {appt.publicBookingDisplayAddress
                ? ` Address: ${appt.publicBookingDisplayAddress}.`
                : ""}
              {appt.publicBookingContactPhone
                ? ` Public reception contact: ${formatIndianPhoneForDisplay(appt.publicBookingContactPhone)}.`
                : ""}
            </p>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <Link
                href="/my-appointments"
                className="inline-flex h-10 items-center justify-center rounded-lg bg-teal-700 px-4 text-sm font-medium text-white hover:bg-teal-800"
              >
                Manage All My Appointments
              </Link>
              <Link
                href={`/book/${encodeURIComponent(appt.clinicSlug)}`}
                className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Book Another Appointment
              </Link>
            </div>
            <span className="text-xs text-slate-500">
              Keep your booking reference code for check-in at reception.
            </span>
          </div>
        </section>

        <OnlineConfirmationActions
          key={`${appt.id}:${appt.version}:${user.email ?? ""}`}
          appointment={appt}
          verifiedEmail={user.email ?? ""}
          clinicToday={clinicToday}
          initialEvents={eventsRes.ok ? eventsRes.data : []}
          eventsError={eventsRes.ok ? null : eventsRes.message}
        />
      </div>
    </main>
  );
}
