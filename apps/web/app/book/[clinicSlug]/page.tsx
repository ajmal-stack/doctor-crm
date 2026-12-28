import React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { PublicOnlineBookingView } from "@/components/online-booking/public-online-booking-view";
import {
  loadMyOnlineBookingPatients,
  loadPublicClinicBookingProfile,
  loadPublicDoctorAvailableSlots,
  type OnlineLinkedPatientItem,
  type PublicAvailableSlotItem,
} from "@/lib/online-booking/data";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Book Appointment Online | Doctor CRM",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function PublicClinicBookingPage({
  params,
}: {
  params: Promise<{ clinicSlug: string }>;
}) {
  const { clinicSlug } = await params;
  const supabase = await createClient();

  const profileResult = await loadPublicClinicBookingProfile(
    supabase,
    clinicSlug
  );

  if (!profileResult.ok) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
        <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 text-center shadow-xs sm:p-8">
          <div className="inline-flex rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
            Online Booking Unavailable
          </div>
          <h1 className="mt-3 text-xl font-semibold text-slate-900">
            {profileResult.code === "RATE_LIMITED"
              ? "Too Many Requests"
              : "Online Appointment Booking Is Unavailable"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            {profileResult.message}
          </p>
          <div className="mt-6 flex justify-center">
            <Link
              href="/"
              className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Return Home
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const profile = profileResult.data;
  const initialDoctorId =
    profile.doctors.length === 1
      ? (profile.doctors[0]?.clinicDoctorId ?? null)
      : null;

  let initialSlots: PublicAvailableSlotItem[] = [];
  let initialSlotsError: string | null = null;
  if (initialDoctorId) {
    const slotsRes = await loadPublicDoctorAvailableSlots(supabase, {
      clinicSlug: profile.clinicSlug,
      clinicDoctorId: initialDoctorId,
      clinicToday: profile.clinicToday,
      maxDays: profile.onlineBookingMaxDays,
      startDate: profile.clinicToday,
      endDate: profile.clinicToday,
    });
    if (slotsRes.ok) {
      initialSlots = slotsRes.data;
    } else {
      initialSlotsError = slotsRes.message;
    }
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  let userId: string | null = null;
  let verifiedEmail: string | null = null;
  let requiresFreshOtp = false;
  let linkedPatients: OnlineLinkedPatientItem[] = [];
  let activeUpcomingCount = 0;
  let maxActivePerUser = profile.onlineBookingMaxActivePerUser;
  let hasActiveSelfLink = false;

  if (user && user.email_confirmed_at && user.email) {
    userId = user.id;
    verifiedEmail = user.email.toLowerCase();
    const myPatientsRes = await loadMyOnlineBookingPatients(
      supabase,
      profile.clinicId
    );
    if (myPatientsRes.ok) {
      linkedPatients = myPatientsRes.data.patients;
      activeUpcomingCount = myPatientsRes.data.activeUpcomingCount;
      maxActivePerUser = myPatientsRes.data.maxActivePerUser;
      hasActiveSelfLink = myPatientsRes.data.hasActiveSelfLink;
    } else if (myPatientsRes.code === "REAUTH_REQUIRED") {
      requiresFreshOtp = true;
    }
  }

  return (
    <PublicOnlineBookingView
      key={profile.clinicId}
      clinicProfile={profile}
      initialDoctorId={initialDoctorId}
      initialSlots={initialSlots}
      initialSlotsError={initialSlotsError}
      initialSession={{
        userId,
        verifiedEmail,
        requiresFreshOtp,
        linkedPatients,
        activeUpcomingCount,
        maxActivePerUser,
        hasActiveSelfLink,
      }}
    />
  );
}
