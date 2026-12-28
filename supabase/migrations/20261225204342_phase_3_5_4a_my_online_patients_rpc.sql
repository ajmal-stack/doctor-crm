create or replace function private.get_my_online_booking_patients(p_clinic_id uuid)
returns table(
  link_id uuid, patient_id uuid, patient_code text, full_name text,
  relationship_label public.patient_account_link_relation,
  gender public.patient_gender, date_of_birth date, approximate_birth_year smallint,
  phone text, linked_at timestamptz, active_upcoming_count integer,
  max_active_per_user integer, has_active_self_link boolean
)
language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_rl record;
  v_max_active integer := 3;
  v_upcoming integer := 0;
  v_has_self boolean := false;
begin
  if p_clinic_id is null then
    raise exception 'Clinic identifier is required' using errcode = '22023';
  end if;

  select * into v_auth from private.assert_recent_online_auth(v_user_id);
  if not v_auth.ok then
    raise exception '%', v_auth.message using errcode = '42501';
  end if;

  if not private.is_online_booking_enabled_for_clinic(p_clinic_id) then
    raise exception 'Online booking is unavailable for this clinic' using errcode = '42501';
  end if;

  select * into v_rl from private.consume_rate_limit('online_patient_list_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many patient profile requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  select coalesce(cs.online_booking_max_active_per_user, 3) into v_max_active
  from public.clinic_settings cs where cs.clinic_id = p_clinic_id;

  select count(*)::integer into v_upcoming
  from public.appointments a
  where a.clinic_id = p_clinic_id and a.created_by = v_user_id
    and a.booking_source = 'online'::public.appointment_booking_source
    and a.status = 'scheduled'::public.appointment_status
    and a.end_at > pg_catalog.clock_timestamp();

  select exists(
    select 1 from public.patient_account_links pal
    where pal.clinic_id = p_clinic_id and pal.user_id = v_user_id
      and pal.link_status = 'active'::public.patient_account_link_status
      and pal.relationship_label = 'self'::public.patient_account_link_relation
  ) into v_has_self;

  return query
  select
    pal.id, pal.patient_id, p.patient_code, p.full_name, pal.relationship_label,
    p.gender, p.date_of_birth, p.approximate_birth_year, p.phone, pal.linked_at,
    v_upcoming, v_max_active, v_has_self
  from public.patient_account_links pal
  join public.patients p on p.clinic_id = pal.clinic_id and p.id = pal.patient_id
  where pal.clinic_id = p_clinic_id
    and pal.user_id = v_user_id
    and pal.link_status = 'active'::public.patient_account_link_status
    and p.status = 'active'::public.patient_status
  order by (pal.relationship_label = 'self'::public.patient_account_link_relation) desc, pal.linked_at asc;
end;
$function$;

revoke all on function private.get_my_online_booking_patients(uuid) from public, anon, authenticated;
grant execute on function private.get_my_online_booking_patients(uuid) to authenticated;

create or replace function public.get_my_online_booking_patients(p_clinic_id uuid)
returns table(
  link_id uuid, patient_id uuid, patient_code text, full_name text,
  relationship_label public.patient_account_link_relation,
  gender public.patient_gender, date_of_birth date, approximate_birth_year smallint,
  phone text, linked_at timestamptz, active_upcoming_count integer,
  max_active_per_user integer, has_active_self_link boolean
)
language sql set search_path to ''
as $function$ select * from private.get_my_online_booking_patients(p_clinic_id); $function$;

revoke all on function public.get_my_online_booking_patients(uuid) from public, anon;
grant execute on function public.get_my_online_booking_patients(uuid) to authenticated;
