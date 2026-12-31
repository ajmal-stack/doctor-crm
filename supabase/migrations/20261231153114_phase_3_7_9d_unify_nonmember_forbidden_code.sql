-- Phase 3.7.9d: Eliminate non-member error-code oracle between 42501 and FORBIDDEN
-- across TABLE-returning clinical read RPCs (get_patient_visit_history & get_appointment_visit_stub).

create or replace function private.get_patient_visit_history(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_limit integer default 15,
  p_cursor_started_at timestamp with time zone default null::timestamp with time zone,
  p_cursor_id uuid default null::uuid
)
returns table(
  visit_id uuid,
  clinic_id uuid,
  appointment_id uuid,
  appointment_code text,
  visit_code text,
  visit_status public.visit_status,
  visit_date date,
  timezone text,
  started_at timestamp with time zone,
  finalized_at timestamp with time zone,
  clinic_doctor_id uuid,
  doctor_name text,
  doctor_specialization text,
  is_own_visit boolean,
  chief_complaints text,
  confirmed_allergies text,
  blood_group public.patient_blood_group,
  primary_diagnosis text,
  diagnoses_summary text[],
  active_prescription_id uuid,
  active_prescription_code text,
  prescription_items_count integer,
  investigations_count integer,
  recommended_follow_up_date date,
  amendment_count integer,
  has_more boolean
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_rl record;
  v_gate record;
  v_limit integer := least(greatest(coalesce(p_limit, 15), 1), 25);
begin
  if p_clinic_id is null or p_patient_id is null then
    raise exception 'Clinic and patient identifiers are required' using errcode = '22023';
  end if;
  if (p_cursor_started_at is null) is distinct from (p_cursor_id is null) then
    raise exception 'Provide both keyset cursor fields together' using errcode = '22023';
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    if v_auth.status = 401 then
      raise sqlstate 'PGRST' using
        message = pg_catalog.json_build_object(
          'code', v_auth.code,
          'message', v_auth.message,
          'details', null,
          'hint', null
        )::text,
        detail = pg_catalog.json_build_object(
          'status', 401,
          'headers', '{}'::jsonb
        )::text;
    end if;
    raise exception '%', v_auth.message using errcode = '42501';
  end if;

  select * into v_rl from private.consume_rate_limit('visit_history_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many patient history requests. Wait before trying again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object(
        'status', 429,
        'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text)
      )::text;
  end if;

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    if v_gate.code = 'FEATURE_DISABLED' then
      raise sqlstate 'PGRST' using
        message = pg_catalog.json_build_object(
          'code', v_gate.code,
          'message', v_gate.message,
          'details', null,
          'hint', null
        )::text,
        detail = pg_catalog.json_build_object(
          'status', v_gate.status,
          'headers', '{}'::jsonb
        )::text;
    end if;
    raise exception '%', v_gate.message using errcode = '42501';
  end if;

  if not private.has_patient_care_relationship(p_clinic_id, p_patient_id, v_user_id) then
    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, v_user_id, 'clinical.access_denied', 'patient_visit_history', p_patient_id::text,
      pg_catalog.jsonb_build_object('reason', 'no_care_relationship')
    );
    raise exception 'Clinical visit history requires an active practitioner care relationship in this clinic' using errcode = '42501';
  end if;

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, v_user_id, 'visit.history_viewed', 'patient', p_patient_id::text,
    pg_catalog.jsonb_build_object('limit', v_limit)
  );

  return query
  with page_plus as (
    select
      pv.id as visit_id,
      pv.clinic_id,
      pv.appointment_id,
      a.appointment_code,
      pv.visit_code,
      pv.status as visit_status,
      pv.visit_date,
      pv.timezone,
      pv.started_at,
      pv.finalized_at,
      pv.clinic_doctor_id,
      coalesce(pv.finalizing_doctor_name_snapshot, dp.professional_name) as doctor_name,
      coalesce(pv.finalizing_doctor_specialization_snapshot, dp.specialization) as doctor_specialization,
      (pv.doctor_user_id = v_user_id) as is_own_visit,
      pv.chief_complaints,
      pv.confirmed_allergies,
      pv.blood_group,
      (
        select vd.diagnosis_text
        from public.visit_diagnoses vd
        where vd.clinic_id = pv.clinic_id and vd.visit_id = pv.id
          and vd.diagnosis_type = 'primary'::public.diagnosis_type
        limit 1
      ) as primary_diagnosis,
      coalesce((
        select array_agg(vd.diagnosis_text || ' (' || vd.certainty::text || ')' order by vd.sort_order asc)
        from public.visit_diagnoses vd
        where vd.clinic_id = pv.clinic_id and vd.visit_id = pv.id
      ), array[]::text[]) as diagnoses_summary,
      rx_active.id as active_prescription_id,
      rx_active.prescription_code as active_prescription_code,
      coalesce((
        select count(*)::integer
        from public.prescription_items pi
        where pi.clinic_id = pv.clinic_id and pi.prescription_id = rx_active.id
      ), 0) as prescription_items_count,
      coalesce((
        select count(*)::integer
        from public.visit_investigations vi
        where vi.clinic_id = pv.clinic_id and vi.visit_id = pv.id
      ), 0) as investigations_count,
      pv.recommended_follow_up_date,
      pv.amendment_count
    from public.patient_visits pv
    join public.appointments a on a.clinic_id = pv.clinic_id and a.id = pv.appointment_id
    join public.doctor_profiles dp on dp.id = pv.doctor_profile_id
    left join lateral (
      select vp.id, vp.prescription_code
      from public.visit_prescriptions vp
      where vp.clinic_id = pv.clinic_id and vp.visit_id = pv.id
        and vp.status in ('issued'::public.prescription_status, 'draft'::public.prescription_status)
      order by (vp.status = 'issued'::public.prescription_status) desc, vp.created_at desc
      limit 1
    ) rx_active on true
    where pv.clinic_id = p_clinic_id
      and pv.patient_id = p_patient_id
      and (pv.status = 'finalized'::public.visit_status or pv.doctor_user_id = v_user_id)
      and (p_cursor_started_at is null or (pv.started_at, pv.id) < (p_cursor_started_at, p_cursor_id))
    order by pv.started_at desc, pv.id desc
    limit v_limit + 1
  ),
  meta as (select (count(*) > v_limit) as has_more from page_plus)
  select
    pp.visit_id, pp.clinic_id, pp.appointment_id, pp.appointment_code, pp.visit_code,
    pp.visit_status, pp.visit_date, pp.timezone, pp.started_at, pp.finalized_at,
    pp.clinic_doctor_id, pp.doctor_name, pp.doctor_specialization, pp.is_own_visit,
    pp.chief_complaints, pp.confirmed_allergies, pp.blood_group, pp.primary_diagnosis,
    pp.diagnoses_summary, pp.active_prescription_id, pp.active_prescription_code,
    pp.prescription_items_count, pp.investigations_count, pp.recommended_follow_up_date,
    pp.amendment_count, m.has_more
  from page_plus pp cross join meta m
  order by pp.started_at desc, pp.visit_id desc
  limit v_limit;
end;
$function$;

revoke all on function private.get_patient_visit_history(uuid, uuid, integer, timestamp with time zone, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.get_patient_visit_history(uuid, uuid, integer, timestamp with time zone, uuid)
  to authenticated;

create or replace function private.get_appointment_visit_stub(
  p_clinic_id uuid,
  p_appointment_id uuid
)
returns table(
  has_visit boolean,
  visit_id uuid,
  visit_code text,
  visit_status public.visit_status,
  visit_started_at timestamp with time zone,
  visit_finalized_at timestamp with time zone,
  can_start_consultation boolean,
  can_open_clinical_workspace boolean,
  clinic_today date
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_gate record;
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_appt public.appointments;
  v_visit public.patient_visits;
  v_patient_status public.patient_status;
  v_today date;
begin
  if p_clinic_id is null or p_appointment_id is null then
    raise exception 'Clinic and appointment identifiers are required' using errcode = '22023';
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    if v_auth.status = 401 then
      raise sqlstate 'PGRST' using
        message = pg_catalog.json_build_object(
          'code', v_auth.code,
          'message', v_auth.message,
          'details', null,
          'hint', null
        )::text,
        detail = pg_catalog.json_build_object(
          'status', 401,
          'headers', '{}'::jsonb
        )::text;
    end if;
    raise exception '%', v_auth.message using errcode = '42501';
  end if;

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    if v_gate.code = 'FEATURE_DISABLED' then
      raise sqlstate 'PGRST' using
        message = pg_catalog.json_build_object(
          'code', v_gate.code,
          'message', v_gate.message,
          'details', null,
          'hint', null
        )::text,
        detail = pg_catalog.json_build_object(
          'status', v_gate.status,
          'headers', '{}'::jsonb
        )::text;
    end if;
    raise exception '%', v_gate.message using errcode = '42501';
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable' using errcode = '42501';
  end if;

  select * into v_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    raise exception 'Unauthorized' using errcode = '42501';
  end if;

  if v_member.role in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    select cd.id into v_caller_cd_id
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id and cd.clinic_member_id = v_member.id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
  end if;

  if v_member.role = 'doctor'::public.clinic_role and v_caller_cd_id is null then
    raise exception 'Active clinic practitioner association required' using errcode = '42501';
  end if;

  select * into v_appt from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
    and (v_member.role <> 'doctor'::public.clinic_role or a.doctor_user_id = v_user_id);
  if not found then
    return;
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id;
  v_today := (pg_catalog.clock_timestamp() at time zone coalesce(v_cs.timezone, 'Asia/Kolkata'))::date;

  select pt.status into v_patient_status from public.patients pt where pt.clinic_id = p_clinic_id and pt.id = v_appt.patient_id;
  select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.appointment_id = p_appointment_id;

  return query select
    (v_visit.id is not null) as has_visit,
    case when v_caller_cd_id is not null and (v_visit.doctor_user_id = v_user_id or (v_visit.status = 'finalized'::public.visit_status and private.has_patient_care_relationship(p_clinic_id, v_appt.patient_id, v_user_id))) then v_visit.id else null::uuid end as visit_id,
    v_visit.visit_code,
    v_visit.status as visit_status,
    v_visit.started_at as visit_started_at,
    v_visit.finalized_at as visit_finalized_at,
    (
      v_visit.id is null
      and v_caller_cd_id is not null
      and v_appt.clinic_doctor_id = v_caller_cd_id
      and v_appt.doctor_user_id = v_user_id
      and v_appt.status = 'scheduled'::public.appointment_status
      and v_appt.appointment_date = v_today
      and v_patient_status = 'active'::public.patient_status
    ) as can_start_consultation,
    (
      v_visit.id is not null
      and v_caller_cd_id is not null
      and (
        (v_visit.status = 'draft'::public.visit_status and v_visit.doctor_user_id = v_user_id and v_visit.clinic_doctor_id = v_caller_cd_id)
        or (v_visit.status = 'finalized'::public.visit_status and private.has_patient_care_relationship(p_clinic_id, v_appt.patient_id, v_user_id))
      )
    ) as can_open_clinical_workspace,
    v_today as clinic_today;
end;
$function$;

revoke all on function private.get_appointment_visit_stub(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.get_appointment_visit_stub(uuid, uuid)
  to authenticated;

