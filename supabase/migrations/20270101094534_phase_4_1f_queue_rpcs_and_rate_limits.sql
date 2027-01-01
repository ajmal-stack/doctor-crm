-- Phase 4.1f: Queue rate limits, launch gate, check-in, undo, no-show,
-- stale token closure, queue settings, queue board, token slip, and stub RPCs.

create or replace function private.consume_rate_limit(p_bucket text, p_subject text)
returns table(
  allowed boolean,
  attempts integer,
  limit_value integer,
  retry_after_seconds integer,
  window_reset_at timestamp with time zone
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_limit integer;
  v_window_seconds integer;
  v_subject text := pg_catalog.btrim(coalesce(p_subject, ''));
  v_now timestamptz := now();
  v_epoch bigint;
  v_window_start timestamptz;
  v_expires_at timestamptz;
  v_retry_after integer;
  v_attempts integer;
begin
  case p_bucket
    when 'slug_check' then v_limit := 30; v_window_seconds := 60;
    when 'clinic_create' then v_limit := 10; v_window_seconds := 600;
    when 'invite_write' then v_limit := 20; v_window_seconds := 3600;
    when 'invite_inspect' then v_limit := 30; v_window_seconds := 600;
    when 'invite_accept' then v_limit := 30; v_window_seconds := 600;
    when 'staff_revoke' then v_limit := 60; v_window_seconds := 600;
    when 'staff_role_update' then v_limit := 60; v_window_seconds := 600;
    when 'staff_status_update' then v_limit := 60; v_window_seconds := 600;
    when 'doctor_profile_write' then v_limit := 10; v_window_seconds := 600;
    when 'clinic_doctor_manage' then v_limit := 30; v_window_seconds := 600;
    when 'patient_create' then v_limit := 60; v_window_seconds := 600;
    when 'patient_update' then v_limit := 90; v_window_seconds := 600;
    when 'patient_status_update' then v_limit := 30; v_window_seconds := 600;
    when 'patient_duplicate_check' then v_limit := 60; v_window_seconds := 600;
    when 'patient_directory_read' then v_limit := 120; v_window_seconds := 600;
    when 'patient_detail_read' then v_limit := 90; v_window_seconds := 600;
    when 'schedule_read' then v_limit := 120; v_window_seconds := 600;
    when 'schedule_slots_read' then v_limit := 180; v_window_seconds := 600;
    when 'schedule_write' then v_limit := 30; v_window_seconds := 600;
    when 'schedule_exception_write' then v_limit := 60; v_window_seconds := 600;
    when 'appointment_create' then v_limit := 60; v_window_seconds := 600;
    when 'appointment_list_read' then v_limit := 120; v_window_seconds := 600;
    when 'appointment_detail_read' then v_limit := 90; v_window_seconds := 600;
    when 'appointment_summary_read' then v_limit := 120; v_window_seconds := 600;
    when 'appointment_cancel' then v_limit := 30; v_window_seconds := 600;
    when 'appointment_reschedule' then v_limit := 30; v_window_seconds := 600;
    when 'appointment_history_read' then v_limit := 90; v_window_seconds := 600;
    when 'clinic_policy_write' then v_limit := 20; v_window_seconds := 600;
    when 'public_anon_profile_read' then v_limit := 300; v_window_seconds := 60;
    when 'public_anon_slots_read' then v_limit := 600; v_window_seconds := 60;
    when 'public_user_slots_read' then v_limit := 60; v_window_seconds := 60;
    when 'public_invalid_slug' then v_limit := 120; v_window_seconds := 60;
    when 'online_patient_list_read' then v_limit := 60; v_window_seconds := 600;
    when 'online_appointment_create' then v_limit := 10; v_window_seconds := 600;
    when 'online_appointment_create_global' then v_limit := 20; v_window_seconds := 600;
    when 'online_detail_read' then v_limit := 90; v_window_seconds := 600;
    when 'online_appointment_list_read' then v_limit := 60; v_window_seconds := 600;
    when 'online_appointment_history_read' then v_limit := 90; v_window_seconds := 600;
    when 'online_appointment_cancel' then v_limit := 15; v_window_seconds := 600;
    when 'online_appointment_cancel_global' then v_limit := 25; v_window_seconds := 600;
    when 'online_appointment_reschedule' then v_limit := 15; v_window_seconds := 600;
    when 'online_appointment_reschedule_global' then v_limit := 25; v_window_seconds := 600;
    when 'online_reschedule_slots_read' then v_limit := 60; v_window_seconds := 60;
    when 'online_reschedule_slots_read_global' then v_limit := 120; v_window_seconds := 60;
    when 'clinic_settings_write' then v_limit := 20; v_window_seconds := 600;
    when 'account_portal_enroll' then v_limit := 20; v_window_seconds := 600;
    -- Phase 3.7 clinical rate limits
    when 'visit_start' then v_limit := 30; v_window_seconds := 600;
    when 'visit_read' then v_limit := 120; v_window_seconds := 600;
    when 'visit_draft_write' then v_limit := 120; v_window_seconds := 600;
    when 'visit_vitals_write' then v_limit := 90; v_window_seconds := 600;
    when 'visit_finalize' then v_limit := 30; v_window_seconds := 600;
    when 'visit_history_read' then v_limit := 90; v_window_seconds := 600;
    when 'visit_prescription_read' then v_limit := 90; v_window_seconds := 600;
    when 'visit_amend' then v_limit := 30; v_window_seconds := 600;
    -- Phase 4.1 queue operations rate limits
    when 'queue_checkin' then v_limit := 120; v_window_seconds := 600;
    when 'queue_lifecycle_write' then v_limit := 60; v_window_seconds := 600;
    when 'appointment_no_show' then v_limit := 60; v_window_seconds := 600;
    when 'queue_bulk_close' then v_limit := 20; v_window_seconds := 600;
    when 'queue_settings_write' then v_limit := 30; v_window_seconds := 600;
    when 'queue_board_read' then v_limit := 180; v_window_seconds := 600;
    when 'queue_slip_read' then v_limit := 120; v_window_seconds := 600;
    else raise exception 'Unsupported rate-limit bucket' using errcode = '22023';
  end case;

  if v_subject = '' or pg_catalog.char_length(v_subject) > 256 then
    raise exception 'Invalid rate-limit subject' using errcode = '22023';
  end if;

  v_epoch := pg_catalog.floor(extract(epoch from v_now))::bigint;
  v_window_start := pg_catalog.to_timestamp((v_epoch / v_window_seconds) * v_window_seconds);
  v_expires_at := v_window_start + pg_catalog.make_interval(secs => v_window_seconds);
  v_retry_after := greatest(1, pg_catalog.ceil(extract(epoch from (v_expires_at - v_now)))::integer);

  insert into private.rate_limits as rl (bucket, subject, window_start, attempts, expires_at, created_at, updated_at)
  values (p_bucket, v_subject, v_window_start, 1, v_expires_at, v_now, v_now)
  on conflict (bucket, subject, window_start) do update
  set attempts = least(rl.attempts + 1, v_limit + 1), updated_at = v_now
  returning rl.attempts into v_attempts;

  if v_attempts = 1 and pg_catalog.random() < 0.1 then
    with stale as (
      select rl.ctid from private.rate_limits rl
      where rl.expires_at <= v_now - interval '1 hour'
      order by rl.expires_at asc limit 25
    )
    delete from private.rate_limits rl using stale s where rl.ctid = s.ctid;
  end if;

  return query
  select (v_attempts <= v_limit), v_attempts, v_limit,
         case when v_attempts <= v_limit then 0 else v_retry_after end,
         v_expires_at;
end;
$function$;

revoke all on function private.consume_rate_limit(text, text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1. Queue Operations Launch Gate
-- ---------------------------------------------------------------------------

create or replace function private.is_global_queue_operations_launch_enabled()
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(
    (
      select ff.enabled
      from private.platform_feature_flags ff
      where ff.flag_key = 'queue_operations_launch_enabled'
    ),
    false
  );
$function$;

revoke all on function private.is_global_queue_operations_launch_enabled()
  from public, anon, authenticated, service_role;

create or replace function private.is_queue_operations_enabled_for_clinic(p_clinic_id uuid)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_global boolean := false;
begin
  if p_clinic_id is null then
    return false;
  end if;

  -- Rank 1a: Active clinic FOR SHARE
  perform c.id
  from public.clinics c
  where c.id = p_clinic_id
    and c.status = 'active'::public.clinic_status
  for share;

  if not found then
    return false;
  end if;

  -- Rank 1b: Transactional FOR SHARE lock on global queue flag and QA allowlist
  select ff.enabled into v_global
  from private.platform_feature_flags ff
  where ff.flag_key = 'queue_operations_launch_enabled'
  for share;

  if not found or v_global is distinct from true then
    v_global := false;
  end if;

  if v_global = true then
    return true;
  end if;

  perform qa.clinic_id
  from private.queue_qa_clinics qa
  where qa.clinic_id = p_clinic_id
  for share;

  return found;
end;
$function$;

revoke all on function private.is_queue_operations_enabled_for_clinic(uuid)
  from public, anon, authenticated, service_role;

create or replace function private.check_queue_launch_gate(
  p_clinic_id uuid,
  p_user_id uuid
)
returns table(allowed boolean, status integer, code text, message text)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_clinic public.clinics;
  v_is_member boolean := false;
begin
  if p_clinic_id is null or p_user_id is null then
    return query select false, 403, 'FORBIDDEN'::text, 'Clinic is unavailable.'::text;
    return;
  end if;

  select * into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return query select false, 403, 'FORBIDDEN'::text, 'Clinic is unavailable.'::text;
    return;
  end if;

  if private.is_queue_operations_enabled_for_clinic(p_clinic_id) then
    return query select true, 200, 'OK'::text, 'OK'::text;
    return;
  end if;

  select exists(
    select 1
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.user_id = p_user_id
      and cm.status = 'active'::public.clinic_member_status
  ) into v_is_member;

  if not v_is_member then
    return query select false, 403, 'FORBIDDEN'::text, 'Clinic access is restricted.'::text;
    return;
  end if;

  return query select
    false,
    403,
    'FEATURE_DISABLED'::text,
    'Queue operations and check-in features are not currently enabled for this clinic.'::text;
end;
$function$;

revoke all on function private.check_queue_launch_gate(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.get_queue_operations_launch_status()
returns table(global_launch_enabled boolean)
language sql
stable
security definer
set search_path to ''
as $function$
  select private.is_global_queue_operations_launch_enabled() as global_launch_enabled;
$function$;

revoke all on function private.get_queue_operations_launch_status()
  from public, anon, service_role;
grant execute on function private.get_queue_operations_launch_status()
  to authenticated;

create or replace function public.get_queue_operations_launch_status()
returns table(global_launch_enabled boolean)
language sql
set search_path to ''
as $function$
  select * from private.get_queue_operations_launch_status();
$function$;

revoke all on function public.get_queue_operations_launch_status()
  from public, anon, service_role;
grant execute on function public.get_queue_operations_launch_status()
  to authenticated;

create or replace function private.get_clinic_queue_operations_status(p_clinic_id uuid)
returns table(queue_operations_enabled boolean)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_gate_enabled boolean := false;
  v_is_member boolean := false;
begin
  if p_clinic_id is null then
    return query select false;
    return;
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return query select false;
    return;
  end if;

  v_gate_enabled := private.is_queue_operations_enabled_for_clinic(p_clinic_id);

  select exists(
    select 1
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.user_id = v_user_id
      and cm.status = 'active'::public.clinic_member_status
  ) into v_is_member;

  return query select (v_gate_enabled and v_is_member);
end;
$function$;

revoke all on function private.get_clinic_queue_operations_status(uuid)
  from public, anon, service_role;
grant execute on function private.get_clinic_queue_operations_status(uuid)
  to authenticated;

create or replace function public.get_clinic_queue_operations_status(p_clinic_id uuid)
returns table(queue_operations_enabled boolean)
language sql
set search_path to ''
as $function$
  select * from private.get_clinic_queue_operations_status(p_clinic_id);
$function$;

revoke all on function public.get_clinic_queue_operations_status(uuid)
  from public, anon, service_role;
grant execute on function public.get_clinic_queue_operations_status(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Canonical Request Hash Helper
-- ---------------------------------------------------------------------------

create or replace function private.compute_queue_mutation_hash(
  p_actor_user_id uuid,
  p_operation_type text,
  p_clinic_id uuid,
  p_target_id uuid,
  p_expected_version integer,
  p_origin_device_id uuid default null::uuid,
  p_client_reference_id uuid default null::uuid,
  p_payload jsonb default '{}'::jsonb
)
returns text
language sql
immutable
set search_path to ''
as $function$
  select pg_catalog.encode(
    extensions.digest(
      pg_catalog.jsonb_build_object(
        'hash_version', 1,
        'actor_user_id', p_actor_user_id::text,
        'operation_type', p_operation_type,
        'clinic_id', p_clinic_id::text,
        'target_id', coalesce(p_target_id::text, ''),
        'expected_version', coalesce(p_expected_version, 0),
        'origin_device_id', p_origin_device_id::text,
        'client_reference_id', p_client_reference_id::text,
        'payload', coalesce(p_payload, '{}'::jsonb)
      )::text,
      'sha256'
    ),
    'hex'
  );
$function$;

revoke all on function private.compute_queue_mutation_hash(uuid, text, uuid, uuid, integer, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Check-in Appointment (execute_ + wrapper + public RPC)
-- ---------------------------------------------------------------------------

create or replace function private.execute_check_in_appointment(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_appointment_version integer,
  p_idempotency_key uuid,
  p_request_hash text,
  p_origin_device_id uuid default null::uuid,
  p_client_reference_id uuid default null::uuid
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
  v_peek record;
  v_caller public.clinic_members;
  v_doc_member public.clinic_members;
  v_cd public.clinic_doctors;
  v_patient public.patients;
  v_idem private.queue_mutation_idempotency;
  v_appt public.appointments;
  v_appt_updated public.appointments;
  v_cq public.clinic_queues;
  v_qt public.queue_tokens;
  v_existing_non_cancelled public.queue_tokens;
  v_doc_name text;
  v_q_event_id uuid;
  v_appt_event_id uuid;
  v_now timestamptz;
  v_clinic_today date;
  v_token_num integer;
  v_token_display text;
  v_snapshot jsonb;
  v_err text;
  v_con text;
begin
  -- Rank 1a + 1b: clinic and queue launch gate
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  -- Rank 2: clinic_settings FOR SHARE
  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');

  -- Resolve caller member id and peek immutable appointment metadata
  select cm.id into v_caller
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = p_actor_user_id
    and cm.status = 'active'::public.clinic_member_status;

  select
    a.clinic_doctor_id,
    a.doctor_profile_id,
    a.patient_id,
    cd.clinic_member_id,
    cq.id as queue_id
  into v_peek
  from public.appointments a
  left join public.clinic_doctors cd
    on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  left join public.clinic_queues cq
    on cq.clinic_id = a.clinic_id and cq.clinic_doctor_id = a.clinic_doctor_id
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id;

  -- Rank 3: clinic_members ascending FOR SHARE
  if v_caller.id is not null then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (v_caller.id, coalesce(v_peek.clinic_member_id, v_caller.id))
    order by cm.id asc for share;

    select * into v_caller from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id = v_caller.id;
  end if;

  if v_caller.id is null
     or v_caller.status is distinct from 'active'::public.clinic_member_status
     or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can check in patients.');
  end if;

  if not private.is_queue_operations_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'FEATURE_DISABLED', 'Queue operations and check-in features are not currently enabled for this clinic.');
  end if;

  -- Rank 4a: Unified cross-ledger clinic mutation idempotency lock + replay
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clinic_mut_idem:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  if not private.assert_no_cross_ledger_idempotency_conflict(
    p_clinic_id, p_idempotency_key, 'queue_mutation', false
  ) then
    return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used for another operation at this clinic.');
  end if;

  select * into v_idem
  from private.queue_mutation_idempotency qmi
  where qmi.clinic_id = p_clinic_id and qmi.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.operation_type is distinct from 'check_in'
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This check-in request key conflicts with another queue operation.');
    end if;

    select * into v_qt from public.queue_tokens qt
    where qt.clinic_id = p_clinic_id and qt.id = v_idem.queue_token_id;
    select * into v_appt from public.appointments a
    where a.clinic_id = p_clinic_id and a.id = v_qt.appointment_id;
    select * into v_cq from public.clinic_queues cq
    where cq.clinic_id = p_clinic_id and cq.id = v_qt.queue_id;
    select * into v_patient from public.patients p
    where p.clinic_id = p_clinic_id and p.id = v_qt.patient_id;
    select dp.professional_name into v_doc_name
    from public.doctor_profiles dp where dp.id = v_qt.doctor_profile_id;

    return private.rpc_success_response(
      'Existing check-in token returned for idempotent retry.',
      pg_catalog.jsonb_build_object(
        'token_id', v_qt.id,
        'clinic_id', v_qt.clinic_id,
        'queue_id', v_qt.queue_id,
        'queue_code', v_cq.queue_code,
        'queue_display_name', v_cq.display_name,
        'room_label', v_cq.room_label,
        'appointment_id', v_qt.appointment_id,
        'appointment_code', v_appt.appointment_code,
        'appointment_status', v_appt.status,
        'appointment_version', v_appt.version,
        'patient_id', v_qt.patient_id,
        'patient_code', v_patient.patient_code,
        'patient_full_name', v_patient.full_name,
        'doctor_professional_name', v_doc_name,
        'token_number', v_qt.token_number,
        'token_display', v_qt.token_display,
        'token_status', v_qt.status,
        'token_version', v_qt.version,
        'queue_date', v_qt.queue_date,
        'timezone', v_qt.timezone,
        'checked_in_at', v_qt.checked_in_at,
        'queue_event_id', v_idem.queue_event_id,
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_qt.version is distinct from v_idem.resulting_version),
        'replayed_mutation', v_idem.response_snapshot
      )
    );
  end if;

  if v_peek.clinic_doctor_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested appointment was not found.');
  end if;

  -- Rank 4b: Queue dispatch advisory lock
  if v_peek.queue_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('queue_dispatch:' || p_clinic_id::text),
      pg_catalog.hashtext(v_peek.queue_id::text)
    );
  end if;

  -- Rank 5: clinic_doctors FOR SHARE
  select * into v_cd from public.clinic_doctors cd
  where cd.clinic_id = p_clinic_id and cd.id = v_peek.clinic_doctor_id for share;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Clinic doctor association was not found.');
  end if;

  select * into v_doc_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.id = v_cd.clinic_member_id;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_doc_member.status is distinct from 'active'::public.clinic_member_status
     or v_doc_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(409, 'DOCTOR_UNAVAILABLE', 'This doctor is currently inactive or restricted and cannot accept check-ins.');
  end if;

  -- Rank 6: patients FOR SHARE (D8: archived patients cannot newly check in)
  select * into v_patient from public.patients p
  where p.clinic_id = p_clinic_id and p.id = v_peek.patient_id for share;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Patient record was not found.');
  end if;
  if v_patient.status is distinct from 'active'::public.patient_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Archived patients cannot be checked in. Restore the patient profile first.');
  end if;

  -- Rank 7a: doctor_booking advisory lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('doctor_booking'),
    pg_catalog.hashtext(v_cd.doctor_profile_id::text)
  );

  -- Rank 7b: appointments FOR UPDATE
  select * into v_appt from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
  for update;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested appointment was not found.');
  end if;

  if v_appt.status = 'checked_in'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Appointment is already checked in.');
  end if;
  if v_appt.status is distinct from 'scheduled'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Only scheduled appointments can be checked in.');
  end if;

  if v_appt.version is distinct from p_expected_appointment_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Appointment details changed since loaded. Refresh before checking in.');
  end if;

  v_now := pg_catalog.clock_timestamp();
  v_clinic_today := (v_now at time zone v_tz)::date;

  -- D6: Early and late arrivals permitted ONLY on the appointment's clinic-local date
  if v_appt.appointment_date is distinct from v_clinic_today then
    return private.rpc_error_response(
      409,
      'INVALID_STATE',
      case
        when v_appt.appointment_date < v_clinic_today then
          'Past-date appointments cannot be checked in. Mark missed appointments as no-show or reschedule.'
        else
          'Future-date appointments can only be checked in on the appointment day.'
      end
    );
  end if;

  -- Rank 8b: clinic_queues FOR UPDATE
  select * into v_cq
  from public.clinic_queues cq
  where cq.clinic_id = p_clinic_id and cq.clinic_doctor_id = v_appt.clinic_doctor_id
  for update;

  if not found or v_cq.is_active is distinct from true then
    return private.rpc_error_response(409, 'QUEUE_UNAVAILABLE', 'This doctor queue is currently inactive and cannot accept check-ins.');
  end if;
  if v_cq.is_accepting_checkins is distinct from true then
    return private.rpc_error_response(409, 'QUEUE_PAUSED', 'This doctor queue is paused and not accepting new check-ins right now.');
  end if;

  -- Rank 8c guard: Verify no non-cancelled token exists for this appointment
  select * into v_existing_non_cancelled
  from public.queue_tokens qt
  where qt.clinic_id = p_clinic_id
    and qt.appointment_id = v_appt.id
    and qt.status <> 'cancelled'::public.queue_token_status
  for update;

  if found then
    return private.rpc_error_response(409, 'CONFLICT', 'This appointment already holds an active or completed queue token.');
  end if;

  -- Inner subtransaction ensures any sequence/constraint/concurrency failure rolls back counter cleanly
  begin
    -- Rank 9: Atomic daily clinic-wide token counter allocation
    v_token_num := private.allocate_next_queue_token(p_clinic_id, v_clinic_today);
    v_token_display := pg_catalog.lpad(
      v_token_num::text,
      GREATEST(3, pg_catalog.length(v_token_num::text)),
      '0'
    );

    -- Rank 8a: Update appointment status scheduled -> checked_in
    update public.appointments a
    set
      status = 'checked_in'::public.appointment_status,
      version = v_appt.version + 1,
      updated_by = p_actor_user_id
    where a.clinic_id = p_clinic_id and a.id = v_appt.id
    returning * into v_appt_updated;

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
      v_appt_updated.clinic_id, v_appt_updated.id, 'checked_in'::public.appointment_event_type, v_appt_updated.version,
      v_appt.status, v_appt_updated.status,
      v_appt.appointment_date, v_appt.start_at, v_appt.end_at,
      v_appt.appointment_duration_minutes, v_appt.consultation_fee, v_appt.schedule_version,
      v_appt.reschedule_count, v_appt.patient_reschedule_count,
      v_appt_updated.appointment_date, v_appt_updated.start_at, v_appt_updated.end_at,
      v_appt_updated.appointment_duration_minutes, v_appt_updated.consultation_fee, v_appt_updated.schedule_version,
      v_appt_updated.reschedule_count, v_appt_updated.patient_reschedule_count,
      v_appt_updated.currency, v_appt_updated.timezone, null, p_actor_user_id, 'clinic_staff', v_caller.role::text,
      p_idempotency_key, v_now
    ) returning id into v_appt_event_id;

    -- Rank 8b: Increment clinic_queues sequence & snapshot versions
    update public.clinic_queues cq
    set
      token_event_seq = cq.token_event_seq + 1,
      snapshot_version = cq.snapshot_version + 1,
      updated_at = v_now
    where cq.id = v_cq.id
    returning * into v_cq;

    -- Rank 8c: Insert queue token + queue_events
    insert into public.queue_tokens (
      clinic_id, queue_id, queue_date, timezone, token_scope_key, token_namespace,
      token_number, token_display, appointment_id, patient_id, clinic_doctor_id,
      doctor_profile_id, doctor_user_id, visit_id, status, priority_tier,
      priority_reason, effective_waiting_at, authority_epoch, origin_device_id,
      client_reference_id, version, checked_in_at, checked_in_by, updated_by,
      created_at, updated_at
    ) values (
      p_clinic_id, v_cq.id, v_clinic_today, v_tz, 'clinic', 'primary',
      v_token_num, v_token_display, v_appt.id, v_appt.patient_id, v_appt.clinic_doctor_id,
      v_appt.doctor_profile_id, v_appt.doctor_user_id, null, 'waiting'::public.queue_token_status, 0,
      null, v_now, 1, p_origin_device_id,
      p_client_reference_id, 1, v_now, p_actor_user_id, p_actor_user_id,
      v_now, v_now
    ) returning * into v_qt;

    insert into public.queue_events (
      clinic_id, queue_id, queue_token_id, queue_date,
      queue_seq, queue_snapshot_version, token_number, token_display,
      event_type, token_version, previous_status, new_status,
      previous_priority_tier, new_priority_tier,
      previous_effective_waiting_at, new_effective_waiting_at,
      priority_reason, actor_id, actor_role, mutation_idempotency_key,
      authority_epoch, origin_device_id, created_at
    ) values (
      p_clinic_id, v_cq.id, v_qt.id, v_clinic_today,
      v_cq.token_event_seq, v_cq.snapshot_version, v_qt.token_number, v_qt.token_display,
      'checked_in'::public.queue_event_type, 1, null, 'waiting'::public.queue_token_status,
      null, 0,
      null, v_now,
      null, p_actor_user_id, v_caller.role::text, p_idempotency_key,
      1, p_origin_device_id, v_now
    ) returning id into v_q_event_id;

    select dp.professional_name into v_doc_name
    from public.doctor_profiles dp where dp.id = v_qt.doctor_profile_id;

    v_snapshot := pg_catalog.jsonb_build_object(
      'token_id', v_qt.id,
      'clinic_id', v_qt.clinic_id,
      'queue_id', v_qt.queue_id,
      'queue_code', v_cq.queue_code,
      'appointment_id', v_qt.appointment_id,
      'appointment_code', v_appt_updated.appointment_code,
      'appointment_status', v_appt_updated.status,
      'appointment_version', v_appt_updated.version,
      'token_number', v_qt.token_number,
      'token_display', v_qt.token_display,
      'token_status', v_qt.status,
      'token_version', v_qt.version,
      'queue_date', v_qt.queue_date,
      'checked_in_at', v_qt.checked_in_at,
      'queue_event_id', v_q_event_id
    );

    insert into private.queue_mutation_idempotency (
      clinic_id, queue_token_id, queue_event_id, actor_user_id, operation_type,
      idempotency_key, request_hash, expected_version, resulting_version,
      authority_epoch, origin_device_id, response_snapshot, created_at
    ) values (
      p_clinic_id, v_qt.id, v_q_event_id, p_actor_user_id, 'check_in',
      p_idempotency_key, p_request_hash, p_expected_appointment_version, 1,
      1, p_origin_device_id, v_snapshot, v_now
    );

    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
    values (
      p_clinic_id, p_actor_user_id, 'queue.checked_in', 'queue_token', v_qt.id::text,
      pg_catalog.jsonb_build_object(
        'queue_id', v_cq.id,
        'queue_code', v_cq.queue_code,
        'token_number', v_qt.token_number,
        'token_display', v_qt.token_display,
        'appointment_id', v_appt.id,
        'appointment_code', v_appt_updated.appointment_code,
        'patient_id', v_appt.patient_id,
        'clinic_doctor_id', v_appt.clinic_doctor_id,
        'queue_date', v_clinic_today,
        'appointment_event_id', v_appt_event_id,
        'queue_event_id', v_q_event_id,
        'actor_role', v_caller.role::text,
        'idempotency_key', p_idempotency_key
      )
    );

    return private.rpc_success_response(
      pg_catalog.format('Patient checked in with Token %s.', v_qt.token_display),
      v_snapshot || pg_catalog.jsonb_build_object(
        'queue_display_name', v_cq.display_name,
        'room_label', v_cq.room_label,
        'patient_id', v_patient.id,
        'patient_code', v_patient.patient_code,
        'patient_full_name', v_patient.full_name,
        'doctor_professional_name', v_doc_name,
        'timezone', v_qt.timezone,
        'idempotent_replay', false,
        'superseded_by_later_changes', false,
        'replayed_mutation', v_snapshot
      )
    );
  exception
    when sqlstate '54000' then
      return private.rpc_error_response(409, 'COUNTER_EXHAUSTED', 'Daily clinic queue token capacity (999999) has been reached.');
    when sqlstate '23505' then
      get stacked diagnostics v_con = constraint_name;
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Check-in conflicted with a concurrent update. Refresh and verify existing token status.');
    when sqlstate '40P01' or sqlstate '40001' then
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Check-in conflicted with another transaction. Please retry.');
    when sqlstate '22023' or sqlstate '23514' or sqlstate '42501' then
      get stacked diagnostics v_err = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Unable to complete patient check-in.'));
  end;
end;
$function$;

revoke all on function private.execute_check_in_appointment(uuid, uuid, uuid, integer, uuid, text, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.check_in_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_appointment_version integer,
  p_idempotency_key uuid,
  p_origin_device_id uuid default null::uuid,
  p_client_reference_id uuid default null::uuid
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
  v_gate record;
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

  select * into v_rl from private.consume_rate_limit('queue_checkin', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many check-in requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_queue_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  v_hash := private.compute_queue_mutation_hash(
    v_user_id,
    'check_in',
    p_clinic_id,
    p_appointment_id,
    p_expected_appointment_version,
    p_origin_device_id,
    p_client_reference_id,
    '{}'::jsonb
  );

  return private.execute_check_in_appointment(
    v_user_id,
    p_clinic_id,
    p_appointment_id,
    p_expected_appointment_version,
    p_idempotency_key,
    v_hash,
    p_origin_device_id,
    p_client_reference_id
  );
end;
$function$;

revoke all on function private.check_in_appointment(uuid, uuid, integer, uuid, uuid, uuid)
  from public, anon, service_role;
grant execute on function private.check_in_appointment(uuid, uuid, integer, uuid, uuid, uuid)
  to authenticated;

create or replace function public.check_in_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_appointment_version integer,
  p_idempotency_key uuid,
  p_origin_device_id uuid default null::uuid,
  p_client_reference_id uuid default null::uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.check_in_appointment(
    p_clinic_id, p_appointment_id, p_expected_appointment_version,
    p_idempotency_key, p_origin_device_id, p_client_reference_id
  );
$function$;

revoke all on function public.check_in_appointment(uuid, uuid, integer, uuid, uuid, uuid)
  from public, anon, service_role;
grant execute on function public.check_in_appointment(uuid, uuid, integer, uuid, uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Undo Check-In (Same-day, before consultation, token permanently retired)
-- ---------------------------------------------------------------------------

create or replace function private.execute_undo_check_in(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_queue_token_id uuid,
  p_expected_token_version integer,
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
  v_peek record;
  v_caller public.clinic_members;
  v_idem private.queue_mutation_idempotency;
  v_appt public.appointments;
  v_appt_updated public.appointments;
  v_cq public.clinic_queues;
  v_qt public.queue_tokens;
  v_qt_updated public.queue_tokens;
  v_q_event_id uuid;
  v_appt_event_id uuid;
  v_now timestamptz;
  v_clinic_today date;
  v_snapshot jsonb;
  v_err text;
begin
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');

  select cm.id into v_caller
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = p_actor_user_id
    and cm.status = 'active'::public.clinic_member_status;

  select
    qt.queue_id,
    qt.appointment_id,
    qt.patient_id,
    qt.doctor_profile_id,
    cd.clinic_member_id
  into v_peek
  from public.queue_tokens qt
  left join public.clinic_doctors cd
    on cd.clinic_id = qt.clinic_id and cd.id = qt.clinic_doctor_id
  where qt.clinic_id = p_clinic_id and qt.id = p_queue_token_id;

  if v_caller.id is not null then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (v_caller.id, coalesce(v_peek.clinic_member_id, v_caller.id))
    order by cm.id asc for share;

    select * into v_caller from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id = v_caller.id;
  end if;

  if v_caller.id is null
     or v_caller.status is distinct from 'active'::public.clinic_member_status
     or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can undo check-in.');
  end if;

  if not private.is_queue_operations_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'FEATURE_DISABLED', 'Queue operations and check-in features are not currently enabled for this clinic.');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clinic_mut_idem:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  if not private.assert_no_cross_ledger_idempotency_conflict(
    p_clinic_id, p_idempotency_key, 'queue_mutation', false
  ) then
    return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used for another operation at this clinic.');
  end if;

  select * into v_idem
  from private.queue_mutation_idempotency qmi
  where qmi.clinic_id = p_clinic_id and qmi.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.operation_type is distinct from 'undo_check_in'
       or v_idem.queue_token_id is distinct from p_queue_token_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This undo check-in request key conflicts with another queue operation.');
    end if;

    select * into v_qt from public.queue_tokens qt
    where qt.clinic_id = p_clinic_id and qt.id = p_queue_token_id;
    select * into v_appt from public.appointments a
    where a.clinic_id = p_clinic_id and a.id = v_qt.appointment_id;

    return private.rpc_success_response(
      'Existing undo check-in result returned for idempotent retry.',
      pg_catalog.jsonb_build_object(
        'token_id', v_qt.id,
        'clinic_id', v_qt.clinic_id,
        'queue_id', v_qt.queue_id,
        'appointment_id', v_qt.appointment_id,
        'appointment_code', v_appt.appointment_code,
        'appointment_status', v_appt.status,
        'appointment_version', v_appt.version,
        'token_number', v_qt.token_number,
        'token_display', v_qt.token_display,
        'token_status', v_qt.status,
        'token_version', v_qt.version,
        'queue_event_id', v_idem.queue_event_id,
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_qt.version is distinct from v_idem.resulting_version),
        'replayed_mutation', v_idem.response_snapshot
      )
    );
  end if;

  if v_peek.queue_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Queue token was not found.');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('queue_dispatch:' || p_clinic_id::text),
    pg_catalog.hashtext(v_peek.queue_id::text)
  );

  perform p.id from public.patients p
  where p.clinic_id = p_clinic_id and p.id = v_peek.patient_id for share;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('doctor_booking'),
    pg_catalog.hashtext(v_peek.doctor_profile_id::text)
  );

  select * into v_appt from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = v_peek.appointment_id
  for update;

  select * into v_cq from public.clinic_queues cq
  where cq.clinic_id = p_clinic_id and cq.id = v_peek.queue_id
  for update;

  select * into v_qt from public.queue_tokens qt
  where qt.clinic_id = p_clinic_id and qt.id = p_queue_token_id
  for update;

  if not found or v_appt.id is null or v_cq.id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Queue token was not found.');
  end if;

  if v_qt.status = 'cancelled'::public.queue_token_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Check-in has already been undone or cancelled for this token.');
  end if;
  if v_qt.status not in ('waiting'::public.queue_token_status, 'called'::public.queue_token_status, 'skipped'::public.queue_token_status)
     or v_qt.visit_id is not null then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Check-in cannot be undone once consultation has started or completed.');
  end if;
  if v_qt.version is distinct from p_expected_token_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Queue token state changed since loaded. Refresh and try again.');
  end if;
  if v_appt.status is distinct from 'checked_in'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Paired appointment is no longer in checked-in state.');
  end if;

  v_now := pg_catalog.clock_timestamp();
  v_clinic_today := (v_now at time zone v_tz)::date;

  if v_qt.queue_date is distinct from v_clinic_today then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Check-in can only be undone on the same clinic day.');
  end if;

  if exists (
    select 1 from public.patient_visits pv
    where pv.clinic_id = p_clinic_id and pv.appointment_id = v_appt.id
  ) then
    return private.rpc_error_response(409, 'INVALID_STATE', 'A consultation visit already exists for this appointment.');
  end if;

  begin
    update public.appointments a
    set
      status = 'scheduled'::public.appointment_status,
      version = v_appt.version + 1,
      updated_by = p_actor_user_id
    where a.clinic_id = p_clinic_id and a.id = v_appt.id
    returning * into v_appt_updated;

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
      v_appt_updated.clinic_id, v_appt_updated.id, 'check_in_cancelled'::public.appointment_event_type, v_appt_updated.version,
      v_appt.status, v_appt_updated.status,
      v_appt.appointment_date, v_appt.start_at, v_appt.end_at,
      v_appt.appointment_duration_minutes, v_appt.consultation_fee, v_appt.schedule_version,
      v_appt.reschedule_count, v_appt.patient_reschedule_count,
      v_appt_updated.appointment_date, v_appt_updated.start_at, v_appt_updated.end_at,
      v_appt_updated.appointment_duration_minutes, v_appt_updated.consultation_fee, v_appt_updated.schedule_version,
      v_appt_updated.reschedule_count, v_appt_updated.patient_reschedule_count,
      v_appt_updated.currency, v_appt_updated.timezone, null, p_actor_user_id, 'clinic_staff', v_caller.role::text,
      p_idempotency_key, v_now
    ) returning id into v_appt_event_id;

    update public.clinic_queues cq
    set
      token_event_seq = cq.token_event_seq + 1,
      snapshot_version = cq.snapshot_version + 1,
      updated_at = v_now
    where cq.id = v_cq.id
    returning * into v_cq;

    update public.queue_tokens qt
    set
      status = 'cancelled'::public.queue_token_status,
      version = v_qt.version + 1,
      cancelled_at = v_now,
      cancelled_by = p_actor_user_id,
      updated_by = p_actor_user_id,
      updated_at = v_now
    where qt.id = v_qt.id
    returning * into v_qt_updated;

    insert into public.queue_events (
      clinic_id, queue_id, queue_token_id, queue_date,
      queue_seq, queue_snapshot_version, token_number, token_display,
      event_type, token_version, previous_status, new_status,
      previous_priority_tier, new_priority_tier,
      previous_effective_waiting_at, new_effective_waiting_at,
      priority_reason, actor_id, actor_role, mutation_idempotency_key,
      authority_epoch, origin_device_id, created_at
    ) values (
      p_clinic_id, v_cq.id, v_qt_updated.id, v_qt_updated.queue_date,
      v_cq.token_event_seq, v_cq.snapshot_version, v_qt_updated.token_number, v_qt_updated.token_display,
      'cancelled'::public.queue_event_type, v_qt_updated.version, v_qt.status, v_qt_updated.status,
      v_qt.priority_tier, v_qt.priority_tier,
      v_qt.effective_waiting_at, v_qt.effective_waiting_at,
      v_qt.priority_reason, p_actor_user_id, v_caller.role::text, p_idempotency_key,
      v_qt.authority_epoch, v_qt.origin_device_id, v_now
    ) returning id into v_q_event_id;

    v_snapshot := pg_catalog.jsonb_build_object(
      'token_id', v_qt_updated.id,
      'clinic_id', v_qt_updated.clinic_id,
      'queue_id', v_qt_updated.queue_id,
      'appointment_id', v_qt_updated.appointment_id,
      'appointment_code', v_appt_updated.appointment_code,
      'appointment_status', v_appt_updated.status,
      'appointment_version', v_appt_updated.version,
      'token_number', v_qt_updated.token_number,
      'token_display', v_qt_updated.token_display,
      'token_status', v_qt_updated.status,
      'token_version', v_qt_updated.version,
      'cancelled_at', v_qt_updated.cancelled_at,
      'queue_event_id', v_q_event_id
    );

    insert into private.queue_mutation_idempotency (
      clinic_id, queue_token_id, queue_event_id, actor_user_id, operation_type,
      idempotency_key, request_hash, expected_version, resulting_version,
      authority_epoch, origin_device_id, response_snapshot, created_at
    ) values (
      p_clinic_id, v_qt_updated.id, v_q_event_id, p_actor_user_id, 'undo_check_in',
      p_idempotency_key, p_request_hash, p_expected_token_version, v_qt_updated.version,
      v_qt_updated.authority_epoch, v_qt_updated.origin_device_id, v_snapshot, v_now
    );

    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
    values (
      p_clinic_id, p_actor_user_id, 'queue.check_in_undone', 'queue_token', v_qt_updated.id::text,
      pg_catalog.jsonb_build_object(
        'queue_id', v_cq.id,
        'token_number', v_qt_updated.token_number,
        'token_display', v_qt_updated.token_display,
        'appointment_id', v_appt.id,
        'appointment_code', v_appt_updated.appointment_code,
        'appointment_event_id', v_appt_event_id,
        'queue_event_id', v_q_event_id,
        'actor_role', v_caller.role::text,
        'idempotency_key', p_idempotency_key
      )
    );

    return private.rpc_success_response(
      pg_catalog.format('Check-in undone for Token %s; number remains permanently retired.', v_qt_updated.token_display),
      v_snapshot || pg_catalog.jsonb_build_object(
        'idempotent_replay', false,
        'superseded_by_later_changes', false,
        'replayed_mutation', v_snapshot
      )
    );
  exception
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Undo check-in conflicted with another transaction. Refresh and try again.');
    when sqlstate '22023' or sqlstate '23514' or sqlstate '42501' then
      get stacked diagnostics v_err = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Unable to undo check-in.'));
  end;
end;
$function$;

revoke all on function private.execute_undo_check_in(uuid, uuid, uuid, integer, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function private.undo_check_in(
  p_clinic_id uuid,
  p_queue_token_id uuid,
  p_expected_token_version integer,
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
  v_gate record;
  v_hash text;
begin
  if p_clinic_id is null or p_queue_token_id is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, token, and idempotency key are required.');
  end if;
  if p_expected_token_version is null or p_expected_token_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid token version is required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('queue_lifecycle_write', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many queue updates. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_queue_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  v_hash := private.compute_queue_mutation_hash(
    v_user_id,
    'undo_check_in',
    p_clinic_id,
    p_queue_token_id,
    p_expected_token_version
  );

  return private.execute_undo_check_in(
    v_user_id, p_clinic_id, p_queue_token_id, p_expected_token_version, p_idempotency_key, v_hash
  );
end;
$function$;

revoke all on function private.undo_check_in(uuid, uuid, integer, uuid)
  from public, anon, service_role;
grant execute on function private.undo_check_in(uuid, uuid, integer, uuid)
  to authenticated;

create or replace function public.undo_check_in(
  p_clinic_id uuid,
  p_queue_token_id uuid,
  p_expected_token_version integer,
  p_idempotency_key uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.undo_check_in(p_clinic_id, p_queue_token_id, p_expected_token_version, p_idempotency_key);
$function$;

revoke all on function public.undo_check_in(uuid, uuid, integer, uuid)
  from public, anon, service_role;
grant execute on function public.undo_check_in(uuid, uuid, integer, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Mark Checked-In Queue Token as No-Show (Separate Policy)
-- ---------------------------------------------------------------------------

create or replace function private.execute_mark_token_no_show(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_queue_token_id uuid,
  p_expected_token_version integer,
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
  v_idem private.queue_mutation_idempotency;
  v_appt public.appointments;
  v_appt_updated public.appointments;
  v_cq public.clinic_queues;
  v_qt public.queue_tokens;
  v_qt_updated public.queue_tokens;
  v_q_event_id uuid;
  v_appt_event_id uuid;
  v_now timestamptz;
  v_snapshot jsonb;
  v_err text;
begin
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;

  select cm.id into v_caller
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = p_actor_user_id
    and cm.status = 'active'::public.clinic_member_status;

  select
    qt.queue_id,
    qt.appointment_id,
    qt.patient_id,
    qt.doctor_profile_id,
    cd.clinic_member_id
  into v_peek
  from public.queue_tokens qt
  left join public.clinic_doctors cd
    on cd.clinic_id = qt.clinic_id and cd.id = qt.clinic_doctor_id
  where qt.clinic_id = p_clinic_id and qt.id = p_queue_token_id;

  if v_caller.id is not null then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (v_caller.id, coalesce(v_peek.clinic_member_id, v_caller.id))
    order by cm.id asc for share;

    select * into v_caller from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id = v_caller.id;
  end if;

  if v_caller.id is null
     or v_caller.status is distinct from 'active'::public.clinic_member_status
     or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can mark queue tokens as no-show.');
  end if;

  if not private.is_queue_operations_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'FEATURE_DISABLED', 'Queue operations and check-in features are not currently enabled for this clinic.');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clinic_mut_idem:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  if not private.assert_no_cross_ledger_idempotency_conflict(
    p_clinic_id, p_idempotency_key, 'queue_mutation', false
  ) then
    return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used for another operation at this clinic.');
  end if;

  select * into v_idem
  from private.queue_mutation_idempotency qmi
  where qmi.clinic_id = p_clinic_id and qmi.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.operation_type is distinct from 'no_show'
       or v_idem.queue_token_id is distinct from p_queue_token_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This no-show request key conflicts with another queue operation.');
    end if;

    select * into v_qt from public.queue_tokens qt
    where qt.clinic_id = p_clinic_id and qt.id = p_queue_token_id;
    select * into v_appt from public.appointments a
    where a.clinic_id = p_clinic_id and a.id = v_qt.appointment_id;

    return private.rpc_success_response(
      'Existing token no-show result returned for idempotent retry.',
      pg_catalog.jsonb_build_object(
        'token_id', v_qt.id,
        'clinic_id', v_qt.clinic_id,
        'queue_id', v_qt.queue_id,
        'appointment_id', v_qt.appointment_id,
        'appointment_code', v_appt.appointment_code,
        'appointment_status', v_appt.status,
        'appointment_version', v_appt.version,
        'token_number', v_qt.token_number,
        'token_display', v_qt.token_display,
        'token_status', v_qt.status,
        'token_version', v_qt.version,
        'queue_event_id', v_idem.queue_event_id,
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_qt.version is distinct from v_idem.resulting_version),
        'replayed_mutation', v_idem.response_snapshot
      )
    );
  end if;

  if v_peek.queue_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Queue token was not found.');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('queue_dispatch:' || p_clinic_id::text),
    pg_catalog.hashtext(v_peek.queue_id::text)
  );

  perform p.id from public.patients p
  where p.clinic_id = p_clinic_id and p.id = v_peek.patient_id for share;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('doctor_booking'),
    pg_catalog.hashtext(v_peek.doctor_profile_id::text)
  );

  select * into v_appt from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = v_peek.appointment_id
  for update;

  select * into v_cq from public.clinic_queues cq
  where cq.clinic_id = p_clinic_id and cq.id = v_peek.queue_id
  for update;

  select * into v_qt from public.queue_tokens qt
  where qt.clinic_id = p_clinic_id and qt.id = p_queue_token_id
  for update;

  if not found or v_appt.id is null or v_cq.id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Queue token was not found.');
  end if;

  if v_qt.status = 'no_show'::public.queue_token_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'This token is already marked as no-show.');
  end if;
  if v_qt.status not in ('waiting'::public.queue_token_status, 'called'::public.queue_token_status, 'skipped'::public.queue_token_status)
     or v_qt.visit_id is not null then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Only pre-consultation waiting, called, or skipped tokens can be marked no-show.');
  end if;
  if v_qt.version is distinct from p_expected_token_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Queue token state changed since loaded. Refresh and try again.');
  end if;
  if v_appt.status is distinct from 'checked_in'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Paired appointment is no longer checked in.');
  end if;

  v_now := pg_catalog.clock_timestamp();

  begin
    update public.appointments a
    set
      status = 'no_show'::public.appointment_status,
      version = v_appt.version + 1,
      updated_by = p_actor_user_id
    where a.clinic_id = p_clinic_id and a.id = v_appt.id
    returning * into v_appt_updated;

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
      v_appt_updated.clinic_id, v_appt_updated.id, 'marked_no_show'::public.appointment_event_type, v_appt_updated.version,
      v_appt.status, v_appt_updated.status,
      v_appt.appointment_date, v_appt.start_at, v_appt.end_at,
      v_appt.appointment_duration_minutes, v_appt.consultation_fee, v_appt.schedule_version,
      v_appt.reschedule_count, v_appt.patient_reschedule_count,
      v_appt_updated.appointment_date, v_appt_updated.start_at, v_appt_updated.end_at,
      v_appt_updated.appointment_duration_minutes, v_appt_updated.consultation_fee, v_appt_updated.schedule_version,
      v_appt_updated.reschedule_count, v_appt_updated.patient_reschedule_count,
      v_appt_updated.currency, v_appt_updated.timezone, null, p_actor_user_id, 'clinic_staff', v_caller.role::text,
      p_idempotency_key, v_now
    ) returning id into v_appt_event_id;

    update public.clinic_queues cq
    set
      token_event_seq = cq.token_event_seq + 1,
      snapshot_version = cq.snapshot_version + 1,
      updated_at = v_now
    where cq.id = v_cq.id
    returning * into v_cq;

    update public.queue_tokens qt
    set
      status = 'no_show'::public.queue_token_status,
      version = v_qt.version + 1,
      no_show_at = v_now,
      no_show_by = p_actor_user_id,
      updated_by = p_actor_user_id,
      updated_at = v_now
    where qt.id = v_qt.id
    returning * into v_qt_updated;

    insert into public.queue_events (
      clinic_id, queue_id, queue_token_id, queue_date,
      queue_seq, queue_snapshot_version, token_number, token_display,
      event_type, token_version, previous_status, new_status,
      previous_priority_tier, new_priority_tier,
      previous_effective_waiting_at, new_effective_waiting_at,
      priority_reason, actor_id, actor_role, mutation_idempotency_key,
      authority_epoch, origin_device_id, created_at
    ) values (
      p_clinic_id, v_cq.id, v_qt_updated.id, v_qt_updated.queue_date,
      v_cq.token_event_seq, v_cq.snapshot_version, v_qt_updated.token_number, v_qt_updated.token_display,
      'marked_no_show'::public.queue_event_type, v_qt_updated.version, v_qt.status, v_qt_updated.status,
      v_qt.priority_tier, v_qt.priority_tier,
      v_qt.effective_waiting_at, v_qt.effective_waiting_at,
      v_qt.priority_reason, p_actor_user_id, v_caller.role::text, p_idempotency_key,
      v_qt.authority_epoch, v_qt.origin_device_id, v_now
    ) returning id into v_q_event_id;

    v_snapshot := pg_catalog.jsonb_build_object(
      'token_id', v_qt_updated.id,
      'clinic_id', v_qt_updated.clinic_id,
      'queue_id', v_qt_updated.queue_id,
      'appointment_id', v_qt_updated.appointment_id,
      'appointment_code', v_appt_updated.appointment_code,
      'appointment_status', v_appt_updated.status,
      'appointment_version', v_appt_updated.version,
      'token_number', v_qt_updated.token_number,
      'token_display', v_qt_updated.token_display,
      'token_status', v_qt_updated.status,
      'token_version', v_qt_updated.version,
      'no_show_at', v_qt_updated.no_show_at,
      'queue_event_id', v_q_event_id
    );

    insert into private.queue_mutation_idempotency (
      clinic_id, queue_token_id, queue_event_id, actor_user_id, operation_type,
      idempotency_key, request_hash, expected_version, resulting_version,
      authority_epoch, origin_device_id, response_snapshot, created_at
    ) values (
      p_clinic_id, v_qt_updated.id, v_q_event_id, p_actor_user_id, 'no_show',
      p_idempotency_key, p_request_hash, p_expected_token_version, v_qt_updated.version,
      v_qt_updated.authority_epoch, v_qt_updated.origin_device_id, v_snapshot, v_now
    );

    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
    values (
      p_clinic_id, p_actor_user_id, 'queue.token_no_show', 'queue_token', v_qt_updated.id::text,
      pg_catalog.jsonb_build_object(
        'queue_id', v_cq.id,
        'token_number', v_qt_updated.token_number,
        'token_display', v_qt_updated.token_display,
        'appointment_id', v_appt.id,
        'appointment_code', v_appt_updated.appointment_code,
        'appointment_event_id', v_appt_event_id,
        'queue_event_id', v_q_event_id,
        'actor_role', v_caller.role::text,
        'idempotency_key', p_idempotency_key
      )
    );

    return private.rpc_success_response(
      pg_catalog.format('Token %s marked as no-show.', v_qt_updated.token_display),
      v_snapshot || pg_catalog.jsonb_build_object(
        'idempotent_replay', false,
        'superseded_by_later_changes', false,
        'replayed_mutation', v_snapshot
      )
    );
  exception
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'No-show update conflicted with another transaction. Refresh and try again.');
    when sqlstate '22023' or sqlstate '23514' or sqlstate '42501' then
      get stacked diagnostics v_err = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Unable to mark token no-show.'));
  end;
end;
$function$;

revoke all on function private.execute_mark_token_no_show(uuid, uuid, uuid, integer, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function private.mark_token_no_show(
  p_clinic_id uuid,
  p_queue_token_id uuid,
  p_expected_token_version integer,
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
  v_gate record;
  v_hash text;
begin
  if p_clinic_id is null or p_queue_token_id is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, token, and idempotency key are required.');
  end if;
  if p_expected_token_version is null or p_expected_token_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid token version is required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('queue_lifecycle_write', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many queue updates. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_queue_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  v_hash := private.compute_queue_mutation_hash(
    v_user_id,
    'no_show',
    p_clinic_id,
    p_queue_token_id,
    p_expected_token_version
  );

  return private.execute_mark_token_no_show(
    v_user_id, p_clinic_id, p_queue_token_id, p_expected_token_version, p_idempotency_key, v_hash
  );
end;
$function$;

revoke all on function private.mark_token_no_show(uuid, uuid, integer, uuid)
  from public, anon, service_role;
grant execute on function private.mark_token_no_show(uuid, uuid, integer, uuid)
  to authenticated;

create or replace function public.mark_token_no_show(
  p_clinic_id uuid,
  p_queue_token_id uuid,
  p_expected_token_version integer,
  p_idempotency_key uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.mark_token_no_show(p_clinic_id, p_queue_token_id, p_expected_token_version, p_idempotency_key);
$function$;

revoke all on function public.mark_token_no_show(uuid, uuid, integer, uuid)
  from public, anon, service_role;
grant execute on function public.mark_token_no_show(uuid, uuid, integer, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Mark Unchecked-In Scheduled Appointment as No-Show (P2)
-- ---------------------------------------------------------------------------

create or replace function private.execute_mark_appointment_no_show(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_version integer,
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
  v_idem private.appointment_mutation_idempotency;
  v_appt public.appointments;
  v_updated public.appointments;
  v_event_id uuid;
  v_now timestamptz;
  v_snapshot jsonb;
  v_current_snapshot jsonb;
  v_err text;
begin
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;

  select cm.id into v_caller
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = p_actor_user_id
    and cm.status = 'active'::public.clinic_member_status;

  select
    a.doctor_profile_id,
    a.patient_id,
    a.booking_source,
    a.created_by,
    cd.clinic_member_id
  into v_peek
  from public.appointments a
  left join public.clinic_doctors cd
    on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id;

  if v_caller.id is not null then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (v_caller.id, coalesce(v_peek.clinic_member_id, v_caller.id))
    order by cm.id asc for share;

    select * into v_caller from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id = v_caller.id;
  end if;

  if v_caller.id is null
     or v_caller.status is distinct from 'active'::public.clinic_member_status
     or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can mark appointments as no-show.');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clinic_mut_idem:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  if not private.assert_no_cross_ledger_idempotency_conflict(
    p_clinic_id, p_idempotency_key, 'appointment_mutation', false
  ) then
    return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used for another operation at this clinic.');
  end if;

  select * into v_idem
  from private.appointment_mutation_idempotency ami
  where ami.clinic_id = p_clinic_id and ami.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.actor_type is distinct from 'clinic_staff'
       or v_idem.operation_type is distinct from 'no_show'
       or v_idem.appointment_id is distinct from p_appointment_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This no-show request key conflicts with another appointment operation.');
    end if;

    select * into v_appt from public.appointments a
    where a.clinic_id = p_clinic_id and a.id = p_appointment_id;
    if not found then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Appointment not found.');
    end if;

    v_current_snapshot := pg_catalog.jsonb_build_object(
      'id', v_appt.id,
      'clinic_id', v_appt.clinic_id,
      'appointment_code', v_appt.appointment_code,
      'status', v_appt.status,
      'version', v_appt.version
    );

    return private.rpc_success_response(
      'Existing no-show result returned for idempotent retry.',
      v_current_snapshot || pg_catalog.jsonb_build_object(
        'appointment_event_id', v_idem.appointment_event_id,
        'event_type', 'marked_no_show',
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_appt.version is distinct from v_idem.resulting_version),
        'replayed_mutation', v_idem.response_snapshot,
        'current_appointment', v_current_snapshot
      )
    );
  end if;

  if v_peek.doctor_profile_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested appointment was not found.');
  end if;

  if v_peek.booking_source = 'online'::public.appointment_booking_source and v_peek.created_by is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('online_cap:' || p_clinic_id::text),
      pg_catalog.hashtext(v_peek.created_by::text)
    );
  end if;

  perform p.id from public.patients p
  where p.clinic_id = p_clinic_id and p.id = v_peek.patient_id for share;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('doctor_booking'),
    pg_catalog.hashtext(v_peek.doctor_profile_id::text)
  );

  select * into v_appt from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
  for update;

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested appointment was not found.');
  end if;

  if v_appt.status = 'checked_in'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Checked-in appointments have an active queue token and must be marked no-show through queue token actions.');
  end if;
  if v_appt.status = 'no_show'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'This appointment has already been marked as no-show.');
  end if;
  if v_appt.status is distinct from 'scheduled'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Only unchecked-in scheduled appointments can be marked no-show here.');
  end if;

  if v_appt.version is distinct from p_expected_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Appointment details changed since loaded. Refresh before marking no-show.');
  end if;

  v_now := pg_catalog.clock_timestamp();

  if v_appt.end_at > v_now then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Unchecked-in scheduled appointments can only be marked no-show after their scheduled end time has passed.');
  end if;

  begin
    update public.appointments a
    set
      status = 'no_show'::public.appointment_status,
      version = v_appt.version + 1,
      updated_by = p_actor_user_id
    where a.clinic_id = p_clinic_id and a.id = p_appointment_id
    returning * into v_updated;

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
      v_updated.clinic_id, v_updated.id, 'marked_no_show'::public.appointment_event_type, v_updated.version,
      v_appt.status, v_updated.status,
      v_appt.appointment_date, v_appt.start_at, v_appt.end_at,
      v_appt.appointment_duration_minutes, v_appt.consultation_fee, v_appt.schedule_version,
      v_appt.reschedule_count, v_appt.patient_reschedule_count,
      v_updated.appointment_date, v_updated.start_at, v_updated.end_at,
      v_updated.appointment_duration_minutes, v_updated.consultation_fee, v_updated.schedule_version,
      v_updated.reschedule_count, v_updated.patient_reschedule_count,
      v_updated.currency, v_updated.timezone, null, p_actor_user_id, 'clinic_staff', v_caller.role::text,
      p_idempotency_key, v_now
    ) returning id into v_event_id;

    v_snapshot := pg_catalog.jsonb_build_object(
      'id', v_updated.id,
      'clinic_id', v_updated.clinic_id,
      'appointment_code', v_updated.appointment_code,
      'appointment_event_id', v_event_id,
      'event_type', 'marked_no_show',
      'status', v_updated.status,
      'version', v_updated.version,
      'appointment_date', v_updated.appointment_date,
      'start_at', v_updated.start_at,
      'end_at', v_updated.end_at
    );

    insert into private.appointment_mutation_idempotency (
      clinic_id, appointment_id, actor_user_id, actor_type, operation_type,
      idempotency_key, request_hash, expected_version, resulting_version,
      appointment_event_id, response_snapshot, created_at
    ) values (
      p_clinic_id, v_updated.id, p_actor_user_id, 'clinic_staff', 'no_show',
      p_idempotency_key, p_request_hash, p_expected_version, v_updated.version,
      v_event_id, v_snapshot, v_now
    );

    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
    values (
      p_clinic_id, p_actor_user_id, 'appointment.marked_no_show', 'appointment', v_updated.id::text,
      pg_catalog.jsonb_build_object(
        'appointment_code', v_updated.appointment_code,
        'event_id', v_event_id,
        'appointment_version', v_updated.version,
        'actor_role', v_caller.role::text,
        'appointment_date', v_updated.appointment_date,
        'start_at', v_updated.start_at,
        'end_at', v_updated.end_at,
        'idempotency_key', p_idempotency_key
      )
    );

    return private.rpc_success_response(
      'Appointment marked as no-show.',
      v_snapshot || pg_catalog.jsonb_build_object(
        'idempotent_replay', false,
        'superseded_by_later_changes', false,
        'replayed_mutation', v_snapshot,
        'current_appointment', v_snapshot
      )
    );
  exception
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'No-show update conflicted with another transaction. Refresh and try again.');
    when sqlstate '22023' or sqlstate '23514' or sqlstate '42501' then
      get stacked diagnostics v_err = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Unable to mark appointment as no-show.'));
  end;
end;
$function$;

revoke all on function private.execute_mark_appointment_no_show(uuid, uuid, uuid, integer, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function private.mark_appointment_no_show(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_version integer,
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
  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid appointment version is required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('appointment_no_show', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many no-show updates. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_appointment_mutation_hash(
    v_user_id, 'clinic_staff', 'no_show', p_clinic_id, p_appointment_id, p_expected_version, null
  );

  return private.execute_mark_appointment_no_show(
    v_user_id, p_clinic_id, p_appointment_id, p_expected_version, p_idempotency_key, v_hash
  );
end;
$function$;

revoke all on function private.mark_appointment_no_show(uuid, uuid, integer, uuid)
  from public, anon, service_role;
grant execute on function private.mark_appointment_no_show(uuid, uuid, integer, uuid)
  to authenticated;

create or replace function public.mark_appointment_no_show(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.mark_appointment_no_show(p_clinic_id, p_appointment_id, p_expected_version, p_idempotency_key);
$function$;

revoke all on function public.mark_appointment_no_show(uuid, uuid, integer, uuid)
  from public, anon, service_role;
grant execute on function public.mark_appointment_no_show(uuid, uuid, integer, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Close Stale Previous-Day Unstarted Tokens (D7: Owner/Manager only)
-- ---------------------------------------------------------------------------

create or replace function private.execute_close_stale_queue_tokens(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_queue_id uuid default null::uuid,
  p_idempotency_key uuid default null::uuid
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
  v_caller public.clinic_members;
  v_prior_audit public.audit_logs;
  v_q_rec record;
  v_doc_rec record;
  v_appt_rec record;
  v_tok_rec record;
  v_cq public.clinic_queues;
  v_appt public.appointments;
  v_appt_updated public.appointments;
  v_qt_updated public.queue_tokens;
  v_now timestamptz;
  v_clinic_today date;
  v_closed_count integer := 0;
  v_open_in_consult integer := 0;
  v_closed_tokens text[] := '{}'::text[];
  v_err text;
begin
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');

  select * into v_caller from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = p_actor_user_id
    and cm.status = 'active'::public.clinic_member_status
  for share;

  if not found or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners and managers can close previous-day unstarted queue tokens.');
  end if;

  if not private.is_queue_operations_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'FEATURE_DISABLED', 'Queue operations features are not currently enabled for this clinic.');
  end if;

  if p_queue_id is not null and not exists (
    select 1 from public.clinic_queues cq where cq.clinic_id = p_clinic_id and cq.id = p_queue_id
  ) then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested doctor queue was not found.');
  end if;

  if p_idempotency_key is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('clinic_mut_idem:' || p_clinic_id::text),
      pg_catalog.hashtext(p_idempotency_key::text)
    );

    if not private.assert_no_cross_ledger_idempotency_conflict(
      p_clinic_id, p_idempotency_key, 'stale_bulk_close', false
    ) then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used for another operation at this clinic.');
    end if;

    select * into v_prior_audit from public.audit_logs al
    where al.clinic_id = p_clinic_id
      and al.action = 'queue.stale_tokens_closed'
      and al.metadata ->> 'idempotency_key' = p_idempotency_key::text
    limit 1;

    if found then
      if v_prior_audit.actor_id is distinct from p_actor_user_id
         or (v_prior_audit.metadata ->> 'queue_id_filter') is distinct from coalesce(p_queue_id::text, 'all') then
        return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This bulk closure key conflicts with another operation.');
      end if;

      return private.rpc_success_response(
        'Existing stale token closure result returned for idempotent retry.',
        pg_catalog.jsonb_build_object(
          'closed_count', coalesce((v_prior_audit.metadata ->> 'closed_count')::integer, 0),
          'closed_token_displays', coalesce(v_prior_audit.metadata -> 'closed_token_displays', '[]'::jsonb),
          'open_in_consultation_count', coalesce((v_prior_audit.metadata ->> 'open_in_consultation_count')::integer, 0),
          'clinic_today', v_prior_audit.metadata ->> 'clinic_today',
          'idempotent_replay', true
        )
      );
    end if;
  end if;

  for v_q_rec in
    select cq.id
    from public.clinic_queues cq
    where cq.clinic_id = p_clinic_id
      and (p_queue_id is null or cq.id = p_queue_id)
    order by cq.id asc
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('queue_dispatch:' || p_clinic_id::text),
      pg_catalog.hashtext(v_q_rec.id::text)
    );
  end loop;

  v_now := pg_catalog.clock_timestamp();
  v_clinic_today := (v_now at time zone v_tz)::date;

  for v_doc_rec in
    select distinct qt.doctor_profile_id
    from public.queue_tokens qt
    where qt.clinic_id = p_clinic_id
      and (p_queue_id is null or qt.queue_id = p_queue_id)
      and qt.queue_date < v_clinic_today
      and qt.status in (
        'waiting'::public.queue_token_status,
        'called'::public.queue_token_status,
        'skipped'::public.queue_token_status
      )
    order by qt.doctor_profile_id asc
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('doctor_booking'),
      pg_catalog.hashtext(v_doc_rec.doctor_profile_id::text)
    );
  end loop;

  for v_appt_rec in
    select a.id
    from public.appointments a
    join public.queue_tokens qt
      on qt.clinic_id = a.clinic_id and qt.appointment_id = a.id
    where qt.clinic_id = p_clinic_id
      and (p_queue_id is null or qt.queue_id = p_queue_id)
      and qt.queue_date < v_clinic_today
      and qt.status in (
        'waiting'::public.queue_token_status,
        'called'::public.queue_token_status,
        'skipped'::public.queue_token_status
      )
    order by a.id asc
  loop
    perform a.id from public.appointments a
    where a.clinic_id = p_clinic_id and a.id = v_appt_rec.id for update;
  end loop;

  for v_q_rec in
    select cq.id
    from public.clinic_queues cq
    where cq.clinic_id = p_clinic_id
      and (p_queue_id is null or cq.id = p_queue_id)
    order by cq.id asc
  loop
    perform cq.id from public.clinic_queues cq
    where cq.clinic_id = p_clinic_id and cq.id = v_q_rec.id for update;
  end loop;

  for v_tok_rec in
    select qt.id
    from public.queue_tokens qt
    where qt.clinic_id = p_clinic_id
      and (p_queue_id is null or qt.queue_id = p_queue_id)
      and qt.queue_date < v_clinic_today
      and qt.status in (
        'waiting'::public.queue_token_status,
        'called'::public.queue_token_status,
        'skipped'::public.queue_token_status
      )
    order by qt.id asc
  loop
    perform qt.id from public.queue_tokens qt
    where qt.clinic_id = p_clinic_id and qt.id = v_tok_rec.id for update;
  end loop;

  begin
    for v_tok_rec in
      select qt.*
      from public.queue_tokens qt
      where qt.clinic_id = p_clinic_id
        and (p_queue_id is null or qt.queue_id = p_queue_id)
        and qt.queue_date < v_clinic_today
        and qt.status in (
          'waiting'::public.queue_token_status,
          'called'::public.queue_token_status,
          'skipped'::public.queue_token_status
        )
        and qt.visit_id is null
      order by qt.queue_date asc, qt.token_number asc
    loop
      select * into v_appt from public.appointments a
      where a.clinic_id = p_clinic_id and a.id = v_tok_rec.appointment_id;

      if v_appt.status = 'checked_in'::public.appointment_status then
        update public.appointments a
        set
          status = 'no_show'::public.appointment_status,
          version = v_appt.version + 1,
          updated_by = p_actor_user_id
        where a.clinic_id = p_clinic_id and a.id = v_appt.id
        returning * into v_appt_updated;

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
          v_appt_updated.clinic_id, v_appt_updated.id, 'marked_no_show'::public.appointment_event_type, v_appt_updated.version,
          v_appt.status, v_appt_updated.status,
          v_appt.appointment_date, v_appt.start_at, v_appt.end_at,
          v_appt.appointment_duration_minutes, v_appt.consultation_fee, v_appt.schedule_version,
          v_appt.reschedule_count, v_appt.patient_reschedule_count,
          v_appt_updated.appointment_date, v_appt_updated.start_at, v_appt_updated.end_at,
          v_appt_updated.appointment_duration_minutes, v_appt_updated.consultation_fee, v_appt_updated.schedule_version,
          v_appt_updated.reschedule_count, v_appt_updated.patient_reschedule_count,
          v_appt_updated.currency, v_appt_updated.timezone, null, p_actor_user_id, 'clinic_staff', v_caller.role::text,
          p_idempotency_key, v_now
        );

        update public.clinic_queues cq
        set
          token_event_seq = cq.token_event_seq + 1,
          snapshot_version = cq.snapshot_version + 1,
          updated_at = v_now
        where cq.id = v_tok_rec.queue_id
        returning * into v_cq;

        update public.queue_tokens qt
        set
          status = 'no_show'::public.queue_token_status,
          version = v_tok_rec.version + 1,
          no_show_at = v_now,
          no_show_by = p_actor_user_id,
          updated_by = p_actor_user_id,
          updated_at = v_now
        where qt.id = v_tok_rec.id
        returning * into v_qt_updated;

        insert into public.queue_events (
          clinic_id, queue_id, queue_token_id, queue_date,
          queue_seq, queue_snapshot_version, token_number, token_display,
          event_type, token_version, previous_status, new_status,
          previous_priority_tier, new_priority_tier,
          previous_effective_waiting_at, new_effective_waiting_at,
          priority_reason, actor_id, actor_role, mutation_idempotency_key,
          authority_epoch, origin_device_id, created_at
        ) values (
          p_clinic_id, v_cq.id, v_qt_updated.id, v_qt_updated.queue_date,
          v_cq.token_event_seq, v_cq.snapshot_version, v_qt_updated.token_number, v_qt_updated.token_display,
          'marked_no_show'::public.queue_event_type, v_qt_updated.version, v_tok_rec.status, v_qt_updated.status,
          v_tok_rec.priority_tier, v_tok_rec.priority_tier,
          v_tok_rec.effective_waiting_at, v_tok_rec.effective_waiting_at,
          v_tok_rec.priority_reason, p_actor_user_id, v_caller.role::text, p_idempotency_key,
          v_tok_rec.authority_epoch, v_tok_rec.origin_device_id, v_now
        );

        v_closed_count := v_closed_count + 1;
        v_closed_tokens := array_append(v_closed_tokens, v_qt_updated.token_display);
      end if;
    end loop;

    select count(*)::integer into v_open_in_consult
    from public.queue_tokens qt
    where qt.clinic_id = p_clinic_id
      and (p_queue_id is null or qt.queue_id = p_queue_id)
      and qt.queue_date < v_clinic_today
      and qt.status = 'in_consultation'::public.queue_token_status;

    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
    values (
      p_clinic_id,
      p_actor_user_id,
      'queue.stale_tokens_closed',
      'clinic_queue',
      coalesce(p_queue_id::text, p_clinic_id::text),
      pg_catalog.jsonb_build_object(
        'queue_id_filter', coalesce(p_queue_id::text, 'all'),
        'clinic_today', v_clinic_today,
        'closed_count', v_closed_count,
        'closed_token_displays', to_jsonb(v_closed_tokens),
        'open_in_consultation_count', v_open_in_consult,
        'actor_role', v_caller.role::text,
        'idempotency_key', p_idempotency_key
      )
    );

    return private.rpc_success_response(
      case
        when v_closed_count = 0 then 'No previous-day unstarted tokens needed closure.'
        else pg_catalog.format('Closed %s previous-day unstarted token(s) as no-show.', v_closed_count)
      end,
      pg_catalog.jsonb_build_object(
        'closed_count', v_closed_count,
        'closed_token_displays', to_jsonb(v_closed_tokens),
        'open_in_consultation_count', v_open_in_consult,
        'clinic_today', v_clinic_today,
        'idempotent_replay', false
      )
    );
  exception
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Closing stale tokens conflicted with another update. Please retry.');
    when sqlstate '22023' or sqlstate '23514' or sqlstate '42501' then
      get stacked diagnostics v_err = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Unable to close stale queue tokens.'));
  end;
end;
$function$;

revoke all on function private.execute_close_stale_queue_tokens(uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.close_stale_queue_tokens(
  p_clinic_id uuid,
  p_queue_id uuid default null::uuid,
  p_idempotency_key uuid default null::uuid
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
  v_gate record;
begin
  if p_clinic_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic identifier is required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('queue_bulk_close', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many stale-token cleanup requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_queue_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  return private.execute_close_stale_queue_tokens(v_user_id, p_clinic_id, p_queue_id, p_idempotency_key);
end;
$function$;

revoke all on function private.close_stale_queue_tokens(uuid, uuid, uuid)
  from public, anon, service_role;
grant execute on function private.close_stale_queue_tokens(uuid, uuid, uuid)
  to authenticated;

create or replace function public.close_stale_queue_tokens(
  p_clinic_id uuid,
  p_queue_id uuid default null::uuid,
  p_idempotency_key uuid default null::uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.close_stale_queue_tokens(p_clinic_id, p_queue_id, p_idempotency_key);
$function$;

revoke all on function public.close_stale_queue_tokens(uuid, uuid, uuid)
  from public, anon, service_role;
grant execute on function public.close_stale_queue_tokens(uuid, uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Update Clinic Queue Settings (Owner/Manager, config_version optimistic check)
-- ---------------------------------------------------------------------------

create or replace function private.update_clinic_queue_settings(
  p_clinic_id uuid,
  p_queue_id uuid,
  p_display_name text,
  p_room_label text,
  p_is_accepting_checkins boolean,
  p_is_active boolean,
  p_expected_config_version integer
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
  v_gate record;
  v_clinic public.clinics;
  v_caller public.clinic_members;
  v_cq public.clinic_queues;
  v_updated public.clinic_queues;
  v_name text := pg_catalog.btrim(coalesce(p_display_name, ''));
  v_room text := nullif(pg_catalog.btrim(coalesce(p_room_label, '')), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_err text;
begin
  if p_clinic_id is null or p_queue_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and queue identifiers are required.');
  end if;
  if p_expected_config_version is null or p_expected_config_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid queue configuration version is required.');
  end if;
  if p_is_accepting_checkins is null or p_is_active is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Queue active and accepting check-ins flags are required.');
  end if;

  if pg_catalog.char_length(v_name) < 2 or pg_catalog.char_length(v_name) > 120 or v_name ~ '[\x01-\x1F\x7F]' then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Queue display name must be 2 to 120 printable characters.');
  end if;
  if v_room is not null and (pg_catalog.char_length(v_room) > 40 or v_room ~ '[\x01-\x1F\x7F]') then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Room label must be at most 40 printable characters.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('queue_settings_write', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many queue settings updates. Wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_queue_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_caller from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status
  for share;

  if not found or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners and managers can update queue settings.');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('queue_dispatch:' || p_clinic_id::text),
    pg_catalog.hashtext(p_queue_id::text)
  );

  select * into v_cq from public.clinic_queues cq
  where cq.clinic_id = p_clinic_id and cq.id = p_queue_id
  for update;

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Doctor queue was not found.');
  end if;
  if v_cq.config_version is distinct from p_expected_config_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Queue settings changed since loaded. Refresh before saving.');
  end if;

  begin
    update public.clinic_queues cq
    set
      display_name = v_name,
      room_label = v_room,
      is_accepting_checkins = p_is_accepting_checkins,
      is_active = p_is_active,
      config_version = cq.config_version + 1,
      snapshot_version = cq.snapshot_version + 1,
      updated_by = v_user_id,
      updated_at = v_now
    where cq.id = v_cq.id
    returning * into v_updated;

    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
    values (
      p_clinic_id, v_user_id, 'queue.settings_updated', 'clinic_queue', v_updated.id::text,
      pg_catalog.jsonb_build_object(
        'queue_code', v_updated.queue_code,
        'display_name', v_updated.display_name,
        'room_label', v_updated.room_label,
        'is_accepting_checkins', v_updated.is_accepting_checkins,
        'is_active', v_updated.is_active,
        'config_version', v_updated.config_version,
        'actor_role', v_caller.role::text
      )
    );

    return private.rpc_success_response(
      'Queue settings updated successfully.',
      pg_catalog.jsonb_build_object(
        'id', v_updated.id,
        'clinic_id', v_updated.clinic_id,
        'clinic_doctor_id', v_updated.clinic_doctor_id,
        'queue_code', v_updated.queue_code,
        'display_name', v_updated.display_name,
        'room_label', v_updated.room_label,
        'is_accepting_checkins', v_updated.is_accepting_checkins,
        'is_active', v_updated.is_active,
        'config_version', v_updated.config_version,
        'token_event_seq', v_updated.token_event_seq,
        'snapshot_version', v_updated.snapshot_version,
        'updated_at', v_updated.updated_at
      )
    );
  exception
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid queue configuration.'));
  end;
end;
$function$;

revoke all on function private.update_clinic_queue_settings(uuid, uuid, text, text, boolean, boolean, integer)
  from public, anon, service_role;
grant execute on function private.update_clinic_queue_settings(uuid, uuid, text, text, boolean, boolean, integer)
  to authenticated;

create or replace function public.update_clinic_queue_settings(
  p_clinic_id uuid,
  p_queue_id uuid,
  p_display_name text,
  p_room_label text,
  p_is_accepting_checkins boolean,
  p_is_active boolean,
  p_expected_config_version integer
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.update_clinic_queue_settings(
    p_clinic_id, p_queue_id, p_display_name, p_room_label,
    p_is_accepting_checkins, p_is_active, p_expected_config_version
  );
$function$;

revoke all on function public.update_clinic_queue_settings(uuid, uuid, text, text, boolean, boolean, integer)
  from public, anon, service_role;
grant execute on function public.update_clinic_queue_settings(uuid, uuid, text, text, boolean, boolean, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 9. Read RPCs (Queues, Queue Board, Token Slip, Appointment Queue Stubs)
-- ---------------------------------------------------------------------------

create or replace function private.get_clinic_queues(p_clinic_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_rl record;
  v_gate record;
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_tz text := 'Asia/Kolkata';
  v_today date;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_queues jsonb := '[]'::jsonb;
  v_next_token integer := 1;
begin
  if p_clinic_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic identifier is required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('queue_board_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many queue requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_queue_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'You are not authorized to view clinic queues.');
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic practitioner association is required to view your queue.');
    end if;
    select cd.id into v_caller_cd_id from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
    if v_caller_cd_id is null then
      return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic practitioner association is required.');
    end if;
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_today := (pg_catalog.clock_timestamp() at time zone v_tz)::date;

  select coalesce(cqc.last_number, 0) + 1 into v_next_token
  from private.clinic_queue_counters cqc
  where cqc.clinic_id = p_clinic_id and cqc.scope_key = 'clinic' and cqc.counter_date = v_today;
  v_next_token := coalesce(v_next_token, 1);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', q.id,
        'clinic_id', q.clinic_id,
        'clinic_doctor_id', q.clinic_doctor_id,
        'doctor_profile_id', q.doctor_profile_id,
        'doctor_professional_name', dp.professional_name,
        'doctor_specialization', dp.specialization,
        'doctor_status', cd.status,
        'queue_code', q.queue_code,
        'display_name', q.display_name,
        'room_label', q.room_label,
        'is_accepting_checkins', q.is_accepting_checkins,
        'is_active', q.is_active,
        'ordering_policy', q.ordering_policy,
        'config_version', q.config_version,
        'token_event_seq', q.token_event_seq,
        'snapshot_version', q.snapshot_version,
        'waiting_count', (select count(*)::integer from public.queue_tokens qt where qt.clinic_id = q.clinic_id and qt.queue_id = q.id and qt.queue_date = v_today and qt.status = 'waiting'),
        'called_count', (select count(*)::integer from public.queue_tokens qt where qt.clinic_id = q.clinic_id and qt.queue_id = q.id and qt.queue_date = v_today and qt.status = 'called'),
        'skipped_count', (select count(*)::integer from public.queue_tokens qt where qt.clinic_id = q.clinic_id and qt.queue_id = q.id and qt.queue_date = v_today and qt.status = 'skipped'),
        'in_consultation_count', (select count(*)::integer from public.queue_tokens qt where qt.clinic_id = q.clinic_id and qt.queue_id = q.id and qt.queue_date = v_today and qt.status = 'in_consultation'),
        'completed_today_count', (select count(*)::integer from public.queue_tokens qt where qt.clinic_id = q.clinic_id and qt.queue_id = q.id and qt.queue_date = v_today and qt.status = 'completed'),
        'cancelled_today_count', (select count(*)::integer from public.queue_tokens qt where qt.clinic_id = q.clinic_id and qt.queue_id = q.id and qt.queue_date = v_today and qt.status = 'cancelled'),
        'no_show_today_count', (select count(*)::integer from public.queue_tokens qt where qt.clinic_id = q.clinic_id and qt.queue_id = q.id and qt.queue_date = v_today and qt.status = 'no_show'),
        'stale_unclosed_count', (select count(*)::integer from public.queue_tokens qt where qt.clinic_id = q.clinic_id and qt.queue_id = q.id and qt.queue_date < v_today and qt.status in ('waiting', 'called', 'skipped')),
        'open_in_consultation_stale_count', (select count(*)::integer from public.queue_tokens qt where qt.clinic_id = q.clinic_id and qt.queue_id = q.id and qt.queue_date < v_today and qt.status = 'in_consultation')
      )
      order by dp.professional_name asc, q.queue_code asc
    ),
    '[]'::jsonb
  )
  into v_queues
  from public.clinic_queues q
  join public.clinic_doctors cd on cd.clinic_id = q.clinic_id and cd.id = q.clinic_doctor_id
  join public.doctor_profiles dp on dp.id = q.doctor_profile_id
  where q.clinic_id = p_clinic_id
    and (v_member.role <> 'doctor'::public.clinic_role or (q.clinic_doctor_id = v_caller_cd_id and q.doctor_user_id = v_user_id));

  return private.rpc_success_response(
    'Clinic queues loaded.',
    pg_catalog.jsonb_build_object(
      'clinic_id', p_clinic_id,
      'clinic_timezone', v_tz,
      'clinic_today', v_today,
      'next_token_number', least(v_next_token, 999999),
      'scope', case when v_member.role = 'doctor'::public.clinic_role then 'own' else 'clinic' end,
      'queues', v_queues
    )
  );
end;
$function$;

revoke all on function private.get_clinic_queues(uuid)
  from public, anon, service_role;
grant execute on function private.get_clinic_queues(uuid)
  to authenticated;

create or replace function public.get_clinic_queues(p_clinic_id uuid)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.get_clinic_queues(p_clinic_id);
$function$;

revoke all on function public.get_clinic_queues(uuid)
  from public, anon, service_role;
grant execute on function public.get_clinic_queues(uuid)
  to authenticated;

create or replace function private.get_clinic_queue_board(
  p_clinic_id uuid,
  p_queue_date date default null::date,
  p_queue_id uuid default null::uuid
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
  v_gate record;
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_tz text := 'Asia/Kolkata';
  v_today date;
  v_target_date date;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_can_view_contact boolean := false;
  v_can_checkin boolean := false;
  v_queues jsonb := '[]'::jsonb;
  v_tokens jsonb := '[]'::jsonb;
  v_eligible jsonb := '[]'::jsonb;
  v_no_show_candidates jsonb := '[]'::jsonb;
  v_stale_count integer := 0;
  v_oldest_stale date := null;
  v_open_in_consult_stale integer := 0;
  v_next_token integer := 1;
begin
  if p_clinic_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic identifier is required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('queue_board_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many queue board requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_queue_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'You are not authorized to view the queue board for this clinic.');
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic practitioner association is required to view your queue.');
    end if;
    select cd.id into v_caller_cd_id from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
    if v_caller_cd_id is null then
      return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic practitioner association is required.');
    end if;
  end if;

  v_can_view_contact := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);
  v_can_checkin := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_today := (v_now at time zone v_tz)::date;
  v_target_date := coalesce(p_queue_date, v_today);

  if p_queue_id is not null and not exists (
    select 1 from public.clinic_queues q
    where q.clinic_id = p_clinic_id and q.id = p_queue_id
      and (v_member.role <> 'doctor'::public.clinic_role or (q.clinic_doctor_id = v_caller_cd_id and q.doctor_user_id = v_user_id))
  ) then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested doctor queue was not found.');
  end if;

  select coalesce(cqc.last_number, 0) + 1 into v_next_token
  from private.clinic_queue_counters cqc
  where cqc.clinic_id = p_clinic_id and cqc.scope_key = 'clinic' and cqc.counter_date = v_today;
  v_next_token := coalesce(v_next_token, 1);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', q.id,
        'clinic_doctor_id', q.clinic_doctor_id,
        'doctor_professional_name', dp.professional_name,
        'doctor_specialization', dp.specialization,
        'doctor_status', cd.status,
        'queue_code', q.queue_code,
        'display_name', q.display_name,
        'room_label', q.room_label,
        'is_accepting_checkins', q.is_accepting_checkins,
        'is_active', q.is_active,
        'config_version', q.config_version,
        'token_event_seq', q.token_event_seq,
        'snapshot_version', q.snapshot_version
      )
      order by dp.professional_name asc, q.queue_code asc
    ),
    '[]'::jsonb
  ) into v_queues
  from public.clinic_queues q
  join public.clinic_doctors cd on cd.clinic_id = q.clinic_id and cd.id = q.clinic_doctor_id
  join public.doctor_profiles dp on dp.id = q.doctor_profile_id
  where q.clinic_id = p_clinic_id
    and (v_member.role <> 'doctor'::public.clinic_role or (q.clinic_doctor_id = v_caller_cd_id and q.doctor_user_id = v_user_id));

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'token_id', qt.id,
        'queue_id', qt.queue_id,
        'queue_display_name', q.display_name,
        'room_label', q.room_label,
        'queue_date', qt.queue_date,
        'timezone', qt.timezone,
        'token_number', qt.token_number,
        'token_display', qt.token_display,
        'status', qt.status,
        'version', qt.version,
        'priority_tier', qt.priority_tier,
        'priority_reason', qt.priority_reason,
        'effective_waiting_at', qt.effective_waiting_at,
        'checked_in_at', qt.checked_in_at,
        'called_at', qt.called_at,
        'skipped_at', qt.skipped_at,
        'consultation_started_at', qt.consultation_started_at,
        'completed_at', qt.completed_at,
        'cancelled_at', qt.cancelled_at,
        'no_show_at', qt.no_show_at,
        'appointment_id', qt.appointment_id,
        'appointment_code', a.appointment_code,
        'appointment_start_at', a.start_at,
        'appointment_end_at', a.end_at,
        'appointment_status', a.status,
        'booking_source', a.booking_source,
        'patient_id', qt.patient_id,
        'patient_code', p.patient_code,
        'patient_full_name', p.full_name,
        'patient_status', p.status,
        'patient_phone', case when v_can_view_contact then p.phone else null::text end,
        'clinic_doctor_id', qt.clinic_doctor_id,
        'doctor_professional_name', dp.professional_name,
        'doctor_specialization', dp.specialization,
        'visit_id', qt.visit_id,
        'can_undo_check_in', (
          v_can_checkin
          and qt.queue_date = v_today
          and qt.visit_id is null
          and qt.status in ('waiting', 'called', 'skipped')
        ),
        'can_mark_no_show', (
          v_can_checkin
          and qt.visit_id is null
          and qt.status in ('waiting', 'called', 'skipped')
        )
      )
      order by
        case qt.status
          when 'called' then 1
          when 'in_consultation' then 2
          when 'waiting' then 3
          when 'skipped' then 4
          when 'completed' then 5
          when 'no_show' then 6
          when 'cancelled' then 7
          else 9
        end asc,
        qt.priority_tier desc,
        qt.effective_waiting_at asc,
        qt.token_number asc
    ),
    '[]'::jsonb
  ) into v_tokens
  from public.queue_tokens qt
  join public.clinic_queues q on q.clinic_id = qt.clinic_id and q.id = qt.queue_id
  join public.appointments a on a.clinic_id = qt.clinic_id and a.id = qt.appointment_id
  join public.patients p on p.clinic_id = qt.clinic_id and p.id = qt.patient_id
  join public.doctor_profiles dp on dp.id = qt.doctor_profile_id
  where qt.clinic_id = p_clinic_id
    and qt.queue_date = v_target_date
    and (p_queue_id is null or qt.queue_id = p_queue_id)
    and (v_member.role <> 'doctor'::public.clinic_role or (qt.clinic_doctor_id = v_caller_cd_id and qt.doctor_user_id = v_user_id));

  if v_can_checkin and v_target_date = v_today then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'appointment_id', a.id,
          'appointment_code', a.appointment_code,
          'appointment_date', a.appointment_date,
          'start_at', a.start_at,
          'end_at', a.end_at,
          'booking_source', a.booking_source,
          'version', a.version,
          'patient_id', a.patient_id,
          'patient_code', p.patient_code,
          'patient_full_name', p.full_name,
          'patient_phone', p.phone,
          'patient_status', p.status,
          'clinic_doctor_id', a.clinic_doctor_id,
          'doctor_professional_name', dp.professional_name,
          'doctor_specialization', dp.specialization,
          'queue_id', q.id,
          'queue_display_name', q.display_name,
          'room_label', q.room_label,
          'queue_accepting_checkins', (q.is_active and q.is_accepting_checkins),
          'is_past_scheduled_end', (a.end_at <= v_now),
          'is_late_arrival', (a.start_at <= v_now)
        )
        order by a.start_at asc, a.id asc
      ),
      '[]'::jsonb
    ) into v_eligible
    from public.appointments a
    join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
    join public.clinic_doctors cd on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
    join public.doctor_profiles dp on dp.id = a.doctor_profile_id
    left join public.clinic_queues q on q.clinic_id = a.clinic_id and q.clinic_doctor_id = a.clinic_doctor_id
    where a.clinic_id = p_clinic_id
      and a.appointment_date = v_today
      and a.status = 'scheduled'::public.appointment_status
      and p.status = 'active'::public.patient_status
      and cd.status = 'active'::public.clinic_doctor_status
      and (p_queue_id is null or q.id = p_queue_id);

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'appointment_id', a.id,
          'appointment_code', a.appointment_code,
          'appointment_date', a.appointment_date,
          'start_at', a.start_at,
          'end_at', a.end_at,
          'booking_source', a.booking_source,
          'version', a.version,
          'patient_id', a.patient_id,
          'patient_code', p.patient_code,
          'patient_full_name', p.full_name,
          'patient_phone', p.phone,
          'clinic_doctor_id', a.clinic_doctor_id,
          'doctor_professional_name', dp.professional_name
        )
        order by a.end_at asc, a.id asc
      ),
      '[]'::jsonb
    ) into v_no_show_candidates
    from public.appointments a
    join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
    join public.doctor_profiles dp on dp.id = a.doctor_profile_id
    left join public.clinic_queues q on q.clinic_id = a.clinic_id and q.clinic_doctor_id = a.clinic_doctor_id
    where a.clinic_id = p_clinic_id
      and a.appointment_date = v_today
      and a.status = 'scheduled'::public.appointment_status
      and a.end_at <= v_now
      and (p_queue_id is null or q.id = p_queue_id);
  end if;

  select count(*)::integer, min(qt.queue_date)
  into v_stale_count, v_oldest_stale
  from public.queue_tokens qt
  where qt.clinic_id = p_clinic_id
    and qt.queue_date < v_today
    and qt.status in ('waiting', 'called', 'skipped')
    and (p_queue_id is null or qt.queue_id = p_queue_id)
    and (v_member.role <> 'doctor'::public.clinic_role or (qt.clinic_doctor_id = v_caller_cd_id and qt.doctor_user_id = v_user_id));

  select count(*)::integer into v_open_in_consult_stale
  from public.queue_tokens qt
  where qt.clinic_id = p_clinic_id
    and qt.queue_date < v_today
    and qt.status = 'in_consultation'::public.queue_token_status
    and (p_queue_id is null or qt.queue_id = p_queue_id)
    and (v_member.role <> 'doctor'::public.clinic_role or (qt.clinic_doctor_id = v_caller_cd_id and qt.doctor_user_id = v_user_id));

  return private.rpc_success_response(
    'Queue board loaded.',
    pg_catalog.jsonb_build_object(
      'clinic_id', p_clinic_id,
      'clinic_timezone', v_tz,
      'clinic_today', v_today,
      'selected_date', v_target_date,
      'next_token_number', least(v_next_token, 999999),
      'scope', case when v_member.role = 'doctor'::public.clinic_role then 'own' else 'clinic' end,
      'can_checkin', v_can_checkin,
      'can_manage_settings', v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role),
      'can_close_stale_tokens', v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role),
      'queues', v_queues,
      'tokens', v_tokens,
      'eligible_appointments', v_eligible,
      'past_due_no_show_appointments', v_no_show_candidates,
      'stale_summary', pg_catalog.jsonb_build_object(
        'stale_count', coalesce(v_stale_count, 0),
        'oldest_stale_date', v_oldest_stale,
        'open_in_consultation_count', coalesce(v_open_in_consult_stale, 0)
      )
    )
  );
end;
$function$;

revoke all on function private.get_clinic_queue_board(uuid, date, uuid)
  from public, anon, service_role;
grant execute on function private.get_clinic_queue_board(uuid, date, uuid)
  to authenticated;

create or replace function public.get_clinic_queue_board(
  p_clinic_id uuid,
  p_queue_date date default null::date,
  p_queue_id uuid default null::uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.get_clinic_queue_board(p_clinic_id, p_queue_date, p_queue_id);
$function$;

revoke all on function public.get_clinic_queue_board(uuid, date, uuid)
  from public, anon, service_role;
grant execute on function public.get_clinic_queue_board(uuid, date, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 10. Printable Token Slip Reader (Auth-gated, read-only, minimal PHI)
-- ---------------------------------------------------------------------------

create or replace function private.get_queue_token_slip(
  p_clinic_id uuid,
  p_queue_token_id uuid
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
  v_gate record;
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_member public.clinic_members;
  v_row record;
begin
  if p_clinic_id is null or p_queue_token_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and token identifiers are required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('queue_slip_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many token slip requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_queue_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can view printable token slips.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id;

  select
    qt.id as token_id,
    qt.clinic_id,
    qt.queue_id,
    q.queue_code,
    q.display_name as queue_display_name,
    q.room_label,
    qt.queue_date,
    qt.timezone,
    qt.token_number,
    qt.token_display,
    qt.status as token_status,
    qt.checked_in_at,
    qt.appointment_id,
    a.appointment_code,
    a.start_at as appointment_start_at,
    p.patient_code,
    dp.professional_name as doctor_professional_name,
    dp.specialization as doctor_specialization
  into v_row
  from public.queue_tokens qt
  join public.clinic_queues q on q.clinic_id = qt.clinic_id and q.id = qt.queue_id
  join public.appointments a on a.clinic_id = qt.clinic_id and a.id = qt.appointment_id
  join public.patients p on p.clinic_id = qt.clinic_id and p.id = qt.patient_id
  join public.doctor_profiles dp on dp.id = qt.doctor_profile_id
  where qt.clinic_id = p_clinic_id and qt.id = p_queue_token_id;

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Queue token slip was not found.');
  end if;

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
  values (
    p_clinic_id, v_user_id, 'queue.slip_viewed', 'queue_token', v_row.token_id::text,
    pg_catalog.jsonb_build_object(
      'token_number', v_row.token_number,
      'token_display', v_row.token_display,
      'appointment_code', v_row.appointment_code,
      'actor_role', v_member.role::text
    )
  );

  return private.rpc_success_response(
    'Token slip loaded.',
    pg_catalog.jsonb_build_object(
      'token_id', v_row.token_id,
      'clinic_id', v_row.clinic_id,
      'clinic_name', v_clinic.name,
      'clinic_phone', coalesce(v_cs.public_booking_contact_phone, v_clinic.phone),
      'clinic_city', v_clinic.city,
      'clinic_state', v_clinic.state,
      'queue_id', v_row.queue_id,
      'queue_code', v_row.queue_code,
      'queue_display_name', v_row.queue_display_name,
      'room_label', v_row.room_label,
      'queue_date', v_row.queue_date,
      'timezone', v_row.timezone,
      'token_number', v_row.token_number,
      'token_display', v_row.token_display,
      'token_status', v_row.token_status,
      'checked_in_at', v_row.checked_in_at,
      'appointment_id', v_row.appointment_id,
      'appointment_code', v_row.appointment_code,
      'appointment_start_at', v_row.appointment_start_at,
      'patient_code', v_row.patient_code,
      'doctor_professional_name', v_row.doctor_professional_name,
      'doctor_specialization', v_row.doctor_specialization
    )
  );
end;
$function$;

revoke all on function private.get_queue_token_slip(uuid, uuid)
  from public, anon, service_role;
grant execute on function private.get_queue_token_slip(uuid, uuid)
  to authenticated;

create or replace function public.get_queue_token_slip(
  p_clinic_id uuid,
  p_queue_token_id uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.get_queue_token_slip(p_clinic_id, p_queue_token_id);
$function$;

revoke all on function public.get_queue_token_slip(uuid, uuid)
  from public, anon, service_role;
grant execute on function public.get_queue_token_slip(uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 11. Appointment Detail & Directory Queue Stubs (Launch-Gated)
-- ---------------------------------------------------------------------------

create or replace function private.get_appointment_queue_stub(
  p_clinic_id uuid,
  p_appointment_id uuid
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
  v_gate record;
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_tz text := 'Asia/Kolkata';
  v_today date;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_appt public.appointments;
  v_patient_status public.patient_status;
  v_cd_status public.clinic_doctor_status;
  v_cq public.clinic_queues;
  v_qt public.queue_tokens;
  v_can_desk boolean := false;
begin
  if p_clinic_id is null or p_appointment_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and appointment identifiers are required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('queue_board_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many queue requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_queue_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Unauthorized.');
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic practitioner association is required.');
    end if;
    select cd.id into v_caller_cd_id from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
    if v_caller_cd_id is null then
      return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic practitioner association is required.');
    end if;
  end if;

  v_can_desk := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);

  select * into v_appt from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
    and (v_member.role <> 'doctor'::public.clinic_role or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id));

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Appointment not found.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_today := (v_now at time zone v_tz)::date;

  select pt.status into v_patient_status from public.patients pt where pt.clinic_id = p_clinic_id and pt.id = v_appt.patient_id;
  select cd.status into v_cd_status from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = v_appt.clinic_doctor_id;
  select * into v_cq from public.clinic_queues cq where cq.clinic_id = p_clinic_id and cq.clinic_doctor_id = v_appt.clinic_doctor_id;

  select * into v_qt from public.queue_tokens qt
  where qt.clinic_id = p_clinic_id and qt.appointment_id = v_appt.id
  order by (qt.status <> 'cancelled'::public.queue_token_status) desc, qt.checked_in_at desc
  limit 1;

  return private.rpc_success_response(
    'Appointment queue status loaded.',
    pg_catalog.jsonb_build_object(
      'has_token', (v_qt.id is not null),
      'has_active_token', (v_qt.id is not null and v_qt.status <> 'cancelled'::public.queue_token_status),
      'token_id', v_qt.id,
      'token_number', v_qt.token_number,
      'token_display', v_qt.token_display,
      'token_status', v_qt.status,
      'token_version', v_qt.version,
      'queue_id', coalesce(v_qt.queue_id, v_cq.id),
      'queue_display_name', v_cq.display_name,
      'room_label', v_cq.room_label,
      'queue_date', v_qt.queue_date,
      'checked_in_at', v_qt.checked_in_at,
      'clinic_today', v_today,
      'can_check_in', (
        v_can_desk
        and v_appt.status = 'scheduled'::public.appointment_status
        and v_appt.appointment_date = v_today
        and v_patient_status = 'active'::public.patient_status
        and v_cd_status = 'active'::public.clinic_doctor_status
        and v_cq.id is not null
        and v_cq.is_active
        and v_cq.is_accepting_checkins
        and (v_qt.id is null or v_qt.status = 'cancelled'::public.queue_token_status)
      ),
      'can_undo_check_in', (
        v_can_desk
        and v_qt.id is not null
        and v_qt.queue_date = v_today
        and v_qt.visit_id is null
        and v_qt.status in ('waiting', 'called', 'skipped')
        and v_appt.status = 'checked_in'::public.appointment_status
      ),
      'can_mark_token_no_show', (
        v_can_desk
        and v_qt.id is not null
        and v_qt.visit_id is null
        and v_qt.status in ('waiting', 'called', 'skipped')
        and v_appt.status = 'checked_in'::public.appointment_status
      ),
      'can_mark_appointment_no_show', (
        v_can_desk
        and v_appt.status = 'scheduled'::public.appointment_status
        and v_appt.end_at <= v_now
      ),
      'can_print_slip', (
        v_can_desk
        and v_qt.id is not null
        and v_qt.status <> 'cancelled'::public.queue_token_status
      )
    )
  );
end;
$function$;

revoke all on function private.get_appointment_queue_stub(uuid, uuid)
  from public, anon, service_role;
grant execute on function private.get_appointment_queue_stub(uuid, uuid)
  to authenticated;

create or replace function public.get_appointment_queue_stub(
  p_clinic_id uuid,
  p_appointment_id uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.get_appointment_queue_stub(p_clinic_id, p_appointment_id);
$function$;

revoke all on function public.get_appointment_queue_stub(uuid, uuid)
  from public, anon, service_role;
grant execute on function public.get_appointment_queue_stub(uuid, uuid)
  to authenticated;

create or replace function private.get_clinic_appointment_queue_stubs(
  p_clinic_id uuid,
  p_appointment_ids uuid[]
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
  v_gate record;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_ids uuid[] := coalesce(p_appointment_ids, '{}'::uuid[]);
  v_stubs jsonb := '[]'::jsonb;
begin
  if p_clinic_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic identifier is required.');
  end if;
  if coalesce(array_length(v_ids, 1), 0) > 50 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'At most 50 appointment IDs may be queried at once.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('queue_board_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many queue requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_queue_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Unauthorized.');
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic practitioner association is required.');
    end if;
    select cd.id into v_caller_cd_id from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
    if v_caller_cd_id is null then
      return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic practitioner association is required.');
    end if;
  end if;

  if coalesce(array_length(v_ids, 1), 0) > 0 then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'appointment_id', qt.appointment_id,
          'token_id', qt.id,
          'token_number', qt.token_number,
          'token_display', qt.token_display,
          'token_status', qt.status,
          'token_version', qt.version,
          'queue_id', qt.queue_id,
          'checked_in_at', qt.checked_in_at
        )
      ),
      '[]'::jsonb
    ) into v_stubs
    from public.queue_tokens qt
    join public.appointments a on a.clinic_id = qt.clinic_id and a.id = qt.appointment_id
    where qt.clinic_id = p_clinic_id
      and qt.appointment_id = any(v_ids)
      and qt.status <> 'cancelled'::public.queue_token_status
      and (v_member.role <> 'doctor'::public.clinic_role or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id));
  end if;

  return private.rpc_success_response(
    'Appointment queue stubs loaded.',
    pg_catalog.jsonb_build_object('stubs', v_stubs)
  );
end;
$function$;

revoke all on function private.get_clinic_appointment_queue_stubs(uuid, uuid[])
  from public, anon, service_role;
grant execute on function private.get_clinic_appointment_queue_stubs(uuid, uuid[])
  to authenticated;

create or replace function public.get_clinic_appointment_queue_stubs(
  p_clinic_id uuid,
  p_appointment_ids uuid[]
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.get_clinic_appointment_queue_stubs(p_clinic_id, p_appointment_ids);
$function$;

revoke all on function public.get_clinic_appointment_queue_stubs(uuid, uuid[])
  from public, anon, service_role;
grant execute on function public.get_clinic_appointment_queue_stubs(uuid, uuid[])
  to authenticated;
