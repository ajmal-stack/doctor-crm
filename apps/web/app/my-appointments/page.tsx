import React from "react";
import type { Metadata } from "next";
import { MyOnlineAppointmentsView } from "@/components/online-booking/my-online-appointments-view";
import { loadMyOnlineAppointments } from "@/lib/online-booking/data";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "My Online Appointments | Doctor CRM",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function MyAppointmentsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const verifiedEmail =
    user && user.email && user.email_confirmed_at ? user.email : null;

  if (!verifiedEmail) {
    return (
      <MyOnlineAppointmentsView
        key="signed-out"
        verifiedEmail={null}
        initialPage={null}
        initialError={null}
      />
    );
  }

  const pageRes = await loadMyOnlineAppointments(supabase, {
    filterMode: "upcoming",
    limit: 25,
  });

  return (
    <MyOnlineAppointmentsView
      key={verifiedEmail}
      verifiedEmail={verifiedEmail}
      initialPage={pageRes.ok ? pageRes.data : null}
      initialError={pageRes.ok ? null : pageRes.message}
    />
  );
}
