-- =============================================================================
-- Phase 3.6 Part 3a — Staff & Patient Cancellation Core Engine and Wrappers
-- =============================================================================

create or replace function private.execute_appointment_cancellation(
  p_actor_user_id uuid,
  p_actor_type text,
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_reason_code public.appointment_change_reason,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_hash text,
  p_caller_member_id uuid default null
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

  -- Peek immutable appointment identifiers without row lock before locking clinic_members / online_cap
  select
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

  -- Rank 4a: Mutation idempotency advisory lock + replay check
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('appointment_mut_idempotency:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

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

  -- Rank 4b: Online capacity lock using original appointment creator (never staff canceller UID)
  if v_peek.booking_source = 'online'::public.appointment_booking_source
     and v_peek.created_by is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('online_cap:' || p_clinic_id::text),
      pg_catalog.hashtext(v_peek.created_by::text)
    );
  end if;

  -- Rank 6: Patients & patient_account_links FOR SHARE (note: archived patient must NOT block cancellation)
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
  if v_appt.status is distinct from 'scheduled'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Only scheduled appointments can be cancelled.');
  end if;

  if v_appt.version is distinct from p_expected_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Appointment details changed since loaded. Refresh and review the latest appointment state.');
  end if;

  v_now := pg_catalog.clock_timestamp();

  -- Universal strict pre-start rule for both staff and patient
  if v_appt.start_at <= v_now then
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

  -- Rank 8-10: Update appointment + append event + record idempotency + audit log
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
    'actor_type', p_actor_type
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
      'appointment_date', v_updated.appointment_date,
      'start_at', v_updated.start_at,
      'cancelled_at', v_updated.cancelled_at,
      'booking_source', v_updated.booking_source,
      'reschedule_count', v_updated.reschedule_count,
      'patient_reschedule_count', v_updated.patient_reschedule_count,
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

revoke all on function private.execute_appointment_cancellation(
  uuid, text, uuid, uuid, public.appointment_change_reason, integer, uuid, text, uuid
) from public, anon, authenticated, service_role;

create or replace function private.cancel_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_reason_code public.appointment_change_reason,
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
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_caller_id uuid;
  v_rl record;
  v_hash text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_appointment_id is null or p_reason_code is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, appointment, cancellation reason, and idempotency key are required.');
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid appointment version is required.');
  end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verified email is required.');
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select cm.id into v_caller_id from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);
  if not found or v_caller_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can cancel appointments.');
  end if;

  select * into v_rl from private.consume_rate_limit('appointment_cancel', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many cancellation requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_appointment_mutation_hash(
    v_user_id, 'clinic_staff', 'cancel', p_clinic_id, p_appointment_id, p_expected_version, p_reason_code
  );

  return private.execute_appointment_cancellation(
    v_user_id, 'clinic_staff', p_clinic_id, p_appointment_id, p_reason_code,
    p_expected_version, p_idempotency_key, v_hash, v_caller_id
  );
end;
$function$;

revoke all on function private.cancel_appointment(uuid, uuid, public.appointment_change_reason, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.cancel_appointment(uuid, uuid, public.appointment_change_reason, integer, uuid)
  to authenticated;

create or replace function public.cancel_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_reason_code public.appointment_change_reason,
  p_expected_version integer,
  p_idempotency_key uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.cancel_appointment(p_clinic_id, p_appointment_id, p_reason_code, p_expected_version, p_idempotency_key);
$function$;

revoke all on function public.cancel_appointment(uuid, uuid, public.appointment_change_reason, integer, uuid)
  from public, anon;
grant execute on function public.cancel_appointment(uuid, uuid, public.appointment_change_reason, integer, uuid)
  to authenticated;

create or replace function private.cancel_my_online_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_reason_code public.appointment_change_reason,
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
  v_rl record;
  v_auth record;
  v_hash text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verify your email to manage your online appointment.');
  end if;

  if p_clinic_id is null or p_appointment_id is null or p_reason_code is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, appointment, cancellation reason, and idempotency key are required.');
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid appointment version is required.');
  end if;

  if p_reason_code not in (
    'patient_request'::public.appointment_change_reason,
    'patient_schedule_conflict'::public.appointment_change_reason,
    'other_personal_reason'::public.appointment_change_reason
  ) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Select a valid patient self-service cancellation reason.');
  end if;

  -- Global per-user throttle before auth.sessions / clinic / appointment joins
  select * into v_rl from private.consume_rate_limit('online_appointment_cancel_global', v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many online cancellation attempts. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_auth from private.assert_recent_online_auth(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(403, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('online_appointment_cancel', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many cancellation attempts for this clinic. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_appointment_mutation_hash(
    v_user_id, 'patient_account', 'cancel', p_clinic_id, p_appointment_id, p_expected_version, p_reason_code
  );

  return private.execute_appointment_cancellation(
    v_user_id, 'patient_account', p_clinic_id, p_appointment_id, p_reason_code,
    p_expected_version, p_idempotency_key, v_hash, null
  );
end;
$function$;

revoke all on function private.cancel_my_online_appointment(uuid, uuid, public.appointment_change_reason, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.cancel_my_online_appointment(uuid, uuid, public.appointment_change_reason, integer, uuid)
  to authenticated;

create or replace function public.cancel_my_online_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_reason_code public.appointment_change_reason,
  p_expected_version integer,
  p_idempotency_key uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.cancel_my_online_appointment(p_clinic_id, p_appointment_id, p_reason_code, p_expected_version, p_idempotency_key);
$function$;

revoke all on function public.cancel_my_online_appointment(uuid, uuid, public.appointment_change_reason, integer, uuid)
  from public, anon;
grant execute on function public.cancel_my_online_appointment(uuid, uuid, public.appointment_change_reason, integer, uuid)
  to authenticated;
