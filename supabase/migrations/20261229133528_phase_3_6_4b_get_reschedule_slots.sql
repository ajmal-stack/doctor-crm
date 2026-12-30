create or replace function private.get_reschedule_available_slots(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_start_date date,
  p_end_date date
)
returns table(
  slot_date date,
  slot_start_at timestamptz,
  slot_end_at timestamptz,
  start_local_time text,
  end_local_time text,
  duration_minutes integer,
  schedule_source text,
  schedule_version integer,
  clinic_timezone text,
  consultation_fee numeric,
  currency text
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_clinic_currency text := 'INR';
  v_live_now timestamptz := pg_catalog.clock_timestamp();
  v_clinic_today date;
  v_caller public.clinic_members;
  v_rl record;
  v_target record;
  v_loop_start date;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_clinic_id is null or p_appointment_id is null or p_start_date is null or p_end_date is null then
    raise exception 'Clinic, appointment, and date range are required' using errcode = '22023';
  end if;
  if p_start_date > p_end_date then raise exception 'Start date must be on or before end date' using errcode = '22023'; end if;
  if (p_end_date - p_start_date + 1) > 31 then raise exception 'Slot lookup queries are limited to 31 calendar days inclusive' using errcode = '22023'; end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then raise exception 'Verified email is required' using errcode = '42501'; end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then raise exception 'Clinic is unavailable' using errcode = '42501'; end if;

  select * into v_caller from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
    raise exception 'Only active clinic owners, managers, and receptionists can reschedule appointments' using errcode = '42501';
  end if;

  select coalesce(cs.timezone, 'Asia/Kolkata'), coalesce(cs.currency, 'INR')
  into v_clinic_tz, v_clinic_currency
  from public.clinic_settings cs where cs.clinic_id = p_clinic_id;
  v_clinic_tz := coalesce(v_clinic_tz, 'Asia/Kolkata');
  v_clinic_currency := coalesce(v_clinic_currency, 'INR');
  v_clinic_today := (v_live_now at time zone v_clinic_tz)::date;

  if p_end_date > (v_clinic_today + 90) then
    raise exception 'Slot preview horizon is limited to 90 days ahead' using errcode = '22023';
  end if;

  select * into v_rl from private.consume_rate_limit('schedule_slots_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many slot preview requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  select
    a.id,
    a.patient_id,
    a.clinic_doctor_id,
    a.doctor_profile_id,
    a.start_at,
    a.status,
    a.reschedule_count,
    p.status as patient_status,
    cd.status as doctor_status,
    cd.appointment_duration,
    cd.consultation_fee,
    cd.schedule_version,
    cm_doc.status as doc_member_status,
    cm_doc.role as doc_member_role
  into v_target
  from public.appointments a
  join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
  join public.clinic_doctors cd on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  join public.clinic_members cm_doc on cm_doc.clinic_id = cd.clinic_id and cm_doc.id = cd.clinic_member_id
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id;

  if not found
     or v_target.status is distinct from 'scheduled'::public.appointment_status
     or v_target.start_at <= v_live_now
     or v_target.reschedule_count >= 100
     or v_target.patient_status is distinct from 'active'::public.patient_status
     or v_target.doctor_status is distinct from 'active'::public.clinic_doctor_status
     or v_target.doc_member_status is distinct from 'active'::public.clinic_member_status
     or v_target.doc_member_role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return;
  end if;

  v_loop_start := greatest(p_start_date, v_clinic_today);

  return query
  select
    cs.slot_date,
    cs.slot_start_at,
    cs.slot_end_at,
    cs.start_local_time,
    cs.end_local_time,
    cs.duration_minutes,
    cs.schedule_source,
    cs.schedule_version,
    cs.clinic_timezone,
    v_target.consultation_fee,
    v_clinic_currency
  from private.list_doctor_candidate_slots(
    p_clinic_id,
    v_target.clinic_doctor_id,
    v_target.appointment_duration,
    v_target.schedule_version,
    v_clinic_tz,
    v_loop_start,
    p_end_date,
    v_live_now
  ) cs
  where cs.slot_start_at is distinct from v_target.start_at
    and not exists (
      select 1 from public.appointments a
      where a.doctor_profile_id = v_target.doctor_profile_id
        and a.id <> v_target.id
        and a.status in ('scheduled', 'checked_in', 'in_progress', 'completed')
        and pg_catalog.tstzrange(a.start_at, a.end_at, '[)')
            && pg_catalog.tstzrange(cs.slot_start_at, cs.slot_end_at, '[)')
    )
    and not exists (
      select 1 from public.appointments a
      where a.clinic_id = p_clinic_id
        and a.patient_id = v_target.patient_id
        and a.id <> v_target.id
        and a.status in ('scheduled', 'checked_in', 'in_progress', 'completed')
        and pg_catalog.tstzrange(a.start_at, a.end_at, '[)')
            && pg_catalog.tstzrange(cs.slot_start_at, cs.slot_end_at, '[)')
    );
end;
$function$;

revoke all on function private.get_reschedule_available_slots(uuid, uuid, date, date) from public, anon, authenticated, service_role;
grant execute on function private.get_reschedule_available_slots(uuid, uuid, date, date) to authenticated;

create or replace function public.get_reschedule_available_slots(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_start_date date,
  p_end_date date
)
returns table(
  slot_date date,
  slot_start_at timestamptz,
  slot_end_at timestamptz,
  start_local_time text,
  end_local_time text,
  duration_minutes integer,
  schedule_source text,
  schedule_version integer,
  clinic_timezone text,
  consultation_fee numeric,
  currency text
)
language sql
set search_path to ''
as $function$
  select * from private.get_reschedule_available_slots(p_clinic_id, p_appointment_id, p_start_date, p_end_date);
$function$;

revoke all on function public.get_reschedule_available_slots(uuid, uuid, date, date) from public, anon;
grant execute on function public.get_reschedule_available_slots(uuid, uuid, date, date) to authenticated;
