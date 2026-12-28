create or replace function private.get_my_online_appointment_details(p_clinic_id uuid, p_appointment_id uuid)
returns table(
  id uuid, clinic_id uuid, clinic_name text, clinic_slug text, clinic_city text, clinic_state text,
  public_booking_display_address text, public_booking_contact_phone text,
  appointment_code text, appointment_date date, start_at timestamptz, end_at timestamptz,
  appointment_duration_minutes integer, consultation_fee numeric, currency text, timezone text,
  status public.appointment_status, booking_source public.appointment_booking_source,
  patient_code text, patient_full_name text, relationship_label public.patient_account_link_relation,
  doctor_professional_name text, doctor_specialization text, doctor_qualifications text,
  created_at timestamptz
)
language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_sid_text text := nullif(pg_catalog.btrim(coalesce(auth.jwt() ->> 'session_id', '')), '');
  v_sid uuid := null;
  v_not_after timestamptz;
  v_rl record;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_clinic_id is null or p_appointment_id is null then raise exception 'Clinic and appointment identifiers are required' using errcode = '22023'; end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then raise exception 'Verified email is required' using errcode = '42501'; end if;

  if v_sid_text is not null and v_sid_text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_sid := v_sid_text::uuid;
    select s.not_after into v_not_after from auth.sessions s where s.id = v_sid and s.user_id = v_user_id;
    if not found or (v_not_after is not null and v_not_after <= pg_catalog.clock_timestamp()) then
      raise exception 'Active session required' using errcode = '42501';
    end if;
  end if;

  select * into v_rl from private.consume_rate_limit('online_detail_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many confirmation requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  return query
  select
    a.id, a.clinic_id, c.name, c.slug, c.city, c.state,
    cs.public_booking_display_address, cs.public_booking_contact_phone,
    a.appointment_code, a.appointment_date, a.start_at, a.end_at,
    a.appointment_duration_minutes, a.consultation_fee, a.currency, a.timezone,
    a.status, a.booking_source, p.patient_code, p.full_name, pal.relationship_label,
    dp.professional_name, dp.specialization, dp.qualifications, a.created_at
  from public.appointments a
  join public.clinics c on c.id = a.clinic_id
  join public.clinic_settings cs on cs.clinic_id = c.id
  join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
  join public.patient_account_links pal on pal.clinic_id = a.clinic_id and pal.id = a.online_patient_link_id
  join public.doctor_profiles dp on dp.id = a.doctor_profile_id
  where a.clinic_id = p_clinic_id
    and a.id = p_appointment_id
    and c.status = 'active'::public.clinic_status
    and a.booking_source = 'online'::public.appointment_booking_source
    and a.booking_actor_type = 'patient_account'
    and a.created_by = v_user_id
    and pal.user_id = v_user_id
    and pal.link_status = 'active'::public.patient_account_link_status
    and p.status = 'active'::public.patient_status;
end;
$function$;

revoke all on function private.get_my_online_appointment_details(uuid, uuid) from public, anon, authenticated;
grant execute on function private.get_my_online_appointment_details(uuid, uuid) to authenticated;

create or replace function public.get_my_online_appointment_details(p_clinic_id uuid, p_appointment_id uuid)
returns table(
  id uuid, clinic_id uuid, clinic_name text, clinic_slug text, clinic_city text, clinic_state text,
  public_booking_display_address text, public_booking_contact_phone text,
  appointment_code text, appointment_date date, start_at timestamptz, end_at timestamptz,
  appointment_duration_minutes integer, consultation_fee numeric, currency text, timezone text,
  status public.appointment_status, booking_source public.appointment_booking_source,
  patient_code text, patient_full_name text, relationship_label public.patient_account_link_relation,
  doctor_professional_name text, doctor_specialization text, doctor_qualifications text,
  created_at timestamptz
)
language sql set search_path to ''
as $function$ select * from private.get_my_online_appointment_details(p_clinic_id, p_appointment_id); $function$;

revoke all on function public.get_my_online_appointment_details(uuid, uuid) from public, anon;
grant execute on function public.get_my_online_appointment_details(uuid, uuid) to authenticated;
