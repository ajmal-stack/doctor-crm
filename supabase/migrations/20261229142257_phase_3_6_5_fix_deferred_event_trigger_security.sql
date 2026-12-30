-- Corrective forward-only migration: make deferred constraint trigger function
-- SECURITY DEFINER with fixed empty search_path so transaction-commit verification
-- can inspect public.appointment_events without granting table SELECT to callers.

create or replace function private.verify_appointment_event_paired()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_expected_event public.appointment_event_type;
  v_expected_actor_type text;
  v_expected_actor_id uuid;
  v_expected_reason public.appointment_change_reason;
begin
  if tg_op = 'INSERT' then
    if not exists (
      select 1
      from public.appointment_events ae
      where ae.clinic_id = new.clinic_id
        and ae.appointment_id = new.id
        and ae.event_type = 'created'::public.appointment_event_type
        and ae.appointment_version = 1
        and ae.new_status = new.status
        and ae.new_appointment_date = new.appointment_date
        and ae.new_start_at = new.start_at
        and ae.new_end_at = new.end_at
        and ae.new_duration_minutes = new.appointment_duration_minutes
        and ae.new_consultation_fee = new.consultation_fee
        and ae.new_schedule_version = new.schedule_version
        and ae.new_reschedule_count = 0
        and ae.new_patient_reschedule_count = 0
    ) then
      raise exception 'Appointment insert must pair with a matching created lifecycle event'
        using errcode = '42501';
    end if;
    return null;
  end if;

  if tg_op = 'UPDATE' then
    -- Allow FK ON DELETE SET NULL actor cleanup performed by DB maintenance/auth deletion
    -- (direct client actor nullification is already rejected by BEFORE guard_appointment_invariants)
    if old.status is not distinct from new.status
       and old.version is not distinct from new.version
       and old.appointment_date is not distinct from new.appointment_date
       and old.start_at is not distinct from new.start_at
       and old.end_at is not distinct from new.end_at
       and old.appointment_duration_minutes is not distinct from new.appointment_duration_minutes
       and old.consultation_fee is not distinct from new.consultation_fee
       and old.schedule_version is not distinct from new.schedule_version
       and old.reschedule_count is not distinct from new.reschedule_count
       and old.patient_reschedule_count is not distinct from new.patient_reschedule_count
       and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null
       and (
         (old.updated_by is not null and new.updated_by is null)
         or (old.last_rescheduled_by is not null and new.last_rescheduled_by is null)
         or (old.cancelled_by is not null and new.cancelled_by is null)
       ) then
      return null;
    end if;

    if new.status = 'cancelled'::public.appointment_status then
      v_expected_event := 'cancelled'::public.appointment_event_type;
      v_expected_actor_type := new.cancelled_by_actor_type;
      v_expected_actor_id := new.cancelled_by;
      v_expected_reason := new.cancellation_reason_code;
    else
      v_expected_event := 'rescheduled'::public.appointment_event_type;
      v_expected_actor_type := new.last_rescheduled_by_actor_type;
      v_expected_actor_id := new.last_rescheduled_by;
      v_expected_reason := new.last_reschedule_reason_code;
    end if;

    if not exists (
      select 1
      from public.appointment_events ae
      where ae.clinic_id = new.clinic_id
        and ae.appointment_id = new.id
        and ae.appointment_version = new.version
        and ae.event_type = v_expected_event
        and ae.previous_status = old.status
        and ae.previous_appointment_date = old.appointment_date
        and ae.previous_start_at = old.start_at
        and ae.previous_end_at = old.end_at
        and ae.previous_duration_minutes = old.appointment_duration_minutes
        and ae.previous_consultation_fee = old.consultation_fee
        and ae.previous_schedule_version = old.schedule_version
        and ae.previous_reschedule_count = old.reschedule_count
        and ae.previous_patient_reschedule_count = old.patient_reschedule_count
        and ae.new_status = new.status
        and ae.new_appointment_date = new.appointment_date
        and ae.new_start_at = new.start_at
        and ae.new_end_at = new.end_at
        and ae.new_duration_minutes = new.appointment_duration_minutes
        and ae.new_consultation_fee = new.consultation_fee
        and ae.new_schedule_version = new.schedule_version
        and ae.new_reschedule_count = new.reschedule_count
        and ae.new_patient_reschedule_count = new.patient_reschedule_count
        and ae.reason_code = v_expected_reason
        and ae.actor_type = v_expected_actor_type
        and ae.actor_id is not distinct from v_expected_actor_id
    ) then
      raise exception 'Appointment lifecycle update must pair with a matching immutable lifecycle event'
        using errcode = '42501';
    end if;

    return null;
  end if;

  return null;
end;
$function$;

revoke all on function private.verify_appointment_event_paired() from public, anon, authenticated, service_role;
