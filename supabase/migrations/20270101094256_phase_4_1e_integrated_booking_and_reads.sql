-- Phase 4.1e: Update appointment cancellation/rescheduling/booking, visit stub,
-- online portal active view, and operational summary v2 for checked_in and no_show states.

alter table private.appointment_mutation_idempotency
  drop constraint if exists appointment_mutation_idempotency_operation_type_check;

alter table private.appointment_mutation_idempotency
  add constraint appointment_mutation_idempotency_operation_type_check
  check (
    operation_type = any (
      array[
        'cancel'::text,
        'reschedule'::text,
        'start_consultation'::text,
        'complete_consultation'::text,
        'no_show'::text
      ]
    )
  );

create or replace function private.execute_appointment_cancellation(
  p_actor_user_id uuid,
  p_actor_type text,
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_reason_code public.appointment_change_reason,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_hash text,
  p_caller_member_id uuid default null::uuid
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
  v_actor_role text;
  v_idem private.appointment_mutation_idempotency;
  v_link public.patient_account_links;
  v_appt public.appointments;
  v_updated public.appointments;
  v_cq public.clinic_queues;
  v_qt public.queue_tokens;
  v_prev_qt_status public.queue_token_status;
  v_q_event_id uuid;
  v_event_id uuid;
  v_now timestamptz;
  v_cutoff timestamptz;
  v_cutoff_minutes integer := 120;
  v_mut_snapshot jsonb;
  v_current_snapshot jsonb;
  v_err text;
begin
  -- Rank 1: clinics FOR SHARE
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for appointment modifications.');
  end if;

  -- Rank 2: clinic_settings FOR SHARE
  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;

  -- Peek immutable appointment identifiers without row lock
  select
    a.doctor_profile_id,
    a.clinic_doctor_id,
    a.patient_id,
    a.booking_source,
    a.booking_actor_type,
    a.created_by,
    a.online_patient_link_id,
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
  if p_actor_type = 'clinic_staff' then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (p_caller_member_id, coalesce(v_peek.clinic_member_id, p_caller_member_id))
    order by cm.id asc for share;

    select * into v_caller from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id = p_caller_member_id;
    if not found or v_caller.status is distinct from 'active'::public.clinic_member_status
       or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can cancel appointments.');
    end if;
    v_actor_role := v_caller.role::text;
  else
    if v_peek.clinic_member_id is not null then
      perform cm.id from public.clinic_members cm
      where cm.clinic_id = p_clinic_id and cm.id = v_peek.clinic_member_id for share;
    end if;
    v_actor_role := 'patient_account';
  end if;

  -- Rank 4a: Unified cross-ledger clinic mutation idempotency lock + replay check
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
       or v_idem.actor_type is distinct from p_actor_type
       or v_idem.operation_type is distinct from 'cancel'
       or v_idem.appointment_id is distinct from p_appointment_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This cancellation request key conflicts with another appointment operation.');
    end if;

    if p_actor_type = 'patient_account' then
      if v_peek.online_patient_link_id is null
         or v_peek.booking_source is distinct from 'online'::public.appointment_booking_source
         or v_peek.booking_actor_type is distinct from 'patient_account'
         or v_peek.created_by is distinct from p_actor_user_id then
        return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
      end if;

      select * into v_link
      from public.patient_account_links pal
      where pal.clinic_id = p_clinic_id
        and pal.id = v_peek.online_patient_link_id
        and pal.patient_id = v_peek.patient_id
        and pal.user_id = p_actor_user_id
        and pal.link_status = 'active'::public.patient_account_link_status
      for share;
      if not found then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Your link to this patient profile is inactive or revoked.');
      end if;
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
      'version', v_appt.version,
      'appointment_date', v_appt.appointment_date,
      'start_at', v_appt.start_at,
      'end_at', v_appt.end_at,
      'appointment_duration_minutes', v_appt.appointment_duration_minutes,
      'consultation_fee', v_appt.consultation_fee,
      'currency', v_appt.currency,
      'timezone', v_appt.timezone,
      'schedule_version', v_appt.schedule_version,
      'booking_source', v_appt.booking_source,
      'reschedule_count', v_appt.reschedule_count,
      'patient_reschedule_count', v_appt.patient_reschedule_count,
      'last_rescheduled_at', v_appt.last_rescheduled_at,
      'last_reschedule_reason_code', v_appt.last_reschedule_reason_code,
      'cancelled_at', v_appt.cancelled_at,
      'cancellation_reason_code', v_appt.cancellation_reason_code
    );

    return private.rpc_success_response(
      'Existing cancellation result returned for idempotent retry.',
      v_current_snapshot || pg_catalog.jsonb_build_object(
        'appointment_event_id', v_idem.appointment_event_id,
        'event_type', 'cancelled',
        'reason_code', v_idem.response_snapshot ->> 'reason_code',
        'actor_type', v_idem.actor_type,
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

  -- Rank 4b-i: Online capacity lock using original appointment creator
  if v_peek.booking_source = 'online'::public.appointment_booking_source
     and v_peek.created_by is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('online_cap:' || p_clinic_id::text),
      pg_catalog.hashtext(v_peek.created_by::text)
    );
  end if;

  -- Rank 4b-ii: Queue dispatch lock when paired queue exists
  if v_peek.queue_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('queue_dispatch:' || p_clinic_id::text),
      pg_catalog.hashtext(v_peek.queue_id::text)
    );
  end if;

  -- Rank 6: Patients & patient_account_links FOR SHARE (archived patient must NOT block cancellation)
  if v_peek.patient_id is not null then
    perform p.id from public.patients p
    where p.clinic_id = p_clinic_id and p.id = v_peek.patient_id for share;
  end if;

  if p_actor_type = 'patient_account' then
    if v_peek.booking_source is distinct from 'online'::public.appointment_booking_source
       or v_peek.booking_actor_type is distinct from 'patient_account'
       or v_peek.created_by is distinct from p_actor_user_id
       or v_peek.online_patient_link_id is null then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
    end if;

    select * into v_link
    from public.patient_account_links pal
    where pal.clinic_id = p_clinic_id
      and pal.id = v_peek.online_patient_link_id
      and pal.patient_id = v_peek.patient_id
      and pal.user_id = p_actor_user_id
    for share;

    if not found then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
    end if;

    if v_link.link_status is distinct from 'active'::public.patient_account_link_status then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Your link to this patient profile is inactive or revoked.');
    end if;
  end if;

  -- Rank 7a: doctor_booking advisory lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('doctor_booking'),
    pg_catalog.hashtext(v_peek.doctor_profile_id::text)
  );

  -- Rank 7b: appointments FOR UPDATE
  select * into v_appt
  from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
  for update;

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested appointment was not found.');
  end if;

  if p_actor_type = 'patient_account' and (
       v_appt.booking_source is distinct from 'online'::public.appointment_booking_source
       or v_appt.booking_actor_type is distinct from 'patient_account'
       or v_appt.created_by is distinct from p_actor_user_id
       or v_appt.online_patient_link_id is null
     ) then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
  end if;

  if v_appt.status = 'cancelled'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'This appointment has already been cancelled.');
  end if;

  if p_actor_type = 'patient_account' then
    if v_appt.status = 'checked_in'::public.appointment_status then
      return private.rpc_error_response(409, 'INVALID_STATE', 'This appointment has already been checked in at the clinic desk and can no longer be cancelled online. Please contact the clinic desk.');
    end if;
    if v_appt.status is distinct from 'scheduled'::public.appointment_status then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Only scheduled appointments can be cancelled.');
    end if;
  else
    if v_appt.status not in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status) then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Only scheduled or checked-in appointments can be cancelled.');
    end if;
  end if;

  if v_appt.version is distinct from p_expected_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Appointment details changed since loaded. Refresh and review the latest appointment state.');
  end if;

  v_now := pg_catalog.clock_timestamp();

  -- Pre-start rule applies strictly to unchecked-in scheduled appointments; checked-in tokens may be cancelled by staff on desk
  if v_appt.status = 'scheduled'::public.appointment_status and v_appt.start_at <= v_now then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Appointments cannot be cancelled at or after their scheduled start time.');
  end if;

  if p_actor_type = 'patient_account' then
    if coalesce(v_cs.allow_patient_self_cancellation, true) is distinct from true then
      return private.rpc_error_response(403, 'POLICY_RESTRICTED', 'Online self-service cancellation is currently disabled by clinic policy. Please contact the clinic desk.');
    end if;

    v_cutoff_minutes := greatest(0, coalesce(v_cs.patient_cancellation_cutoff_minutes, 120));
    v_cutoff := v_appt.start_at - pg_catalog.make_interval(mins => v_cutoff_minutes);
    if v_now > v_cutoff then
      return private.rpc_error_response_with_data(
        409,
        'POLICY_WINDOW_EXPIRED',
        pg_catalog.format('Online cancellation requires at least %s minutes notice before start time. Please contact the clinic desk.', v_cutoff_minutes),
        pg_catalog.jsonb_build_object('cutoff_minutes', v_cutoff_minutes, 'deadline_at', v_cutoff)
      );
    end if;
  end if;

  -- Rank 8a: Update appointment + append event
  update public.appointments a
  set
    status = 'cancelled'::public.appointment_status,
    version = v_appt.version + 1,
    cancelled_at = v_now,
    cancelled_by = p_actor_user_id,
    cancelled_by_actor_type = p_actor_type,
    cancellation_reason_code = p_reason_code,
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
    v_updated.clinic_id, v_updated.id, 'cancelled'::public.appointment_event_type, v_updated.version,
    v_appt.status, v_updated.status,
    v_appt.appointment_date, v_appt.start_at, v_appt.end_at,
    v_appt.appointment_duration_minutes, v_appt.consultation_fee, v_appt.schedule_version,
    v_appt.reschedule_count, v_appt.patient_reschedule_count,
    v_updated.appointment_date, v_updated.start_at, v_updated.end_at,
    v_updated.appointment_duration_minutes, v_updated.consultation_fee, v_updated.schedule_version,
    v_updated.reschedule_count, v_updated.patient_reschedule_count,
    v_updated.currency, v_updated.timezone, p_reason_code, p_actor_user_id, p_actor_type, v_actor_role,
    p_idempotency_key, v_now
  ) returning id into v_event_id;

  -- Rank 8b -> 8c: Atomically retire any active pre-consultation queue token if checked_in
  if v_appt.status = 'checked_in'::public.appointment_status then
    select * into v_cq
    from public.clinic_queues cq
    where cq.clinic_id = p_clinic_id and cq.clinic_doctor_id = v_appt.clinic_doctor_id
    for update;

    select * into v_qt
    from public.queue_tokens qt
    where qt.clinic_id = p_clinic_id
      and qt.appointment_id = v_appt.id
      and qt.status in (
        'waiting'::public.queue_token_status,
        'called'::public.queue_token_status,
        'skipped'::public.queue_token_status
      )
    for update;

    if found and v_cq.id is not null then
      v_prev_qt_status := v_qt.status;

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
        version = qt.version + 1,
        cancelled_at = v_now,
        cancelled_by = p_actor_user_id,
        updated_by = p_actor_user_id,
        updated_at = v_now
      where qt.id = v_qt.id
      returning * into v_qt;

      insert into public.queue_events (
        clinic_id, queue_id, queue_token_id, queue_date,
        queue_seq, queue_snapshot_version, token_number, token_display,
        event_type, token_version, previous_status, new_status,
        previous_priority_tier, new_priority_tier,
        previous_effective_waiting_at, new_effective_waiting_at,
        priority_reason, actor_id, actor_role, mutation_idempotency_key,
        authority_epoch, origin_device_id, created_at
      ) values (
        p_clinic_id, v_cq.id, v_qt.id, v_qt.queue_date,
        v_cq.token_event_seq, v_cq.snapshot_version, v_qt.token_number, v_qt.token_display,
        'cancelled'::public.queue_event_type, v_qt.version, v_prev_qt_status, v_qt.status,
        v_qt.priority_tier, v_qt.priority_tier,
        v_qt.effective_waiting_at, v_qt.effective_waiting_at,
        v_qt.priority_reason, p_actor_user_id, v_actor_role, p_idempotency_key,
        v_qt.authority_epoch, v_qt.origin_device_id, v_now
      ) returning id into v_q_event_id;
    end if;
  end if;

  v_mut_snapshot := pg_catalog.jsonb_build_object(
    'id', v_updated.id,
    'clinic_id', v_updated.clinic_id,
    'appointment_code', v_updated.appointment_code,
    'appointment_event_id', v_event_id,
    'event_type', 'cancelled',
    'status', v_updated.status,
    'version', v_updated.version,
    'appointment_date', v_updated.appointment_date,
    'start_at', v_updated.start_at,
    'end_at', v_updated.end_at,
    'appointment_duration_minutes', v_updated.appointment_duration_minutes,
    'consultation_fee', v_updated.consultation_fee,
    'currency', v_updated.currency,
    'timezone', v_updated.timezone,
    'schedule_version', v_updated.schedule_version,
    'booking_source', v_updated.booking_source,
    'reschedule_count', v_updated.reschedule_count,
    'patient_reschedule_count', v_updated.patient_reschedule_count,
    'last_rescheduled_at', v_updated.last_rescheduled_at,
    'last_reschedule_reason_code', v_updated.last_reschedule_reason_code,
    'cancelled_at', v_updated.cancelled_at,
    'cancellation_reason_code', v_updated.cancellation_reason_code,
    'reason_code', p_reason_code,
    'actor_type', p_actor_type,
    'retired_token_id', v_qt.id,
    'retired_token_display', v_qt.token_display
  );

  insert into private.appointment_mutation_idempotency (
    clinic_id, appointment_id, actor_user_id, actor_type, operation_type,
    idempotency_key, request_hash, expected_version, resulting_version,
    appointment_event_id, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated.id, p_actor_user_id, p_actor_type, 'cancel',
    p_idempotency_key, p_request_hash, p_expected_version, v_updated.version,
    v_event_id, v_mut_snapshot, v_now
  );

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'appointment.cancelled', 'appointment', v_updated.id::text,
    pg_catalog.jsonb_build_object(
      'appointment_code', v_updated.appointment_code,
      'event_id', v_event_id,
      'appointment_version', v_updated.version,
      'actor_type', p_actor_type,
      'actor_role', v_actor_role,
      'reason_code', p_reason_code,
      'previous_status', v_appt.status,
      'appointment_date', v_updated.appointment_date,
      'start_at', v_updated.start_at,
      'cancelled_at', v_updated.cancelled_at,
      'booking_source', v_updated.booking_source,
      'retired_token_id', v_qt.id,
      'retired_token_number', v_qt.token_number,
      'retired_token_display', v_qt.token_display,
      'queue_event_id', v_q_event_id,
      'idempotency_key', p_idempotency_key
    )
  );

  return private.rpc_success_response(
    'Appointment cancelled successfully.',
    v_mut_snapshot || pg_catalog.jsonb_build_object(
      'idempotent_replay', false,
      'superseded_by_later_changes', false,
      'replayed_mutation', v_mut_snapshot,
      'current_appointment', v_mut_snapshot
    )
  );
exception
  when sqlstate '22023' or sqlstate '23514' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid cancellation request.'));
  when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
    return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Cancellation conflicted with a concurrent appointment update. Refresh and try again.');
end;
$function$;

create or replace function private.execute_appointment_reschedule(
  p_actor_user_id uuid,
  p_actor_type text,
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_new_start_at timestamp with time zone,
  p_expected_schedule_version integer,
  p_expected_fee numeric,
  p_expected_duration_minutes integer,
  p_reason_code public.appointment_change_reason,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_hash text,
  p_caller_member_id uuid default null::uuid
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
  v_cur text := 'INR';
  v_peek record;
  v_caller public.clinic_members;
  v_actor_role text;
  v_idem private.appointment_mutation_idempotency;
  v_cd public.clinic_doctors;
  v_doc_member public.clinic_members;
  v_patient public.patients;
  v_link public.patient_account_links;
  v_appt public.appointments;
  v_updated public.appointments;
  v_event_id uuid;
  v_now timestamptz;
  v_cutoff_resched timestamptz;
  v_cutoff_minutes integer := 120;
  v_max_patient_resched integer := 2;
  v_min_lead integer := 0;
  v_max_days integer := 90;
  v_cutoff_new_slot timestamptz;
  v_clinic_today date;
  v_new_appt_date date;
  v_slot record;
  v_conflict boolean := false;
  v_mut_snapshot jsonb;
  v_current_snapshot jsonb;
  v_err text;
  v_con text;
begin
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for appointment modifications.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_cur := coalesce(v_cs.currency, 'INR');

  select
    a.clinic_doctor_id,
    a.doctor_profile_id,
    a.patient_id,
    a.booking_source,
    a.booking_actor_type,
    a.created_by,
    a.online_patient_link_id,
    cd.clinic_member_id
  into v_peek
  from public.appointments a
  left join public.clinic_doctors cd
    on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id;

  if p_actor_type = 'clinic_staff' then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (p_caller_member_id, coalesce(v_peek.clinic_member_id, p_caller_member_id))
    order by cm.id asc for share;

    select * into v_caller from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id = p_caller_member_id;
    if not found or v_caller.status is distinct from 'active'::public.clinic_member_status
       or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can reschedule appointments.');
    end if;
    v_actor_role := v_caller.role::text;
  else
    if v_peek.clinic_member_id is not null then
      perform cm.id from public.clinic_members cm
      where cm.clinic_id = p_clinic_id and cm.id = v_peek.clinic_member_id for share;
    end if;
    v_actor_role := 'patient_account';
  end if;

  -- Rank 4a: Unified cross-ledger clinic mutation idempotency lock + replay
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
       or v_idem.actor_type is distinct from p_actor_type
       or v_idem.operation_type is distinct from 'reschedule'
       or v_idem.appointment_id is distinct from p_appointment_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This reschedule request key conflicts with another appointment operation.');
    end if;

    if p_actor_type = 'patient_account' then
      if v_peek.online_patient_link_id is null
         or v_peek.booking_source is distinct from 'online'::public.appointment_booking_source
         or v_peek.booking_actor_type is distinct from 'patient_account'
         or v_peek.created_by is distinct from p_actor_user_id then
        return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
      end if;

      select * into v_link
      from public.patient_account_links pal
      where pal.clinic_id = p_clinic_id
        and pal.id = v_peek.online_patient_link_id
        and pal.patient_id = v_peek.patient_id
        and pal.user_id = p_actor_user_id
        and pal.link_status = 'active'::public.patient_account_link_status
      for share;
      if not found then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Your link to this patient profile is inactive or revoked.');
      end if;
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
      'version', v_appt.version,
      'appointment_date', v_appt.appointment_date,
      'start_at', v_appt.start_at,
      'end_at', v_appt.end_at,
      'appointment_duration_minutes', v_appt.appointment_duration_minutes,
      'consultation_fee', v_appt.consultation_fee,
      'currency', v_appt.currency,
      'timezone', v_appt.timezone,
      'schedule_version', v_appt.schedule_version,
      'booking_source', v_appt.booking_source,
      'reschedule_count', v_appt.reschedule_count,
      'patient_reschedule_count', v_appt.patient_reschedule_count,
      'last_rescheduled_at', v_appt.last_rescheduled_at,
      'last_reschedule_reason_code', v_appt.last_reschedule_reason_code,
      'cancelled_at', v_appt.cancelled_at,
      'cancellation_reason_code', v_appt.cancellation_reason_code
    );

    return private.rpc_success_response(
      'Existing reschedule result returned for idempotent retry.',
      v_current_snapshot || pg_catalog.jsonb_build_object(
        'appointment_event_id', v_idem.appointment_event_id,
        'event_type', 'rescheduled',
        'reason_code', v_idem.response_snapshot ->> 'reason_code',
        'actor_type', v_idem.actor_type,
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_appt.version is distinct from v_idem.resulting_version),
        'replayed_mutation', v_idem.response_snapshot,
        'current_appointment', v_current_snapshot
      )
    );
  end if;

  if v_peek.clinic_doctor_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested appointment was not found.');
  end if;

  if p_actor_type = 'patient_account' then
    if v_peek.booking_source is distinct from 'online'::public.appointment_booking_source
       or v_peek.booking_actor_type is distinct from 'patient_account'
       or v_peek.created_by is distinct from p_actor_user_id
       or v_peek.online_patient_link_id is null then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
    end if;

    if not private.is_online_booking_enabled_for_clinic(p_clinic_id) then
      return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service rescheduling is currently unavailable for this clinic.');
    end if;
  end if;

  if v_peek.booking_source = 'online'::public.appointment_booking_source
     and v_peek.created_by is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('online_cap:' || p_clinic_id::text),
      pg_catalog.hashtext(v_peek.created_by::text)
    );
  end if;

  select * into v_cd from public.clinic_doctors cd
  where cd.clinic_id = p_clinic_id and cd.id = v_peek.clinic_doctor_id for share;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Associated clinic doctor was not found.');
  end if;

  select * into v_doc_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.id = v_cd.clinic_member_id;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_doc_member.status is distinct from 'active'::public.clinic_member_status
     or v_doc_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(409, 'DOCTOR_UNAVAILABLE', 'This doctor is currently inactive or restricted and cannot accept rescheduled appointments.');
  end if;

  if p_actor_type = 'patient_account' and v_cd.online_booking_enabled is distinct from true then
    return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service booking is disabled for this doctor.');
  end if;

  if v_cd.schedule_version is distinct from p_expected_schedule_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Doctor schedule changed since slots were loaded. Refresh available times before confirming.');
  end if;

  if v_cd.consultation_fee is distinct from p_expected_fee
     or v_cd.appointment_duration is distinct from p_expected_duration_minutes then
    return private.rpc_error_response_with_data(
      409,
      'FEE_CHANGED',
      case
        when v_cd.consultation_fee is distinct from p_expected_fee
             and v_cd.appointment_duration is distinct from p_expected_duration_minutes then
          pg_catalog.format(
            'Consultation fee (%s %s) and duration (%s min) changed since reschedule started. Please review and confirm the updated terms.',
            v_cur, pg_catalog.btrim(pg_catalog.to_char(v_cd.consultation_fee, 'FM999999990.00')), v_cd.appointment_duration
          )
        when v_cd.consultation_fee is distinct from p_expected_fee then
          pg_catalog.format(
            'Consultation fee changed to %s %s while preparing this reschedule. Please review and confirm the updated fee.',
            v_cur, pg_catalog.btrim(pg_catalog.to_char(v_cd.consultation_fee, 'FM999999990.00'))
          )
        else
          pg_catalog.format(
            'Consultation duration changed to %s minutes while preparing this reschedule. Please review and confirm the updated slot duration.',
            v_cd.appointment_duration
          )
      end,
      pg_catalog.jsonb_build_object(
        'current_fee', v_cd.consultation_fee,
        'currency', v_cur,
        'appointment_duration_minutes', v_cd.appointment_duration,
        'schedule_version', v_cd.schedule_version,
        'fee_changed', (v_cd.consultation_fee is distinct from p_expected_fee),
        'duration_changed', (v_cd.appointment_duration is distinct from p_expected_duration_minutes)
      )
    );
  end if;

  select * into v_patient from public.patients p
  where p.clinic_id = p_clinic_id and p.id = v_peek.patient_id for share;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Patient record was not found.');
  end if;
  if v_patient.status is distinct from 'active'::public.patient_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Archived patients cannot be rescheduled. Restore the patient profile first or cancel the appointment.');
  end if;

  if p_actor_type = 'patient_account' then
    select * into v_link
    from public.patient_account_links pal
    where pal.clinic_id = p_clinic_id
      and pal.id = v_peek.online_patient_link_id
      and pal.patient_id = v_peek.patient_id
      and pal.user_id = p_actor_user_id
    for share;

    if not found then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
    end if;
    if v_link.link_status is distinct from 'active'::public.patient_account_link_status then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Your link to this patient profile is inactive or revoked.');
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('doctor_booking'),
    pg_catalog.hashtext(v_cd.doctor_profile_id::text)
  );

  select * into v_appt
  from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
  for update;

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested appointment was not found.');
  end if;

  if p_actor_type = 'patient_account' and (
       v_appt.booking_source is distinct from 'online'::public.appointment_booking_source
       or v_appt.booking_actor_type is distinct from 'patient_account'
       or v_appt.created_by is distinct from p_actor_user_id
       or v_appt.online_patient_link_id is null
     ) then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
  end if;

  if v_appt.status = 'checked_in'::public.appointment_status then
    return private.rpc_error_response(
      409,
      'INVALID_STATE',
      case
        when p_actor_type = 'patient_account' then
          'This appointment has already been checked in at the clinic desk and can no longer be rescheduled online. Please contact the clinic desk.'
        else
          'Cannot reschedule a checked-in appointment. Undo check-in first before rescheduling.'
      end
    );
  end if;

  if v_appt.status is distinct from 'scheduled'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Only scheduled appointments can be rescheduled.');
  end if;

  if v_appt.version is distinct from p_expected_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Appointment details changed since loaded. Refresh and review the latest appointment state.');
  end if;

  v_now := pg_catalog.clock_timestamp();

  if v_appt.start_at <= v_now then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Appointments cannot be rescheduled at or after their scheduled start time.');
  end if;

  if p_new_start_at is not distinct from v_appt.start_at then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Choose a different consultation slot than the current appointment time.');
  end if;

  if v_appt.reschedule_count >= 100 then
    return private.rpc_error_response(409, 'RESCHEDULE_LIMIT_REACHED', 'Maximum reschedule limit reached for this appointment.');
  end if;

  if p_actor_type = 'patient_account' then
    if coalesce(v_cs.allow_patient_self_rescheduling, true) is distinct from true then
      return private.rpc_error_response(403, 'POLICY_RESTRICTED', 'Online self-service rescheduling is currently disabled by clinic policy. Please contact the clinic desk.');
    end if;

    v_cutoff_minutes := greatest(0, coalesce(v_cs.patient_reschedule_cutoff_minutes, 120));
    v_cutoff_resched := v_appt.start_at - pg_catalog.make_interval(mins => v_cutoff_minutes);
    if v_now > v_cutoff_resched then
      return private.rpc_error_response_with_data(
        409,
        'POLICY_WINDOW_EXPIRED',
        pg_catalog.format('Online rescheduling requires at least %s minutes notice before start time. Please contact the clinic desk.', v_cutoff_minutes),
        pg_catalog.jsonb_build_object('cutoff_minutes', v_cutoff_minutes, 'deadline_at', v_cutoff_resched)
      );
    end if;

    v_max_patient_resched := greatest(0, coalesce(v_cs.max_patient_reschedules_per_appointment, 2));
    if v_appt.patient_reschedule_count >= v_max_patient_resched then
      return private.rpc_error_response_with_data(
        409,
        'RESCHEDULE_LIMIT_REACHED',
        case
          when v_max_patient_resched = 0 then 'Online self-service rescheduling is capped at 0 changes for this clinic. Please contact the clinic desk.'
          else pg_catalog.format('You have reached the clinic limit of %s online reschedules for this appointment. Please contact the clinic desk for further changes.', v_max_patient_resched)
        end,
        pg_catalog.jsonb_build_object(
          'max_patient_reschedules_per_appointment', v_max_patient_resched,
          'patient_reschedule_count', v_appt.patient_reschedule_count
        )
      );
    end if;

    v_min_lead := greatest(0, coalesce(v_cs.online_booking_min_lead_minutes, 60));
    v_max_days := coalesce(v_cs.online_booking_max_days, 14);
  else
    v_min_lead := 0;
    v_max_days := 90;
  end if;

  v_cutoff_new_slot := v_now + pg_catalog.make_interval(mins => v_min_lead);
  v_clinic_today := (v_now at time zone v_tz)::date;
  v_new_appt_date := (p_new_start_at at time zone v_tz)::date;

  if v_new_appt_date < v_clinic_today then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Appointments cannot be rescheduled into the past.');
  end if;
  if v_new_appt_date > (v_clinic_today + v_max_days) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', pg_catalog.format('Appointments can only be rescheduled up to %s calendar days ahead.', v_max_days));
  end if;

  select cs.slot_date, cs.slot_start_at, cs.slot_end_at, cs.duration_minutes, cs.schedule_version, cs.clinic_timezone
  into v_slot
  from private.list_doctor_candidate_slots(
    p_clinic_id, v_cd.id, v_cd.appointment_duration, v_cd.schedule_version,
    v_tz, v_new_appt_date, v_new_appt_date, v_cutoff_new_slot
  ) cs
  where cs.slot_start_at = p_new_start_at
  limit 1;

  if not found then
    return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot is unavailable or outside the booking window. Refresh available slots and choose another time.');
  end if;

  select exists (
    select 1 from public.appointments a
    where a.doctor_profile_id = v_cd.doctor_profile_id
      and a.id <> v_appt.id
      and a.status in ('scheduled', 'checked_in', 'in_progress', 'completed')
      and pg_catalog.tstzrange(a.start_at, a.end_at, '[)')
          && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')
  ) into v_conflict;

  if v_conflict then
    return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot is no longer available for this doctor.');
  end if;

  select exists (
    select 1 from public.appointments a
    where a.clinic_id = p_clinic_id
      and a.patient_id = v_appt.patient_id
      and a.id <> v_appt.id
      and a.status in ('scheduled', 'checked_in', 'in_progress', 'completed')
      and pg_catalog.tstzrange(a.start_at, a.end_at, '[)')
          && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')
  ) into v_conflict;

  if v_conflict then
    return private.rpc_error_response(409, 'PATIENT_CONFLICT', 'This patient already has another overlapping appointment during the selected time.');
  end if;

  update public.appointments a
  set
    appointment_date = v_slot.slot_date,
    start_at = v_slot.slot_start_at,
    end_at = v_slot.slot_end_at,
    appointment_duration_minutes = v_slot.duration_minutes,
    consultation_fee = v_cd.consultation_fee,
    schedule_version = v_cd.schedule_version,
    version = v_appt.version + 1,
    reschedule_count = v_appt.reschedule_count + 1,
    patient_reschedule_count = case
      when p_actor_type = 'patient_account' then v_appt.patient_reschedule_count + 1
      else v_appt.patient_reschedule_count
    end,
    last_rescheduled_at = v_now,
    last_rescheduled_by = p_actor_user_id,
    last_rescheduled_by_actor_type = p_actor_type,
    last_reschedule_reason_code = p_reason_code,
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
    v_updated.clinic_id, v_updated.id, 'rescheduled'::public.appointment_event_type, v_updated.version,
    v_appt.status, v_updated.status,
    v_appt.appointment_date, v_appt.start_at, v_appt.end_at,
    v_appt.appointment_duration_minutes, v_appt.consultation_fee, v_appt.schedule_version,
    v_appt.reschedule_count, v_appt.patient_reschedule_count,
    v_updated.appointment_date, v_updated.start_at, v_updated.end_at,
    v_updated.appointment_duration_minutes, v_updated.consultation_fee, v_updated.schedule_version,
    v_updated.reschedule_count, v_updated.patient_reschedule_count,
    v_updated.currency, v_updated.timezone, p_reason_code, p_actor_user_id, p_actor_type, v_actor_role,
    p_idempotency_key, v_now
  ) returning id into v_event_id;

  v_mut_snapshot := pg_catalog.jsonb_build_object(
    'id', v_updated.id,
    'clinic_id', v_updated.clinic_id,
    'appointment_code', v_updated.appointment_code,
    'appointment_event_id', v_event_id,
    'event_type', 'rescheduled',
    'status', v_updated.status,
    'version', v_updated.version,
    'appointment_date', v_updated.appointment_date,
    'start_at', v_updated.start_at,
    'end_at', v_updated.end_at,
    'appointment_duration_minutes', v_updated.appointment_duration_minutes,
    'consultation_fee', v_updated.consultation_fee,
    'currency', v_updated.currency,
    'timezone', v_updated.timezone,
    'schedule_version', v_updated.schedule_version,
    'booking_source', v_updated.booking_source,
    'reschedule_count', v_updated.reschedule_count,
    'patient_reschedule_count', v_updated.patient_reschedule_count,
    'last_rescheduled_at', v_updated.last_rescheduled_at,
    'last_reschedule_reason_code', v_updated.last_reschedule_reason_code,
    'cancelled_at', v_updated.cancelled_at,
    'cancellation_reason_code', v_updated.cancellation_reason_code,
    'reason_code', p_reason_code,
    'actor_type', p_actor_type
  );

  insert into private.appointment_mutation_idempotency (
    clinic_id, appointment_id, actor_user_id, actor_type, operation_type,
    idempotency_key, request_hash, expected_version, resulting_version,
    appointment_event_id, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated.id, p_actor_user_id, p_actor_type, 'reschedule',
    p_idempotency_key, p_request_hash, p_expected_version, v_updated.version,
    v_event_id, v_mut_snapshot, v_now
  );

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'appointment.rescheduled', 'appointment', v_updated.id::text,
    pg_catalog.jsonb_build_object(
      'appointment_code', v_updated.appointment_code,
      'event_id', v_event_id,
      'appointment_version', v_updated.version,
      'actor_type', p_actor_type,
      'actor_role', v_actor_role,
      'reason_code', p_reason_code,
      'previous_appointment_date', v_appt.appointment_date,
      'previous_start_at', v_appt.start_at,
      'previous_end_at', v_appt.end_at,
      'previous_duration_minutes', v_appt.appointment_duration_minutes,
      'previous_consultation_fee', v_appt.consultation_fee,
      'previous_schedule_version', v_appt.schedule_version,
      'new_appointment_date', v_updated.appointment_date,
      'new_start_at', v_updated.start_at,
      'new_end_at', v_updated.end_at,
      'new_duration_minutes', v_updated.appointment_duration_minutes,
      'new_consultation_fee', v_updated.consultation_fee,
      'new_schedule_version', v_updated.schedule_version,
      'reschedule_count', v_updated.reschedule_count,
      'patient_reschedule_count', v_updated.patient_reschedule_count,
      'idempotency_key', p_idempotency_key
    )
  );

  return private.rpc_success_response(
    'Appointment rescheduled successfully.',
    v_mut_snapshot || pg_catalog.jsonb_build_object(
      'idempotent_replay', false,
      'superseded_by_later_changes', false,
      'replayed_mutation', v_mut_snapshot,
      'current_appointment', v_mut_snapshot
    )
  );
exception
  when sqlstate '23P01' or sqlstate '23505' then
    get stacked diagnostics v_con = constraint_name;
    if v_con = 'appointments_patient_no_overlap' then
      return private.rpc_error_response(409, 'PATIENT_CONFLICT', 'This patient already has another overlapping appointment during the selected time.');
    elsif v_con = 'appointments_practitioner_no_overlap' then
      return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot was booked concurrently. Please choose another time.');
    else
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Reschedule conflicted with a concurrent appointment update. Refresh and try again.');
    end if;
  when sqlstate '22023' or sqlstate '23514' or sqlstate '22003' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid reschedule payload.'));
  when sqlstate '40P01' or sqlstate '40001' then
    return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Reschedule conflicted with another transaction. Refresh and try again.');
end;
$function$;

create or replace function private.execute_appointment_booking(
  p_actor_user_id uuid,
  p_actor_type text,
  p_clinic_id uuid,
  p_patient_id uuid,
  p_clinic_doctor_id uuid,
  p_booking_source public.appointment_booking_source,
  p_start_at timestamp with time zone,
  p_expected_schedule_version integer,
  p_idempotency_key uuid,
  p_expected_fee numeric,
  p_request_hash text,
  p_caller_member_id uuid default null::uuid,
  p_online_patient_link_id uuid default null::uuid,
  p_new_patient jsonb default null::jsonb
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
  v_cur text := 'INR';
  v_cd_member_id uuid;
  v_caller public.clinic_members;
  v_doc_member public.clinic_members;
  v_cd public.clinic_doctors;
  v_existing public.appointments;
  v_created_event public.appointment_events;
  v_orig_fee numeric(10, 2);
  v_v1_hash text;
  v_patient_id uuid := p_patient_id;
  v_patient_code text;
  v_patient_name text;
  v_link_id uuid := p_online_patient_link_id;
  v_patient public.patients;
  v_link public.patient_account_links;
  v_min_lead integer := 0;
  v_max_days integer := 90;
  v_max_active integer := null;
  v_active_cnt integer := 0;
  v_rel public.patient_account_link_relation;
  v_live_now timestamptz;
  v_cutoff timestamptz;
  v_clinic_today date;
  v_appt_date date;
  v_slot record;
  v_conflict boolean := false;
  v_code text;
  v_created public.appointments;
  v_doc_name text;
  v_np record;
  v_err text;
  v_con text;
begin
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for appointment booking.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_cur := coalesce(v_cs.currency, 'INR');

  select cd.clinic_member_id into v_cd_member_id
  from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = p_clinic_doctor_id;

  if p_actor_type = 'clinic_staff' then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id in (p_caller_member_id, coalesce(v_cd_member_id, p_caller_member_id))
    order by cm.id asc for share;

    select * into v_caller from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.id = p_caller_member_id;
    if not found or v_caller.status is distinct from 'active'::public.clinic_member_status
       or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can book appointments.');
    end if;
  elsif v_cd_member_id is not null then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id = v_cd_member_id for share;
  end if;

  -- Rank 4a: Unified cross-ledger clinic mutation idempotency lock + cross-ledger conflict guard
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clinic_mut_idem:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  if not private.assert_no_cross_ledger_idempotency_conflict(
    p_clinic_id, p_idempotency_key, 'booking', false
  ) then
    return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used for another operation at this clinic.');
  end if;

  select * into v_existing from public.appointments a
  where a.clinic_id = p_clinic_id and a.idempotency_key = p_idempotency_key;

  if found then
    if v_existing.created_by is distinct from p_actor_user_id
       or v_existing.booking_actor_type is distinct from p_actor_type
       or v_existing.booking_source is distinct from p_booking_source then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key belongs to another booking attempt. Start a fresh booking.');
    end if;
    if v_existing.request_hash_version = 1 then
      if p_booking_source <> 'staff'::public.appointment_booking_source or p_patient_id is null then
        return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key conflicts with an existing appointment.');
      end if;
      v_v1_hash := private.compute_appointment_request_hash(p_clinic_id, p_patient_id, p_clinic_doctor_id, p_start_at, p_expected_schedule_version, p_expected_fee);
      if v_existing.request_hash is distinct from v_v1_hash then
        return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key was already used with different appointment details.');
      end if;
    elsif v_existing.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key was already used with different appointment details.');
    end if;

    select * into v_created_event from public.appointment_events ae
    where ae.clinic_id = p_clinic_id
      and ae.appointment_id = v_existing.id
      and ae.event_type = 'created'::public.appointment_event_type;
    v_orig_fee := coalesce(v_created_event.new_consultation_fee, v_existing.consultation_fee);

    if v_orig_fee is distinct from p_expected_fee then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key conflicts with the previously recorded fee amount.');
    end if;

    if v_existing.booking_source = 'online'::public.appointment_booking_source then
      select * into v_link from public.patient_account_links pal
      where pal.clinic_id = p_clinic_id
        and pal.id = v_existing.online_patient_link_id
        and pal.user_id = p_actor_user_id
        and pal.link_status = 'active'::public.patient_account_link_status;
      if not found then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Your link to this patient profile has been revoked.');
      end if;
    end if;

    select p.patient_code, p.full_name into v_patient_code, v_patient_name
    from public.patients p where p.clinic_id = p_clinic_id and p.id = v_existing.patient_id;
    select dp.professional_name into v_doc_name
    from public.doctor_profiles dp where dp.id = v_existing.doctor_profile_id;

    return private.rpc_success_response('Existing appointment returned for idempotent retry.', pg_catalog.jsonb_build_object(
      'id', v_existing.id, 'clinic_id', v_existing.clinic_id, 'appointment_code', v_existing.appointment_code,
      'patient_id', v_existing.patient_id, 'patient_code', v_patient_code, 'patient_full_name', v_patient_name,
      'clinic_doctor_id', v_existing.clinic_doctor_id, 'doctor_professional_name', v_doc_name,
      'appointment_date', v_existing.appointment_date, 'start_at', v_existing.start_at, 'end_at', v_existing.end_at,
      'appointment_duration_minutes', v_existing.appointment_duration_minutes, 'consultation_fee', v_existing.consultation_fee,
      'currency', v_existing.currency, 'timezone', v_existing.timezone, 'schedule_version', v_existing.schedule_version,
      'status', v_existing.status, 'booking_source', v_existing.booking_source, 'booking_actor_type', v_existing.booking_actor_type,
      'online_patient_link_id', v_existing.online_patient_link_id, 'version', v_existing.version,
      'reschedule_count', v_existing.reschedule_count, 'patient_reschedule_count', v_existing.patient_reschedule_count,
      'created_at', v_existing.created_at,
      'idempotent_replay', true,
      'superseded_by_later_changes', (v_existing.version > 1)
    ));
  end if;

  if p_booking_source = 'online'::public.appointment_booking_source then
    if not private.is_online_booking_enabled_for_clinic(p_clinic_id) then
      return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service booking is currently unavailable for this clinic.');
    end if;
    v_min_lead := coalesce(v_cs.online_booking_min_lead_minutes, 60);
    v_max_days := coalesce(v_cs.online_booking_max_days, 14);
    v_max_active := coalesce(v_cs.online_booking_max_active_per_user, 3);
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('online_cap:' || p_clinic_id::text), pg_catalog.hashtext(p_actor_user_id::text));
    select count(*)::integer into v_active_cnt from public.appointments a
    where a.clinic_id = p_clinic_id and a.created_by = p_actor_user_id
      and a.booking_source = 'online'::public.appointment_booking_source
      and a.status in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status)
      and a.end_at > pg_catalog.clock_timestamp();
    if v_active_cnt >= v_max_active then
      return private.rpc_error_response(409, 'BOOKING_LIMIT_REACHED', pg_catalog.format('You can hold at most %s upcoming online appointments at this clinic.', v_max_active));
    end if;
  end if;

  if v_cd_member_id is null then raise exception 'Doctor not found' using errcode = 'P0002'; end if;
  select * into v_cd from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = p_clinic_doctor_id for share;
  if not found then raise exception 'Doctor not found' using errcode = 'P0002'; end if;
  select * into v_doc_member from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.id = v_cd.clinic_member_id;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_doc_member.status is distinct from 'active'::public.clinic_member_status
     or v_doc_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(409, 'DOCTOR_UNAVAILABLE', 'This doctor is currently inactive or restricted and cannot accept new bookings.');
  end if;
  if p_booking_source = 'online'::public.appointment_booking_source and v_cd.online_booking_enabled is distinct from true then
    return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service booking is disabled for this doctor.');
  end if;
  if v_cd.schedule_version is distinct from p_expected_schedule_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Doctor schedule changed since slots were loaded. Refresh available times before confirming.');
  end if;
  if v_cd.consultation_fee is distinct from p_expected_fee then
    return private.rpc_error_response_with_data(409, 'FEE_CHANGED',
      pg_catalog.format('Consultation fee changed to %s %s while preparing this booking. Please review and confirm the updated fee.', v_cur, pg_catalog.btrim(pg_catalog.to_char(v_cd.consultation_fee, 'FM999999990.00'))),
      pg_catalog.jsonb_build_object('current_fee', v_cd.consultation_fee, 'currency', v_cur, 'appointment_duration_minutes', v_cd.appointment_duration, 'schedule_version', v_cd.schedule_version));
  end if;

  if v_patient_id is not null then
    select * into v_patient from public.patients p where p.clinic_id = p_clinic_id and p.id = v_patient_id for share;
    if not found then raise exception 'Patient not found' using errcode = 'P0002'; end if;
    if v_patient.status is distinct from 'active'::public.patient_status then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Archived patients cannot be booked for new appointments.');
    end if;
    v_patient_code := v_patient.patient_code;
    v_patient_name := v_patient.full_name;
    if p_booking_source = 'online'::public.appointment_booking_source then
      select * into v_link from public.patient_account_links pal
      where pal.clinic_id = p_clinic_id and pal.id = p_online_patient_link_id
        and pal.patient_id = v_patient_id and pal.user_id = p_actor_user_id
        and pal.link_status = 'active'::public.patient_account_link_status for share;
      if not found then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Selected patient profile is not actively linked to your verified account.');
      end if;
    end if;
  else
    if p_booking_source is distinct from 'online'::public.appointment_booking_source or p_new_patient is null then
      raise exception 'Patient selection is required' using errcode = '22023';
    end if;
    v_rel := (p_new_patient ->> 'relationship_label')::public.patient_account_link_relation;
    if v_rel = 'self'::public.patient_account_link_relation then
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('online_self_link:' || p_clinic_id::text), pg_catalog.hashtext(p_actor_user_id::text));
      if exists (select 1 from public.patient_account_links pal where pal.clinic_id = p_clinic_id and pal.user_id = p_actor_user_id and pal.link_status = 'active'::public.patient_account_link_status and pal.relationship_label = 'self'::public.patient_account_link_relation) then
        return private.rpc_error_response(409, 'CONFLICT', 'A Self profile is already linked to your account at this clinic. Select it instead of creating a duplicate Self record.');
      end if;
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('doctor_booking'), pg_catalog.hashtext(v_cd.doctor_profile_id::text));
  v_live_now := pg_catalog.clock_timestamp();
  v_cutoff := v_live_now + pg_catalog.make_interval(mins => greatest(0, v_min_lead));
  v_clinic_today := (v_live_now at time zone v_tz)::date;
  v_appt_date := (p_start_at at time zone v_tz)::date;

  if v_appt_date < v_clinic_today then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Appointments cannot be booked in the past.');
  end if;
  if v_appt_date > (v_clinic_today + v_max_days) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', pg_catalog.format('Appointments can only be booked up to %s calendar days ahead.', v_max_days));
  end if;

  select cs.slot_date, cs.slot_start_at, cs.slot_end_at, cs.duration_minutes, cs.schedule_version, cs.clinic_timezone
  into v_slot from private.list_doctor_candidate_slots(p_clinic_id, v_cd.id, v_cd.appointment_duration, v_cd.schedule_version, v_tz, v_appt_date, v_appt_date, v_cutoff) cs
  where cs.slot_start_at = p_start_at limit 1;

  if not found then
    return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot is unavailable or outside the booking window. Refresh available slots and choose another time.');
  end if;

  select exists(select 1 from public.appointments a where a.doctor_profile_id = v_cd.doctor_profile_id and a.status in ('scheduled','checked_in','in_progress','completed') and pg_catalog.tstzrange(a.start_at, a.end_at, '[)') && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')) into v_conflict;
  if v_conflict then
    return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot is no longer available for this doctor.');
  end if;

  if v_patient_id is not null then
    select exists(select 1 from public.appointments a where a.clinic_id = p_clinic_id and a.patient_id = v_patient_id and a.status in ('scheduled','checked_in','in_progress','completed') and pg_catalog.tstzrange(a.start_at, a.end_at, '[)') && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')) into v_conflict;
    if v_conflict then
      return private.rpc_error_response(409, 'PATIENT_CONFLICT', 'This patient already has an overlapping appointment during the selected time.');
    end if;
  else
    select * into v_np from private.create_online_patient_and_link(
      p_clinic_id, p_actor_user_id, p_new_patient ->> 'verified_email',
      p_new_patient ->> 'full_name', (p_new_patient ->> 'date_of_birth')::date, (p_new_patient ->> 'approximate_birth_year')::integer,
      (p_new_patient ->> 'gender')::public.patient_gender, p_new_patient ->> 'phone', p_new_patient ->> 'address',
      p_new_patient ->> 'emergency_contact_name', p_new_patient ->> 'emergency_contact_phone',
      (p_new_patient ->> 'emergency_contact_relation')::public.patient_contact_relation, v_rel, p_new_patient ->> 'privacy_notice_version'
    );
    v_patient_id := v_np.patient_id;
    v_patient_code := v_np.patient_code;
    v_patient_name := v_np.patient_full_name;
    v_link_id := v_np.link_id;
  end if;

  v_code := private.next_appointment_code(p_clinic_id);
  insert into public.appointments (
    clinic_id, appointment_code, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id,
    appointment_date, start_at, end_at, appointment_duration_minutes, consultation_fee, currency, timezone,
    schedule_version, status, booking_source, booking_actor_type, request_hash_version, online_patient_link_id,
    idempotency_key, request_hash, version, created_by, updated_by
  ) values (
    p_clinic_id, v_code, v_patient_id, v_cd.id, v_cd.doctor_profile_id, v_cd.user_id,
    v_slot.slot_date, v_slot.slot_start_at, v_slot.slot_end_at, v_slot.duration_minutes, v_cd.consultation_fee, v_cur, v_tz,
    v_cd.schedule_version, 'scheduled'::public.appointment_status, p_booking_source, p_actor_type, 2, v_link_id,
    p_idempotency_key, p_request_hash, 1, p_actor_user_id, p_actor_user_id
  ) returning * into v_created;

  insert into public.appointment_events (
    clinic_id, appointment_id, event_type, appointment_version, previous_status, new_status,
    new_appointment_date, new_start_at, new_end_at, new_duration_minutes, new_consultation_fee,
    new_schedule_version, new_reschedule_count, new_patient_reschedule_count,
    currency, timezone, reason_code, actor_id, actor_type, actor_role, mutation_idempotency_key, created_at
  ) values (
    v_created.clinic_id, v_created.id, 'created'::public.appointment_event_type, 1, null, v_created.status,
    v_created.appointment_date, v_created.start_at, v_created.end_at, v_created.appointment_duration_minutes, v_created.consultation_fee,
    v_created.schedule_version, 0, 0,
    v_created.currency, v_created.timezone, null, p_actor_user_id, p_actor_type,
    case when p_actor_type = 'patient_account' then 'patient_account' else v_caller.role::text end,
    null, v_created.created_at
  );

  select dp.professional_name into v_doc_name from public.doctor_profiles dp where dp.id = v_cd.doctor_profile_id;
  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'appointment.created', 'appointment', v_created.id::text,
    pg_catalog.jsonb_build_object(
      'appointment_code', v_created.appointment_code, 'patient_id', v_created.patient_id,
      'clinic_doctor_id', v_created.clinic_doctor_id, 'doctor_profile_id', v_created.doctor_profile_id,
      'appointment_date', v_created.appointment_date, 'start_at', v_created.start_at, 'end_at', v_created.end_at,
      'appointment_duration_minutes', v_created.appointment_duration_minutes, 'consultation_fee', v_created.consultation_fee,
      'currency', v_created.currency, 'schedule_version', v_created.schedule_version, 'booking_source', v_created.booking_source,
      'booking_actor_type', v_created.booking_actor_type, 'online_patient_link_id', v_created.online_patient_link_id,
      'request_hash_version', v_created.request_hash_version, 'status', v_created.status
    )
  );

  return private.rpc_success_response('Appointment scheduled successfully.', pg_catalog.jsonb_build_object(
    'id', v_created.id, 'clinic_id', v_created.clinic_id, 'appointment_code', v_created.appointment_code,
    'patient_id', v_created.patient_id, 'patient_code', v_patient_code, 'patient_full_name', v_patient_name,
    'clinic_doctor_id', v_created.clinic_doctor_id, 'doctor_professional_name', v_doc_name,
    'appointment_date', v_created.appointment_date, 'start_at', v_created.start_at, 'end_at', v_created.end_at,
    'appointment_duration_minutes', v_created.appointment_duration_minutes, 'consultation_fee', v_created.consultation_fee,
    'currency', v_created.currency, 'timezone', v_created.timezone, 'schedule_version', v_created.schedule_version,
    'status', v_created.status, 'booking_source', v_created.booking_source, 'booking_actor_type', v_created.booking_actor_type,
    'online_patient_link_id', v_created.online_patient_link_id, 'version', v_created.version,
    'reschedule_count', v_created.reschedule_count, 'patient_reschedule_count', v_created.patient_reschedule_count,
    'created_at', v_created.created_at,
    'idempotent_replay', false,
    'superseded_by_later_changes', false
  ));
exception
  when sqlstate 'P0002' then return private.rpc_error_response(404, 'NOT_FOUND', 'Requested patient or clinic doctor was not found.');
  when sqlstate '54000' then return private.rpc_error_response(409, 'COUNTER_EXHAUSTED', 'Clinic reference capacity has been reached.');
  when sqlstate '23P01' or sqlstate '23505' then
    get stacked diagnostics v_con = constraint_name;
    if v_con = 'appointments_patient_no_overlap' then return private.rpc_error_response(409, 'PATIENT_CONFLICT', 'This patient already has an overlapping appointment during the selected time.');
    elsif v_con = 'appointments_practitioner_no_overlap' then return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot was booked concurrently. Please choose another time.');
    elsif v_con = 'patient_account_links_one_active_self_idx' then return private.rpc_error_response(409, 'CONFLICT', 'A Self profile is already linked to your account at this clinic.');
    else return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Appointment booking conflicted with a concurrent update. Please reload and try again.');
    end if;
  when sqlstate '22023' or sqlstate '23514' or sqlstate '22003' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid appointment booking payload.'));
  when sqlstate '40P01' or sqlstate '40001' then return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Appointment booking conflicted with another transaction. Please retry.');
end;
$function$;

create or replace function private.get_appointment_visit_stub(p_clinic_id uuid, p_appointment_id uuid)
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
      and v_appt.status in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status)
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

create or replace function private.get_my_online_appointments(
  p_filter_mode text default 'upcoming'::text,
  p_limit integer default 25,
  p_cursor_start_at timestamp with time zone default null::timestamp with time zone,
  p_cursor_id uuid default null::uuid
)
returns table(
  id uuid, clinic_id uuid, clinic_name text, clinic_slug text, clinic_city text, clinic_state text,
  public_booking_display_address text, public_booking_contact_phone text, appointment_code text,
  appointment_date date, start_at timestamp with time zone, end_at timestamp with time zone,
  appointment_duration_minutes integer, consultation_fee numeric, currency text, timezone text,
  schedule_version integer, status public.appointment_status, booking_source public.appointment_booking_source,
  version integer, reschedule_count integer, patient_reschedule_count integer,
  last_rescheduled_at timestamp with time zone, last_reschedule_reason_code public.appointment_change_reason,
  cancelled_at timestamp with time zone, cancellation_reason_code public.appointment_change_reason,
  patient_code text, patient_full_name text, patient_status public.patient_status,
  relationship_label public.patient_account_link_relation, clinic_doctor_id uuid,
  doctor_professional_name text, doctor_specialization text, doctor_qualifications text,
  doctor_status public.clinic_doctor_status, doctor_member_status public.clinic_member_status,
  doctor_online_booking_enabled boolean, clinic_online_booking_enabled boolean,
  allow_patient_self_cancellation boolean, allow_patient_self_rescheduling boolean,
  patient_cancellation_cutoff_minutes integer, patient_reschedule_cutoff_minutes integer,
  max_patient_reschedules_per_appointment smallint, created_at timestamp with time zone, has_more boolean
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
         and (
           a.status in ('checked_in'::public.appointment_status, 'in_progress'::public.appointment_status)
           or (a.status = 'scheduled'::public.appointment_status and a.end_at > v_live_now)
         )
         and (p_cursor_start_at is null or (a.start_at, a.id) > (p_cursor_start_at, p_cursor_id)))
        or
        (v_mode = 'past'
         and (
           a.status in ('completed'::public.appointment_status, 'cancelled'::public.appointment_status, 'no_show'::public.appointment_status)
           or (a.status = 'scheduled'::public.appointment_status and a.end_at <= v_live_now)
         )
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

create or replace function private.get_clinic_appointment_operational_summary_v2(p_clinic_id uuid)
returns table(
  clinic_id uuid,
  clinic_timezone text,
  clinic_today date,
  today_total integer,
  today_scheduled integer,
  today_checked_in integer,
  today_in_progress integer,
  today_completed integer,
  today_cancelled integer,
  today_no_show integer,
  upcoming_7_days_scheduled integer,
  scope text
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_rl record;
begin
  if p_clinic_id is null then raise exception 'Clinic identifier is required' using errcode = '22023'; end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    if v_auth.status = 401 then
      raise sqlstate 'PGRST' using
        message = pg_catalog.json_build_object('code', v_auth.code, 'message', v_auth.message, 'details', null, 'hint', null)::text,
        detail = pg_catalog.json_build_object('status', 401, 'headers', '{}'::jsonb)::text;
    end if;
    raise exception '%', v_auth.message using errcode = '42501';
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable' using errcode = '42501';
  end if;

  select * into v_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    raise exception 'You are not authorized to view appointment metrics for this clinic' using errcode = '42501';
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
      raise exception 'An active clinic doctor association is required' using errcode = '42501';
    end if;
    select cd.id into v_caller_cd_id from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
    if v_caller_cd_id is null then
      raise exception 'An active clinic doctor association is required' using errcode = '42501';
    end if;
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
    p_clinic_id as clinic_id,
    v_clinic_tz as clinic_timezone,
    v_clinic_today as clinic_today,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today), 0)::integer as today_total,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today and a.status = 'scheduled'::public.appointment_status), 0)::integer as today_scheduled,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today and a.status = 'checked_in'::public.appointment_status), 0)::integer as today_checked_in,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today and a.status = 'in_progress'::public.appointment_status), 0)::integer as today_in_progress,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today and a.status = 'completed'::public.appointment_status), 0)::integer as today_completed,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today and a.status = 'cancelled'::public.appointment_status), 0)::integer as today_cancelled,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today and a.status = 'no_show'::public.appointment_status), 0)::integer as today_no_show,
    coalesce(count(*) filter (where a.appointment_date between v_clinic_today and (v_clinic_today + 6) and a.status in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status)), 0)::integer as upcoming_7_days_scheduled,
    case when v_member.role = 'doctor'::public.clinic_role then 'own' else 'clinic' end as scope
  from public.appointments a
  where a.clinic_id = p_clinic_id
    and a.appointment_date between v_clinic_today and (v_clinic_today + 6)
    and (v_member.role <> 'doctor'::public.clinic_role or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id));
end;
$function$;

create or replace function public.get_clinic_appointment_operational_summary_v2(p_clinic_id uuid)
returns table(
  clinic_id uuid,
  clinic_timezone text,
  clinic_today date,
  today_total integer,
  today_scheduled integer,
  today_checked_in integer,
  today_in_progress integer,
  today_completed integer,
  today_cancelled integer,
  today_no_show integer,
  upcoming_7_days_scheduled integer,
  scope text
)
language sql
set search_path to ''
as $function$
  select * from private.get_clinic_appointment_operational_summary_v2(p_clinic_id);
$function$;

revoke all on function private.get_clinic_appointment_operational_summary_v2(uuid)
  from public, anon, service_role;
grant execute on function private.get_clinic_appointment_operational_summary_v2(uuid)
  to authenticated;

revoke all on function public.get_clinic_appointment_operational_summary_v2(uuid)
  from public, anon, service_role;
grant execute on function public.get_clinic_appointment_operational_summary_v2(uuid)
  to authenticated;
