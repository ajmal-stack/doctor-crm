-- Phase 4.1h: Bounded Queue Board Pagination, Bounded Stale Closure Batches,
-- Cloud-Only Provenance Lockout on Offline-Reserved Fields, and Minimal Slip Payload

-- 1. Enforce server-controlled cloud provenance in guard_queue_token_invariants()
create or replace function private.guard_queue_token_invariants()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare
  v_only_actor_nullified boolean := false;
begin
  if current_user in ('anon', 'authenticated', 'authenticator', 'service_role') then
    raise exception 'Direct queue token mutations are prohibited'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    if current_user in ('postgres', 'supabase_admin') then
      return old;
    end if;
    raise exception 'Queue tokens cannot be deleted'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if new.status is distinct from 'waiting'::public.queue_token_status
       or new.version <> 1
       or new.visit_id is not null
       or new.priority_tier <> 0
       or new.priority_reason is not null
       or new.called_at is not null
       or new.skipped_at is not null
       or new.requeued_at is not null
       or new.consultation_started_at is not null
       or new.completed_at is not null
       or new.cancelled_at is not null
       or new.no_show_at is not null then
      raise exception 'New queue tokens must start in waiting state at version 1'
        using errcode = '42501';
    end if;

    if new.authority_epoch <> 1
       or new.origin_device_id is not null
       or new.token_namespace is distinct from 'primary'
       or new.token_scope_key is distinct from 'clinic' then
      raise exception 'Cloud-only Phase 4.1 requires primary namespace, authority epoch 1, and null origin device'
        using errcode = '42501';
    end if;

    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id
       or old.clinic_id is distinct from new.clinic_id
       or old.queue_id is distinct from new.queue_id
       or old.queue_date is distinct from new.queue_date
       or old.timezone is distinct from new.timezone
       or old.token_scope_key is distinct from new.token_scope_key
       or old.token_namespace is distinct from new.token_namespace
       or old.token_number is distinct from new.token_number
       or old.token_display is distinct from new.token_display
       or old.appointment_id is distinct from new.appointment_id
       or old.patient_id is distinct from new.patient_id
       or old.clinic_doctor_id is distinct from new.clinic_doctor_id
       or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.doctor_user_id is distinct from new.doctor_user_id
       or old.authority_epoch is distinct from new.authority_epoch
       or old.origin_device_id is distinct from new.origin_device_id
       or old.client_reference_id is distinct from new.client_reference_id
       or old.checked_in_at is distinct from new.checked_in_at
       or old.checked_in_by is distinct from new.checked_in_by
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable queue token identity and number fields cannot be modified'
        using errcode = '42501';
    end if;

    v_only_actor_nullified :=
      current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
      and old.status is not distinct from new.status
      and old.version is not distinct from new.version
      and old.visit_id is not distinct from new.visit_id
      and old.priority_tier is not distinct from new.priority_tier
      and old.priority_reason is not distinct from new.priority_reason
      and old.priority_adjusted_at is not distinct from new.priority_adjusted_at
      and old.effective_waiting_at is not distinct from new.effective_waiting_at
      and old.called_at is not distinct from new.called_at
      and old.skipped_at is not distinct from new.skipped_at
      and old.requeued_at is not distinct from new.requeued_at
      and old.consultation_started_at is not distinct from new.consultation_started_at
      and old.completed_at is not distinct from new.completed_at
      and old.cancelled_at is not distinct from new.cancelled_at
      and old.no_show_at is not distinct from new.no_show_at
      and (new.priority_adjusted_by is null or old.priority_adjusted_by is not distinct from new.priority_adjusted_by)
      and (new.called_by is null or old.called_by is not distinct from new.called_by)
      and (new.skipped_by is null or old.skipped_by is not distinct from new.skipped_by)
      and (new.requeued_by is null or old.requeued_by is not distinct from new.requeued_by)
      and (new.cancelled_by is null or old.cancelled_by is not distinct from new.cancelled_by)
      and (new.no_show_by is null or old.no_show_by is not distinct from new.no_show_by)
      and (new.updated_by is null or old.updated_by is not distinct from new.updated_by)
      and (
        (old.priority_adjusted_by is not null and new.priority_adjusted_by is null)
        or (old.called_by is not null and new.called_by is null)
        or (old.skipped_by is not null and new.skipped_by is null)
        or (old.requeued_by is not null and new.requeued_by is null)
        or (old.cancelled_by is not null and new.cancelled_by is null)
        or (old.no_show_by is not null and new.no_show_by is null)
        or (old.updated_by is not null and new.updated_by is null)
      );

    if v_only_actor_nullified then
      return new;
    end if;

    if old.status in ('completed'::public.queue_token_status, 'cancelled'::public.queue_token_status, 'no_show'::public.queue_token_status) then
      raise exception 'Terminal queue tokens cannot transition further'
        using errcode = '42501';
    end if;

    if new.version <> old.version + 1 then
      raise exception 'Queue token version must increment sequentially'
        using errcode = '42501';
    end if;

    if (old.status = 'waiting' and new.status in ('called', 'skipped', 'in_consultation', 'cancelled', 'no_show'))
       or (old.status = 'called' and new.status in ('skipped', 'in_consultation', 'waiting', 'cancelled', 'no_show'))
       or (old.status = 'skipped' and new.status in ('waiting', 'called', 'in_consultation', 'cancelled', 'no_show'))
       or (old.status in ('waiting', 'skipped') and new.status = old.status and new.priority_tier is distinct from old.priority_tier)
       or (old.status = 'in_consultation' and new.status = 'completed') then
      return new;
    end if;

    raise exception 'Unsupported queue token state transition'
      using errcode = '42501';
  end if;

  return new;
end;
$function$;

revoke all on function private.guard_queue_token_invariants()
  from public, anon, authenticated, service_role;

-- 2. Harden execute_check_in_appointment and check_in_appointment against offline provenance spoofing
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
  if p_origin_device_id is not null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Offline device provenance is rejected in cloud-only Phase 4.1.');
  end if;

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

  if v_peek.queue_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('queue_dispatch:' || p_clinic_id::text),
      pg_catalog.hashtext(v_peek.queue_id::text)
    );
  end if;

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

  select * into v_patient from public.patients p
  where p.clinic_id = p_clinic_id and p.id = v_peek.patient_id for share;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Patient record was not found.');
  end if;
  if v_patient.status is distinct from 'active'::public.patient_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Archived patients cannot be checked in. Restore the patient profile first.');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('doctor_booking'),
    pg_catalog.hashtext(v_cd.doctor_profile_id::text)
  );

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

  select * into v_existing_non_cancelled
  from public.queue_tokens qt
  where qt.clinic_id = p_clinic_id
    and qt.appointment_id = v_appt.id
    and qt.status <> 'cancelled'::public.queue_token_status
  for update;

  if found then
    return private.rpc_error_response(409, 'CONFLICT', 'This appointment already holds an active or completed queue token.');
  end if;

  begin
    v_token_num := private.allocate_next_queue_token(p_clinic_id, v_clinic_today);
    v_token_display := pg_catalog.lpad(
      v_token_num::text,
      GREATEST(3, pg_catalog.length(v_token_num::text)),
      '0'
    );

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

    update public.clinic_queues cq
    set
      token_event_seq = cq.token_event_seq + 1,
      snapshot_version = cq.snapshot_version + 1,
      updated_at = v_now
    where cq.id = v_cq.id
    returning * into v_cq;

    -- Strictly server-controlled cloud provenance: scope='clinic', namespace='primary', epoch=1, origin_device_id=NULL
    insert into public.queue_tokens (
      clinic_id, queue_id, queue_date, timezone,
      token_scope_key, token_namespace, token_number, token_display,
      appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id,
      status, priority_tier, priority_reason, effective_waiting_at,
      authority_epoch, origin_device_id, client_reference_id, version,
      checked_in_at, checked_in_by, updated_at
    ) values (
      p_clinic_id, v_cq.id, v_clinic_today, v_tz,
      'clinic', 'primary', v_token_num, v_token_display,
      v_appt.id, v_appt.patient_id, v_appt.clinic_doctor_id, v_appt.doctor_profile_id, v_appt.doctor_user_id,
      'waiting'::public.queue_token_status, 0, null, v_now,
      1, null::uuid, p_client_reference_id, 1,
      v_now, p_actor_user_id, v_now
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
      1, null::uuid, v_now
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
      1, null::uuid, v_snapshot, v_now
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

  if p_origin_device_id is not null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Offline device provenance is rejected in cloud-only Phase 4.1.');
  end if;

  v_hash := private.compute_queue_mutation_hash(
    v_user_id,
    'check_in',
    p_clinic_id,
    p_appointment_id,
    p_expected_appointment_version,
    null::uuid,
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
    null::uuid,
    p_client_reference_id
  );
end;
$function$;

revoke all on function private.check_in_appointment(uuid, uuid, integer, uuid, uuid, uuid)
  from public, anon, service_role;
grant execute on function private.check_in_appointment(uuid, uuid, integer, uuid, uuid, uuid)
  to authenticated;

-- 3. Bounded close_stale_queue_tokens (drop legacy overloads cleanly, bounded 1..100 batch with counts & idempotent replay)
drop function if exists public.close_stale_queue_tokens(uuid, uuid, uuid);
drop function if exists private.close_stale_queue_tokens(uuid, uuid, uuid);
drop function if exists private.execute_close_stale_queue_tokens(uuid, uuid, uuid, uuid);

create or replace function private.execute_close_stale_queue_tokens(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_queue_id uuid default null::uuid,
  p_idempotency_key uuid default null::uuid,
  p_batch_limit integer default 50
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
  v_batch_limit integer := coalesce(p_batch_limit, 50);
  v_request_hash text;
  v_batch_token_ids uuid[];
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
  v_skipped_count integer := 0;
  v_remaining_count integer := 0;
  v_open_in_consult integer := 0;
  v_closed_tokens text[] := '{}'::text[];
  v_err text;
begin
  if v_batch_limit < 1 or v_batch_limit > 100 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Batch limit must be between 1 and 100 stale tokens.');
  end if;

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

  v_request_hash := pg_catalog.encode(
    extensions.digest(
      pg_catalog.jsonb_build_object(
        'operation', 'close_stale_queue_tokens',
        'clinic_id', p_clinic_id::text,
        'queue_id', coalesce(p_queue_id::text, 'all'),
        'batch_limit', v_batch_limit
      )::text,
      'sha256'
    ),
    'hex'
  );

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
         or (v_prior_audit.metadata ->> 'queue_id_filter') is distinct from coalesce(p_queue_id::text, 'all')
         or (v_prior_audit.metadata ->> 'request_hash') is distinct from v_request_hash then
        return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This bulk closure key conflicts with another operation or batch parameters.');
      end if;

      return private.rpc_success_response(
        'Existing stale token closure batch result returned for idempotent retry.',
        pg_catalog.jsonb_build_object(
          'closed_count', coalesce((v_prior_audit.metadata ->> 'closed_count')::integer, 0),
          'processed_count', coalesce((v_prior_audit.metadata ->> 'processed_count')::integer, coalesce((v_prior_audit.metadata ->> 'closed_count')::integer, 0)),
          'skipped_count', coalesce((v_prior_audit.metadata ->> 'skipped_count')::integer, 0),
          'remaining_count', coalesce((v_prior_audit.metadata ->> 'remaining_count')::integer, 0),
          'has_more', coalesce((v_prior_audit.metadata ->> 'has_more')::boolean, false),
          'batch_limit', coalesce((v_prior_audit.metadata ->> 'batch_limit')::integer, v_batch_limit),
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

  -- Strictly bounded batch selection ordered chronologically
  select coalesce(array_agg(sub.id order by sub.queue_date asc, sub.token_number asc, sub.id asc), '{}'::uuid[])
  into v_batch_token_ids
  from (
    select qt.id, qt.queue_date, qt.token_number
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
    order by qt.queue_date asc, qt.token_number asc, qt.id asc
    limit v_batch_limit
  ) sub;

  if coalesce(array_length(v_batch_token_ids, 1), 0) > 0 then
    for v_doc_rec in
      select distinct qt.doctor_profile_id
      from public.queue_tokens qt
      where qt.clinic_id = p_clinic_id and qt.id = any(v_batch_token_ids)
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
      where qt.clinic_id = p_clinic_id and qt.id = any(v_batch_token_ids)
      order by a.id asc
    loop
      perform a.id from public.appointments a
      where a.clinic_id = p_clinic_id and a.id = v_appt_rec.id for update;
    end loop;

    for v_q_rec in
      select distinct qt.queue_id as id
      from public.queue_tokens qt
      where qt.clinic_id = p_clinic_id and qt.id = any(v_batch_token_ids)
      order by qt.queue_id asc
    loop
      perform cq.id from public.clinic_queues cq
      where cq.clinic_id = p_clinic_id and cq.id = v_q_rec.id for update;
    end loop;

    for v_tok_rec in
      select qt.id
      from public.queue_tokens qt
      where qt.clinic_id = p_clinic_id and qt.id = any(v_batch_token_ids)
      order by qt.id asc
    loop
      perform qt.id from public.queue_tokens qt
      where qt.clinic_id = p_clinic_id and qt.id = v_tok_rec.id for update;
    end loop;
  end if;

  begin
    if coalesce(array_length(v_batch_token_ids, 1), 0) > 0 then
      for v_tok_rec in
        select qt.*
        from public.queue_tokens qt
        where qt.clinic_id = p_clinic_id and qt.id = any(v_batch_token_ids)
        order by qt.queue_date asc, qt.token_number asc, qt.id asc
      loop
        if v_tok_rec.status not in (
          'waiting'::public.queue_token_status,
          'called'::public.queue_token_status,
          'skipped'::public.queue_token_status
        ) or v_tok_rec.visit_id is not null then
          v_skipped_count := v_skipped_count + 1;
          continue;
        end if;

        select * into v_appt from public.appointments a
        where a.clinic_id = p_clinic_id and a.id = v_tok_rec.appointment_id;

        if not found or v_appt.status is distinct from 'checked_in'::public.appointment_status then
          v_skipped_count := v_skipped_count + 1;
          continue;
        end if;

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
      end loop;
    end if;

    select count(*)::integer into v_remaining_count
    from public.queue_tokens qt
    where qt.clinic_id = p_clinic_id
      and (p_queue_id is null or qt.queue_id = p_queue_id)
      and qt.queue_date < v_clinic_today
      and qt.status in (
        'waiting'::public.queue_token_status,
        'called'::public.queue_token_status,
        'skipped'::public.queue_token_status
      )
      and qt.visit_id is null;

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
        'request_hash', v_request_hash,
        'batch_limit', v_batch_limit,
        'clinic_today', v_clinic_today,
        'closed_count', v_closed_count,
        'processed_count', v_closed_count,
        'skipped_count', v_skipped_count,
        'remaining_count', v_remaining_count,
        'has_more', (v_remaining_count > 0),
        'closed_token_displays', to_jsonb(v_closed_tokens),
        'open_in_consultation_count', v_open_in_consult,
        'actor_role', v_caller.role::text,
        'idempotency_key', p_idempotency_key
      )
    );

    return private.rpc_success_response(
      case
        when v_closed_count = 0 and v_remaining_count = 0 then 'No previous-day unstarted tokens needed closure.'
        when v_remaining_count > 0 then pg_catalog.format('Closed %s previous-day unstarted token(s); %s remain for the next batch.', v_closed_count, v_remaining_count)
        else pg_catalog.format('Closed %s previous-day unstarted token(s) as no-show.', v_closed_count)
      end,
      pg_catalog.jsonb_build_object(
        'closed_count', v_closed_count,
        'processed_count', v_closed_count,
        'skipped_count', v_skipped_count,
        'remaining_count', v_remaining_count,
        'has_more', (v_remaining_count > 0),
        'batch_limit', v_batch_limit,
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

revoke all on function private.execute_close_stale_queue_tokens(uuid, uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;

create or replace function private.close_stale_queue_tokens(
  p_clinic_id uuid,
  p_queue_id uuid default null::uuid,
  p_idempotency_key uuid default null::uuid,
  p_batch_limit integer default 50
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
  if p_batch_limit is not null and (p_batch_limit < 1 or p_batch_limit > 100) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Batch limit must be between 1 and 100 stale tokens.');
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

  return private.execute_close_stale_queue_tokens(
    v_user_id,
    p_clinic_id,
    p_queue_id,
    p_idempotency_key,
    coalesce(p_batch_limit, 50)
  );
end;
$function$;

revoke all on function private.close_stale_queue_tokens(uuid, uuid, uuid, integer)
  from public, anon, service_role;
grant execute on function private.close_stale_queue_tokens(uuid, uuid, uuid, integer)
  to authenticated;

create or replace function public.close_stale_queue_tokens(
  p_clinic_id uuid,
  p_queue_id uuid default null::uuid,
  p_idempotency_key uuid default null::uuid,
  p_batch_limit integer default 50
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.close_stale_queue_tokens(p_clinic_id, p_queue_id, p_idempotency_key, p_batch_limit);
$function$;

revoke all on function public.close_stale_queue_tokens(uuid, uuid, uuid, integer)
  from public, anon, service_role;
grant execute on function public.close_stale_queue_tokens(uuid, uuid, uuid, integer)
  to authenticated;

-- 4. Bounded & Paginated get_clinic_queue_board (drop 3-arg overload cleanly)
drop function if exists public.get_clinic_queue_board(uuid, date, uuid);
drop function if exists private.get_clinic_queue_board(uuid, date, uuid);

create or replace function private.get_clinic_queue_board(
  p_clinic_id uuid,
  p_queue_date date default null::date,
  p_queue_id uuid default null::uuid,
  p_token_limit integer default 100,
  p_token_offset integer default 0,
  p_eligible_limit integer default 100,
  p_eligible_offset integer default 0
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
  v_tok_limit integer := coalesce(p_token_limit, 100);
  v_tok_offset integer := coalesce(p_token_offset, 0);
  v_elig_limit integer := coalesce(p_eligible_limit, 100);
  v_elig_offset integer := coalesce(p_eligible_offset, 0);
  v_tokens_total integer := 0;
  v_eligible_total integer := 0;
  v_past_due_total integer := 0;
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
  if v_tok_limit < 1 or v_tok_limit > 200 or v_elig_limit < 1 or v_elig_limit > 200 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Queue board page limits must be between 1 and 200.');
  end if;
  if v_tok_offset < 0 or v_tok_offset > 10000 or v_elig_offset < 0 or v_elig_offset > 10000 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Queue board pagination offsets must be between 0 and 10000.');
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

  select count(*)::integer into v_tokens_total
  from public.queue_tokens qt
  where qt.clinic_id = p_clinic_id
    and qt.queue_date = v_target_date
    and (p_queue_id is null or qt.queue_id = p_queue_id)
    and (v_member.role <> 'doctor'::public.clinic_role or (qt.clinic_doctor_id = v_caller_cd_id and qt.doctor_user_id = v_user_id));

  select coalesce(
    pg_catalog.jsonb_agg(tok_page.payload order by tok_page.ord_status asc, tok_page.priority_tier desc, tok_page.effective_waiting_at asc, tok_page.token_number asc, tok_page.token_id asc),
    '[]'::jsonb
  ) into v_tokens
  from (
    select
      qt.id as token_id,
      case qt.status
        when 'called' then 1
        when 'in_consultation' then 2
        when 'waiting' then 3
        when 'skipped' then 4
        when 'completed' then 5
        when 'no_show' then 6
        when 'cancelled' then 7
        else 9
      end as ord_status,
      qt.priority_tier,
      qt.effective_waiting_at,
      qt.token_number,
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
      ) as payload
    from public.queue_tokens qt
    join public.clinic_queues q on q.clinic_id = qt.clinic_id and q.id = qt.queue_id
    join public.appointments a on a.clinic_id = qt.clinic_id and a.id = qt.appointment_id
    join public.patients p on p.clinic_id = qt.clinic_id and p.id = qt.patient_id
    join public.doctor_profiles dp on dp.id = qt.doctor_profile_id
    where qt.clinic_id = p_clinic_id
      and qt.queue_date = v_target_date
      and (p_queue_id is null or qt.queue_id = p_queue_id)
      and (v_member.role <> 'doctor'::public.clinic_role or (qt.clinic_doctor_id = v_caller_cd_id and qt.doctor_user_id = v_user_id))
    order by ord_status asc, qt.priority_tier desc, qt.effective_waiting_at asc, qt.token_number asc, qt.id asc
    offset v_tok_offset
    limit v_tok_limit
  ) tok_page;

  if v_can_checkin and v_target_date = v_today then
    select count(*)::integer into v_eligible_total
    from public.appointments a
    join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
    join public.clinic_doctors cd on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
    left join public.clinic_queues q on q.clinic_id = a.clinic_id and q.clinic_doctor_id = a.clinic_doctor_id
    where a.clinic_id = p_clinic_id
      and a.appointment_date = v_today
      and a.status = 'scheduled'::public.appointment_status
      and p.status = 'active'::public.patient_status
      and cd.status = 'active'::public.clinic_doctor_status
      and (p_queue_id is null or q.id = p_queue_id);

    select coalesce(
      pg_catalog.jsonb_agg(elig_page.payload order by elig_page.start_at asc, elig_page.appointment_id asc),
      '[]'::jsonb
    ) into v_eligible
    from (
      select
        a.start_at,
        a.id as appointment_id,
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
        ) as payload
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
        and (p_queue_id is null or q.id = p_queue_id)
      order by a.start_at asc, a.id asc
      offset v_elig_offset
      limit v_elig_limit
    ) elig_page;

    select count(*)::integer into v_past_due_total
    from public.appointments a
    left join public.clinic_queues q on q.clinic_id = a.clinic_id and q.clinic_doctor_id = a.clinic_doctor_id
    where a.clinic_id = p_clinic_id
      and a.appointment_date = v_today
      and a.status = 'scheduled'::public.appointment_status
      and a.end_at <= v_now
      and (p_queue_id is null or q.id = p_queue_id);

    select coalesce(
      pg_catalog.jsonb_agg(ns_page.payload order by ns_page.end_at asc, ns_page.appointment_id asc),
      '[]'::jsonb
    ) into v_no_show_candidates
    from (
      select
        a.end_at,
        a.id as appointment_id,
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
        ) as payload
      from public.appointments a
      join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
      join public.doctor_profiles dp on dp.id = a.doctor_profile_id
      left join public.clinic_queues q on q.clinic_id = a.clinic_id and q.clinic_doctor_id = a.clinic_doctor_id
      where a.clinic_id = p_clinic_id
        and a.appointment_date = v_today
        and a.status = 'scheduled'::public.appointment_status
        and a.end_at <= v_now
        and (p_queue_id is null or q.id = p_queue_id)
      order by a.end_at asc, a.id asc
      limit v_elig_limit
    ) ns_page;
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
      'pagination', pg_catalog.jsonb_build_object(
        'tokens_limit', v_tok_limit,
        'tokens_offset', v_tok_offset,
        'tokens_returned', pg_catalog.jsonb_array_length(v_tokens),
        'tokens_total_count', v_tokens_total,
        'tokens_has_more', ((v_tok_offset + pg_catalog.jsonb_array_length(v_tokens)) < v_tokens_total),
        'eligible_limit', v_elig_limit,
        'eligible_offset', v_elig_offset,
        'eligible_returned', pg_catalog.jsonb_array_length(v_eligible),
        'eligible_total_count', v_eligible_total,
        'eligible_has_more', ((v_elig_offset + pg_catalog.jsonb_array_length(v_eligible)) < v_eligible_total),
        'past_due_no_show_limit', v_elig_limit,
        'past_due_no_show_returned', pg_catalog.jsonb_array_length(v_no_show_candidates),
        'past_due_no_show_total_count', v_past_due_total,
        'past_due_no_show_has_more', (pg_catalog.jsonb_array_length(v_no_show_candidates) < v_past_due_total)
      ),
      'stale_summary', pg_catalog.jsonb_build_object(
        'stale_count', coalesce(v_stale_count, 0),
        'oldest_stale_date', v_oldest_stale,
        'open_in_consultation_count', coalesce(v_open_in_consult_stale, 0)
      )
    )
  );
end;
$function$;

revoke all on function private.get_clinic_queue_board(uuid, date, uuid, integer, integer, integer, integer)
  from public, anon, service_role;
grant execute on function private.get_clinic_queue_board(uuid, date, uuid, integer, integer, integer, integer)
  to authenticated;

create or replace function public.get_clinic_queue_board(
  p_clinic_id uuid,
  p_queue_date date default null::date,
  p_queue_id uuid default null::uuid,
  p_token_limit integer default 100,
  p_token_offset integer default 0,
  p_eligible_limit integer default 100,
  p_eligible_offset integer default 0
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.get_clinic_queue_board(
    p_clinic_id, p_queue_date, p_queue_id,
    p_token_limit, p_token_offset, p_eligible_limit, p_eligible_offset
  );
$function$;

revoke all on function public.get_clinic_queue_board(uuid, date, uuid, integer, integer, integer, integer)
  from public, anon, service_role;
grant execute on function public.get_clinic_queue_board(uuid, date, uuid, integer, integer, integer, integer)
  to authenticated;

-- 5. Privacy-minimized get_queue_token_slip: omit patient_code and extraneous clinic/appointment identifiers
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

  select
    qt.id as token_id,
    qt.clinic_id,
    qt.queue_id,
    q.display_name as queue_display_name,
    q.room_label,
    qt.queue_date,
    qt.timezone,
    qt.token_number,
    qt.token_display,
    qt.status as token_status,
    qt.checked_in_at,
    qt.appointment_id,
    dp.professional_name as doctor_professional_name
  into v_row
  from public.queue_tokens qt
  join public.clinic_queues q on q.clinic_id = qt.clinic_id and q.id = qt.queue_id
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
      'actor_role', v_member.role::text
    )
  );

  return private.rpc_success_response(
    'Token slip loaded.',
    pg_catalog.jsonb_build_object(
      'token_id', v_row.token_id,
      'clinic_id', v_row.clinic_id,
      'clinic_name', v_clinic.name,
      'queue_id', v_row.queue_id,
      'queue_display_name', v_row.queue_display_name,
      'room_label', v_row.room_label,
      'queue_date', v_row.queue_date,
      'timezone', v_row.timezone,
      'token_number', v_row.token_number,
      'token_display', v_row.token_display,
      'token_status', v_row.token_status,
      'checked_in_at', v_row.checked_in_at,
      'appointment_id', v_row.appointment_id,
      'doctor_professional_name', v_row.doctor_professional_name
    )
  );
end;
$function$;

revoke all on function private.get_queue_token_slip(uuid, uuid)
  from public, anon, service_role;
grant execute on function private.get_queue_token_slip(uuid, uuid)
  to authenticated;