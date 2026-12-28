create or replace function private.get_public_clinic_booking_profile(p_clinic_slug text)
returns table(
  clinic_id uuid, clinic_name text, clinic_slug text, city text, state text,
  logo_url text, public_booking_display_address text, public_booking_contact_phone text,
  timezone text, currency text, clinic_today date,
  online_booking_min_lead_minutes integer, online_booking_max_days integer,
  online_booking_max_active_per_user integer,
  online_booking_verification_mode public.online_verification_mode,
  doctors jsonb
)
language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_slug text := lower(pg_catalog.btrim(coalesce(p_clinic_slug, '')));
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_rl record;
  v_tz text;
  v_today date;
  v_doctors jsonb;
begin
  if v_slug = '' or pg_catalog.char_length(v_slug) > 80 then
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

  if v_user_id is null then
    select * into v_rl from private.consume_rate_limit('public_anon_profile_read', v_clinic.id::text);
  else
    select * into v_rl from private.consume_rate_limit('public_user_slots_read', v_clinic.id::text || ':' || v_user_id::text);
  end if;

  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many clinic page requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = v_clinic.id;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_today := (pg_catalog.clock_timestamp() at time zone v_tz)::date;

  select coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'clinic_doctor_id', cd.id,
      'professional_name', dp.professional_name,
      'specialization', dp.specialization,
      'qualifications', dp.qualifications,
      'years_of_experience', dp.years_of_experience,
      'consultation_fee', cd.consultation_fee,
      'appointment_duration', cd.appointment_duration,
      'schedule_version', cd.schedule_version
    ) order by dp.professional_name asc, cd.id asc
  ), '[]'::jsonb)
  into v_doctors
  from public.clinic_doctors cd
  join public.clinic_members cm on cm.clinic_id = cd.clinic_id and cm.id = cd.clinic_member_id
  join public.doctor_profiles dp on dp.id = cd.doctor_profile_id
  where cd.clinic_id = v_clinic.id
    and cd.status = 'active'::public.clinic_doctor_status
    and cd.online_booking_enabled = true
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'doctor'::public.clinic_role);

  return query select
    v_clinic.id, v_clinic.name, v_clinic.slug, v_clinic.city, v_clinic.state,
    v_cs.logo_url, v_cs.public_booking_display_address, v_cs.public_booking_contact_phone,
    v_tz, coalesce(v_cs.currency, 'INR'), v_today,
    coalesce(v_cs.online_booking_min_lead_minutes, 60),
    coalesce(v_cs.online_booking_max_days, 14),
    coalesce(v_cs.online_booking_max_active_per_user, 3),
    coalesce(v_cs.online_booking_verification_mode, 'email_otp'::public.online_verification_mode),
    v_doctors;
end;
$function$;

revoke all on function private.get_public_clinic_booking_profile(text) from public, anon, authenticated;
grant execute on function private.get_public_clinic_booking_profile(text) to anon, authenticated;

create or replace function public.get_public_clinic_booking_profile(p_clinic_slug text)
returns table(
  clinic_id uuid, clinic_name text, clinic_slug text, city text, state text,
  logo_url text, public_booking_display_address text, public_booking_contact_phone text,
  timezone text, currency text, clinic_today date,
  online_booking_min_lead_minutes integer, online_booking_max_days integer,
  online_booking_max_active_per_user integer,
  online_booking_verification_mode public.online_verification_mode,
  doctors jsonb
)
language sql set search_path to ''
as $function$ select * from private.get_public_clinic_booking_profile(p_clinic_slug); $function$;

revoke all on function public.get_public_clinic_booking_profile(text) from public;
grant execute on function public.get_public_clinic_booking_profile(text) to anon, authenticated;
