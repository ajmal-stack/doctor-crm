import React from "react";
import Link from "next/link";
import { logoutAction } from "@/lib/auth/actions";

export function PatientPortalIsolationNotice({ email }: { email: string }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="inline-flex rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800">
          Patient Booking Account
        </div>
        <h1 className="mt-3 text-xl font-semibold text-slate-900">
          Clinic Dashboard Access Is Not Available
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Your email (<span className="font-medium text-slate-900">{email}</span>) is verified for patient self-service online appointment booking. Passwordless patient accounts cannot create clinics or access internal clinic staff workspaces.
        </p>
        <p className="mt-2 text-xs leading-relaxed text-slate-500">
          To book an appointment, return to your clinic&apos;s public booking link. To register or manage a clinic as staff, sign out first and create or sign in with a clinic staff account.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Link
            href="/my-appointments"
            className="inline-flex h-10 items-center justify-center rounded-lg bg-teal-700 px-4 text-sm font-medium text-white hover:bg-teal-800"
          >
            My Online Appointments
          </Link>
          <form action={logoutAction}>
            <button
              type="submit"
              className="inline-flex h-10 cursor-pointer items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Sign Out
            </button>
          </form>
          <Link
            href="/"
            className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Back to Home
          </Link>
        </div>
      </div>
    </main>
  );
}
