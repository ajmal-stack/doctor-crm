-- =============================================================================
-- Phase 3.6 Part 4e — Staff Lifecycle Summary, Directory v2, and Detail v2 RPCs
-- Preserves Phase 3.5 RPCs in place while delivering full lifecycle metadata
-- without disruptive DROP FUNCTION operations.
-- =============================================================================

create or replace function private.get_clinic_appointment_lifecycle_summary(p_clinic_id uuid)
returns table(
  clinic_id uuid,
  clinic_timezone text,
  clinic_today date,
  today_total integer,
  today_scheduled integer,
  today_cancelled integer,
  upcoming_7_days_scheduled integer,
  scope text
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
  v_clinic_today date;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_rl record;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_clinic_id is null then raise exception 'Clinic identifier is required' using errcode = '22023'; end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then raise exception 'Verified email is required' using errcode = '42501'; end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then raise exception 'Clinic is unavailable' using errcode = '42501'; end if;

  select * into v_member from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    raise exception 'You are not authorized to view appointment metrics for this clinic' using errcode = '42501';
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then raise exception 'An active clinic doctor association is required' using errcode = '42501'; end if;
    select cd.id into v_caller_cd_id from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
    if v_caller_cd_id is null then raise exception 'An active clinic doctor association is required' using errcode = '42501'; end if;
  end if;

  select * into v_rl from private.consume_rate_limit('appointment_summary_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many appointment summary requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  select coalesce(cs.timezone, 'Asia/Kolkata') into v_clinic_tz from public.clinic_settings cs where cs.clinic_id = p_clinic_id;
  v_clinic_tz := coalesce(v_clinic_tz, 'Asia/Kolkata');
  v_clinic_today := (pg_catalog.clock_timestamp() at time zone v_clinic_tz)::date;

  return query
  select
    p_clinic_id as clinic_id, v_clinic_tz as clinic_timezone, v_clinic_today as clinic_today,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today), 0)::integer as today_total,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today and a.status = 'scheduled'::public.appointment_status), 0)::integer as today_scheduled,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today and a.status = 'cancelled'::public.appointment_status), 0)::integer as today_cancelled,
    coalesce(count(*) filter (where a.appointment_date between v_clinic_today and (v_clinic_today + 6) and a.status = 'scheduled'::public.appointment_status), 0)::integer as upcoming_7_days_scheduled,
    case when v_member.role = 'doctor'::public.clinic_role then 'own' else 'clinic' end as scope
  from public.appointments a
  where a.clinic_id = p_clinic_id
    and a.appointment_date between v_clinic_today and (v_clinic_today + 6)
    and (v_member.role <> 'doctor'::public.clinic_role or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id));
end;
$function$;

revoke all on function private.get_clinic_appointment_lifecycle_summary(uuid) from public, anon, authenticated, service_role;
grant execute on function private.get_clinic_appointment_lifecycle_summary(uuid) to authenticated;

create or replace function public.get_clinic_appointment_lifecycle_summary(p_clinic_id uuid)
returns table(
  clinic_id uuid, clinic_timezone text, clinic_today date,
  today_total integer, today_scheduled integer, today_cancelled integer,
  upcoming_7_days_scheduled integer, scope text
)
language sql set search_path to ''
as $function$ select * from private.get_clinic_appointment_lifecycle_summary(p_clinic_id); $function$;

revoke all on function public.get_clinic_appointment_lifecycle_summary(uuid) from public, anon;
grant execute on function public.get_clinic_appointment_lifecycle_summary(uuid) to authenticated;

create or replace function private.get_clinic_appointments_v2(
  p_clinic_id uuid,
  p_start_date date default null,
  p_end_date date default null,
  p_clinic_doctor_id uuid default null,
  p_patient_id uuid default null,
  p_status public.appointment_status default null,
  p_cursor_start_at timestamptz default null,
  p_cursor_id uuid default null,
  p_page_size integer default 25,
  p_booking_source public.appointment_booking_source default null
)
returns table(
  id uuid, clinic_id uuid, appointment_code text, appointment_date date,
  start_at timestamptz, end_at timestamptz, appointment_duration_minutes integer,
  consultation_fee numeric, currency text, timezone text, schedule_version integer,
  status public.appointment_status, booking_source public.appointment_booking_source,
  patient_id uuid, patient_code text, patient_full_name text, patient_status public.patient_status,
  patient_phone text, clinic_doctor_id uuid, doctor_professional_name text,
  doctor_specialization text, doctor_status public.clinic_doctor_status,
  created_at timestamptz, updated_at timestamptz, has_more boolean,
  reschedule_count integer, patient_reschedule_count integer,
  last_rescheduled_at timestamptz, cancelled_at timestamptz,
  cancellation_reason_code public.appointment_change_reason
)
language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_can_view_contact boolean := false;
  v_rl record;
  v_start_date date;
  v_end_date date;
  v_limit integer := least(greatest(coalesce(p_page_size, 25), 1), 50);
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_clinic_id is null then raise exception 'Clinic identifier is required' using errcode = '22023'; end if;
  if (p_start_date is null) is distinct from (p_end_date is null) then raise exception 'Provide both start date and end date together' using errcode = '22023'; end if;
  if (p_cursor_start_at is null) is distinct from (p_cursor_id is null) then raise exception 'Provide both keyset cursor fields together' using errcode = '22023'; end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then raise exception 'Verified email is required' using errcode = '42501'; end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then raise exception 'Clinic is unavailable' using errcode = '42501'; end if;

  select * into v_member from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    raise exception 'You are not authorized to view appointments for this clinic' using errcode = '42501';
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then raise exception 'An active clinic doctor association is required to view appointments' using errcode = '42501'; end if;
    select cd.id into v_caller_cd_id from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
    if v_caller_cd_id is null then raise exception 'An active clinic doctor association is required to view appointments' using errcode = '42501'; end if;
  end if;

  v_can_view_contact := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);
  select coalesce(cs.timezone, 'Asia/Kolkata') into v_clinic_tz from public.clinic_settings cs where cs.clinic_id = p_clinic_id;
  v_clinic_tz := coalesce(v_clinic_tz, 'Asia/Kolkata');
  v_clinic_today := (pg_catalog.clock_timestamp() at time zone v_clinic_tz)::date;

  if p_start_date is null then v_start_date := v_clinic_today; v_end_date := v_clinic_today + 6;
  else v_start_date := p_start_date; v_end_date := p_end_date;
  end if;
  if v_start_date > v_end_date then raise exception 'Start date must be on or before end date' using errcode = '22023'; end if;
  if (v_end_date - v_start_date + 1) > 31 then raise exception 'Appointment directory queries are limited to 31 calendar days inclusive' using errcode = '22023'; end if;

  select * into v_rl from private.consume_rate_limit('appointment_list_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many appointment directory requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  return query
  with page_plus as (
    select
      a.id, a.clinic_id, a.appointment_code, a.appointment_date, a.start_at, a.end_at,
      a.appointment_duration_minutes, a.consultation_fee, a.currency, a.timezone, a.schedule_version,
      a.status, a.booking_source, a.patient_id, p.patient_code, p.full_name as patient_full_name,
      p.status as patient_status, case when v_can_view_contact then p.phone else null::text end as patient_phone,
      a.clinic_doctor_id, dp.professional_name as doctor_professional_name,
      dp.specialization as doctor_specialization, cd.status as doctor_status, a.created_at, a.updated_at,
      a.reschedule_count, a.patient_reschedule_count, a.last_rescheduled_at,
      a.cancelled_at, a.cancellation_reason_code
    from public.appointments a
    join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
    join public.clinic_doctors cd on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
    join public.doctor_profiles dp on dp.id = a.doctor_profile_id
    where a.clinic_id = p_clinic_id
      and a.appointment_date between v_start_date and v_end_date
      and (v_member.role <> 'doctor'::public.clinic_role or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id))
      and (p_clinic_doctor_id is null or a.clinic_doctor_id = p_clinic_doctor_id)
      and (p_patient_id is null or a.patient_id = p_patient_id)
      and (p_status is null or a.status = p_status)
      and (p_booking_source is null or a.booking_source = p_booking_source)
      and (p_cursor_start_at is null or (a.start_at, a.id) > (p_cursor_start_at, p_cursor_id))
    order by a.start_at asc, a.id asc
    limit v_limit + 1
  ),
  meta as (select (count(*) > v_limit) as has_more from page_plus)
  select
    pp.id, pp.clinic_id, pp.appointment_code, pp.appointment_date, pp.start_at, pp.end_at,
    pp.appointment_duration_minutes, pp.consultation_fee, pp.currency, pp.timezone, pp.schedule_version,
    pp.status, pp.booking_source, pp.patient_id, pp.patient_code, pp.patient_full_name,
    pp.patient_status, pp.patient_phone, pp.clinic_doctor_id, pp.doctor_professional_name,
    pp.doctor_specialization, pp.doctor_status, pp.created_at, pp.updated_at, m.has_more,
    pp.reschedule_count, pp.patient_reschedule_count, pp.last_rescheduled_at,
    pp.cancelled_at, pp.cancellation_reason_code
  from page_plus pp cross join meta m
  order by pp.start_at asc, pp.id asc limit v_limit;
end;
$function$;

revoke all on function private.get_clinic_appointments_v2(uuid, date, date, uuid, uuid, public.appointment_status, timestamptz, uuid, integer, public.appointment_booking_source) from public, anon, authenticated, service_role;
grant execute on function private.get_clinic_appointments_v2(uuid, date, date, uuid, uuid, public.appointment_status, timestamptz, uuid, integer, public.appointment_booking_source) to authenticated;

create or replace function public.get_clinic_appointments_v2(
  p_clinic_id uuid, p_start_date date default null, p_end_date date default null,
  p_clinic_doctor_id uuid default null, p_patient_id uuid default null,
  p_status public.appointment_status default null, p_cursor_start_at timestamptz default null,
  p_cursor_id uuid default null, p_page_size integer default 25,
  p_booking_source public.appointment_booking_source default null
)
returns table(
  id uuid, clinic_id uuid, appointment_code text, appointment_date date,
  start_at timestamptz, end_at timestamptz, appointment_duration_minutes integer,
  consultation_fee numeric, currency text, timezone text, schedule_version integer,
  status public.appointment_status, booking_source public.appointment_booking_source,
  patient_id uuid, patient_code text, patient_full_name text, patient_status public.patient_status,
  patient_phone text, clinic_doctor_id uuid, doctor_professional_name text,
  doctor_specialization text, doctor_status public.clinic_doctor_status,
  created_at timestamptz, updated_at timestamptz, has_more boolean,
  reschedule_count integer, patient_reschedule_count integer,
  last_rescheduled_at timestamptz, cancelled_at timestamptz,
  cancellation_reason_code public.appointment_change_reason
)
language sql set search_path to ''
as $function$
  select * from private.get_clinic_appointments_v2(
    p_clinic_id, p_start_date, p_end_date, p_clinic_doctor_id, p_patient_id,
    p_status, p_cursor_start_at, p_cursor_id, p_page_size, p_booking_source
  );
$function$;

revoke all on function public.get_clinic_appointments_v2(uuid, date, date, uuid, uuid, public.appointment_status, timestamptz, uuid, integer, public.appointment_booking_source) from public, anon;
grant execute on function public.get_clinic_appointments_v2(uuid, date, date, uuid, uuid, public.appointment_status, timestamptz, uuid, integer, public.appointment_booking_source) to authenticated;

create or replace function private.get_clinic_appointment_details_v2(
  p_clinic_id uuid,
  p_appointment_id uuid
)
returns table(
  id uuid, clinic_id uuid, appointment_code text, appointment_date date,
  start_at timestamptz, end_at timestamptz, appointment_duration_minutes integer,
  consultation_fee numeric, currency text, timezone text, schedule_version integer,
  status public.appointment_status, booking_source public.appointment_booking_source,
  booking_actor_type text, version integer, patient_id uuid, patient_code text,
  patient_full_name text, patient_gender public.patient_gender,
  patient_date_of_birth date, patient_approximate_birth_year smallint,
  patient_phone text, patient_email text, patient_status public.patient_status,
  clinic_doctor_id uuid, doctor_professional_name text,
  doctor_specialization text, doctor_qualifications text,
  doctor_registration_number text, doctor_registration_council text,
  doctor_status public.clinic_doctor_status, doctor_member_status public.clinic_member_status,
  created_by_name text, created_at timestamptz, updated_at timestamptz,
  reschedule_count integer, patient_reschedule_count integer,
  last_rescheduled_at timestamptz, last_rescheduled_by_name text,
  last_rescheduled_by_actor_type text, last_reschedule_reason_code public.appointment_change_reason,
  cancelled_at timestamptz, cancelled_by_name text,
  cancelled_by_actor_type text, cancellation_reason_code public.appointment_change_reason,
  doctor_member_role public.clinic_role
)
language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_can_view_contact boolean := false;
  v_rl record;
  v_row record;
  v_created_by_name text;
  v_rescheduled_by_name text := null;
  v_cancelled_by_name text := null;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_clinic_id is null or p_appointment_id is null then raise exception 'Clinic and appointment identifiers are required' using errcode = '22023'; end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then raise exception 'Verified email is required' using errcode = '42501'; end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then raise exception 'Clinic is unavailable' using errcode = '42501'; end if;

  select * into v_member from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    raise exception 'You are not authorized to view appointments for this clinic' using errcode = '42501';
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then raise exception 'An active clinic doctor association is required to view appointments' using errcode = '42501'; end if;
    select cd.id into v_caller_cd_id from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
    if v_caller_cd_id is null then raise exception 'An active clinic doctor association is required to view appointments' using errcode = '42501'; end if;
  end if;

  v_can_view_contact := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);

  select * into v_rl from private.consume_rate_limit('appointment_detail_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many appointment detail requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  select
    a.id, a.clinic_id, a.appointment_code, a.appointment_date, a.start_at, a.end_at,
    a.appointment_duration_minutes, a.consultation_fee, a.currency, a.timezone,
    a.schedule_version, a.status, a.booking_source, a.booking_actor_type, a.version,
    a.patient_id, p.patient_code, p.full_name as patient_full_name, p.gender as patient_gender,
    p.date_of_birth as patient_date_of_birth, p.approximate_birth_year as patient_approximate_birth_year,
    p.phone as patient_phone, p.email as patient_email, p.status as patient_status,
    a.clinic_doctor_id, dp.professional_name as doctor_professional_name,
    dp.specialization as doctor_specialization, dp.qualifications as doctor_qualifications,
    dp.registration_number as doctor_registration_number, dp.registration_council as doctor_registration_council,
    cd.status as doctor_status, cm_doc.status as doctor_member_status, cm_doc.role as doctor_member_role,
    a.created_by, a.created_at, a.updated_at,
    a.reschedule_count, a.patient_reschedule_count, a.last_rescheduled_at,
    a.last_rescheduled_by, a.last_rescheduled_by_actor_type, a.last_reschedule_reason_code,
    a.cancelled_at, a.cancelled_by, a.cancelled_by_actor_type, a.cancellation_reason_code
  into v_row
  from public.appointments a
  join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
  join public.clinic_doctors cd on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  join public.clinic_members cm_doc on cm_doc.clinic_id = cd.clinic_id and cm_doc.id = cd.clinic_member_id
  join public.doctor_profiles dp on dp.id = a.doctor_profile_id
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
    and (v_member.role <> 'doctor'::public.clinic_role or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id));

  if not found then return; end if;

  if v_row.booking_actor_type = 'patient_account' then v_created_by_name := 'Online Self-Service';
  else select nullif(pg_catalog.btrim(pr.full_name), '') into v_created_by_name from public.profiles pr where pr.id = v_row.created_by;
  end if;

  if v_row.last_rescheduled_at is not null then
    if v_row.last_rescheduled_by_actor_type = 'patient_account' then v_rescheduled_by_name := 'Online Self-Service';
    else select nullif(pg_catalog.btrim(pr.full_name), '') into v_rescheduled_by_name from public.profiles pr where pr.id = v_row.last_rescheduled_by;
    end if;
  end if;

  if v_row.cancelled_at is not null then
    if v_row.cancelled_by_actor_type = 'patient_account' then v_cancelled_by_name := 'Online Self-Service';
    else select nullif(pg_catalog.btrim(pr.full_name), '') into v_cancelled_by_name from public.profiles pr where pr.id = v_row.cancelled_by;
    end if;
  end if;

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, v_user_id, 'appointment.viewed', 'appointment', v_row.id::text,
    pg_catalog.jsonb_build_object('appointment_code', v_row.appointment_code, 'actor_role', v_member.role, 'contact_included', v_can_view_contact)
  );

  return query select
    v_row.id, v_row.clinic_id, v_row.appointment_code, v_row.appointment_date,
    v_row.start_at, v_row.end_at, v_row.appointment_duration_minutes, v_row.consultation_fee,
    v_row.currency, v_row.timezone, v_row.schedule_version, v_row.status, v_row.booking_source,
    v_row.booking_actor_type, v_row.version, v_row.patient_id, v_row.patient_code,
    v_row.patient_full_name, v_row.patient_gender, v_row.patient_date_of_birth,
    v_row.patient_approximate_birth_year,
    case when v_can_view_contact then v_row.patient_phone else null::text end,
    case when v_can_view_contact then v_row.patient_email else null::text end,
    v_row.patient_status, v_row.clinic_doctor_id, v_row.doctor_professional_name,
    v_row.doctor_specialization, v_row.doctor_qualifications,
    v_row.doctor_registration_number, v_row.doctor_registration_council,
    v_row.doctor_status, v_row.doctor_member_status,
    v_created_by_name, v_row.created_at, v_row.updated_at,
    v_row.reschedule_count, v_row.patient_reschedule_count, v_row.last_rescheduled_at,
    v_rescheduled_by_name, v_row.last_rescheduled_by_actor_type, v_row.last_reschedule_reason_code,
    v_row.cancelled_at, v_cancelled_by_name, v_row.cancelled_by_actor_type, v_row.cancellation_reason_code,
    v_row.doctor_member_role;
end;
$function$;

revoke all on function private.get_clinic_appointment_details_v2(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.get_clinic_appointment_details_v2(uuid, uuid) to authenticated;

create or replace function public.get_clinic_appointment_details_v2(p_clinic_id uuid, p_appointment_id uuid)
returns table(
  id uuid, clinic_id uuid, appointment_code text, appointment_date date,
  start_at timestamptz, end_at timestamptz, appointment_duration_minutes integer,
  consultation_fee numeric, currency text, timezone text, schedule_version integer,
  status public.appointment_status, booking_source public.appointment_booking_source,
  booking_actor_type text, version integer, patient_id uuid, patient_code text,
  patient_full_name text, patient_gender public.patient_gender,
  patient_date_of_birth date, patient_approximate_birth_year smallint,
  patient_phone text, patient_email text, patient_status public.patient_status,
  clinic_doctor_id uuid, doctor_professional_name text,
  doctor_specialization text, doctor_qualifications text,
  doctor_registration_number text, doctor_registration_council text,
  doctor_status public.clinic_doctor_status, doctor_member_status public.clinic_member_status,
  created_by_name text, created_at timestamptz, updated_at timestamptz,
  reschedule_count integer, patient_reschedule_count integer,
  last_rescheduled_at timestamptz, last_rescheduled_by_name text,
  last_rescheduled_by_actor_type text, last_reschedule_reason_code public.appointment_change_reason,
  cancelled_at timestamptz, cancelled_by_name text,
  cancelled_by_actor_type text, cancellation_reason_code public.appointment_change_reason,
  doctor_member_role public.clinic_role
)
language sql set search_path to ''
as $function$ select * from private.get_clinic_appointment_details_v2(p_clinic_id, p_appointment_id); $function$;

revoke all on function public.get_clinic_appointment_details_v2(uuid, uuid) from public, anon;
grant execute on function public.get_clinic_appointment_details_v2(uuid, uuid) to authenticated;
