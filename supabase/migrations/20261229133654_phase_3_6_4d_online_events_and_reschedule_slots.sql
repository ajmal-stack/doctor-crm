create or replace function private.get_my_online_appointment_events(
  p_clinic_id uuid,
  p_appointment_id uuid
)
returns table(
  event_id uuid,
  clinic_id uuid,
  appointment_id uuid,
  event_type public.appointment_event_type,
  appointment_version integer,
  previous_status public.appointment_status,
  new_status public.appointment_status,
  previous_appointment_date date,
  previous_start_at timestamptz,
  previous_end_at timestamptz,
  previous_duration_minutes integer,
  previous_consultation_fee numeric,
  previous_reschedule_count integer,
  previous_patient_reschedule_count integer,
  new_appointment_date date,
  new_start_at timestamptz,
  new_end_at timestamptz,
  new_duration_minutes integer,
  new_consultation_fee numeric,
  new_reschedule_count integer,
  new_patient_reschedule_count integer,
  currency text,
  timezone text,
  reason_code public.appointment_change_reason,
  actor_type text,
  actor_display_name text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_rl record;
  v_email_confirmed boolean := false;
  v_sid_text text := nullif(pg_catalog.btrim(coalesce(auth.jwt() ->> 'session_id', '')), '');
  v_sid uuid := null;
  v_not_after timestamptz;
  v_live_now timestamptz := pg_catalog.clock_timestamp();
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_clinic_id is null or p_appointment_id is null then raise exception 'Clinic and appointment identifiers are required' using errcode = '22023'; end if;

  select * into v_rl from private.consume_rate_limit('online_appointment_history_read', v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many history requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then raise exception 'Verified email is required' using errcode = '42501'; end if;

  if v_sid_text is null or v_sid_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Active session required' using errcode = '42501';
  end if;

  v_sid := v_sid_text::uuid;
  select s.not_after into v_not_after from auth.sessions s where s.id = v_sid and s.user_id = v_user_id;
  if not found or (v_not_after is not null and v_not_after <= v_live_now) then
    raise exception 'Active session required' using errcode = '42501';
  end if;

  return query
  select
    ae.id as event_id,
    ae.clinic_id,
    ae.appointment_id,
    ae.event_type,
    ae.appointment_version,
    ae.previous_status,
    ae.new_status,
    ae.previous_appointment_date,
    ae.previous_start_at,
    ae.previous_end_at,
    ae.previous_duration_minutes,
    ae.previous_consultation_fee,
    ae.previous_reschedule_count,
    ae.previous_patient_reschedule_count,
    ae.new_appointment_date,
    ae.new_start_at,
    ae.new_end_at,
    ae.new_duration_minutes,
    ae.new_consultation_fee,
    ae.new_reschedule_count,
    ae.new_patient_reschedule_count,
    ae.currency,
    ae.timezone,
    ae.reason_code,
    ae.actor_type,
    case
      when ae.actor_type = 'patient_account' then 'You (Online Portal)'
      else 'Clinic Staff'
    end as actor_display_name,
    ae.created_at
  from public.appointment_events ae
  join public.appointments a on a.clinic_id = ae.clinic_id and a.id = ae.appointment_id
  join public.clinics c on c.id = a.clinic_id
  join public.patient_account_links pal on pal.clinic_id = a.clinic_id and pal.id = a.online_patient_link_id
  where ae.clinic_id = p_clinic_id
    and ae.appointment_id = p_appointment_id
    and c.status = 'active'::public.clinic_status
    and a.booking_source = 'online'::public.appointment_booking_source
    and a.booking_actor_type = 'patient_account'
    and a.created_by = v_user_id
    and pal.user_id = v_user_id
    and pal.link_status = 'active'::public.patient_account_link_status
  order by ae.appointment_version asc;
end;
$function$;

revoke all on function private.get_my_online_appointment_events(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.get_my_online_appointment_events(uuid, uuid) to authenticated;

create or replace function public.get_my_online_appointment_events(
  p_clinic_id uuid,
  p_appointment_id uuid
)
returns table(
  event_id uuid, clinic_id uuid, appointment_id uuid,
  event_type public.appointment_event_type, appointment_version integer,
  previous_status public.appointment_status, new_status public.appointment_status,
  previous_appointment_date date, previous_start_at timestamptz, previous_end_at timestamptz,
  previous_duration_minutes integer, previous_consultation_fee numeric,
  previous_reschedule_count integer, previous_patient_reschedule_count integer,
  new_appointment_date date, new_start_at timestamptz, new_end_at timestamptz,
  new_duration_minutes integer, new_consultation_fee numeric,
  new_reschedule_count integer, new_patient_reschedule_count integer,
  currency text, timezone text, reason_code public.appointment_change_reason,
  actor_type text, actor_display_name text, created_at timestamptz
)
language sql set search_path to ''
as $function$ select * from private.get_my_online_appointment_events(p_clinic_id, p_appointment_id); $function$;

revoke all on function public.get_my_online_appointment_events(uuid, uuid) from public, anon;
grant execute on function public.get_my_online_appointment_events(uuid, uuid) to authenticated;

create or replace function private.get_my_online_reschedule_slots(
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
  v_rl record;
  v_email_confirmed boolean := false;
  v_sid_text text := nullif(pg_catalog.btrim(coalesce(auth.jwt() ->> 'session_id', '')), '');
  v_sid uuid := null;
  v_not_after timestamptz;
  v_live_now timestamptz := pg_catalog.clock_timestamp();
  v_target record;
  v_clinic_today date;
  v_min_lead integer := 60;
  v_max_days integer := 14;
  v_cutoff_new timestamptz;
  v_loop_start date;
  v_loop_end date;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_clinic_id is null or p_appointment_id is null or p_start_date is null or p_end_date is null then
    raise exception 'Clinic, appointment, and date range are required' using errcode = '22023';
  end if;
  if p_start_date > p_end_date then raise exception 'Start date must be on or before end date' using errcode = '22023'; end if;
  if (p_end_date - p_start_date + 1) > 31 then raise exception 'Slot lookup queries are limited to 31 calendar days inclusive' using errcode = '22023'; end if;

  select * into v_rl from private.consume_rate_limit('online_reschedule_slots_read_global', v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many reschedule slot requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then raise exception 'Verified email is required' using errcode = '42501'; end if;

  if v_sid_text is null or v_sid_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Active session required' using errcode = '42501';
  end if;

  v_sid := v_sid_text::uuid;
  select s.not_after into v_not_after from auth.sessions s where s.id = v_sid and s.user_id = v_user_id;
  if not found or (v_not_after is not null and v_not_after <= v_live_now) then
    raise exception 'Active session required' using errcode = '42501';
  end if;

  select * into v_rl from private.consume_rate_limit('online_reschedule_slots_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many reschedule slot requests for this clinic. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  if not private.is_online_booking_enabled_for_clinic(p_clinic_id) then
    return;
  end if;

  select
    a.id, a.patient_id, a.clinic_doctor_id, a.doctor_profile_id, a.start_at,
    a.status, a.reschedule_count, a.patient_reschedule_count,
    cs.timezone, cs.currency,
    cs.online_booking_min_lead_minutes, cs.online_booking_max_days,
    cs.allow_patient_self_rescheduling, cs.patient_reschedule_cutoff_minutes,
    cs.max_patient_reschedules_per_appointment,
    p.status as patient_status,
    cd.status as doctor_status, cd.online_booking_enabled as doctor_online_enabled,
    cd.appointment_duration, cd.consultation_fee, cd.schedule_version,
    cm_doc.status as doc_member_status, cm_doc.role as doc_member_role
  into v_target
  from public.appointments a
  join public.clinics c on c.id = a.clinic_id
  join public.clinic_settings cs on cs.clinic_id = c.id
  join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
  join public.patient_account_links pal on pal.clinic_id = a.clinic_id and pal.id = a.online_patient_link_id
  join public.clinic_doctors cd on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  join public.clinic_members cm_doc on cm_doc.clinic_id = cd.clinic_id and cm_doc.id = cd.clinic_member_id
  where a.clinic_id = p_clinic_id
    and a.id = p_appointment_id
    and c.status = 'active'::public.clinic_status
    and a.booking_source = 'online'::public.appointment_booking_source
    and a.booking_actor_type = 'patient_account'
    and a.created_by = v_user_id
    and pal.user_id = v_user_id
    and pal.link_status = 'active'::public.patient_account_link_status;

  if not found
     or v_target.status is distinct from 'scheduled'::public.appointment_status
     or v_target.start_at <= v_live_now
     or v_target.reschedule_count >= 100
     or coalesce(v_target.allow_patient_self_rescheduling, true) is distinct from true
     or v_live_now > (v_target.start_at - pg_catalog.make_interval(mins => greatest(0, coalesce(v_target.patient_reschedule_cutoff_minutes, 120))))
     or v_target.patient_reschedule_count >= greatest(0, coalesce(v_target.max_patient_reschedules_per_appointment, 2))
     or v_target.patient_status is distinct from 'active'::public.patient_status
     or v_target.doctor_status is distinct from 'active'::public.clinic_doctor_status
     or v_target.doctor_online_enabled is distinct from true
     or v_target.doc_member_status is distinct from 'active'::public.clinic_member_status
     or v_target.doc_member_role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return;
  end if;

  v_min_lead := greatest(0, coalesce(v_target.online_booking_min_lead_minutes, 60));
  v_max_days := coalesce(v_target.online_booking_max_days, 14);
  v_clinic_today := (v_live_now at time zone coalesce(v_target.timezone, 'Asia/Kolkata'))::date;
  v_cutoff_new := v_live_now + pg_catalog.make_interval(mins => v_min_lead);
  v_loop_start := greatest(p_start_date, v_clinic_today);
  v_loop_end := least(p_end_date, v_clinic_today + v_max_days);

  if v_loop_start > v_loop_end then
    return;
  end if;

  return query
  select
    cs.slot_date, cs.slot_start_at, cs.slot_end_at, cs.start_local_time, cs.end_local_time,
    cs.duration_minutes, cs.schedule_source, cs.schedule_version, cs.clinic_timezone,
    v_target.consultation_fee, coalesce(v_target.currency, 'INR')
  from private.list_doctor_candidate_slots(
    p_clinic_id, v_target.clinic_doctor_id, v_target.appointment_duration,
    v_target.schedule_version, coalesce(v_target.timezone, 'Asia/Kolkata'),
    v_loop_start, v_loop_end, v_cutoff_new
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

revoke all on function private.get_my_online_reschedule_slots(uuid, uuid, date, date) from public, anon, authenticated, service_role;
grant execute on function private.get_my_online_reschedule_slots(uuid, uuid, date, date) to authenticated;

create or replace function public.get_my_online_reschedule_slots(
  p_clinic_id uuid, p_appointment_id uuid, p_start_date date, p_end_date date
)
returns table(
  slot_date date, slot_start_at timestamptz, slot_end_at timestamptz,
  start_local_time text, end_local_time text, duration_minutes integer,
  schedule_source text, schedule_version integer, clinic_timezone text,
  consultation_fee numeric, currency text
)
language sql set search_path to ''
as $function$ select * from private.get_my_online_reschedule_slots(p_clinic_id, p_appointment_id, p_start_date, p_end_date); $function$;

revoke all on function public.get_my_online_reschedule_slots(uuid, uuid, date, date) from public, anon;
grant execute on function public.get_my_online_reschedule_slots(uuid, uuid, date, date) to authenticated;
