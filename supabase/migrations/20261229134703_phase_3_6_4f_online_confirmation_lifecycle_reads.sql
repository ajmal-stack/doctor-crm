-- =============================================================================
-- Phase 3.6 Part 4f — Online Confirmation Patient Status Fix & Lifecycle Details RPC
-- =============================================================================

-- Preserve existing get_my_online_appointment_details signature while allowing
-- active link holders to view and cancel even if patient was archived.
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
language plpgsql
security definer
set search_path to ''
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

  if v_sid_text is null or v_sid_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Active session required' using errcode = '42501';
  end if;

  v_sid := v_sid_text::uuid;
  select s.not_after into v_not_after from auth.sessions s where s.id = v_sid and s.user_id = v_user_id;
  if not found or (v_not_after is not null and v_not_after <= pg_catalog.clock_timestamp()) then
    raise exception 'Active session required' using errcode = '42501';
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
    and pal.link_status = 'active'::public.patient_account_link_status;
end;
$function$;

create or replace function private.get_my_online_appointment_lifecycle_details(
  p_clinic_id uuid,
  p_appointment_id uuid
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
  created_at timestamptz
)
language plpgsql
security definer
set search_path to ''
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

  if v_sid_text is null or v_sid_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Active session required' using errcode = '42501';
  end if;

  v_sid := v_sid_text::uuid;
  select s.not_after into v_not_after from auth.sessions s where s.id = v_sid and s.user_id = v_user_id;
  if not found or (v_not_after is not null and v_not_after <= pg_catalog.clock_timestamp()) then
    raise exception 'Active session required' using errcode = '42501';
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
    a.schedule_version, a.status, a.booking_source, a.version,
    a.reschedule_count, a.patient_reschedule_count,
    a.last_rescheduled_at, a.last_reschedule_reason_code,
    a.cancelled_at, a.cancellation_reason_code,
    p.patient_code, p.full_name, p.status, pal.relationship_label,
    a.clinic_doctor_id, dp.professional_name, dp.specialization, dp.qualifications,
    cd.status, cm_doc.status, cd.online_booking_enabled,
    private.is_online_booking_enabled_for_clinic(c.id),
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
  where a.clinic_id = p_clinic_id
    and a.id = p_appointment_id
    and c.status = 'active'::public.clinic_status
    and a.booking_source = 'online'::public.appointment_booking_source
    and a.booking_actor_type = 'patient_account'
    and a.created_by = v_user_id
    and pal.user_id = v_user_id
    and pal.link_status = 'active'::public.patient_account_link_status;
end;
$function$;

revoke all on function private.get_my_online_appointment_lifecycle_details(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.get_my_online_appointment_lifecycle_details(uuid, uuid) to authenticated;

create or replace function public.get_my_online_appointment_lifecycle_details(p_clinic_id uuid, p_appointment_id uuid)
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
  max_patient_reschedules_per_appointment smallint, created_at timestamptz
)
language sql set search_path to ''
as $function$ select * from private.get_my_online_appointment_lifecycle_details(p_clinic_id, p_appointment_id); $function$;

revoke all on function public.get_my_online_appointment_lifecycle_details(uuid, uuid) from public, anon;
grant execute on function public.get_my_online_appointment_lifecycle_details(uuid, uuid) to authenticated;

create or replace function private.get_my_online_appointment_lifecycle_details_by_slug(
  p_clinic_slug text,
  p_appointment_id uuid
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
  max_patient_reschedules_per_appointment smallint, created_at timestamptz
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_slug text := lower(pg_catalog.btrim(coalesce(p_clinic_slug, '')));
  v_clinic_id uuid;
  v_rl record;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if v_slug = '' or p_appointment_id is null then return; end if;

  select c.id into v_clinic_id from public.clinics c
  where c.slug = v_slug and c.status = 'active'::public.clinic_status;
  if not found then
    select * into v_rl from private.consume_rate_limit('public_invalid_slug', 'auth:' || v_user_id::text);
    return;
  end if;

  return query select * from private.get_my_online_appointment_lifecycle_details(v_clinic_id, p_appointment_id);
end;
$function$;

revoke all on function private.get_my_online_appointment_lifecycle_details_by_slug(text, uuid) from public, anon, authenticated, service_role;
grant execute on function private.get_my_online_appointment_lifecycle_details_by_slug(text, uuid) to authenticated;

create or replace function public.get_my_online_appointment_lifecycle_details_by_slug(
  p_clinic_slug text,
  p_appointment_id uuid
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
  max_patient_reschedules_per_appointment smallint, created_at timestamptz
)
language sql set search_path to ''
as $function$ select * from private.get_my_online_appointment_lifecycle_details_by_slug(p_clinic_slug, p_appointment_id); $function$;

revoke all on function public.get_my_online_appointment_lifecycle_details_by_slug(text, uuid) from public, anon;
grant execute on function public.get_my_online_appointment_lifecycle_details_by_slug(text, uuid) to authenticated;
