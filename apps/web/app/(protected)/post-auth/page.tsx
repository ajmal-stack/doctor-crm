import { redirect } from "next/navigation";
import { PatientPortalIsolationNotice } from "@/components/online-booking/patient-portal-isolation-notice";
import {
  getClinicAccessState,
  requireAuthenticatedUser,
  resolvePostAuthPath,
} from "@/lib/auth/guards";

export const dynamic = "force-dynamic";

export default async function PostAuthPage() {
  const { supabase, user } = await requireAuthenticatedUser("/post-auth");
  const accessState = await getClinicAccessState(supabase, user.id);

  if (accessState.status === "patient_only") {
    return <PatientPortalIsolationNotice email={user.email ?? ""} />;
  }

  const destination = await resolvePostAuthPath(
    supabase,
    user.id,
    null,
    accessState
  );
  redirect(destination);
}
