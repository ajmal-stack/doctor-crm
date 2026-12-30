create or replace function private.get_appointment_history(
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
  previous_schedule_version integer,
  previous_reschedule_count integer,
  previous_patient_reschedule_count integer,
  new_appointment_date date,
  new_start_at timestamptz,
  new_end_at timestamptz,
  new_duration_minutes integer,
  new_consultation_fee numeric,
  new_schedule_version integer,
  new_reschedule_count integer,
  new_patient_reschedule_count integer,
  currency text,
  timezone text,
  reason_code public.appointment_change_reason,
  actor_type text,
  actor_role text,
  actor_display_name text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_rl record;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_clinic_id is null or p_appointment_id is null then raise exception 'Clinic and appointment identifiers are required' using errcode = '22023'; end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then raise exception 'Verified email is required' using errcode = '42501'; end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then raise exception 'Clinic is unavailable' using errcode = '42501'; end if;

  select * into v_member from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    raise exception 'You are not authorized to view appointment history for this clinic' using errcode = '42501';
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
      raise exception 'An active clinic doctor association is required' using errcode = '42501';
    end if;
    select cd.id into v_caller_cd_id from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
    if v_caller_cd_id is null then
      raise exception 'An active clinic doctor association is required' using errcode = '42501';
    end if;
  end if;

  select * into v_rl from private.consume_rate_limit('appointment_history_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many history requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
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
    ae.previous_schedule_version,
    ae.previous_reschedule_count,
    ae.previous_patient_reschedule_count,
    ae.new_appointment_date,
    ae.new_start_at,
    ae.new_end_at,
    ae.new_duration_minutes,
    ae.new_consultation_fee,
    ae.new_schedule_version,
    ae.new_reschedule_count,
    ae.new_patient_reschedule_count,
    ae.currency,
    ae.timezone,
    ae.reason_code,
    ae.actor_type,
    ae.actor_role,
    case
      when ae.actor_type = 'patient_account' then 'Patient Self-Service'
      else coalesce(nullif(pg_catalog.btrim(pr.full_name), ''), 'Clinic Staff')
    end as actor_display_name,
    ae.created_at
  from public.appointment_events ae
  join public.appointments a
    on a.clinic_id = ae.clinic_id and a.id = ae.appointment_id
  left join public.profiles pr
    on pr.id = ae.actor_id and ae.actor_type = 'clinic_staff'
  where ae.clinic_id = p_clinic_id
    and ae.appointment_id = p_appointment_id
    and (v_member.role <> 'doctor'::public.clinic_role or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id))
  order by ae.appointment_version asc;
end;
$function$;

revoke all on function private.get_appointment_history(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.get_appointment_history(uuid, uuid) to authenticated;

create or replace function public.get_appointment_history(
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
  previous_schedule_version integer,
  previous_reschedule_count integer,
  previous_patient_reschedule_count integer,
  new_appointment_date date,
  new_start_at timestamptz,
  new_end_at timestamptz,
  new_duration_minutes integer,
  new_consultation_fee numeric,
  new_schedule_version integer,
  new_reschedule_count integer,
  new_patient_reschedule_count integer,
  currency text,
  timezone text,
  reason_code public.appointment_change_reason,
  actor_type text,
  actor_role text,
  actor_display_name text,
  created_at timestamptz
)
language sql
set search_path to ''
as $function$
  select * from private.get_appointment_history(p_clinic_id, p_appointment_id);
$function$;

revoke all on function public.get_appointment_history(uuid, uuid) from public, anon;
grant execute on function public.get_appointment_history(uuid, uuid) to authenticated;
