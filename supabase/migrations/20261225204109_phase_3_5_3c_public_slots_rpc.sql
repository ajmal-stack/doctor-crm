create or replace function private.get_public_doctor_available_slots(
  p_clinic_slug text, p_clinic_doctor_id uuid,
  p_start_date date default null, p_end_date date default null
)
returns table(
  slot_date date, slot_start_at timestamptz, slot_end_at timestamptz,
  start_local_time text, end_local_time text, duration_minutes integer,
  schedule_version integer, clinic_timezone text, consultation_fee numeric, currency text
)
language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_slug text := lower(pg_catalog.btrim(coalesce(p_clinic_slug, '')));
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_cd public.clinic_doctors;
  v_cm public.clinic_members;
  v_rl record;
  v_tz text;
  v_cur text;
  v_live_now timestamptz;
  v_cutoff timestamptz;
  v_today date;
  v_horizon_end date;
  v_start date;
  v_end date;
begin
  if (p_start_date is null) is distinct from (p_end_date is null) then
    raise exception 'Provide both start date and end date together' using errcode = '22023';
  end if;

  if v_slug = '' or pg_catalog.char_length(v_slug) > 80 or p_clinic_doctor_id is null then
    select * into v_rl from private.consume_rate_limit('public_invalid_slug', 'invalid_slug_lookup');
    if not v_rl.allowed then
      raise sqlstate 'PGRST' using
        message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many booking lookups. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
        detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
    end if;
    return;
  end if;

  select c.* into v_clinic from public.clinics c where c.slug = v_slug;
  if not found or not private.is_online_booking_enabled_for_clinic(v_clinic.id) then
    select * into v_rl from private.consume_rate_limit('public_invalid_slug', 'invalid_slug_lookup');
    if not v_rl.allowed then
      raise sqlstate 'PGRST' using
        message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many booking lookups. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
        detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
    end if;
    return;
  end if;

  select cd.* into v_cd from public.clinic_doctors cd
  where cd.clinic_id = v_clinic.id and cd.id = p_clinic_doctor_id
    and cd.status = 'active'::public.clinic_doctor_status and cd.online_booking_enabled = true;

  if not found then
    select * into v_rl from private.consume_rate_limit('public_invalid_slug', 'invalid_slug_lookup');
    if not v_rl.allowed then
      raise sqlstate 'PGRST' using
        message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many booking lookups. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
        detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
    end if;
    return;
  end if;

  select cm.* into v_cm from public.clinic_members cm where cm.clinic_id = v_clinic.id and cm.id = v_cd.clinic_member_id;
  if not found or v_cm.status is distinct from 'active'::public.clinic_member_status
     or v_cm.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return;
  end if;

  if v_user_id is null then
    select * into v_rl from private.consume_rate_limit('public_anon_slots_read', v_clinic.id::text);
  else
    select * into v_rl from private.consume_rate_limit('public_user_slots_read', v_clinic.id::text || ':' || v_user_id::text);
  end if;
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many slot availability requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = v_clinic.id;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_cur := coalesce(v_cs.currency, 'INR');
  v_live_now := pg_catalog.clock_timestamp();
  v_cutoff := v_live_now + pg_catalog.make_interval(mins => greatest(0, coalesce(v_cs.online_booking_min_lead_minutes, 60)));
  v_today := (v_live_now at time zone v_tz)::date;
  v_horizon_end := v_today + coalesce(v_cs.online_booking_max_days, 14);

  if p_start_date is null then
    v_start := v_today;
    v_end := least(v_today + 6, v_horizon_end);
  else
    v_start := p_start_date;
    v_end := p_end_date;
  end if;

  if v_start > v_end then
    raise exception 'Start date must be on or before end date' using errcode = '22023';
  end if;
  if v_start < v_today then
    raise exception 'Public slot queries cannot look up past dates' using errcode = '22023';
  end if;
  if v_end > v_horizon_end then
    raise exception 'Requested date exceeds clinic online booking window' using errcode = '22023';
  end if;
  if (v_end - v_start + 1) > 7 then
    raise exception 'Public slot queries are limited to 7 calendar days per request' using errcode = '22023';
  end if;

  return query
  select
    cs.slot_date, cs.slot_start_at, cs.slot_end_at, cs.start_local_time, cs.end_local_time,
    cs.duration_minutes, cs.schedule_version, cs.clinic_timezone, v_cd.consultation_fee, v_cur
  from private.list_doctor_candidate_slots(
    v_clinic.id, v_cd.id, v_cd.appointment_duration, v_cd.schedule_version, v_tz, v_start, v_end, v_cutoff
  ) cs
  where not exists (
    select 1 from public.appointments a
    where a.doctor_profile_id = v_cd.doctor_profile_id
      and a.status in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status, 'in_progress'::public.appointment_status, 'completed'::public.appointment_status)
      and pg_catalog.tstzrange(a.start_at, a.end_at, '[)') && pg_catalog.tstzrange(cs.slot_start_at, cs.slot_end_at, '[)')
  )
  order by cs.slot_start_at asc;
end;
$function$;

revoke all on function private.get_public_doctor_available_slots(text, uuid, date, date) from public, anon, authenticated;
grant execute on function private.get_public_doctor_available_slots(text, uuid, date, date) to anon, authenticated;

create or replace function public.get_public_doctor_available_slots(
  p_clinic_slug text, p_clinic_doctor_id uuid,
  p_start_date date default null, p_end_date date default null
)
returns table(
  slot_date date, slot_start_at timestamptz, slot_end_at timestamptz,
  start_local_time text, end_local_time text, duration_minutes integer,
  schedule_version integer, clinic_timezone text, consultation_fee numeric, currency text
)
language sql set search_path to ''
as $function$ select * from private.get_public_doctor_available_slots(p_clinic_slug, p_clinic_doctor_id, p_start_date, p_end_date); $function$;

revoke all on function public.get_public_doctor_available_slots(text, uuid, date, date) from public;
grant execute on function public.get_public_doctor_available_slots(text, uuid, date, date) to anon, authenticated;
