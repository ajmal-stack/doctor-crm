-- Phase 4.1 Part 1d — Synchronize Booking, Cancellation, Reschedule, Clinical Start/Finalize, and Portal Reads

-- 1. execute_start_patient_visit: shared Rank 4a/4b locks + scheduled|checked_in -> in_progress + waiting|called|skipped -> in_consultation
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
  v_cq public.clinic_queues;
  v_token public.queue_tokens;
  v_updated_token public.queue_tokens;
  v_new_seq bigint;
  v_new_snapshot bigint;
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

  -- Peek immutable appointment/queue identifiers without locking queue_tokens prematurely
  select
    a.patient_id,
    a.clinic_doctor_id,
    a.doctor_profile_id,
    a.doctor_user_id,
    cd.clinic_member_id as doc_member_id,
    cq.id as queue_id
  into v_peek
  from public.appointments a
  left join public.clinic_doctors cd
    on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  left join public.clinic_queues cq
    on cq.clinic_id = a.clinic_id and cq.clinic_doctor_id = a.clinic_doctor_id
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

  -- Rank 4a: Shared cross-ledger idempotency advisory lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clinic_mut_idem:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select * into v_idem
  from private.visit_mutation_idempotency vmi
  where vmi.clinic_id = p_clinic_id and vmi.idempotency_key = p_idempotency_key;

  if found then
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

  if not private.assert_no_cross_ledger_idempotency_conflict(p_clinic_id, p_idempotency_key, 'visit_mutation', true) then
    return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This consultation start request key was already used by another clinic operation.');
  end if;

  if v_peek.clinic_doctor_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Appointment was not found.');
  end if;

  -- Rank 4b: Serialize queue dispatch/start via immutable clinic_doctor -> queue_id
  if v_peek.queue_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('queue_dispatch:' || p_clinic_id::text),
      pg_catalog.hashtext(v_peek.queue_id::text)
    );
  end if;

  -- Rank 5: clinic_doctors & doctor_profiles FOR SHARE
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

  select * into v_existing_visit
  from public.patient_visits pv
  where pv.clinic_id = p_clinic_id and pv.appointment_id = p_appointment_id;
  if found then
    return private.rpc_error_response(409, 'INVALID_STATE', 'A consultation record already exists for this appointment.');
  end if;

  if v_appt.status not in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status) then
    return private.rpc_error_response(409, 'INVALID_STATE', pg_catalog.format('Cannot start consultation while appointment status is %s.', v_appt.status));
  end if;

  if v_appt.version is distinct from p_expected_appointment_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Appointment details changed since loaded. Refresh and try again.');
  end if;

  if v_appt.appointment_date is distinct from v_clinic_today then
    return private.rpc_error_response(
      409,
      'INVALID_STATE',
      pg_catalog.format('Consultations can only be started on the appointment''s scheduled clinic date (%s). Today is %s.', v_appt.appointment_date, v_clinic_today)
    );
  end if;

  -- Rank 8b -> 8c: Post-appointment-lock queue_tokens synchronization (never relies on unlocked pre-lock lookup)
  if v_peek.queue_id is not null then
    select * into v_cq
    from public.clinic_queues cq
    where cq.clinic_id = p_clinic_id and cq.id = v_peek.queue_id
    for update;
  end if;

  select * into v_token
  from public.queue_tokens qt
  where qt.clinic_id = p_clinic_id
    and qt.appointment_id = v_appt.id
    and qt.status <> 'cancelled'::public.queue_token_status
  for update;

  if v_appt.status = 'checked_in'::public.appointment_status then
    if v_token.id is null
       or v_token.status not in ('waiting'::public.queue_token_status, 'called'::public.queue_token_status, 'skipped'::public.queue_token_status) then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Checked-in appointment requires an active waiting queue token before starting consultation.');
    end if;
    if v_cq.id is null then
      select * into v_cq
      from public.clinic_queues cq
      where cq.clinic_id = p_clinic_id and cq.id = v_token.queue_id
      for update;
    end if;
  elsif v_token.id is not null then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Appointment has an inconsistent non-cancelled queue token.');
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

  if v_token.id is not null then
    v_new_seq := v_cq.token_event_seq + 1;
    v_new_snapshot := v_cq.snapshot_version + 1;

    update public.clinic_queues cq
    set
      token_event_seq = v_new_seq,
      snapshot_version = v_new_snapshot,
      updated_by = p_actor_user_id
    where cq.clinic_id = p_clinic_id and cq.id = v_cq.id;

    update public.queue_tokens qt
    set
      status = 'in_consultation'::public.queue_token_status,
      visit_id = v_visit.id,
      consultation_started_at = v_now,
      version = v_token.version + 1,
      updated_by = p_actor_user_id
    where qt.clinic_id = p_clinic_id and qt.id = v_token.id
    returning * into v_updated_token;

    insert into public.queue_events (
      clinic_id, queue_id, queue_token_id, queue_date,
      queue_seq, queue_snapshot_version, token_number, token_display,
      event_type, token_version,
      previous_status, new_status,
      previous_priority_tier, new_priority_tier,
      previous_effective_waiting_at, new_effective_waiting_at,
      priority_reason, actor_id, actor_role, mutation_idempotency_key,
      authority_epoch, origin_device_id, created_at
    ) values (
      p_clinic_id, v_updated_token.queue_id, v_updated_token.id, v_updated_token.queue_date,
      v_new_seq, v_new_snapshot, v_updated_token.token_number, v_updated_token.token_display,
      'consultation_started'::public.queue_event_type, v_updated_token.version,
      v_token.status, v_updated_token.status,
      v_token.priority_tier, v_updated_token.priority_tier,
      v_token.effective_waiting_at, v_updated_token.effective_waiting_at,
      v_updated_token.priority_reason, p_actor_user_id, v_caller.role::text, p_idempotency_key,
      v_updated_token.authority_epoch, v_updated_token.origin_device_id, v_now
    );
  end if;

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
    'started_at', v_visit.started_at,
    'queue_token_id', v_updated_token.id,
    'token_display', v_updated_token.token_display
  );

  insert into private.visit_mutation_idempotency (
    clinic_id, visit_id, idempotency_key, operation_type, actor_user_id,
    expected_version, resulting_version, request_hash, response_snapshot, created_at
  ) values (
    p_clinic_id, v_visit.id, p_idempotency_key, 'start', p_actor_user_id,
    0, v_visit.version, p_request_hash, v_snapshot, v_now
  );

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
      'visit_date', v_visit.visit_date,
      'queue_token_id', v_updated_token.id,
      'token_display', v_updated_token.token_display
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

-- 2. execute_finalize_patient_visit: completes linked in_consultation queue token atomically
create or replace function private.execute_finalize_patient_visit(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_visit_version integer,
  p_expected_appointment_version integer,
  p_confirm_finalize boolean,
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
  v_peek record;
  v_caller public.clinic_members;
  v_cd public.clinic_doctors;
  v_dp public.doctor_profiles;
  v_appt public.appointments;
  v_updated_appt public.appointments;
  v_visit public.patient_visits;
  v_updated_visit public.patient_visits;
  v_idem private.visit_mutation_idempotency;
  v_draft_rx public.visit_prescriptions;
  v_rx_items_count integer := 0;
  v_dx_count integer := 0;
  v_vitals_count integer := 0;
  v_inv_count integer := 0;
  v_rx_code text := null;
  v_issued_rx_id uuid := null;
  v_clinic_addr text;
  v_reg_snapshot text;
  v_event_id uuid;
  v_cq public.clinic_queues;
  v_token public.queue_tokens;
  v_updated_token public.queue_tokens;
  v_new_seq bigint;
  v_new_snapshot bigint;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_snapshot jsonb;
  v_err text;
begin
  if p_confirm_finalize is distinct from true then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Explicit confirmation is required before finalizing a clinical consultation.');
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;

  select
    pv.patient_id,
    pv.clinic_doctor_id,
    pv.appointment_id,
    cd.clinic_member_id as doc_member_id,
    cq.id as queue_id
  into v_peek
  from public.patient_visits pv
  join public.clinic_doctors cd on cd.clinic_id = pv.clinic_id and cd.id = pv.clinic_doctor_id
  left join public.clinic_queues cq on cq.clinic_id = pv.clinic_id and cq.clinic_doctor_id = pv.clinic_doctor_id
  where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;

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
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active practicing doctors or practicing owners can finalize consultations.');
  end if;

  -- Rank 4a: Shared cross-ledger advisory lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clinic_mut_idem:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select * into v_idem from private.visit_mutation_idempotency vmi
  where vmi.clinic_id = p_clinic_id and vmi.idempotency_key = p_idempotency_key;

  if found then
    if not private.is_active_clinic_practitioner(p_clinic_id, p_actor_user_id) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Active practitioner association is required.');
    end if;
    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.operation_type is distinct from 'finalize'
       or v_idem.visit_id is distinct from p_visit_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This finalization request key conflicts with another operation.');
    end if;

    select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;
    select * into v_appt from public.appointments a where a.clinic_id = p_clinic_id and a.id = v_visit.appointment_id;
    if not found or v_visit.id is null or v_visit.doctor_user_id is distinct from p_actor_user_id then
      return private.rpc_error_response(403, 'FORBIDDEN', 'You are not authorized for this consultation.');
    end if;

    return private.rpc_success_response(
      'Consultation already finalized; returning current state.',
      pg_catalog.jsonb_build_object(
        'visit_id', v_visit.id,
        'visit_code', v_visit.visit_code,
        'visit_status', v_visit.status,
        'visit_version', v_visit.version,
        'appointment_id', v_appt.id,
        'appointment_code', v_appt.appointment_code,
        'appointment_status', v_appt.status,
        'appointment_version', v_appt.version,
        'prescription_id', v_idem.response_snapshot ->> 'prescription_id',
        'prescription_code', v_idem.response_snapshot ->> 'prescription_code',
        'finalized_at', v_visit.finalized_at,
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_visit.version > v_idem.resulting_version)
      )
    );
  end if;

  if not private.assert_no_cross_ledger_idempotency_conflict(p_clinic_id, p_idempotency_key, 'visit_mutation', true) then
    return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This finalization request key was already used by another clinic operation.');
  end if;

  if v_peek.clinic_doctor_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Consultation visit was not found.');
  end if;

  if v_peek.queue_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('queue_dispatch:' || p_clinic_id::text),
      pg_catalog.hashtext(v_peek.queue_id::text)
    );
  end if;

  select * into v_cd from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = v_peek.clinic_doctor_id for share;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_cd.user_id is distinct from p_actor_user_id
     or v_cd.clinic_member_id is distinct from v_caller.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the assigned active treating practitioner can finalize this consultation.');
  end if;

  select * into v_dp from public.doctor_profiles dp where dp.id = v_cd.doctor_profile_id for share;
  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Professional doctor profile is missing.');
  end if;

  perform pt.id from public.patients pt where pt.clinic_id = p_clinic_id and pt.id = v_peek.patient_id for share;

  select * into v_appt from public.appointments a where a.clinic_id = p_clinic_id and a.id = v_peek.appointment_id for update;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Underlying appointment was not found.');
  end if;
  if v_appt.status is distinct from 'in_progress'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', pg_catalog.format('Only in-progress consultations can be completed (current status: %s).', v_appt.status));
  end if;
  if v_appt.version is distinct from p_expected_appointment_version then
    return private.rpc_error_response_with_data(
      409, 'STALE_WRITE', 'Appointment version changed before completion. Reload before finalizing.',
      pg_catalog.jsonb_build_object('current_appointment_version', v_appt.version)
    );
  end if;

  select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = p_visit_id for update;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Consultation visit was not found.');
  end if;
  if v_visit.doctor_user_id is distinct from p_actor_user_id or v_visit.clinic_doctor_id is distinct from v_cd.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the assigned practitioner can finalize this consultation.');
  end if;
  if v_visit.status is distinct from 'draft'::public.visit_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'This consultation has already been finalized.');
  end if;
  if v_visit.version is distinct from p_expected_visit_version then
    return private.rpc_error_response_with_data(
      409, 'STALE_WRITE', 'Draft visit changed before completion. Reload latest saved draft and review before finalizing.',
      pg_catalog.jsonb_build_object('current_visit_version', v_visit.version)
    );
  end if;

  -- Lock clinic_queues (Rank 8b) -> queue_tokens (Rank 8c) safely after visit (Rank 8a)
  if v_peek.queue_id is not null then
    select * into v_cq from public.clinic_queues cq where cq.clinic_id = p_clinic_id and cq.id = v_peek.queue_id for update;
  end if;

  select * into v_token
  from public.queue_tokens qt
  where qt.clinic_id = p_clinic_id
    and qt.appointment_id = v_appt.id
    and qt.status <> 'cancelled'::public.queue_token_status
  for update;

  if v_token.id is not null and (v_token.status is distinct from 'in_consultation'::public.queue_token_status or v_token.visit_id is distinct from v_visit.id) then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Linked queue token is not in active consultation state.');
  end if;

  -- Rank 9: Inspect draft prescription & validate minimum clinical content
  select * into v_draft_rx
  from public.visit_prescriptions vp
  where vp.clinic_id = p_clinic_id and vp.visit_id = p_visit_id and vp.status = 'draft'::public.prescription_status
  for update;

  if v_draft_rx.id is not null then
    select count(*)::integer into v_rx_items_count
    from public.prescription_items pi
    where pi.clinic_id = p_clinic_id and pi.prescription_id = v_draft_rx.id;

    if v_rx_items_count = 0 then
      if v_draft_rx.general_instructions is not null then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Add at least one medicine item before issuing a prescription, or clear prescription general instructions.');
      end if;
      delete from public.visit_prescriptions vp where vp.clinic_id = p_clinic_id and vp.id = v_draft_rx.id;
      v_draft_rx.id := null;
    end if;
  end if;

  select count(*)::integer into v_dx_count from public.visit_diagnoses vd where vd.clinic_id = p_clinic_id and vd.visit_id = p_visit_id;
  select count(*)::integer into v_vitals_count from public.visit_vitals vv where vv.clinic_id = p_clinic_id and vv.visit_id = p_visit_id and vv.is_voided = false;
  select count(*)::integer into v_inv_count from public.visit_investigations vi where vi.clinic_id = p_clinic_id and vi.visit_id = p_visit_id;

  if v_visit.chief_complaints is null
     and v_visit.clinical_examination is null
     and v_visit.clinical_assessment is null
     and v_visit.treatment_plan is null
     and v_dx_count = 0
     and v_rx_items_count = 0
     and v_inv_count = 0
     and v_vitals_count = 0 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Record at least one clinical observation, complaint, finding, diagnosis, prescription, or plan before finalizing.');
  end if;

  v_now := pg_catalog.clock_timestamp();
  v_clinic_addr := pg_catalog.btrim(concat_ws(', ', nullif(pg_catalog.btrim(v_clinic.address), ''), nullif(pg_catalog.btrim(v_clinic.city), ''), nullif(pg_catalog.btrim(v_clinic.state), ''), nullif(pg_catalog.btrim(v_clinic.pincode), '')));
  v_reg_snapshot := case
    when v_dp.registration_number is not null and v_dp.registration_council is not null
      then v_dp.registration_number || ' (' || v_dp.registration_council || E' \u2014 Self-reported, unverified)'
    when v_dp.registration_number is not null
      then v_dp.registration_number || ' (Self-reported, unverified)'
    else null
  end;

  if v_draft_rx.id is not null and v_rx_items_count > 0 then
    v_rx_code := private.allocate_prescription_code(p_clinic_id);
    update public.visit_prescriptions vp
    set
      prescription_code = v_rx_code,
      status = 'issued'::public.prescription_status,
      prescriber_name_snapshot = v_dp.professional_name,
      prescriber_qualifications_snapshot = v_dp.qualifications,
      prescriber_specialization_snapshot = v_dp.specialization,
      prescriber_reg_number_snapshot = v_dp.registration_number,
      prescriber_reg_council_snapshot = v_dp.registration_council,
      prescriber_reg_verified = false,
      clinic_name_snapshot = v_clinic.name,
      clinic_address_snapshot = nullif(v_clinic_addr, ''),
      clinic_phone_snapshot = v_clinic.phone,
      issued_at = v_now,
      issued_by = p_actor_user_id
    where vp.clinic_id = p_clinic_id and vp.id = v_draft_rx.id
    returning vp.id into v_issued_rx_id;
  end if;

  update public.patient_visits pv
  set
    status = 'finalized'::public.visit_status,
    version = v_visit.version + 1,
    finalized_at = v_now,
    finalized_by = p_actor_user_id,
    finalizing_doctor_name_snapshot = v_dp.professional_name,
    finalizing_doctor_qualifications_snapshot = v_dp.qualifications,
    finalizing_doctor_specialization_snapshot = v_dp.specialization,
    finalizing_doctor_reg_number_snapshot = v_dp.registration_number,
    finalizing_doctor_reg_council_snapshot = v_dp.registration_council,
    finalizing_doctor_reg_verified = false,
    updated_by = p_actor_user_id
  where pv.clinic_id = p_clinic_id and pv.id = p_visit_id
  returning * into v_updated_visit;

  update public.appointments a
  set
    status = 'completed'::public.appointment_status,
    version = v_appt.version + 1,
    updated_by = p_actor_user_id
  where a.clinic_id = p_clinic_id and a.id = v_appt.id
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
    v_updated_appt.clinic_id, v_updated_appt.id, 'consultation_completed'::public.appointment_event_type, v_updated_appt.version,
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

  if v_token.id is not null then
    if v_cq.id is null then
      select * into v_cq from public.clinic_queues cq where cq.clinic_id = p_clinic_id and cq.id = v_token.queue_id for update;
    end if;

    v_new_seq := v_cq.token_event_seq + 1;
    v_new_snapshot := v_cq.snapshot_version + 1;

    update public.clinic_queues cq
    set
      token_event_seq = v_new_seq,
      snapshot_version = v_new_snapshot,
      updated_by = p_actor_user_id
    where cq.clinic_id = p_clinic_id and cq.id = v_cq.id;

    update public.queue_tokens qt
    set
      status = 'completed'::public.queue_token_status,
      completed_at = v_now,
      version = v_token.version + 1,
      updated_by = p_actor_user_id
    where qt.clinic_id = p_clinic_id and qt.id = v_token.id
    returning * into v_updated_token;

    insert into public.queue_events (
      clinic_id, queue_id, queue_token_id, queue_date,
      queue_seq, queue_snapshot_version, token_number, token_display,
      event_type, token_version,
      previous_status, new_status,
      previous_priority_tier, new_priority_tier,
      previous_effective_waiting_at, new_effective_waiting_at,
      priority_reason, actor_id, actor_role, mutation_idempotency_key,
      authority_epoch, origin_device_id, created_at
    ) values (
      p_clinic_id, v_updated_token.queue_id, v_updated_token.id, v_updated_token.queue_date,
      v_new_seq, v_new_snapshot, v_updated_token.token_number, v_updated_token.token_display,
      'completed'::public.queue_event_type, v_updated_token.version,
      v_token.status, v_updated_token.status,
      v_token.priority_tier, v_updated_token.priority_tier,
      v_token.effective_waiting_at, v_updated_token.effective_waiting_at,
      v_updated_token.priority_reason, p_actor_user_id, v_caller.role::text, p_idempotency_key,
      v_updated_token.authority_epoch, v_updated_token.origin_device_id, v_now
    );
  end if;

  insert into private.appointment_mutation_idempotency (
    clinic_id, appointment_id, actor_user_id, actor_type, operation_type,
    idempotency_key, request_hash, expected_version, resulting_version,
    appointment_event_id, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated_appt.id, p_actor_user_id, 'clinic_staff', 'complete_consultation',
    p_idempotency_key, p_request_hash, p_expected_appointment_version, v_updated_appt.version,
    v_event_id, pg_catalog.jsonb_build_object(
      'appointment_id', v_updated_appt.id,
      'appointment_code', v_updated_appt.appointment_code,
      'status', v_updated_appt.status,
      'version', v_updated_appt.version,
      'visit_id', v_updated_visit.id,
      'visit_code', v_updated_visit.visit_code
    ),
    v_now
  );

  v_snapshot := pg_catalog.jsonb_build_object(
    'visit_id', v_updated_visit.id,
    'visit_code', v_updated_visit.visit_code,
    'visit_status', v_updated_visit.status,
    'visit_version', v_updated_visit.version,
    'appointment_id', v_updated_appt.id,
    'appointment_code', v_updated_appt.appointment_code,
    'appointment_status', v_updated_appt.status,
    'appointment_version', v_updated_appt.version,
    'prescription_id', v_issued_rx_id,
    'prescription_code', v_rx_code,
    'finalized_at', v_updated_visit.finalized_at,
    'queue_token_id', v_updated_token.id,
    'token_display', v_updated_token.token_display
  );

  insert into private.visit_mutation_idempotency (
    clinic_id, visit_id, idempotency_key, operation_type, actor_user_id,
    expected_version, resulting_version, request_hash, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated_visit.id, p_idempotency_key, 'finalize', p_actor_user_id,
    p_expected_visit_version, v_updated_visit.version, p_request_hash, v_snapshot, v_now
  );

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'visit.finalized', 'patient_visit', v_updated_visit.id::text,
    pg_catalog.jsonb_build_object(
      'visit_code', v_updated_visit.visit_code,
      'visit_version', v_updated_visit.version,
      'appointment_id', v_updated_appt.id,
      'appointment_code', v_updated_appt.appointment_code,
      'appointment_version', v_updated_appt.version,
      'patient_id', v_updated_visit.patient_id,
      'prescription_issued', (v_issued_rx_id is not null),
      'prescription_code', v_rx_code,
      'diagnoses_count', v_dx_count,
      'investigations_count', v_inv_count,
      'actor_role', v_caller.role::text,
      'queue_token_id', v_updated_token.id,
      'token_display', v_updated_token.token_display
    )
  );

  if v_issued_rx_id is not null then
    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, p_actor_user_id, 'visit.prescription_issued', 'visit_prescription', v_issued_rx_id::text,
      pg_catalog.jsonb_build_object(
        'prescription_code', v_rx_code,
        'visit_id', v_updated_visit.id,
        'visit_code', v_updated_visit.visit_code,
        'patient_id', v_updated_visit.patient_id,
        'items_count', v_rx_items_count,
        'reg_verified', false
      )
    );
  end if;

  return private.rpc_success_response(
    'Consultation finalized cleanly.',
    v_snapshot || pg_catalog.jsonb_build_object('idempotent_replay', false, 'superseded_by_later_changes', false)
  );
exception
  when sqlstate '22023' or sqlstate '23514' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid consultation finalization request.'));
  when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
    return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Finalization conflicted with a concurrent update. Reload and verify latest state.');
end;
$function$;
