create or replace function private.get_my_online_appointments(
  p_filter_mode text default 'upcoming',
  p_limit integer default 25,
  p_cursor_start_at timestamptz default null,
  p_cursor_id uuid default null
)
returns table(
  id uuid,
  clinic_id uuid,
  clinic_name text,
  clinic_slug text,
  clinic_city text,
  clinic_state text,
  public_booking_display_address text,
  public_booking_contact_phone text,
  appointment_code text,
  appointment_date date,
  start_at timestamptz,
  end_at timestamptz,
  appointment_duration_minutes integer,
  consultation_fee numeric,
  currency text,
  timezone text,
  schedule_version integer,
  status public.appointment_status,
  booking_source public.appointment_booking_source,
  version integer,
  reschedule_count integer,
  patient_reschedule_count integer,
  last_rescheduled_at timestamptz,
  last_reschedule_reason_code public.appointment_change_reason,
  cancelled_at timestamptz,
  cancellation_reason_code public.appointment_change_reason,
  patient_code text,
  patient_full_name text,
  patient_status public.patient_status,
  relationship_label public.patient_account_link_relation,
  clinic_doctor_id uuid,
  doctor_professional_name text,
  doctor_specialization text,
  doctor_qualifications text,
  doctor_status public.clinic_doctor_status,
  doctor_member_status public.clinic_member_status,
  doctor_online_booking_enabled boolean,
  clinic_online_booking_enabled boolean,
  allow_patient_self_cancellation boolean,
  allow_patient_self_rescheduling boolean,
  patient_cancellation_cutoff_minutes integer,
  patient_reschedule_cutoff_minutes integer,
  max_patient_reschedules_per_appointment smallint,
  created_at timestamptz,
  has_more boolean
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_mode text := lower(pg_catalog.btrim(coalesce(p_filter_mode, 'upcoming')));
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 50);
  v_rl record;
  v_email_confirmed boolean := false;
  v_sid_text text := nullif(pg_catalog.btrim(coalesce(auth.jwt() ->> 'session_id', '')), '');
  v_sid uuid := null;
  v_not_after timestamptz;
  v_live_now timestamptz := pg_catalog.clock_timestamp();
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if v_mode not in ('upcoming', 'past') then raise exception 'Filter mode must be upcoming or past' using errcode = '22023'; end if;
  if (p_cursor_start_at is null) is distinct from (p_cursor_id is null) then raise exception 'Provide both keyset cursor fields together' using errcode = '22023'; end if;

  select * into v_rl from private.consume_rate_limit('online_appointment_list_read', v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many appointment list requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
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
  with filtered as (
    select
      a.id, a.clinic_id, c.name as clinic_name, c.slug as clinic_slug, c.city as clinic_city, c.state as clinic_state,
      cs.public_booking_display_address, cs.public_booking_contact_phone,
      a.appointment_code, a.appointment_date, a.start_at, a.end_at,
      a.appointment_duration_minutes, a.consultation_fee, a.currency, a.timezone,
      a.schedule_version, a.status, a.booking_source, a.version,
      a.reschedule_count, a.patient_reschedule_count,
      a.last_rescheduled_at, a.last_reschedule_reason_code,
      a.cancelled_at, a.cancellation_reason_code,
      p.patient_code, p.full_name as patient_full_name, p.status as patient_status,
      pal.relationship_label,
      a.clinic_doctor_id, dp.professional_name as doctor_professional_name,
      dp.specialization as doctor_specialization, dp.qualifications as doctor_qualifications,
      cd.status as doctor_status, cm_doc.status as doctor_member_status,
      cd.online_booking_enabled as doctor_online_booking_enabled,
      private.is_online_booking_enabled_for_clinic(c.id) as clinic_online_booking_enabled,
      cs.allow_patient_self_cancellation, cs.allow_patient_self_rescheduling,
      cs.patient_cancellation_cutoff_minutes, cs.patient_reschedule_cutoff_minutes,
      cs.max_patient_reschedules_per_appointment,
      a.created_at
    from public.appointments a
    join public.clinics c on c.id = a.clinic_id
    join public.clinic_settings cs on cs.clinic_id = c.id
    join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
    join public.patient_account_links pal on pal.clinic_id = a.clinic_id and pal.id = a.online_patient_link_id
    join public.clinic_doctors cd on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
    join public.clinic_members cm_doc on cm_doc.clinic_id = cd.clinic_id and cm_doc.id = cd.clinic_member_id
    join public.doctor_profiles dp on dp.id = a.doctor_profile_id
    where c.status = 'active'::public.clinic_status
      and a.booking_source = 'online'::public.appointment_booking_source
      and a.booking_actor_type = 'patient_account'
      and a.created_by = v_user_id
      and pal.user_id = v_user_id
      and pal.link_status = 'active'::public.patient_account_link_status
      and (
        (v_mode = 'upcoming'
         and a.status = 'scheduled'::public.appointment_status
         and a.start_at > v_live_now
         and (p_cursor_start_at is null or (a.start_at, a.id) > (p_cursor_start_at, p_cursor_id)))
        or
        (v_mode = 'past'
         and (a.status <> 'scheduled'::public.appointment_status or a.start_at <= v_live_now)
         and (p_cursor_start_at is null or (a.start_at, a.id) < (p_cursor_start_at, p_cursor_id)))
      )
    order by
      case when v_mode = 'upcoming' then a.start_at end asc,
      case when v_mode = 'upcoming' then a.id end asc,
      case when v_mode = 'past' then a.start_at end desc,
      case when v_mode = 'past' then a.id end desc
    limit v_limit + 1
  ),
  meta as (select (count(*) > v_limit) as has_more from filtered)
  select
    f.id, f.clinic_id, f.clinic_name, f.clinic_slug, f.clinic_city, f.clinic_state,
    f.public_booking_display_address, f.public_booking_contact_phone,
    f.appointment_code, f.appointment_date, f.start_at, f.end_at,
    f.appointment_duration_minutes, f.consultation_fee, f.currency, f.timezone,
    f.schedule_version, f.status, f.booking_source, f.version,
    f.reschedule_count, f.patient_reschedule_count,
    f.last_rescheduled_at, f.last_reschedule_reason_code,
    f.cancelled_at, f.cancellation_reason_code,
    f.patient_code, f.patient_full_name, f.patient_status, f.relationship_label,
    f.clinic_doctor_id, f.doctor_professional_name, f.doctor_specialization, f.doctor_qualifications,
    f.doctor_status, f.doctor_member_status, f.doctor_online_booking_enabled,
    f.clinic_online_booking_enabled,
    f.allow_patient_self_cancellation, f.allow_patient_self_rescheduling,
    f.patient_cancellation_cutoff_minutes, f.patient_reschedule_cutoff_minutes,
    f.max_patient_reschedules_per_appointment,
    f.created_at, m.has_more
  from filtered f cross join meta m
  order by
    case when v_mode = 'upcoming' then f.start_at end asc,
    case when v_mode = 'upcoming' then f.id end asc,
    case when v_mode = 'past' then f.start_at end desc,
    case when v_mode = 'past' then f.id end desc
  limit v_limit;
end;
$function$;

revoke all on function private.get_my_online_appointments(text, integer, timestamptz, uuid) from public, anon, authenticated, service_role;
grant execute on function private.get_my_online_appointments(text, integer, timestamptz, uuid) to authenticated;

create or replace function public.get_my_online_appointments(
  p_filter_mode text default 'upcoming',
  p_limit integer default 25,
  p_cursor_start_at timestamptz default null,
  p_cursor_id uuid default null
)
returns table(
  id uuid, clinic_id uuid, clinic_name text, clinic_slug text, clinic_city text, clinic_state text,
  public_booking_display_address text, public_booking_contact_phone text,
  appointment_code text, appointment_date date, start_at timestamptz, end_at timestamptz,
  appointment_duration_minutes integer, consultation_fee numeric, currency text, timezone text,
  schedule_version integer, status public.appointment_status, booking_source public.appointment_booking_source, version integer,
  reschedule_count integer, patient_reschedule_count integer,
  last_rescheduled_at timestamptz, last_reschedule_reason_code public.appointment_change_reason,
  cancelled_at timestamptz, cancellation_reason_code public.appointment_change_reason,
  patient_code text, patient_full_name text, patient_status public.patient_status,
  relationship_label public.patient_account_link_relation,
  clinic_doctor_id uuid, doctor_professional_name text, doctor_specialization text, doctor_qualifications text,
  doctor_status public.clinic_doctor_status, doctor_member_status public.clinic_member_status,
  doctor_online_booking_enabled boolean, clinic_online_booking_enabled boolean,
  allow_patient_self_cancellation boolean, allow_patient_self_rescheduling boolean,
  patient_cancellation_cutoff_minutes integer, patient_reschedule_cutoff_minutes integer,
  max_patient_reschedules_per_appointment smallint,
  created_at timestamptz, has_more boolean
)
language sql set search_path to ''
as $function$ select * from private.get_my_online_appointments(p_filter_mode, p_limit, p_cursor_start_at, p_cursor_id); $function$;

revoke all on function public.get_my_online_appointments(text, integer, timestamptz, uuid) from public, anon;
grant execute on function public.get_my_online_appointments(text, integer, timestamptz, uuid) to authenticated;
