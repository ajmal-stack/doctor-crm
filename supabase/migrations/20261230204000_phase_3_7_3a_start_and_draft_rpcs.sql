-- =============================================================================
-- Phase 3.7 Part 3a — Start Consultation, Atomic Draft Save & Vitals RPCs
-- Public SECURITY INVOKER wrappers + private SECURITY DEFINER implementations.
-- Outer rate-limit consumption before subtransaction domain locks; zero clinical
-- text inside audit_logs or idempotency response snapshots.
-- =============================================================================

-- Helper: Normalize empty/whitespace text safely without storing control chars
create or replace function private.clean_optional_clinical_text(p_val text)
returns text
language sql
immutable
set search_path to ''
as $function$
  select nullif(pg_catalog.btrim(coalesce(p_val, '')), '');
$function$;

revoke all on function private.clean_optional_clinical_text(text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1. start_patient_visit
-- ---------------------------------------------------------------------------
create or replace function private.execute_start_patient_visit(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_appointment_version integer,
  p_idempotency_key uuid,
  p_request_hash text
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_peek record;
  v_caller public.clinic_members;
  v_cd public.clinic_doctors;
  v_dp public.doctor_profiles;
  v_patient public.patients;
  v_appt public.appointments;
  v_updated_appt public.appointments;
  v_existing_visit public.patient_visits;
  v_idem private.visit_mutation_idempotency;
  v_visit_code text;
  v_visit public.patient_visits;
  v_event_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_snapshot jsonb;
  v_err text;
begin
  -- Rank 1: clinics FOR SHARE
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  -- Rank 2: clinic_settings FOR SHARE
  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_clinic_today := (pg_catalog.clock_timestamp() at time zone v_tz)::date;

  -- Peek appointment identifiers without locking
  select
    a.patient_id,
    a.clinic_doctor_id,
    a.doctor_profile_id,
    a.doctor_user_id,
    cd.clinic_member_id as doc_member_id
  into v_peek
  from public.appointments a
  left join public.clinic_doctors cd
    on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id;

  -- Rank 3: clinic_members ascending FOR SHARE
  select * into v_caller
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = p_actor_user_id;

  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Active treating practitioner access is required to start consultations.');
  end if;

  perform cm.id from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.id in (v_caller.id, coalesce(v_peek.doc_member_id, v_caller.id))
  order by cm.id asc for share;

  select * into v_caller from public.clinic_members cm where cm.id = v_caller.id;
  if v_caller.status is distinct from 'active'::public.clinic_member_status
     or v_caller.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active practicing clinic doctors or practicing clinic owners can start consultations.');
  end if;

  -- Rank 4: Visit mutation idempotency advisory lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('visit_mut_idempotency:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select * into v_idem
  from private.visit_mutation_idempotency vmi
  where vmi.clinic_id = p_clinic_id and vmi.idempotency_key = p_idempotency_key;

  if found then
    -- Revalidate active practitioner authorization before any replay
    if not private.is_active_clinic_practitioner(p_clinic_id, p_actor_user_id) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Your active clinic practitioner association is required.');
    end if;

    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.operation_type is distinct from 'start'
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This consultation start request key conflicts with another operation.');
    end if;

    select * into v_existing_visit
    from public.patient_visits pv
    where pv.clinic_id = p_clinic_id and pv.id = v_idem.visit_id;

    select * into v_appt
    from public.appointments a
    where a.clinic_id = p_clinic_id and a.id = p_appointment_id;

    if not found or v_existing_visit.id is null
       or v_existing_visit.appointment_id is distinct from p_appointment_id
       or v_existing_visit.doctor_user_id is distinct from p_actor_user_id then
      return private.rpc_error_response(403, 'FORBIDDEN', 'You are not authorized for this consultation.');
    end if;

    return private.rpc_success_response(
      'Consultation already started; returning current state.',
      pg_catalog.jsonb_build_object(
        'visit_id', v_existing_visit.id,
        'visit_code', v_existing_visit.visit_code,
        'visit_status', v_existing_visit.status,
        'visit_version', v_existing_visit.version,
        'appointment_id', v_appt.id,
        'appointment_code', v_appt.appointment_code,
        'appointment_status', v_appt.status,
        'appointment_version', v_appt.version,
        'visit_date', v_existing_visit.visit_date,
        'started_at', v_existing_visit.started_at,
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_existing_visit.version > v_idem.resulting_version)
      )
    );
  end if;

  if v_peek.clinic_doctor_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Appointment was not found.');
  end if;

  -- Rank 5: clinic_doctors FOR SHARE
  select * into v_cd
  from public.clinic_doctors cd
  where cd.clinic_id = p_clinic_id and cd.id = v_peek.clinic_doctor_id
  for share;

  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Doctor practice must be active to start consultations.');
  end if;

  if v_cd.user_id is distinct from p_actor_user_id
     or v_cd.clinic_member_id is distinct from v_caller.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the assigned treating practitioner can start this consultation.');
  end if;

  select * into v_dp from public.doctor_profiles dp where dp.id = v_cd.doctor_profile_id for share;
  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Professional doctor profile is required.');
  end if;

  -- Rank 6: patients FOR SHARE
  select * into v_patient
  from public.patients pt
  where pt.clinic_id = p_clinic_id and pt.id = v_peek.patient_id
  for share;

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Patient record was not found.');
  end if;

  if v_patient.status is distinct from 'active'::public.patient_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Cannot start a new consultation for an archived patient.');
  end if;

  -- Rank 7: appointments FOR UPDATE
  select * into v_appt
  from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
  for update;

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Appointment was not found.');
  end if;

  if v_appt.doctor_user_id is distinct from p_actor_user_id
     or v_appt.clinic_doctor_id is distinct from v_cd.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the assigned treating practitioner can start this consultation.');
  end if;

  -- Check if visit row already exists for appointment
  select * into v_existing_visit
  from public.patient_visits pv
  where pv.clinic_id = p_clinic_id and pv.appointment_id = p_appointment_id;
  if found then
    return private.rpc_error_response(409, 'INVALID_STATE', 'A consultation record already exists for this appointment.');
  end if;

  if v_appt.status is distinct from 'scheduled'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', pg_catalog.format('Cannot start consultation while appointment status is %s.', v_appt.status));
  end if;

  if v_appt.version is distinct from p_expected_appointment_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Appointment details changed since loaded. Refresh and try again.');
  end if;

  -- Mandatory Section 3 rule: allow start only for appointments scheduled on current clinic-local date
  if v_appt.appointment_date is distinct from v_clinic_today then
    return private.rpc_error_response(
      409,
      'INVALID_STATE',
      pg_catalog.format('Consultations can only be started on the appointment''s scheduled clinic date (%s). Today is %s.', v_appt.appointment_date, v_clinic_today)
    );
  end if;

  -- Rank 10: Allocate VIS-XXXXXX code & transition atomically
  v_now := pg_catalog.clock_timestamp();
  v_visit_code := private.allocate_visit_code(p_clinic_id);

  update public.appointments a
  set
    status = 'in_progress'::public.appointment_status,
    version = v_appt.version + 1,
    updated_by = p_actor_user_id
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
  returning * into v_updated_appt;

  insert into public.appointment_events (
    clinic_id, appointment_id, event_type, appointment_version,
    previous_status, new_status,
    previous_appointment_date, previous_start_at, previous_end_at,
    previous_duration_minutes, previous_consultation_fee, previous_schedule_version,
    previous_reschedule_count, previous_patient_reschedule_count,
    new_appointment_date, new_start_at, new_end_at,
    new_duration_minutes, new_consultation_fee, new_schedule_version,
    new_reschedule_count, new_patient_reschedule_count,
    currency, timezone, reason_code, actor_id, actor_type, actor_role,
    mutation_idempotency_key, created_at
  ) values (
    v_updated_appt.clinic_id, v_updated_appt.id, 'consultation_started'::public.appointment_event_type, v_updated_appt.version,
    v_appt.status, v_updated_appt.status,
    v_appt.appointment_date, v_appt.start_at, v_appt.end_at,
    v_appt.appointment_duration_minutes, v_appt.consultation_fee, v_appt.schedule_version,
    v_appt.reschedule_count, v_appt.patient_reschedule_count,
    v_updated_appt.appointment_date, v_updated_appt.start_at, v_updated_appt.end_at,
    v_updated_appt.appointment_duration_minutes, v_updated_appt.consultation_fee, v_updated_appt.schedule_version,
    v_updated_appt.reschedule_count, v_updated_appt.patient_reschedule_count,
    v_updated_appt.currency, v_updated_appt.timezone, null, p_actor_user_id, 'clinic_staff', v_caller.role::text,
    p_idempotency_key, v_now
  ) returning id into v_event_id;

  insert into private.appointment_mutation_idempotency (
    clinic_id, appointment_id, actor_user_id, actor_type, operation_type,
    idempotency_key, request_hash, expected_version, resulting_version,
    appointment_event_id, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated_appt.id, p_actor_user_id, 'clinic_staff', 'start_consultation',
    p_idempotency_key, p_request_hash, p_expected_appointment_version, v_updated_appt.version,
    v_event_id, pg_catalog.jsonb_build_object(
      'appointment_id', v_updated_appt.id,
      'appointment_code', v_updated_appt.appointment_code,
      'status', v_updated_appt.status,
      'version', v_updated_appt.version,
      'visit_code', v_visit_code
    ),
    v_now
  );

  insert into public.patient_visits (
    clinic_id, appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id,
    visit_code, status, version, visit_date, timezone, started_at, created_by, updated_by
  ) values (
    p_clinic_id, v_updated_appt.id, v_updated_appt.patient_id, v_updated_appt.clinic_doctor_id,
    v_updated_appt.doctor_profile_id, v_updated_appt.doctor_user_id,
    v_visit_code, 'draft'::public.visit_status, 1, v_updated_appt.appointment_date,
    v_updated_appt.timezone, v_now, p_actor_user_id, p_actor_user_id
  ) returning * into v_visit;

  -- Store strictly minimal non-clinical response metadata in idempotency registry
  v_snapshot := pg_catalog.jsonb_build_object(
    'visit_id', v_visit.id,
    'visit_code', v_visit.visit_code,
    'visit_status', v_visit.status,
    'visit_version', v_visit.version,
    'appointment_id', v_updated_appt.id,
    'appointment_code', v_updated_appt.appointment_code,
    'appointment_status', v_updated_appt.status,
    'appointment_version', v_updated_appt.version,
    'visit_date', v_visit.visit_date,
    'started_at', v_visit.started_at
  );

  insert into private.visit_mutation_idempotency (
    clinic_id, visit_id, idempotency_key, operation_type, actor_user_id,
    expected_version, resulting_version, request_hash, response_snapshot, created_at
  ) values (
    p_clinic_id, v_visit.id, p_idempotency_key, 'start', p_actor_user_id,
    0, v_visit.version, p_request_hash, v_snapshot, v_now
  );

  -- Minimal non-clinical audit metadata
  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'visit.started', 'patient_visit', v_visit.id::text,
    pg_catalog.jsonb_build_object(
      'visit_code', v_visit.visit_code,
      'appointment_id', v_updated_appt.id,
      'appointment_code', v_updated_appt.appointment_code,
      'appointment_version', v_updated_appt.version,
      'patient_id', v_visit.patient_id,
      'clinic_doctor_id', v_visit.clinic_doctor_id,
      'actor_role', v_caller.role::text,
      'visit_date', v_visit.visit_date
    )
  );

  return private.rpc_success_response(
    'Consultation started cleanly.',
    v_snapshot || pg_catalog.jsonb_build_object('idempotent_replay', false, 'superseded_by_later_changes', false)
  );
exception
  when sqlstate '22023' or sqlstate '23514' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid consultation start parameters.'));
  when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
    return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Starting consultation conflicted with a concurrent update. Refresh and try again.');
end;
$function$;

revoke all on function private.execute_start_patient_visit(uuid, uuid, uuid, integer, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function private.start_patient_visit(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_appointment_version integer,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_rl record;
  v_hash text;
begin
  if p_clinic_id is null or p_appointment_id is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, appointment, and idempotency key are required.');
  end if;
  if p_expected_appointment_version is null or p_expected_appointment_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid appointment version is required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('visit_start', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many consultation start requests. Wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_visit_mutation_hash(
    v_user_id, 'start', p_clinic_id, p_appointment_id, p_expected_appointment_version, '{}'::jsonb
  );

  return private.execute_start_patient_visit(
    v_user_id, p_clinic_id, p_appointment_id, p_expected_appointment_version, p_idempotency_key, v_hash
  );
end;
$function$;

revoke all on function private.start_patient_visit(uuid, uuid, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.start_patient_visit(uuid, uuid, integer, uuid) to authenticated;

create or replace function public.start_patient_visit(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_appointment_version integer,
  p_idempotency_key uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.start_patient_visit(p_clinic_id, p_appointment_id, p_expected_appointment_version, p_idempotency_key);
$function$;

revoke all on function public.start_patient_visit(uuid, uuid, integer, uuid) from public, anon;
grant execute on function public.start_patient_visit(uuid, uuid, integer, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. update_patient_visit_draft
-- ---------------------------------------------------------------------------
create or replace function private.execute_update_patient_visit_draft(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_hash text,
  p_chief_complaints text,
  p_history_of_present_illness text,
  p_reported_medical_history text,
  p_reported_allergies text,
  p_confirmed_medical_history text,
  p_confirmed_allergies text,
  p_blood_group public.patient_blood_group,
  p_clinical_examination text,
  p_clinical_assessment text,
  p_treatment_plan text,
  p_follow_up_instructions text,
  p_recommended_follow_up_date date,
  p_diagnoses jsonb,
  p_prescription_general_instructions text,
  p_prescription_items jsonb,
  p_investigations jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_peek record;
  v_caller public.clinic_members;
  v_cd public.clinic_doctors;
  v_visit public.patient_visits;
  v_updated public.patient_visits;
  v_idem private.visit_mutation_idempotency;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_dx_arr jsonb := coalesce(p_diagnoses, '[]'::jsonb);
  v_rx_arr jsonb := coalesce(p_prescription_items, '[]'::jsonb);
  v_inv_arr jsonb := coalesce(p_investigations, '[]'::jsonb);
  v_dx_count integer := 0;
  v_rx_count integer := 0;
  v_inv_count integer := 0;
  v_primary_count integer := 0;
  v_elem jsonb;
  v_idx integer;
  v_draft_rx_id uuid;
  v_rx_instr text := private.clean_optional_clinical_text(p_prescription_general_instructions);
  v_snapshot jsonb;
  v_err text;
begin
  if jsonb_typeof(v_dx_arr) is distinct from 'array'
     or jsonb_typeof(v_rx_arr) is distinct from 'array'
     or jsonb_typeof(v_inv_arr) is distinct from 'array' then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Diagnoses, prescriptions, and investigations must be JSON arrays.');
  end if;

  v_dx_count := jsonb_array_length(v_dx_arr);
  v_rx_count := jsonb_array_length(v_rx_arr);
  v_inv_count := jsonb_array_length(v_inv_arr);

  if v_dx_count > 50 or v_rx_count > 50 or v_inv_count > 50 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'At most 50 items are supported per clinical section.');
  end if;

  -- Rank 1: clinics FOR SHARE
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  -- Rank 2: clinic_settings FOR SHARE
  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;

  select pv.patient_id, pv.clinic_doctor_id, pv.appointment_id, pv.doctor_user_id, cd.clinic_member_id as doc_member_id
  into v_peek
  from public.patient_visits pv
  join public.clinic_doctors cd on cd.clinic_id = pv.clinic_id and cd.id = pv.clinic_doctor_id
  where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;

  -- Rank 3: clinic_members ascending FOR SHARE
  select * into v_caller from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = p_actor_user_id;
  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Active treating practitioner access is required.');
  end if;

  perform cm.id from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.id in (v_caller.id, coalesce(v_peek.doc_member_id, v_caller.id))
  order by cm.id asc for share;

  select * into v_caller from public.clinic_members cm where cm.id = v_caller.id;
  if v_caller.status is distinct from 'active'::public.clinic_member_status
     or v_caller.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active practicing doctors or practicing clinic owners can edit consultation drafts.');
  end if;

  -- Rank 4: Visit mutation idempotency advisory lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('visit_mut_idempotency:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select * into v_idem
  from private.visit_mutation_idempotency vmi
  where vmi.clinic_id = p_clinic_id and vmi.idempotency_key = p_idempotency_key;

  if found then
    if not private.is_active_clinic_practitioner(p_clinic_id, p_actor_user_id) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Active practitioner association is required.');
    end if;
    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.operation_type is distinct from 'draft_save'
       or v_idem.visit_id is distinct from p_visit_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This draft save request key conflicts with another operation.');
    end if;

    select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;
    if not found or v_visit.doctor_user_id is distinct from p_actor_user_id then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Not authorized to access this visit draft.');
    end if;

    return private.rpc_success_response(
      'Consultation draft already saved; returning current version.',
      pg_catalog.jsonb_build_object(
        'visit_id', v_visit.id,
        'visit_code', v_visit.visit_code,
        'visit_status', v_visit.status,
        'visit_version', v_visit.version,
        'updated_at', v_visit.updated_at,
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_visit.version > v_idem.resulting_version)
      )
    );
  end if;

  if v_peek.clinic_doctor_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Consultation visit was not found.');
  end if;

  -- Rank 5: clinic_doctors FOR SHARE
  select * into v_cd from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = v_peek.clinic_doctor_id for share;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_cd.user_id is distinct from p_actor_user_id
     or v_cd.clinic_member_id is distinct from v_caller.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the active treating practitioner can edit this consultation draft.');
  end if;

  -- Rank 6: patients FOR SHARE (allow completing/saving already-started draft if patient subsequently archived)
  perform pt.id from public.patients pt where pt.clinic_id = p_clinic_id and pt.id = v_peek.patient_id for share;

  -- Rank 7: appointments FOR SHARE
  perform a.id from public.appointments a where a.clinic_id = p_clinic_id and a.id = v_peek.appointment_id and a.status = 'in_progress'::public.appointment_status for share;

  -- Rank 8: patient_visits FOR UPDATE
  select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = p_visit_id for update;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Consultation visit was not found.');
  end if;
  if v_visit.doctor_user_id is distinct from p_actor_user_id or v_visit.clinic_doctor_id is distinct from v_cd.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the assigned treating practitioner can edit this consultation.');
  end if;
  if v_visit.status is distinct from 'draft'::public.visit_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'This consultation is finalized and can no longer be edited. Add a clinical amendment instead.');
  end if;
  if v_visit.version is distinct from p_expected_version then
    return private.rpc_error_response_with_data(
      409,
      'STALE_WRITE',
      'This draft was updated elsewhere. Reload the latest saved draft before saving your changes.',
      pg_catalog.jsonb_build_object('current_version', v_visit.version)
    );
  end if;

  -- Update core narrative fields + bump visit version
  update public.patient_visits pv
  set
    chief_complaints = private.clean_optional_clinical_text(p_chief_complaints),
    history_of_present_illness = private.clean_optional_clinical_text(p_history_of_present_illness),
    reported_medical_history = private.clean_optional_clinical_text(p_reported_medical_history),
    reported_allergies = private.clean_optional_clinical_text(p_reported_allergies),
    confirmed_medical_history = private.clean_optional_clinical_text(p_confirmed_medical_history),
    confirmed_allergies = private.clean_optional_clinical_text(p_confirmed_allergies),
    blood_group = p_blood_group,
    clinical_examination = private.clean_optional_clinical_text(p_clinical_examination),
    clinical_assessment = private.clean_optional_clinical_text(p_clinical_assessment),
    treatment_plan = private.clean_optional_clinical_text(p_treatment_plan),
    follow_up_instructions = private.clean_optional_clinical_text(p_follow_up_instructions),
    recommended_follow_up_date = p_recommended_follow_up_date,
    version = v_visit.version + 1,
    updated_by = p_actor_user_id
  where pv.clinic_id = p_clinic_id and pv.id = p_visit_id
  returning * into v_updated;

  -- Replace structured diagnoses atomically
  delete from public.visit_diagnoses vd where vd.clinic_id = p_clinic_id and vd.visit_id = p_visit_id;
  v_idx := 0;
  for v_elem in select * from pg_catalog.jsonb_array_elements(v_dx_arr) loop
    v_idx := v_idx + 1;
    if coalesce(v_elem ->> 'diagnosis_type', '') = 'primary' then
      v_primary_count := v_primary_count + 1;
      if v_primary_count > 1 then
        raise exception 'Only one primary diagnosis can be recorded per visit' using errcode = '22023';
      end if;
    end if;
    insert into public.visit_diagnoses (
      clinic_id, visit_id, diagnosis_type, certainty, diagnosis_text, clinical_notes, sort_order, created_by
    ) values (
      p_clinic_id,
      p_visit_id,
      (v_elem ->> 'diagnosis_type')::public.diagnosis_type,
      coalesce(nullif(v_elem ->> 'certainty', ''), 'provisional')::public.diagnosis_certainty,
      pg_catalog.btrim(coalesce(v_elem ->> 'diagnosis_text', '')),
      private.clean_optional_clinical_text(v_elem ->> 'clinical_notes'),
      v_idx,
      p_actor_user_id
    );
  end loop;

  -- Replace draft prescription atomically (keep 0 RX-* numbers burned while draft!)
  select vp.id into v_draft_rx_id
  from public.visit_prescriptions vp
  where vp.clinic_id = p_clinic_id and vp.visit_id = p_visit_id and vp.status = 'draft'::public.prescription_status
  for update;

  if v_rx_count = 0 and v_rx_instr is null then
    if v_draft_rx_id is not null then
      delete from public.prescription_items pi where pi.clinic_id = p_clinic_id and pi.prescription_id = v_draft_rx_id;
      delete from public.visit_prescriptions vp where vp.clinic_id = p_clinic_id and vp.id = v_draft_rx_id;
    end if;
  else
    if v_draft_rx_id is null then
      insert into public.visit_prescriptions (
        clinic_id, visit_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id,
        status, general_instructions, created_by
      ) values (
        p_clinic_id, p_visit_id, v_updated.patient_id, v_updated.clinic_doctor_id,
        v_updated.doctor_profile_id, v_updated.doctor_user_id,
        'draft'::public.prescription_status, v_rx_instr, p_actor_user_id
      ) returning id into v_draft_rx_id;
    else
      update public.visit_prescriptions vp
      set general_instructions = v_rx_instr
      where vp.clinic_id = p_clinic_id and vp.id = v_draft_rx_id;
      delete from public.prescription_items pi where pi.clinic_id = p_clinic_id and pi.prescription_id = v_draft_rx_id;
    end if;

    v_idx := 0;
    for v_elem in select * from pg_catalog.jsonb_array_elements(v_rx_arr) loop
      v_idx := v_idx + 1;
      insert into public.prescription_items (
        clinic_id, prescription_id, sort_order, medicine_name, strength, dosage, route,
        frequency, duration_text, duration_days, quantity_text, special_instructions
      ) values (
        p_clinic_id,
        v_draft_rx_id,
        v_idx,
        pg_catalog.btrim(coalesce(v_elem ->> 'medicine_name', '')),
        private.clean_optional_clinical_text(v_elem ->> 'strength'),
        pg_catalog.btrim(coalesce(v_elem ->> 'dosage', '')),
        lower(pg_catalog.btrim(coalesce(v_elem ->> 'route', ''))),
        pg_catalog.btrim(coalesce(v_elem ->> 'frequency', '')),
        pg_catalog.btrim(coalesce(v_elem ->> 'duration_text', '')),
        case when coalesce(v_elem ->> 'duration_days', '') ~ '^\d+$' then (v_elem ->> 'duration_days')::integer else null end,
        private.clean_optional_clinical_text(v_elem ->> 'quantity_text'),
        private.clean_optional_clinical_text(v_elem ->> 'special_instructions')
      );
    end loop;
  end if;

  -- Replace investigations atomically
  delete from public.visit_investigations vi where vi.clinic_id = p_clinic_id and vi.visit_id = p_visit_id;
  v_idx := 0;
  for v_elem in select * from pg_catalog.jsonb_array_elements(v_inv_arr) loop
    v_idx := v_idx + 1;
    insert into public.visit_investigations (
      clinic_id, visit_id, sort_order, category, test_name, clinical_indication, urgency, special_instructions, created_by
    ) values (
      p_clinic_id,
      p_visit_id,
      v_idx,
      (v_elem ->> 'category')::public.investigation_category,
      pg_catalog.btrim(coalesce(v_elem ->> 'test_name', '')),
      private.clean_optional_clinical_text(v_elem ->> 'clinical_indication'),
      coalesce(nullif(v_elem ->> 'urgency', ''), 'routine')::public.investigation_urgency,
      private.clean_optional_clinical_text(v_elem ->> 'special_instructions'),
      p_actor_user_id
    );
  end loop;

  v_snapshot := pg_catalog.jsonb_build_object(
    'visit_id', v_updated.id,
    'visit_code', v_updated.visit_code,
    'visit_status', v_updated.status,
    'visit_version', v_updated.version,
    'diagnoses_count', v_dx_count,
    'prescription_items_count', v_rx_count,
    'investigations_count', v_inv_count,
    'updated_at', v_updated.updated_at
  );

  insert into private.visit_mutation_idempotency (
    clinic_id, visit_id, idempotency_key, operation_type, actor_user_id,
    expected_version, resulting_version, request_hash, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated.id, p_idempotency_key, 'draft_save', p_actor_user_id,
    p_expected_version, v_updated.version, p_request_hash, v_snapshot, v_now
  );

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'visit.draft_saved', 'patient_visit', v_updated.id::text,
    pg_catalog.jsonb_build_object(
      'visit_code', v_updated.visit_code,
      'visit_version', v_updated.version,
      'patient_id', v_updated.patient_id,
      'diagnoses_count', v_dx_count,
      'prescription_items_count', v_rx_count,
      'investigations_count', v_inv_count,
      'actor_role', v_caller.role::text
    )
  );

  return private.rpc_success_response(
    'Consultation draft saved.',
    v_snapshot || pg_catalog.jsonb_build_object('idempotent_replay', false, 'superseded_by_later_changes', false)
  );
exception
  when sqlstate '22023' or sqlstate '22P02' or sqlstate '23514' or sqlstate '23502' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid clinical draft input.'));
  when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
    return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Draft save conflicted with a concurrent update. Reload and try again.');
end;
$function$;

revoke all on function private.execute_update_patient_visit_draft(
  uuid, uuid, uuid, integer, uuid, text, text, text, text, text, text, text,
  public.patient_blood_group, text, text, text, text, date, jsonb, text, jsonb, jsonb
) from public, anon, authenticated, service_role;

create or replace function private.update_patient_visit_draft(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_chief_complaints text default null,
  p_history_of_present_illness text default null,
  p_reported_medical_history text default null,
  p_reported_allergies text default null,
  p_confirmed_medical_history text default null,
  p_confirmed_allergies text default null,
  p_blood_group public.patient_blood_group default null,
  p_clinical_examination text default null,
  p_clinical_assessment text default null,
  p_treatment_plan text default null,
  p_follow_up_instructions text default null,
  p_recommended_follow_up_date date default null,
  p_diagnoses jsonb default '[]'::jsonb,
  p_prescription_general_instructions text default null,
  p_prescription_items jsonb default '[]'::jsonb,
  p_investigations jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_rl record;
  v_hash text;
begin
  if p_clinic_id is null or p_visit_id is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, visit, and idempotency key are required.');
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid draft version is required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('visit_draft_write', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many draft save requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_visit_mutation_hash(
    v_user_id, 'draft_save', p_clinic_id, p_visit_id, p_expected_version,
    pg_catalog.jsonb_build_object(
      'chief_complaints', private.clean_optional_clinical_text(p_chief_complaints),
      'hpi', private.clean_optional_clinical_text(p_history_of_present_illness),
      'rmh', private.clean_optional_clinical_text(p_reported_medical_history),
      'ra', private.clean_optional_clinical_text(p_reported_allergies),
      'cmh', private.clean_optional_clinical_text(p_confirmed_medical_history),
      'ca', private.clean_optional_clinical_text(p_confirmed_allergies),
      'bg', p_blood_group::text,
      'exam', private.clean_optional_clinical_text(p_clinical_examination),
      'assess', private.clean_optional_clinical_text(p_clinical_assessment),
      'plan', private.clean_optional_clinical_text(p_treatment_plan),
      'fu', private.clean_optional_clinical_text(p_follow_up_instructions),
      'fud', p_recommended_follow_up_date::text,
      'dx', coalesce(p_diagnoses, '[]'::jsonb),
      'rx_instr', private.clean_optional_clinical_text(p_prescription_general_instructions),
      'rx', coalesce(p_prescription_items, '[]'::jsonb),
      'inv', coalesce(p_investigations, '[]'::jsonb)
    )
  );

  return private.execute_update_patient_visit_draft(
    v_user_id, p_clinic_id, p_visit_id, p_expected_version, p_idempotency_key, v_hash,
    p_chief_complaints, p_history_of_present_illness, p_reported_medical_history, p_reported_allergies,
    p_confirmed_medical_history, p_confirmed_allergies, p_blood_group, p_clinical_examination,
    p_clinical_assessment, p_treatment_plan, p_follow_up_instructions, p_recommended_follow_up_date,
    p_diagnoses, p_prescription_general_instructions, p_prescription_items, p_investigations
  );
end;
$function$;

revoke all on function private.update_patient_visit_draft(
  uuid, uuid, integer, uuid, text, text, text, text, text, text,
  public.patient_blood_group, text, text, text, text, date, jsonb, text, jsonb, jsonb
) from public, anon, authenticated, service_role;
grant execute on function private.update_patient_visit_draft(
  uuid, uuid, integer, uuid, text, text, text, text, text, text,
  public.patient_blood_group, text, text, text, text, date, jsonb, text, jsonb, jsonb
) to authenticated;

create or replace function public.update_patient_visit_draft(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_chief_complaints text default null,
  p_history_of_present_illness text default null,
  p_reported_medical_history text default null,
  p_reported_allergies text default null,
  p_confirmed_medical_history text default null,
  p_confirmed_allergies text default null,
  p_blood_group public.patient_blood_group default null,
  p_clinical_examination text default null,
  p_clinical_assessment text default null,
  p_treatment_plan text default null,
  p_follow_up_instructions text default null,
  p_recommended_follow_up_date date default null,
  p_diagnoses jsonb default '[]'::jsonb,
  p_prescription_general_instructions text default null,
  p_prescription_items jsonb default '[]'::jsonb,
  p_investigations jsonb default '[]'::jsonb
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.update_patient_visit_draft(
    p_clinic_id, p_visit_id, p_expected_version, p_idempotency_key,
    p_chief_complaints, p_history_of_present_illness, p_reported_medical_history, p_reported_allergies,
    p_confirmed_medical_history, p_confirmed_allergies, p_blood_group, p_clinical_examination,
    p_clinical_assessment, p_treatment_plan, p_follow_up_instructions, p_recommended_follow_up_date,
    p_diagnoses, p_prescription_general_instructions, p_prescription_items, p_investigations
  );
$function$;

revoke all on function public.update_patient_visit_draft(
  uuid, uuid, integer, uuid, text, text, text, text, text, text,
  public.patient_blood_group, text, text, text, text, date, jsonb, text, jsonb, jsonb
) from public, anon;
grant execute on function public.update_patient_visit_draft(
  uuid, uuid, integer, uuid, text, text, text, text, text, text,
  public.patient_blood_group, text, text, text, text, date, jsonb, text, jsonb, jsonb
) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. save_visit_vitals (Doctor / Practicing Owner Only — Receptionist OFF in Phase 3.7)
-- ---------------------------------------------------------------------------
create or replace function private.execute_save_visit_vitals(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_hash text,
  p_mode text,
  p_bp_systolic_mmhg smallint,
  p_bp_diastolic_mmhg smallint,
  p_pulse_bpm smallint,
  p_respiratory_rate smallint,
  p_temperature_c numeric,
  p_spo2_pct smallint,
  p_weight_kg numeric,
  p_height_cm numeric,
  p_notes text,
  p_void_vital_id uuid,
  p_void_reason text
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_clinic public.clinics;
  v_peek record;
  v_caller public.clinic_members;
  v_cd public.clinic_doctors;
  v_visit public.patient_visits;
  v_updated_visit public.patient_visits;
  v_idem private.visit_mutation_idempotency;
  v_vital public.visit_vitals;
  v_bmi numeric(5,2) := null;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_snapshot jsonb;
  v_err text;
begin
  -- Rank 1: clinics FOR SHARE
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  -- Rank 2: clinic_settings FOR SHARE
  perform cs.clinic_id from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;

  select pv.patient_id, pv.clinic_doctor_id, pv.appointment_id, cd.clinic_member_id as doc_member_id
  into v_peek
  from public.patient_visits pv
  join public.clinic_doctors cd on cd.clinic_id = pv.clinic_id and cd.id = pv.clinic_doctor_id
  where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;

  -- Rank 3: clinic_members ascending FOR SHARE
  select * into v_caller from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = p_actor_user_id;
  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Active treating practitioner access is required.');
  end if;

  perform cm.id from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.id in (v_caller.id, coalesce(v_peek.doc_member_id, v_caller.id))
  order by cm.id asc for share;

  select * into v_caller from public.clinic_members cm where cm.id = v_caller.id;
  if v_caller.status is distinct from 'active'::public.clinic_member_status
     or v_caller.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Vital signs recording is restricted to active practicing practitioners.');
  end if;

  -- Rank 4: advisory idempotency lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('visit_mut_idempotency:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select * into v_idem from private.visit_mutation_idempotency vmi
  where vmi.clinic_id = p_clinic_id and vmi.idempotency_key = p_idempotency_key;

  if found then
    if not private.is_active_clinic_practitioner(p_clinic_id, p_actor_user_id) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Active practitioner association is required.');
    end if;
    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.operation_type is distinct from 'vitals_save'
       or v_idem.visit_id is distinct from p_visit_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This vitals request key conflicts with another operation.');
    end if;

    select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;
    if not found or v_visit.doctor_user_id is distinct from p_actor_user_id then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Not authorized to access this visit.');
    end if;

    return private.rpc_success_response(
      'Vitals update already applied.',
      pg_catalog.jsonb_build_object(
        'visit_id', v_visit.id,
        'visit_code', v_visit.visit_code,
        'visit_status', v_visit.status,
        'visit_version', v_visit.version,
        'vital_id', v_idem.response_snapshot ->> 'vital_id',
        'mode', v_idem.response_snapshot ->> 'mode',
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_visit.version > v_idem.resulting_version)
      )
    );
  end if;

  if v_peek.clinic_doctor_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Consultation visit was not found.');
  end if;

  -- Rank 5: clinic_doctors FOR SHARE
  select * into v_cd from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = v_peek.clinic_doctor_id for share;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_cd.user_id is distinct from p_actor_user_id
     or v_cd.clinic_member_id is distinct from v_caller.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the assigned active practitioner can record or void vitals for this visit.');
  end if;

  -- Rank 6: patients FOR SHARE
  perform pt.id from public.patients pt where pt.clinic_id = p_clinic_id and pt.id = v_peek.patient_id for share;

  -- Rank 7: appointments FOR SHARE
  perform a.id from public.appointments a where a.clinic_id = p_clinic_id and a.id = v_peek.appointment_id and a.status = 'in_progress'::public.appointment_status for share;

  -- Rank 8: patient_visits FOR UPDATE
  select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = p_visit_id for update;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Consultation visit was not found.');
  end if;
  if v_visit.doctor_user_id is distinct from p_actor_user_id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the assigned treating practitioner can update visit vitals.');
  end if;
  if v_visit.status is distinct from 'draft'::public.visit_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Vitals cannot be modified after consultation finalization.');
  end if;
  if v_visit.version is distinct from p_expected_version then
    return private.rpc_error_response_with_data(
      409,
      'STALE_WRITE',
      'Consultation changed since loaded. Reload before updating vitals.',
      pg_catalog.jsonb_build_object('current_version', v_visit.version)
    );
  end if;

  if p_mode = 'record' then
    if p_weight_kg is not null and p_height_cm is not null and p_height_cm > 0 then
      v_bmi := pg_catalog.round((p_weight_kg / pg_catalog.power(p_height_cm / 100.0, 2))::numeric, 2);
      if v_bmi < 5.00 or v_bmi > 150.00 then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Calculated BMI falls outside plausible clinical bounds (5–150 kg/m²). Check weight/height.');
      end if;
    end if;

    insert into public.visit_vitals (
      clinic_id, visit_id, recorded_at, recorded_by,
      bp_systolic_mmhg, bp_diastolic_mmhg, pulse_bpm, respiratory_rate,
      temperature_c, spo2_pct, weight_kg, height_cm, bmi_kg_m2, notes
    ) values (
      p_clinic_id, p_visit_id, v_now, p_actor_user_id,
      p_bp_systolic_mmhg, p_bp_diastolic_mmhg, p_pulse_bpm, p_respiratory_rate,
      pg_catalog.round(p_temperature_c, 1), p_spo2_pct,
      pg_catalog.round(p_weight_kg, 2), pg_catalog.round(p_height_cm, 1),
      v_bmi, private.clean_optional_clinical_text(p_notes)
    ) returning * into v_vital;
  elsif p_mode = 'void' then
    if p_void_vital_id is null or private.clean_optional_clinical_text(p_void_reason) is null then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Vital identifier and void reason are required.');
    end if;

    update public.visit_vitals vv
    set
      is_voided = true,
      void_reason = pg_catalog.btrim(p_void_reason),
      voided_by = p_actor_user_id,
      voided_at = v_now
    where vv.clinic_id = p_clinic_id and vv.visit_id = p_visit_id and vv.id = p_void_vital_id and vv.is_voided = false
    returning * into v_vital;

    if not found then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Active vital observation was not found to void.');
    end if;
  else
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Invalid vitals operation mode.');
  end if;

  update public.patient_visits pv
  set
    version = v_visit.version + 1,
    updated_by = p_actor_user_id
  where pv.clinic_id = p_clinic_id and pv.id = p_visit_id
  returning * into v_updated_visit;

  v_snapshot := pg_catalog.jsonb_build_object(
    'visit_id', v_updated_visit.id,
    'visit_code', v_updated_visit.visit_code,
    'visit_status', v_updated_visit.status,
    'visit_version', v_updated_visit.version,
    'vital_id', v_vital.id,
    'mode', p_mode,
    'recorded_at', v_vital.recorded_at
  );

  insert into private.visit_mutation_idempotency (
    clinic_id, visit_id, idempotency_key, operation_type, actor_user_id,
    expected_version, resulting_version, request_hash, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated_visit.id, p_idempotency_key, 'vitals_save', p_actor_user_id,
    p_expected_version, v_updated_visit.version, p_request_hash, v_snapshot, v_now
  );

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id,
    case when p_mode = 'void' then 'visit.vitals_voided' else 'visit.vitals_saved' end,
    'patient_visit', v_updated_visit.id::text,
    pg_catalog.jsonb_build_object(
      'visit_code', v_updated_visit.visit_code,
      'visit_version', v_updated_visit.version,
      'vital_id', v_vital.id,
      'actor_role', v_caller.role::text
    )
  );

  return private.rpc_success_response(
    case when p_mode = 'void' then 'Vital observation voided.' else 'Vital signs recorded.' end,
    v_snapshot || pg_catalog.jsonb_build_object('idempotent_replay', false, 'superseded_by_later_changes', false)
  );
exception
  when sqlstate '22023' or sqlstate '23514' or sqlstate '22003' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid vital signs measurement.'));
  when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
    return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Vitals update conflicted with a concurrent save. Reload and try again.');
end;
$function$;

revoke all on function private.execute_save_visit_vitals(
  uuid, uuid, uuid, integer, uuid, text, text, smallint, smallint, smallint, smallint,
  numeric, smallint, numeric, numeric, text, uuid, text
) from public, anon, authenticated, service_role;

create or replace function private.save_visit_vitals(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_mode text default 'record',
  p_bp_systolic_mmhg smallint default null,
  p_bp_diastolic_mmhg smallint default null,
  p_pulse_bpm smallint default null,
  p_respiratory_rate smallint default null,
  p_temperature_c numeric default null,
  p_spo2_pct smallint default null,
  p_weight_kg numeric default null,
  p_height_cm numeric default null,
  p_notes text default null,
  p_void_vital_id uuid default null,
  p_void_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_rl record;
  v_mode text := lower(pg_catalog.btrim(coalesce(p_mode, 'record')));
  v_hash text;
begin
  if p_clinic_id is null or p_visit_id is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, visit, and idempotency key are required.');
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid draft version is required.');
  end if;
  if v_mode not in ('record', 'void') then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Invalid vitals operation mode.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('visit_vitals_write', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many vitals updates. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_visit_mutation_hash(
    v_user_id, 'vitals_save', p_clinic_id, p_visit_id, p_expected_version,
    pg_catalog.jsonb_build_object(
      'mode', v_mode,
      'sys', p_bp_systolic_mmhg,
      'dia', p_bp_diastolic_mmhg,
      'pulse', p_pulse_bpm,
      'rr', p_respiratory_rate,
      'temp', p_temperature_c,
      'spo2', p_spo2_pct,
      'wt', p_weight_kg,
      'ht', p_height_cm,
      'notes', private.clean_optional_clinical_text(p_notes),
      'void_id', p_void_vital_id::text,
      'void_reason', private.clean_optional_clinical_text(p_void_reason)
    )
  );

  return private.execute_save_visit_vitals(
    v_user_id, p_clinic_id, p_visit_id, p_expected_version, p_idempotency_key, v_hash, v_mode,
    p_bp_systolic_mmhg, p_bp_diastolic_mmhg, p_pulse_bpm, p_respiratory_rate,
    p_temperature_c, p_spo2_pct, p_weight_kg, p_height_cm, p_notes, p_void_vital_id, p_void_reason
  );
end;
$function$;

revoke all on function private.save_visit_vitals(
  uuid, uuid, integer, uuid, text, smallint, smallint, smallint, smallint,
  numeric, smallint, numeric, numeric, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function private.save_visit_vitals(
  uuid, uuid, integer, uuid, text, smallint, smallint, smallint, smallint,
  numeric, smallint, numeric, numeric, text, uuid, text
) to authenticated;

create or replace function public.save_visit_vitals(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_mode text default 'record',
  p_bp_systolic_mmhg smallint default null,
  p_bp_diastolic_mmhg smallint default null,
  p_pulse_bpm smallint default null,
  p_respiratory_rate smallint default null,
  p_temperature_c numeric default null,
  p_spo2_pct smallint default null,
  p_weight_kg numeric default null,
  p_height_cm numeric default null,
  p_notes text default null,
  p_void_vital_id uuid default null,
  p_void_reason text default null
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.save_visit_vitals(
    p_clinic_id, p_visit_id, p_expected_version, p_idempotency_key, p_mode,
    p_bp_systolic_mmhg, p_bp_diastolic_mmhg, p_pulse_bpm, p_respiratory_rate,
    p_temperature_c, p_spo2_pct, p_weight_kg, p_height_cm, p_notes, p_void_vital_id, p_void_reason
  );
$function$;

revoke all on function public.save_visit_vitals(
  uuid, uuid, integer, uuid, text, smallint, smallint, smallint, smallint,
  numeric, smallint, numeric, numeric, text, uuid, text
) from public, anon;
grant execute on function public.save_visit_vitals(
  uuid, uuid, integer, uuid, text, smallint, smallint, smallint, smallint,
  numeric, smallint, numeric, numeric, text, uuid, text
) to authenticated;
