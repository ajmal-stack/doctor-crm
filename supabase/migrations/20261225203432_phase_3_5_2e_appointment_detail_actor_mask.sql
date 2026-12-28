drop function if exists public.get_clinic_appointment_details(uuid, uuid);
drop function if exists private.get_clinic_appointment_details(uuid, uuid);

create or replace function private.get_clinic_appointment_details(p_clinic_id uuid, p_appointment_id uuid)
returns table(
  id uuid, clinic_id uuid, appointment_code text, appointment_date date,
  start_at timestamptz, end_at timestamptz, appointment_duration_minutes integer,
  consultation_fee numeric, currency text, timezone text, schedule_version integer,
  status public.appointment_status, booking_source public.appointment_booking_source,
  booking_actor_type text, version integer, patient_id uuid, patient_code text,
  patient_full_name text, patient_gender public.patient_gender, patient_date_of_birth date,
  patient_approximate_birth_year smallint, patient_phone text, patient_email text,
  patient_status public.patient_status, clinic_doctor_id uuid,
  doctor_professional_name text, doctor_specialization text, doctor_qualifications text,
  doctor_registration_number text, doctor_registration_council text,
  doctor_status public.clinic_doctor_status, doctor_member_status public.clinic_member_status,
  created_by_name text, created_at timestamptz, updated_at timestamptz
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
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
      raise exception 'An active clinic doctor association is required to view appointments' using errcode = '42501';
    end if;
    select cd.id into v_caller_cd_id from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
    if v_caller_cd_id is null then
      raise exception 'An active clinic doctor association is required to view appointments' using errcode = '42501';
    end if;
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
    cd.status as doctor_status, cm_doc.status as doctor_member_status,
    a.created_by, a.created_at, a.updated_at
  into v_row
  from public.appointments a
  join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
  join public.clinic_doctors cd on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  join public.clinic_members cm_doc on cm_doc.clinic_id = cd.clinic_id and cm_doc.id = cd.clinic_member_id
  join public.doctor_profiles dp on dp.id = a.doctor_profile_id
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
    and (v_member.role <> 'doctor'::public.clinic_role or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id));

  if not found then return; end if;

  if v_row.booking_actor_type = 'patient_account' then
    v_created_by_name := 'Online Self-Service';
  else
    select nullif(pg_catalog.btrim(pr.full_name), '') into v_created_by_name
    from public.profiles pr where pr.id = v_row.created_by;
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
    v_created_by_name, v_row.created_at, v_row.updated_at;
end;
$function$;

revoke all on function private.get_clinic_appointment_details(uuid, uuid) from public, anon, authenticated;
grant execute on function private.get_clinic_appointment_details(uuid, uuid) to authenticated;

create or replace function public.get_clinic_appointment_details(p_clinic_id uuid, p_appointment_id uuid)
returns table(
  id uuid, clinic_id uuid, appointment_code text, appointment_date date,
  start_at timestamptz, end_at timestamptz, appointment_duration_minutes integer,
  consultation_fee numeric, currency text, timezone text, schedule_version integer,
  status public.appointment_status, booking_source public.appointment_booking_source,
  booking_actor_type text, version integer, patient_id uuid, patient_code text,
  patient_full_name text, patient_gender public.patient_gender, patient_date_of_birth date,
  patient_approximate_birth_year smallint, patient_phone text, patient_email text,
  patient_status public.patient_status, clinic_doctor_id uuid,
  doctor_professional_name text, doctor_specialization text, doctor_qualifications text,
  doctor_registration_number text, doctor_registration_council text,
  doctor_status public.clinic_doctor_status, doctor_member_status public.clinic_member_status,
  created_by_name text, created_at timestamptz, updated_at timestamptz
)
language sql set search_path to ''
as $function$ select * from private.get_clinic_appointment_details(p_clinic_id, p_appointment_id); $function$;

revoke all on function public.get_clinic_appointment_details(uuid, uuid) from public, anon;
grant execute on function public.get_clinic_appointment_details(uuid, uuid) to authenticated;
