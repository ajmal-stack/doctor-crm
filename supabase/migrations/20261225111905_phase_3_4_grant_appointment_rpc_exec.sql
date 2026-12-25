-- =============================================================================
-- Phase 3.4 — Grant EXECUTE on Private Appointment RPC Bodies to Invoker Callers
-- Public wrapper RPCs run with SECURITY INVOKER so PostgREST/Supabase caller
-- identity propagates via auth.uid(); therefore authenticated requires EXECUTE
-- on the wrapped private.* functions (private schema USAGE remains revoked).
-- =============================================================================

grant execute on function private.create_appointment(
  uuid, uuid, uuid, timestamptz, integer, uuid, numeric
) to authenticated, service_role;

grant execute on function private.get_clinic_appointments(
  uuid, date, date, uuid, uuid, public.appointment_status, timestamptz, uuid, integer
) to authenticated, service_role;

grant execute on function private.get_clinic_appointment_details(
  uuid, uuid
) to authenticated, service_role;

grant execute on function private.get_clinic_appointment_summary(
  uuid
) to authenticated, service_role;
